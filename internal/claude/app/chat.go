package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/feed"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
	"github.com/sizzlei/argusDesk/internal/claude/skills"
	"github.com/sizzlei/argusDesk/internal/claude/team"
)

// A 1:1 chat is one Claude Code session continued turn by turn: every
// message the user sends starts `claude -p <message> --resume <session>`
// in the chat's folder and ends when the answer is written. Nothing runs
// between turns, so a chat costs nothing while it waits for the user.
// Tool calls go through the same approval path as projects (Comm MCP
// approval_prompt → gate policy → the robot dog).

// ChatPrefix starts every chat id; the UI keeps chats apart from projects
// by it.
const ChatPrefix = "chat_"

// ChatRole is the role id of the one agent of a chat.
const ChatRole = "gardener"

// chatTools: reading and web lookups pass, writing and the shell ask the
// user, sub-agents are off (cost).
var chatTools = map[string]roles.Mode{
	"read": roles.ModeAllow, "write": roles.ModeGate, "shell": roles.ModeGate,
	"websearch": roles.ModeAllow, "webfetch": roles.ModeAllow, "subagent": roles.ModeDeny,
}

const chatPrompt = `너는 AI 사무실에서 사용자와 1:1로 대화하는 도우미다.
- 한국어로, 핵심부터 간결하게 답한다.
- 파일은 작업 폴더 안에서만 다룬다. 파일 쓰기와 셸 명령은 사용자가 승인해야 실행된다. 거부되면 다시 시도하지 말고 이유를 묻거나 다른 방법을 제안한다.
- 추측으로 사실을 만들지 않는다. 모르면 모른다고 쓴다.`

// chatState is one open chat.
type chatState struct {
	id, dir, model, session string
	scratch                 bool
	onlySkills              bool // no personal skills, only these
	skills                  []string
	guide                   string    // guideline id ("" = none), read afresh each turn
	mcp                     []string  // MCP servers (antenna ids) it may use
	kind                    string    // what the roof draws it as ("" = a planter)
	routine                 *Routine  // a message sent by itself once a day, nil = none
	readOnly                bool      // only reads: everything else is refused, nobody is asked
	ran                     string    // the day the routine last ran (2006-01-02)
	turn                    *runState // the turn running now, nil between turns
}

// ChatSpec is what a new chat is opened with.
type ChatSpec struct {
	Title      string   `json:"title"`
	Dir        string   `json:"dir"`   // "" = its own empty folder
	Model      string   `json:"model"` // "" = the settings' default
	OnlySkills bool     `json:"onlySkills"`
	Skills     []string `json:"skills"`
	Guide      string   `json:"guide"`
	MCP        []string `json:"mcp"`                // antenna servers it may use; reads run without asking
	Kind       string   `json:"kind,omitempty"`     // e.g. "slack": the roof draws it as the parasol table
	Routine    *Routine `json:"routine,omitempty"`  // nil = it only answers me
	ReadOnly   bool     `json:"readOnly,omitempty"` // only reads: writing, the shell and changing MCP tools are refused without asking
}

const readOnlyPrompt = `
- 이 대화는 읽기 전용이다. 파일 쓰기, 셸 명령, 메시지 보내기·반응·만들기·고치기 같은 도구는 쓸 수 없고 시도해도 거부된다. 필요하면 사용자에게 직접 하라고 안내한다.`

// Routine is a message a chat sends itself once a day: at the first chance
// after At (local time), while the app runs. {어제} in the prompt becomes the
// day before (on Monday: Friday to Sunday).
type Routine struct {
	At     string `json:"at"` // "09:00"
	Prompt string `json:"prompt"`
}

// MaxChatMCP caps the servers of one chat.
const MaxChatMCP = 5

var kindRe = regexp.MustCompile(`^[a-z0-9-]{0,20}$`)

func checkRoutine(r *Routine) (*Routine, error) {
	if r == nil {
		return nil, nil
	}
	at := strings.TrimSpace(r.At)
	if _, err := time.Parse("15:04", at); err != nil {
		return nil, errors.New("시각은 09:00처럼 적어 주세요")
	}
	p := strings.TrimSpace(r.Prompt)
	if p == "" {
		return nil, errors.New("매일 보낼 내용을 적어 주세요")
	}
	if utf8.RuneCountInString(p) > commmcp.MaxTextChars {
		return nil, fmt.Errorf("매일 보낼 내용은 %d자까지입니다", commmcp.MaxTextChars)
	}
	return &Routine{At: at, Prompt: p}, nil
}

