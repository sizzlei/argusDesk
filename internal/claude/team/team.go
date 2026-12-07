// Package team runs a group of Claude Code agents that talk through the
// Comm MCP. It is the Phase 0 orchestrator: one Run, one assigned folder,
// a fixed list of members started together. Planning, task leases and the
// Lead come in Phase 1.
package team

import (
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/runtime/claudecode"
	"github.com/sizzlei/argusDesk/internal/claude/workspace"
)

// CommTools are pre-approved for every member: talking to teammates never
// needs a person.
var CommTools = []string{
	"mcp__" + claudecode.CommServerName + "__send_message",
	"mcp__" + claudecode.CommServerName + "__read_inbox",
	"mcp__" + claudecode.CommServerName + "__report_status",
	"mcp__" + claudecode.CommServerName + "__plan_tasks",
	"mcp__" + claudecode.CommServerName + "__list_tasks",
	"mcp__" + claudecode.CommServerName + "__claim_task",
	"mcp__" + claudecode.CommServerName + "__complete_task",
	"mcp__" + claudecode.CommServerName + "__ask_user",
}

// Member is one agent in the team.
type Member struct {
	Role            string // ID used in send_message (ASCII)
	Name            string // display name, e.g. 조사관
	Abbr            string // graph label, up to 4 characters
	Color           string // #rrggbb
	Model           string // "" = Team.Model
	Prompt          string // first user message
	RolePrompt      string // appended system prompt
	AllowedTools    []string
	DisallowedTools []string
	Policy          *gate.Policy                    // nil = Team.Policy
	MCPServers      map[string]claudecode.MCPServer // besides argus-comm; secrets as ${VAR}
	Env             []string                        // KEY=VALUE for those ${VAR}s
	Resume          string                          // Claude Code session to continue
	OnlySkills      bool                            // no personal skills: only PluginDir's
	PluginDir       string                          // a plugin folder with the member's skills
	LooseMCP        bool                            // uses a claude.ai connector: no --strict-mcp-config
}

// Team is one Run.
type Team struct {
	RunID     string
	Title     string         // the goal in the user's words; stored encrypted in run.started
	Template  string         // template name, for display
	Extra     map[string]any // more metadata for run.started / chat.turn start (the ticket it came from, a routine's day)
	Lead      string         // role that coordinates and may broadcast; "" = commmcp.DefaultLead
	Dir       string         // the assigned folder (read-write, output)
	ClaudeBin string         // "" = "claude" on PATH
	Model     string
	Members   []Member

	Pub    commmcp.Publisher
	Events commmcp.EventReader

	Policy    *gate.Policy      // nil = gate.DefaultPolicy()
	Human     commmcp.HumanFunc // nil = calls that need a person are denied
	Asker     commmcp.Asker     // nil = ask_user tells the agent to assume
	Standing  *commmcp.Standing // approvals given for the rest of the run
	AutoWrite bool              // writes inside the folder pass without asking
	SafeShell bool              // read-only shell commands pass without asking
	// Auto runs members under Claude Code's auto mode (claudecode.Spec.Auto):
	// what its classifier approves runs without the gate. Not for a member
	// that only reads (its gate refuses quietly already) or that loads the
	// claude.ai connectors (LooseMCP): their tools cannot all be named, so
	// they would escape the gate.
	Auto              bool
	LeadOnlyBroadcast bool
	BaseEnv           []string                    // nil = os.Environ()
	Tee               func(role string) io.Writer // raw stream per member (debug)
	PollInterval      time.Duration               // read_inbox wait polling

	// Chat marks one turn of a 1:1 chat: the turn is recorded as
	// chat.turn start/end instead of run.started/run.ended, so the chat is
	// never shown as a project, and the end carries the session id.
	Chat bool
}

// Result of a Run.
type Result struct {
	Agents  map[string]claudecode.Result // by role
	Errors  map[string]error             // by role, only failures to run
	CommURL string
	Started time.Time
	Ended   time.Time
}

