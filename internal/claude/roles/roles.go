// Package roles defines team templates: which roles a project gets, what
// each role is for, which model it runs and which tools it may use. Role
// Studio edits templates; starting a project turns one into team.Members.
package roles

import (
	"errors"
	"fmt"
	"regexp"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
)

// Mode is a role's permission for one tool group.
type Mode string

const (
	ModeAllow Mode = "allow" // runs without asking (after the folder check)
	ModeGate  Mode = "gate"  // asks a person (Phase 0: AutoHuman)
	ModeDeny  Mode = "deny"  // not available to the role
)

// ToolGroup is one row of the Role Studio permission table. A group maps
// to one or more Claude Code tools.
type ToolGroup struct {
	Key     string   `json:"key"`
	Label   string   `json:"label"`
	Note    string   `json:"note"`
	Tools   []string `json:"tools"`
	NoAllow bool     `json:"noAllow"` // high risk: "allow" is not offered
}

// ToolGroups are the groups Role Studio shows, in order.
var ToolGroups = []ToolGroup{
	{Key: "read", Label: "파일 읽기", Note: "Read · Glob · Grep", Tools: []string{"Read", "Glob", "Grep"}},
	{Key: "write", Label: "파일 쓰기", Note: "Write · Edit · 작업 폴더 안에서만", Tools: []string{"Write", "Edit", "MultiEdit", "NotebookEdit"}},
	{Key: "shell", Label: "셸 명령", Note: "Bash · 위험", Tools: []string{"Bash"}, NoAllow: true},
	{Key: "websearch", Label: "웹 검색", Note: "WebSearch", Tools: []string{"WebSearch"}},
	{Key: "webfetch", Label: "웹 페이지 읽기", Note: "WebFetch", Tools: []string{"WebFetch"}},
	{Key: "subagent", Label: "하위 에이전트", Note: "Task · 비용 증가", Tools: []string{"Task"}},
}

// Role is one member slot of a template.
type Role struct {
	ID      string          `json:"id"`            // ASCII; teammates address it with send_message
	Name    string          `json:"name"`          // display name, e.g. 조사관
	Abbr    string          `json:"abbr"`          // graph label, up to 4 characters
	Color   string          `json:"color"`         // #rrggbb
	Mission string          `json:"mission"`       // what the role is responsible for
	Model   string          `json:"model"`         // "" = the model chosen when starting
	Tools   map[string]Mode `json:"tools"`         // ToolGroup.Key -> mode; missing = deny
	MCP     map[string]Mode `json:"mcp,omitempty"` // MCP server ID -> allow | gate; missing or deny = not connected
	// OnlySkills gives the role just Skills (folder names in the seed
	// cabinet) instead of every personal skill on this computer.
	OnlySkills bool     `json:"onlySkills,omitempty"`
	Skills     []string `json:"skills,omitempty"`
}

// Template is a team setup for one kind of project.
type Template struct {
	ID          string    `json:"id"`
	Name        string    `json:"name"`
	Description string    `json:"description"`
	Lead        string    `json:"lead"` // role ID that receives the goal and coordinates
	Roles       []Role    `json:"roles"`
	Builtin     bool      `json:"builtin"`  // shipped with the app (set by Library)
	Modified    bool      `json:"modified"` // a builtin the user changed
	Version     int       `json:"version"`
	UpdatedAt   time.Time `json:"updatedAt"`
}

// Limits.
const (
	MaxRoles      = 6
	MaxMission    = 1000
	MaxNameRunes  = 20
	MaxAbbrRunes  = 4
	MaxTitleRunes = 40
)

var (
	idRe    = regexp.MustCompile(`^[a-z][a-z0-9_-]{1,23}$`)
	colorRe = regexp.MustCompile(`^#[0-9a-fA-F]{6}$`)
	models  = map[string]bool{"": true, "opus": true, "sonnet": true, "haiku": true}
	mcpIDRe = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)
)