func strList(v any) []string {
	var out []string
	if l, ok := v.([]any); ok {
		for _, n := range l {
			if s, ok := n.(string); ok {
				out = append(out, s)
			}
		}
	}
	return out
}

// routineEvent: the time is metadata, the prompt is the user's words (the
// payload, sealed like every message body).
func routineEvent(id string, r *Routine) domain.Event {
	if r == nil {
		return domain.NewEvent(domain.EventChatRoutine, id, "user", "", map[string]any{"off": true})
	}
	e := domain.NewEvent(domain.EventChatRoutine, id, "user", "", map[string]any{"at": r.At})
	e.Payload = []byte(r.Prompt)
	return e
}

func routineOf(it feed.Item) *Routine {
	at, _ := it.Meta["at"].(string)
	if at == "" || it.Text == "" {
		return nil
	}
	return &Routine{At: at, Prompt: it.Text}
}

// loadChats rebuilds open chats from history (sessions survive restarts).
func (c *Controller) loadChats(ctx context.Context) error {
	items, err := c.feed.Since(ctx, "", 0, 0)
	if err != nil {
		return err
	}
	chats := map[string]*chatState{}
	for _, it := range items {
		switch it.Type {
		case string(domain.EventChatStarted):
			dir, _ := it.Meta["dir"].(string)
			model, _ := it.Meta["model"].(string)
			scratch, _ := it.Meta["scratch"].(bool)
			only, _ := it.Meta["onlySkills"].(bool)
			guide, _ := it.Meta["guideId"].(string)
			kind, _ := it.Meta["kind"].(string)
			ro, _ := it.Meta["readOnly"].(bool)
			ro = ro || kind == "slack" // the morning summary only reads (also one made before readOnly existed)
			chats[it.RunID] = &chatState{id: it.RunID, dir: dir, model: model, scratch: scratch, onlySkills: only, skills: strList(it.Meta["skills"]), guide: guide, mcp: strList(it.Meta["mcp"]), kind: kind, readOnly: ro}
		case string(domain.EventChatRoutine):
			if ch := chats[it.RunID]; ch != nil {
				ch.routine = routineOf(it)
			}
		case string(domain.EventChatTurn):
			ch := chats[it.RunID]
			if ch == nil {
				continue
			}
			if s, ok := it.Meta["session"].(string); ok && s != "" {
				ch.session = s
			}
			if d, ok := it.Meta["routine"].(string); ok && d != "" {
				ch.ran = d
			}
		case string(domain.EventChatEnded):
			delete(chats, it.RunID)
		}
	}
	c.chats = chats
	return nil
}

// ChatStart opens a chat. dir is optional: without one the chat works in
// its own empty folder under the data directory. onlySkills gives it just
// the named skills instead of every personal one.
func (c *Controller) ChatStart(ctx context.Context, title, dir, model string, onlySkills bool, names []string, guideID string) (string, error) {
	return c.ChatOpen(ctx, ChatSpec{Title: title, Dir: dir, Model: model, OnlySkills: onlySkills, Skills: names, Guide: guideID})
}

