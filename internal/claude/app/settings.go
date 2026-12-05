package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/store/sqlite"

	"github.com/sizzlei/argusDesk/internal/claude/sysproc"
)

// Settings are the values the settings screen changes. Secrets never go
// here: the master key lives in the OS keychain.
type Settings struct {
	ClaudeBin       string `json:"claudeBin"`
	DefaultModel    string `json:"defaultModel"`  // "", opus, sonnet, haiku
	ProjectBudget   int64  `json:"projectBudget"` // budget tokens per project (domain.BudgetTokens)
	DailyLimit      int64  `json:"dailyLimit"`    // budget tokens per day; over it, new projects do not start
	BudgetAction    string `json:"budgetAction"`  // over a project budget: "stop" or "warn"
	GateWaitMinutes int    `json:"gateWaitMinutes"`
	MaxProjects     int    `json:"maxProjects"` // concurrent runs
	MaxAgents       int    `json:"maxAgents"`   // agents across running runs
	NotifyGate      bool   `json:"notifyGate"`
	NotifyAsk       bool   `json:"notifyAsk"`
	// fewer approvals: where a role asks, these pass without asking
	AutoWrite bool   `json:"autoWrite"` // file writes inside the work folder
	SafeShell bool   `json:"safeShell"` // shell commands that only read (ls, cat, grep, git status …)
	Animation string `json:"animation"` // rich, normal, minimal
	Neon      string `json:"neon"`      // strong, normal, off
}

const settingsKey = "app"

func (c *Controller) defaultSettings() Settings {
	return Settings{
		ClaudeBin:       c.cfg.ClaudeBin,
		DefaultModel:    "sonnet",
		ProjectBudget:   c.cfg.ProjectTokenBudget,
		DailyLimit:      c.cfg.DailyTokenLimit,
		BudgetAction:    "stop",
		GateWaitMinutes: c.cfg.GateReminderMinutes,
		MaxProjects:     c.cfg.MaxProjects,
		MaxAgents:       c.cfg.MaxAgents,
		NotifyGate:      true,
		NotifyAsk:       true,
		Animation:       "rich",
		Neon:            "strong",
	}
}

// Validate reports the first problem in words for the form.
func (s Settings) Validate() error {
	switch {
	case strings.TrimSpace(s.ClaudeBin) == "":
		return errors.New("Claude Code 경로를 적어 주세요")
	case s.DefaultModel != "" && s.DefaultModel != "opus" && s.DefaultModel != "sonnet" && s.DefaultModel != "haiku":
		return errors.New("기본 모델은 opus, sonnet, haiku 중 하나입니다")
	case s.ProjectBudget < 10_000 || s.ProjectBudget > 50_000_000:
		return errors.New("프로젝트 예산은 1만~5천만 토큰 사이로 정해 주세요")
	case s.DailyLimit < s.ProjectBudget:
		return errors.New("하루 한도는 프로젝트 예산보다 커야 합니다")
	case s.BudgetAction != "stop" && s.BudgetAction != "warn":
		return errors.New("예산 초과 시 동작은 멈춤 또는 알림만 중 하나입니다")
	case s.GateWaitMinutes < 1 || s.GateWaitMinutes > 120:
		return errors.New("승인 대기 시간은 1~120분입니다")
	case s.MaxProjects < 1 || s.MaxProjects > 8:
		return errors.New("동시 진행 프로젝트는 1~8개입니다")
	case s.MaxAgents < 2 || s.MaxAgents > 32:
		return errors.New("동시 에이전트는 2~32명입니다")
	case s.Animation != "rich" && s.Animation != "normal" && s.Animation != "minimal":
		return errors.New("애니메이션 값이 올바르지 않습니다")
	case s.Neon != "strong" && s.Neon != "normal" && s.Neon != "off":
		return errors.New("네온 값이 올바르지 않습니다")
	}
	return nil
}

func (c *Controller) loadSettings(ctx context.Context) error {
	s := c.defaultSettings()
	raw, ok, err := c.store.GetSetting(ctx, settingsKey)
	if err != nil {
		return err
	}
	if ok {
		// Unknown or missing fields keep their defaults.
		_ = json.Unmarshal([]byte(raw), &s)
		// Settings saved before a field existed keep its default.
		d := c.defaultSettings()
		if s.MaxProjects == 0 {
			s.MaxProjects = d.MaxProjects
		}
		if s.MaxAgents == 0 {
			s.MaxAgents = d.MaxAgents
		}
		if s.BudgetAction == "" {
			s.BudgetAction = d.BudgetAction
		}
		if s.Validate() != nil {
			s = c.defaultSettings()
		}
	}
	c.applySettings(s)
	return nil
}