// Run starts the Comm MCP, launches every member at once and waits for all
// of them. Cancelling ctx stops every agent.
func (t *Team) Run(ctx context.Context) (Result, error) {
	res := Result{Agents: map[string]claudecode.Result{}, Errors: map[string]error{}}
	if t.RunID == "" || t.Pub == nil || t.Events == nil {
		return res, errors.New("team: RunID, Pub and Events are required")
	}
	roles := make([]string, 0, len(t.Members))
	seen := map[string]bool{}
	for _, m := range t.Members {
		r := strings.TrimSpace(m.Role)
		if r == "" || seen[r] || r == commmcp.ToAll || r == commmcp.ToBoard {
			return res, fmt.Errorf("team: role %q is empty, repeated or reserved", m.Role)
		}
		seen[r] = true
		roles = append(roles, r)
	}
	if len(roles) == 0 {
		return res, errors.New("team: no members")
	}

	dir, err := filepath.Abs(t.Dir)
	if err == nil {
		dir, err = filepath.EvalSymlinks(dir)
	}
	if err != nil {
		return res, fmt.Errorf("team: folder %q: %w", t.Dir, err)
	}
	guard, err := workspace.NewGuard([]domain.Folder{{Path: dir, Access: domain.AccessReadWrite, IsOutput: true}})
	if err != nil {
		return res, err
	}

	policy := gate.DefaultPolicy()
	if t.Policy != nil {
		policy = *t.Policy
	}
	perRole := map[string]gate.Policy{}
	for _, m := range t.Members {
		if m.Policy != nil {
			perRole[m.Role] = *m.Policy
		}
	}
	svc := &commmcp.Service{
		Pub: t.Pub, Events: t.Events, LeadOnlyBroadcast: t.LeadOnlyBroadcast, PollInterval: t.PollInterval,
		LeadRole: t.Lead,
		Asker:    t.Asker,
		Roles:    func(string) []string { return roles },
		Approver: &commmcp.PolicyApprover{
			Policy: policy, Policies: perRole, Pub: t.Pub, Human: t.Human, Standing: t.Standing, AutoWrite: t.AutoWrite, SafeShell: t.SafeShell,
			Guard: func(string) *workspace.Guard { return guard },
		},
	}
	reg := commmcp.NewRegistry()

	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return res, fmt.Errorf("team: Comm MCP listener: %w", err)
	}
	mux := http.NewServeMux()
	mux.Handle("/mcp", commmcp.Handler(svc, reg))
	srv := &http.Server{Handler: mux, ReadHeaderTimeout: 10 * time.Second}
	go srv.Serve(ln)
	defer srv.Close()
	res.CommURL = "http://" + ln.Addr().String() + "/mcp"

	pubCtx := context.WithoutCancel(ctx)
	res.Started = time.Now()
	members := make([]any, len(t.Members))
	for i, m := range t.Members {
		members[i] = map[string]any{"id": m.Role, "name": m.Name, "abbr": m.Abbr, "color": m.Color}
	}
	lead := t.Lead
	if lead == "" {
		lead = commmcp.DefaultLead
	}
	started := domain.NewEvent(domain.EventRunStarted, t.RunID, "system", "", map[string]any{
		"roles": strings.Join(roles, ","), "dir": dir, "model": t.Model,
		"lead": lead, "template": t.Template, "members": members,
	})
	if t.Chat {
		started = domain.NewEvent(domain.EventChatTurn, t.RunID, "user", "", map[string]any{"state": "start", "model": t.Model})
	}
	for k, v := range t.Extra {
		if _, taken := started.Meta[k]; !taken {
			started.Meta[k] = v
		}
	}
	if t.Title != "" {
		started.Payload = []byte(t.Title)
	}
	if _, err := t.Pub.Publish(pubCtx, started); err != nil {
		return res, err
	}

	workers := make([]*claudecode.Worker, len(t.Members))
	for i, m := range t.Members {
		id := commmcp.Identity{AgentID: "ag_" + m.Role + "_" + strings.ToLower(domain.NewID()[20:]), Role: m.Role, RunID: t.RunID}
		token, err := reg.Issue(id)
		if err != nil {
			return res, err
		}
		cfgDir := filepath.Join(dir, ".argusdesk", t.RunID, m.Role)
		if err := os.MkdirAll(cfgDir, 0o700); err != nil {
			return res, err
		}
		mcpJSON, err := claudecode.MCPConfig(res.CommURL, m.MCPServers)
		if err != nil {
			return res, err
		}
		cfgPath := filepath.Join(cfgDir, "mcp.json")
		if err := os.WriteFile(cfgPath, mcpJSON, 0o600); err != nil {
			return res, err
		}
		w := &claudecode.Worker{
			RunID: t.RunID, AgentID: id.AgentID, Role: m.Role, Pub: t.Pub, BaseEnv: t.BaseEnv,
			Spec: claudecode.Spec{
				Bin: t.ClaudeBin, Prompt: m.Prompt, RolePrompt: m.RolePrompt, Model: firstNonEmpty(m.Model, t.Model),
				MCPConfigPath:   cfgPath,
				AllowedTools:    allowed(t.Chat, m.AllowedTools),
				DisallowedTools: disallowed(t.Chat, m.DisallowedTools),
				WorkDir:         dir,
				Env:             append([]string{"ARGUS_COMM_TOKEN=" + token}, m.Env...),
				Resume:          m.Resume,
				OnlySkills:      m.OnlySkills,
				PluginDir:       m.PluginDir,
				LooseMCP:        m.LooseMCP,
				Auto:            t.autoFor(m),
				AskTools:        askTools(m),
			},
		}
		if t.Tee != nil {
			w.Tee = t.Tee(m.Role)
		}
		workers[i] = w
	}

	var wg sync.WaitGroup
	var mu sync.Mutex
	for _, w := range workers {
		wg.Add(1)
		go func(w *claudecode.Worker) {
			defer wg.Done()
			r, err := w.Run(ctx)
			reg.RevokeAgent(w.AgentID)
			mu.Lock()
			res.Agents[w.Role] = r
			if err != nil {
				res.Errors[w.Role] = err
			}
			mu.Unlock()
		}(w)
	}
	wg.Wait()
	res.Ended = time.Now()

	reason := "done"
	switch {
	case ctx.Err() != nil:
		reason = "canceled"
	case len(res.Errors) > 0:
		reason = "error"
	default:
		for _, r := range res.Agents {
			if !r.Success {
				reason = "error"
			}
		}
	}
	meta := map[string]any{"reason": reason, "ms": res.Ended.Sub(res.Started).Milliseconds()}
	if t.Chat {
		meta["state"] = "end"
		for _, r := range res.Agents {
			if r.SessionID != "" {
				meta["session"] = r.SessionID
			}
		}
		_ = t.publish(pubCtx, domain.EventChatTurn, meta)
		return res, nil
	}
	_ = t.publish(pubCtx, domain.EventRunEnded, meta)
	return res, nil
}