// ChatOpen opens a chat (see ChatSpec).
func (c *Controller) ChatOpen(ctx context.Context, sp ChatSpec) (string, error) {
	title, dir, model, onlySkills, names, guideID := sp.Title, sp.Dir, sp.Model, sp.OnlySkills, sp.Skills, sp.Guide
	guide, err := c.guideFor(ctx, guideID)
	if err != nil {
		return "", err
	}
	id := ChatPrefix + strings.ToLower(domain.NewID())
	if !onlySkills {
		names = nil
	}
	if len(names) > roles.MaxSkills {
		return "", fmt.Errorf("스킬은 %d개까지 고를 수 있습니다", roles.MaxSkills)
	}
	for _, n := range names {
		if err := skills.CheckName(n); err != nil {
			return "", err
		}
	}
	var servers []string
	for _, m := range sp.MCP {
		if m = strings.TrimSpace(m); m == "" || contains(servers, m) {
			continue
		}
		if _, err := c.mcp.Get(ctx, m); err != nil {
			return "", fmt.Errorf("MCP 서버 %q가 통신 랙에 없습니다. 먼저 등록하세요", m)
		}
		servers = append(servers, m)
	}
	if len(servers) > MaxChatMCP {
		return "", fmt.Errorf("MCP 서버는 %d개까지 고를 수 있습니다", MaxChatMCP)
	}
	if !kindRe.MatchString(sp.Kind) {
		return "", errors.New("알 수 없는 대화 종류입니다")
	}
	routine, err := checkRoutine(sp.Routine)
	if err != nil {
		return "", err
	}
	dir = strings.TrimSpace(dir)
	scratch := dir == ""
	if scratch {
		dir = filepath.Join(c.cfg.DataDir, "chats", id)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return "", err
		}
	} else if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return "", errors.New("폴더를 찾을 수 없습니다: " + dir)
	}
	dir = filepath.Clean(dir)
	title = strings.TrimSpace(title)
	if title == "" {
		title = "새 대화"
	}
	if utf8.RuneCountInString(title) > 60 {
		title = string([]rune(title)[:60])
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = c.Settings().DefaultModel
	}
	meta := map[string]any{"dir": dir, "model": model, "scratch": scratch}
	if onlySkills {
		meta["onlySkills"], meta["skills"] = true, append([]string{}, names...)
	}
	if guide.ID != "" {
		meta["guideId"], meta["guide"] = guide.ID, guide.Name
	}
	if len(servers) > 0 {
		meta["mcp"] = append([]string{}, servers...)
	}
	if sp.Kind != "" {
		meta["kind"] = sp.Kind
	}
	if sp.ReadOnly {
		meta["readOnly"] = true
	}
	e := domain.NewEvent(domain.EventChatStarted, id, "user", "", meta)
	e.Payload = []byte(title)
	if _, err := c.bus.Publish(ctx, e); err != nil {
		return "", err
	}
	if routine != nil {
		if _, err := c.bus.Publish(ctx, routineEvent(id, routine)); err != nil {
			return "", err
		}
	}
	c.mu.Lock()
	c.chats[id] = &chatState{id: id, dir: dir, model: model, scratch: scratch, onlySkills: onlySkills, skills: names, guide: guide.ID, mcp: servers, kind: sp.Kind, routine: routine, readOnly: sp.ReadOnly}
	c.mu.Unlock()
	return id, nil
}

// ChatSend starts one turn with the user's message. One turn at a time.
func (c *Controller) ChatSend(ctx context.Context, id, text string) error {
	return c.chatSend(ctx, id, text, "", "")
}

