package app

import (
	"context"
	"fmt"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Budgets. Agents report tokens while they work (live estimates) and when
// they exit (exact). The tracker keeps the latest total per agent, so a
// project's use is the sum over its agents and the day's use is the sum
// over agents that reported today.
//
//   - 80% of the project budget: a warning (event + notification).
//   - 100%: the project stops, or only a warning when BudgetAction is "warn".
//   - Over the daily limit: new projects do not start.

const budgetWarnPct = 80

type usageKey struct{ run, role string }

type usageVal struct {
	tokens int64
	day    string // local date of the report
}

type budgets struct {
	mu        sync.Mutex
	agents    map[usageKey]usageVal
	level     map[string]string // run -> "warn" | "over" already announced
	dayNotice string            // day the daily limit notice went out
	now       func() time.Time
}

func newBudgets() *budgets {
	return &budgets{agents: map[usageKey]usageVal{}, level: map[string]string{}, now: time.Now}
}

func (b *budgets) today() string { return b.now().Local().Format("2006-01-02") }

// set records an agent's total and returns the run's and the day's use.
func (b *budgets) set(run, role string, tokens int64, at time.Time) (runUse, dayUse int64) {
	b.mu.Lock()
	defer b.mu.Unlock()
	b.agents[usageKey{run, role}] = usageVal{tokens, at.Local().Format("2006-01-02")}
	today := b.today()
	for k, v := range b.agents {
		if k.run == run {
			runUse += v.tokens
		}
		if v.day == today {
			dayUse += v.tokens
		}
	}
	return runUse, dayUse
}

func (b *budgets) dayUse() int64 {
	b.mu.Lock()
	defer b.mu.Unlock()
	today := b.today()
	var n int64
	for _, v := range b.agents {
		if v.day == today {
			n += v.tokens
		}
	}
	return n
}

// raise moves a run to level once; it reports whether this call did.
func (b *budgets) raise(run, level string) bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	cur := b.level[run]
	if cur == level || cur == "over" {
		return false
	}
	b.level[run] = level
	return true
}

func (b *budgets) dayNoticeOnce() bool {
	b.mu.Lock()
	defer b.mu.Unlock()
	if t := b.today(); b.dayNotice != t {
		b.dayNotice = t
		return true
	}
	return false
}

// watchBudgets loads today's use and follows token reports.
func (c *Controller) watchBudgets(ctx context.Context) error {
	since := time.Now().Local()
	since = time.Date(since.Year(), since.Month(), since.Day(), 0, 0, 0, 0, since.Location())
	evs, err := c.store.EventsOfType(ctx, domain.EventAgentTokens, since)
	if err != nil {
		return err
	}
	for _, e := range evs { // by seq: an exit report replaces the live ones
		c.bud.set(e.RunID, roleOf(e), domain.TokensOf(e.Meta), e.At)
	}
	ch, cancel := c.bus.Subscribe(512, func(e domain.Event) bool { return e.Type == domain.EventAgentTokens })
	c.budStop = cancel
	go func() {
		for e := range ch {
			c.onTokens(e)
		}
	}()
	return nil
}

func roleOf(e domain.Event) string {
	r, _ := e.Meta["role"].(string)
	return r
}

func (c *Controller) onTokens(e domain.Event) {
	runUse, dayUse := c.bud.set(e.RunID, roleOf(e), domain.TokensOf(e.Meta), e.At)
	s := c.Settings()
	c.mu.Lock()
	_, running := c.runs[e.RunID]
	c.mu.Unlock()

	if s.DailyLimit > 0 && dayUse >= s.DailyLimit && c.bud.dayNoticeOnce() && c.Notifier != nil {
		_ = c.Notifier.Notify("AI 사무실", "오늘 토큰 한도에 닿았습니다",
			fmt.Sprintf("오늘 %s 토큰을 썼습니다. 새 프로젝트는 시작되지 않습니다. 진행 중인 프로젝트는 계속합니다.", kTok(dayUse)))
	}
	if !running || s.ProjectBudget <= 0 {
		return
	}
	switch {
	case runUse >= s.ProjectBudget && c.bud.raise(e.RunID, "over"):
		stop := s.BudgetAction == "stop"
		c.publishBudget(e.RunID, "over", runUse, s.ProjectBudget, stop)
		if c.Notifier != nil {
			sub := "프로젝트 예산 초과 · 알림만"
			if stop {
				sub = "프로젝트 예산 초과 · 멈춤"
			}
			_ = c.Notifier.Notify("AI 사무실", sub, fmt.Sprintf("한 프로젝트가 예산 %s 토큰을 넘었습니다. 앱에서 확인해 주세요.", kTok(s.ProjectBudget)))
		}
		if stop {
			go func() { _ = c.Stop(e.RunID) }()
		}
	case runUse*100 >= s.ProjectBudget*budgetWarnPct && runUse < s.ProjectBudget && c.bud.raise(e.RunID, "warn"):
		c.publishBudget(e.RunID, "warn", runUse, s.ProjectBudget, false)
		if c.Notifier != nil {
			_ = c.Notifier.Notify("AI 사무실", fmt.Sprintf("프로젝트 예산 %d%% 사용", runUse*100/s.ProjectBudget),
				"한 프로젝트가 예산에 가까워졌습니다. 앱에서 확인해 주세요.")
		}
	}
}

func (c *Controller) publishBudget(runID, level string, used, limit int64, stopping bool) {
	e := domain.NewEvent(domain.EventRunBudget, runID, "system", "", map[string]any{
		"level": level, "used": used, "budget": limit, "stopping": stopping,
	})
	_, _ = c.bus.Publish(context.Background(), e)
}

// overDaily says why a new project cannot start today ("" = it can).
func (c *Controller) overDaily() string {
	s := c.Settings()
	if s.DailyLimit <= 0 {
		return ""
	}
	if used := c.bud.dayUse(); used >= s.DailyLimit {
		return fmt.Sprintf("오늘 토큰 한도 %s를 다 썼습니다 (%s 사용). 설정에서 하루 한도를 올리거나 내일 시작하세요", kTok(s.DailyLimit), kTok(used))
	}
	return ""
}

func kTok(n int64) string {
	switch {
	case n >= 1_000_000:
		return fmt.Sprintf("%.1fM", float64(n)/1_000_000)
	case n >= 1000:
		return fmt.Sprintf("%dk", n/1000)
	}
	return fmt.Sprint(n)
}