// allowed pre-approves the Comm tools for team members. A chat has no
// teammates, so it gets none of them (they are refused instead).
func allowed(chat bool, own []string) []string {
	if chat {
		return append([]string(nil), own...)
	}
	return append(append([]string(nil), CommTools...), own...)
}

func disallowed(chat bool, own []string) []string {
	if chat {
		return append(append([]string(nil), CommTools...), own...)
	}
	return own
}

// autoFor tells whether m runs under auto mode.
func (t *Team) autoFor(m Member) bool {
	if !t.Auto || m.LooseMCP {
		return false
	}
	if m.Policy != nil && m.Policy.ReadOnly {
		return false
	}
	return t.Policy == nil || !t.Policy.ReadOnly
}

// askTools are the member's own MCP servers: under auto mode an ask rule
// sends their tools to the gate as before (reads pass, writes are asked).
func askTools(m Member) []string {
	var out []string
	for name := range m.MCPServers {
		out = append(out, "mcp__"+name)
	}
	sort.Strings(out)
	return out
}

func (t *Team) publish(ctx context.Context, typ domain.EventType, meta map[string]any) error {
	_, err := t.Pub.Publish(ctx, domain.NewEvent(typ, t.RunID, "system", "", meta))
	return err
}

func firstNonEmpty(a, b string) string {
	if a != "" {
		return a
	}
	return b
}