// chatSend starts a turn. shown is what the chat shows as my line ("" = the
// text); day marks a routine's run of that day.
func (c *Controller) chatSend(ctx context.Context, id, text, shown, day string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("보낼 내용을 적어 주세요")
	}
	if utf8.RuneCountInString(text) > commmcp.MaxTextChars {
		return fmt.Errorf("메시지는 %d자까지입니다", commmcp.MaxTextChars)
	}
	if why := c.overDaily(); why != "" {
		return fmt.Errorf("%w: %s", ErrLimit, why)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := c.chats[id]
	switch {
	case ch == nil:
		return errors.New("닫힌 대화입니다")
	case ch.turn != nil:
		return errors.New("답을 쓰는 중입니다. 끝난 뒤에 보내세요")
	case c.closing:
		return errors.New("앱을 종료하는 중입니다")
	}
	if fi, err := os.Stat(ch.dir); err != nil || !fi.IsDir() {
		return errors.New("대화 폴더를 찾을 수 없습니다: " + ch.dir)
	}
	// the picked skills, copied afresh each turn so an edit in the cabinet counts
	plugin := ""
	if ch.onlySkills && len(ch.skills) > 0 {
		plugin = c.pluginDir(id)
		if err := c.Skills.BuildPlugin(plugin, ch.skills); err != nil {
			return err
		}
	}
	guide, _ := c.guideFor(ctx, ch.guide) // a guideline removed since: the chat goes on without it
	tools, rolePrompt := chatTools, chatPrompt
	if ch.readOnly {
		tools = map[string]roles.Mode{}
		for k, v := range chatTools {
			if v == roles.ModeGate {
				v = roles.ModeDeny // writing and the shell: not offered at all
			}
			tools[k] = v
		}
		rolePrompt += readOnlyPrompt
	}
	disallowed, policy := roles.Role{Tools: tools}.Permissions()
	policy.ReadOnly = ch.readOnly
	member := team.Member{
		Role: ChatRole, Name: "도우미", Abbr: "도우미", Prompt: text, RolePrompt: rolePrompt + guide.prompt(),
		DisallowedTools: disallowed, Policy: &policy, Resume: ch.session,
		OnlySkills: ch.onlySkills, PluginDir: plugin,
	}
	for _, m := range ch.mcp {
		if err := c.useMCP(ctx, &member, m, true); err != nil {
			if errors.Is(err, errNoServer) {
				return fmt.Errorf("MCP 서버 %q가 통신 랙에서 지워졌습니다. 다시 등록하거나 새 대화를 여세요", m)
			}
			return err
		}
	}
	if shown == "" {
		shown = text
	}
	var extra map[string]any
	if day != "" {
		extra = map[string]any{"routine": day}
	}
	runCtx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	rs := &runState{id: id, cancel: cancel, done: make(chan struct{}), dir: ch.dir, started: time.Now(), roles: []string{ChatRole}}
	ch.turn = rs
	if day != "" {
		ch.ran = day // not again today, even if this turn fails
	}
	tm := &team.Team{
		RunID: id, Title: shown, Chat: true, Dir: ch.dir, Extra: extra,
		ClaudeBin: c.settings.ClaudeBin, Model: ch.model, Members: []team.Member{member},
		Pub: c.bus, Events: c.store, Human: c.broker.Human, Asker: c.broker,
		Standing:  c.standingLocked(id), // kept across turns until the chat is closed
		AutoWrite: c.settings.AutoWrite, SafeShell: c.settings.SafeShell,
	}
	go func() {
		defer close(rs.done)
		res, err := tm.Run(runCtx)
		if err != nil {
			e := domain.NewEvent(domain.EventChatTurn, id, "system", "", map[string]any{"state": "end", "reason": "error"})
			e.Payload = []byte(err.Error())
			_, _ = c.bus.Publish(context.Background(), e)
		}
		c.mu.Lock()
		cancel()
		ch.turn = nil
		if r, ok := res.Agents[ChatRole]; ok && r.SessionID != "" {
			ch.session = r.SessionID
		}
		c.mu.Unlock()
	}()
	return nil
}

// ChatStop cancels the turn in progress and waits for it.
func (c *Controller) ChatStop(id string) error {
	c.mu.Lock()
	ch := c.chats[id]
	var rs *runState
	if ch != nil {
		rs = ch.turn
	}
	c.mu.Unlock()
	if rs == nil {
		return errors.New("답을 쓰는 중이 아닙니다")
	}
	rs.cancel()
	<-rs.done
	return nil
}

// ChatEnd closes a chat for good. A chat's own empty folder is removed;
// a folder the user picked is left as it is.
func (c *Controller) ChatEnd(ctx context.Context, id string) error {
	_ = c.ChatStop(id)
	c.mu.Lock()
	ch := c.chats[id]
	delete(c.chats, id)
	delete(c.standing, id)
	c.mu.Unlock()
	if ch == nil {
		return errors.New("이미 닫힌 대화입니다")
	}
	_ = os.RemoveAll(c.pluginDir(id))
	if ch.scratch && strings.HasPrefix(filepath.Base(ch.dir), ChatPrefix) {
		_ = os.RemoveAll(ch.dir)
	}
	_, err := c.bus.Publish(ctx, domain.NewEvent(domain.EventChatEnded, id, "user", "", nil))
	return err
}

// chatTurns lists running turns. Caller holds c.mu.
func (c *Controller) chatTurnsLocked() []*runState {
	var out []*runState
	for _, ch := range c.chats {
		if ch.turn != nil {
			out = append(out, ch.turn)
		}
	}
	return out
}