func (c *Controller) applySettings(s Settings) {
	c.mu.Lock()
	c.settings = s
	c.mu.Unlock()
	c.broker.SetTimeout(time.Duration(s.GateWaitMinutes) * time.Minute)
}

// Settings returns the current settings.
func (c *Controller) Settings() Settings {
	c.mu.Lock()
	defer c.mu.Unlock()
	return c.settings
}

// SaveSettings validates, stores and applies settings. Running agents keep
// what they started with; new runs and new approvals use the new values.
func (c *Controller) SaveSettings(ctx context.Context, s Settings) (Settings, error) {
	s.ClaudeBin = strings.TrimSpace(s.ClaudeBin)
	if err := s.Validate(); err != nil {
		return Settings{}, err
	}
	b, err := json.Marshal(s)
	if err != nil {
		return Settings{}, err
	}
	if err := c.store.PutSetting(ctx, settingsKey, string(b)); err != nil {
		return Settings{}, err
	}
	c.applySettings(s)
	// Higher limits may let waiting projects start.
	c.mu.Lock()
	c.drainLocked()
	c.mu.Unlock()
	return s, nil
}

// ResetSettings goes back to the defaults.
func (c *Controller) ResetSettings(ctx context.Context) (Settings, error) {
	return c.SaveSettings(ctx, c.defaultSettings())
}

// StorageInfo is the "기록 저장소" section.
type StorageInfo struct {
	sqlite.Stats
	DataDir    string    `json:"dataDir"`
	KeySource  KeySource `json:"keySource"`
	Keychain   string    `json:"keychain"` // keychain item name
	BackupDir  string    `json:"backupDir"`
	LastBackup string    `json:"lastBackup,omitempty"`
}

// Storage reports the database and key status.
func (c *Controller) Storage(ctx context.Context) (StorageInfo, error) {
	st, err := c.store.Stats(ctx)
	if err != nil {
		return StorageInfo{}, err
	}
	c.mu.Lock()
	last := c.lastBackup
	c.mu.Unlock()
	return StorageInfo{
		Stats: st, DataDir: c.cfg.DataDir, KeySource: c.KeySource, Keychain: KeychainService,
		BackupDir: c.backupDir(), LastBackup: last,
	}, nil
}

func (c *Controller) backupDir() string { return filepath.Join(c.cfg.DataDir, "backups") }

// Backup writes a snapshot to DataDir/backups and returns its path.
func (c *Controller) Backup(ctx context.Context) (string, error) {
	dest := filepath.Join(c.backupDir(), "argus-"+time.Now().Format("20060102-150405")+".db")
	if err := c.store.Backup(ctx, dest); err != nil {
		return "", err
	}
	c.mu.Lock()
	c.lastBackup = dest
	c.mu.Unlock()
	return dest, nil
}

// ClaudeVersion runs `<claude> --version` with the given path ("" = the
// saved one), so the user can test a path before saving it.
func (c *Controller) ClaudeVersion(ctx context.Context, bin string) (string, error) {
	if strings.TrimSpace(bin) == "" {
		bin = c.Settings().ClaudeBin
	}
	ctx, cancel := context.WithTimeout(ctx, 15*time.Second)
	defer cancel()
	cmd := exec.CommandContext(ctx, sysproc.FindClaude(bin), "--version")
	cmd.Env = sysproc.Env()
	sysproc.Hide(cmd)
	out, err := cmd.Output()
	if err != nil {
		return "", fmt.Errorf("%s를 실행하지 못했습니다: %v", bin, err)
	}
	return strings.TrimSpace(string(out)), nil
}

// FolderUse is one folder runs have used.
type FolderUse struct {
	Path    string    `json:"path"`
	Runs    int       `json:"runs"`
	LastRun time.Time `json:"lastRun"`
}

// Folders lists the work folders past runs used, most recent first.
func (c *Controller) Folders(ctx context.Context) ([]FolderUse, error) {
	evs, err := c.store.Events(ctx, "", 0, 0)
	if err != nil {
		return nil, err
	}
	by := map[string]*FolderUse{}
	for _, e := range evs {
		if e.Type != domain.EventRunStarted {
			continue
		}
		dir, _ := e.Meta["dir"].(string)
		if dir == "" {
			continue
		}
		f := by[dir]
		if f == nil {
			f = &FolderUse{Path: dir}
			by[dir] = f
		}
		f.Runs++
		if e.At.After(f.LastRun) {
			f.LastRun = e.At
		}
	}
	out := make([]FolderUse, 0, len(by))
	for _, f := range by {
		out = append(out, *f)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].LastRun.After(out[j].LastRun) })
	return out, nil
}