// Validate reports the first problem, in words for the Role Studio form.
func (t Template) Validate() error {
	if !idRe.MatchString(t.ID) {
		return fmt.Errorf("템플릿 ID %q는 영문 소문자로 시작하는 2~24자(영문·숫자·-·_)여야 합니다", t.ID)
	}
	if n := utf8.RuneCountInString(strings.TrimSpace(t.Name)); n == 0 || n > MaxTitleRunes {
		return fmt.Errorf("템플릿 이름은 1~%d자여야 합니다", MaxTitleRunes)
	}
	if len(t.Roles) == 0 || len(t.Roles) > MaxRoles {
		return fmt.Errorf("역할은 1~%d개여야 합니다", MaxRoles)
	}
	seen := map[string]bool{}
	for _, r := range t.Roles {
		if !idRe.MatchString(r.ID) {
			return fmt.Errorf("역할 ID %q는 영문 소문자로 시작하는 2~24자(영문·숫자·-·_)여야 합니다", r.ID)
		}
		if r.ID == commmcp.ToAll || r.ID == commmcp.ToBoard {
			return fmt.Errorf("역할 ID %q는 예약어입니다", r.ID)
		}
		if seen[r.ID] {
			return fmt.Errorf("역할 ID %q가 두 번 있습니다", r.ID)
		}
		seen[r.ID] = true
		if n := utf8.RuneCountInString(strings.TrimSpace(r.Name)); n == 0 || n > MaxNameRunes {
			return fmt.Errorf("%s: 이름은 1~%d자여야 합니다", r.ID, MaxNameRunes)
		}
		if n := utf8.RuneCountInString(r.Abbr); n == 0 || n > MaxAbbrRunes {
			return fmt.Errorf("%s: 약칭은 1~%d자여야 합니다", r.ID, MaxAbbrRunes)
		}
		if !colorRe.MatchString(r.Color) {
			return fmt.Errorf("%s: 색은 #rrggbb 형식이어야 합니다", r.ID)
		}
		if n := utf8.RuneCountInString(strings.TrimSpace(r.Mission)); n == 0 || n > MaxMission {
			return fmt.Errorf("%s: 미션은 1~%d자여야 합니다", r.ID, MaxMission)
		}
		if !models[r.Model] {
			return fmt.Errorf("%s: 모델은 opus, sonnet, haiku 중 하나이거나 비워 두세요", r.ID)
		}
		for key, mode := range r.Tools {
			g, ok := group(key)
			if !ok {
				return fmt.Errorf("%s: 알 수 없는 도구 묶음 %q", r.ID, key)
			}
			switch mode {
			case ModeAllow:
				if g.NoAllow {
					return fmt.Errorf("%s: %s은(는) 위험해서 '허용'으로 둘 수 없습니다. '승인 필요'나 '금지'를 고르세요", r.ID, g.Label)
				}
			case ModeGate, ModeDeny:
			default:
				return fmt.Errorf("%s: %s 권한 %q는 allow, gate, deny 중 하나여야 합니다", r.ID, g.Label, mode)
			}
		}
	}
	for _, r := range t.Roles {
		for id, mode := range r.MCP {
			if !mcpIDRe.MatchString(id) {
				return fmt.Errorf("%s: MCP 서버 ID %q가 올바르지 않습니다", r.ID, id)
			}
			if mode != ModeAllow && mode != ModeGate && mode != ModeDeny {
				return fmt.Errorf("%s: MCP 서버 %s 권한 %q는 allow, gate, deny 중 하나여야 합니다", r.ID, id, mode)
			}
		}
	}
	for _, r := range t.Roles {
		if len(r.Skills) > MaxSkills {
			return fmt.Errorf("%s: 스킬은 %d개까지 고를 수 있습니다", r.ID, MaxSkills)
		}
		for _, n := range r.Skills {
			if !skillRe.MatchString(n) {
				return fmt.Errorf("%s: 스킬 이름 %q가 올바르지 않습니다", r.ID, n)
			}
		}
	}
	if !seen[t.Lead] {
		return errors.New("리드 역할을 팀 안에서 골라 주세요")
	}
	return nil
}

// MaxSkills is how many skills one role may be given.
const MaxSkills = 20

var skillRe = regexp.MustCompile(`^[a-z0-9][a-z0-9-]{0,63}$`)

func group(key string) (ToolGroup, bool) {
	for _, g := range ToolGroups {
		if g.Key == key {
			return g, true
		}
	}
	return ToolGroup{}, false
}

// AlwaysDisallowed are Claude Code tools no role gets: they expect a person
// at a terminal. Questions go through ask_user instead.
var AlwaysDisallowed = []string{"AskUserQuestion", "ExitPlanMode", "EnterPlanMode"}

// Permissions turns a role's tool modes into Claude Code flags and the
// approval policy. Nothing is pre-allowed on the command line: file tools
// must always pass approval_prompt so the folder rule applies. "allow"
// becomes an automatic approval there instead.
func (r Role) Permissions() (disallowed []string, policy gate.Policy) {
	policy = gate.DefaultPolicy()
	policy.Disallowed = map[string]bool{}
	policy.Allow = map[string]bool{}
	policy.Overrides = map[string]gate.Risk{}
	for _, tool := range AlwaysDisallowed {
		disallowed = append(disallowed, tool)
		policy.Disallowed[tool] = true
	}
	for _, g := range ToolGroups {
		mode := r.Tools[g.Key]
		if mode == "" {
			mode = ModeDeny
		}
		for _, tool := range g.Tools {
			switch mode {
			case ModeDeny:
				disallowed = append(disallowed, tool)
				policy.Disallowed[tool] = true
			case ModeAllow:
				policy.Allow[tool] = true
			case ModeGate:
				if gate.Classify(gate.Tool{Name: tool}) == gate.RiskRead {
					policy.Overrides[tool] = gate.RiskLow // reads ask too
				}
			}
		}
	}
	return disallowed, policy
}