func contains(l []string, s string) bool {
	for _, x := range l {
		if x == s {
			return true
		}
	}
	return false
}

// ---- routines: a message a chat sends itself once a day ------------------------------

// nowFunc is the clock of routines (tests set it).
var nowFunc = time.Now

// ChatSetRoutine changes or (nil) removes a chat's daily message.
func (c *Controller) ChatSetRoutine(ctx context.Context, id string, r *Routine) error {
	r, err := checkRoutine(r)
	if err != nil {
		return err
	}
	c.mu.Lock()
	ch := c.chats[id]
	c.mu.Unlock()
	if ch == nil {
		return errors.New("닫힌 대화입니다")
	}
	if _, err := c.bus.Publish(ctx, routineEvent(id, r)); err != nil {
		return err
	}
	c.mu.Lock()
	ch.routine = r
	c.mu.Unlock()
	return nil
}

// ChatRunRoutine sends a chat's daily message now (it then counts as today's).
func (c *Controller) ChatRunRoutine(ctx context.Context, id string) error {
	return c.runRoutine(ctx, id, nowFunc(), true)
}

// runRoutine sends the daily message; manual: asked for now, not by the clock.
func (c *Controller) runRoutine(ctx context.Context, id string, now time.Time, manual bool) error {
	c.mu.Lock()
	var r *Routine
	if ch := c.chats[id]; ch != nil {
		r = ch.routine
	}
	c.mu.Unlock()
	if r == nil {
		return errors.New("매일 보낼 내용이 없는 대화입니다")
	}
	text, label := routineText(r, now)
	if manual {
		_, span, _ := strings.Cut(label, " · ")
		label = "지금 실행 · " + span
	}
	return c.chatSend(ctx, id, text, label, now.Format("2006-01-02"))
}

// runDue sends every routine whose time has come today and that has not run
// yet. A chat answering now waits for the next look. It returns the chats
// it started.
func (c *Controller) runDue(ctx context.Context, now time.Time) []string {
	day := now.Format("2006-01-02")
	mins := now.Hour()*60 + now.Minute()
	c.mu.Lock()
	var due []string
	for id, ch := range c.chats {
		if ch.routine == nil || ch.ran == day || ch.turn != nil || c.closing {
			continue
		}
		if at, err := time.Parse("15:04", ch.routine.At); err == nil && mins >= at.Hour()*60+at.Minute() {
			due = append(due, id)
		}
	}
	c.mu.Unlock()
	sort.Strings(due)
	var started []string
	for _, id := range due {
		if c.runRoutine(ctx, id, now, false) == nil {
			started = append(started, id)
		}
	}
	return started
}

// startRoutines looks for due routines every minute (and soon after the app
// opens). The returned func stops it.
func (c *Controller) startRoutines() func() {
	done, stopped := make(chan struct{}), make(chan struct{})
	go func() {
		defer close(stopped)
		tick := time.NewTicker(time.Minute)
		defer tick.Stop()
		first := time.After(20 * time.Second)
		for {
			select {
			case <-done:
				return
			case <-first:
			case <-tick.C:
			}
			c.runDue(context.Background(), nowFunc())
		}
	}()
	return func() { close(done); <-stopped }
}

var weekdays = [...]string{"일", "월", "화", "수", "목", "금", "토"}

func dayName(t time.Time) string {
	return fmt.Sprintf("%s(%s)", t.Format("2006-01-02"), weekdays[t.Weekday()])
}

// routineText fills {어제} with the day before (on Monday, Friday to Sunday)
// and gives the short line the chat shows for it.
func routineText(r *Routine, now time.Time) (text, label string) {
	from := now.AddDate(0, 0, -1)
	span := dayName(from)
	if now.Weekday() == time.Monday {
		from = now.AddDate(0, 0, -3)
		span = dayName(from) + " ~ " + dayName(now.AddDate(0, 0, -1))
	}
	text = r.Prompt
	if strings.Contains(text, "{어제}") {
		text = strings.ReplaceAll(text, "{어제}", span)
	} else {
		text += "\n\n(기간: " + span + ")"
	}
	return text, fmt.Sprintf("매일 %s 자동 · %s", r.At, span)
}
