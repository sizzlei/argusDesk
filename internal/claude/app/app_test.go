package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/feed"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/human"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
	"github.com/sizzlei/argusDesk/internal/claude/mcpreg"
	"github.com/sizzlei/argusDesk/internal/claude/notify"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
)

type sink struct {
	mu    sync.Mutex
	items []feed.Item
}

func (s *sink) add(it feed.Item) {
	s.mu.Lock()
	s.items = append(s.items, it)
	s.mu.Unlock()
}

func (s *sink) types() []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, it := range s.items {
		out = append(out, it.Type)
	}
	return out
}

func (s *sink) has(typ, runID string) bool {
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, it := range s.items {
		if it.Type == typ && it.RunID == runID {
			return true
		}
	}
	return false
}

func newController(t *testing.T, claudeBin string) (*Controller, *sink, config.Config, crypto.Key) {
	t.Helper()
	cfg := config.Default(t.TempDir())
	cfg.ClaudeBin = claudeBin
	key, err := crypto.NewKey()
	if err != nil {
		t.Fatal(err)
	}
	s := &sink{}
	c, err := Open(cfg, key, s.add)
	if err != nil {
		t.Fatal(err)
	}
	c.Notifier = notify.Nop
	return c, s, cfg, key
}

// fakeClaude is a shell script that prints a minimal stream and exits, so
// a run starts, both agents exit and the run ends.
func fakeClaude(t *testing.T, sleep string) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script")
	}
	p := filepath.Join(t.TempDir(), "claude")
	script := "#!/bin/sh\nsleep " + sleep + "\n" +
		`echo '{"type":"system","subtype":"init","session_id":"s","mcp_servers":[{"name":"argus-comm","status":"pending"}]}'` + "\n" +
		`echo '{"type":"result","subtype":"success","result":"끝","num_turns":1}'` + "\n"
	if err := os.WriteFile(p, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return p
}

func waitFor(t *testing.T, cond func() bool) {
	t.Helper()
	deadline := time.Now().Add(10 * time.Second)
	for !cond() {
		if time.Now().After(deadline) {
			t.Fatal("timed out")
		}
		time.Sleep(20 * time.Millisecond)
	}
}

func TestStartDuoRunsAndEmits(t *testing.T) {
	c, s, cfg, key := newController(t, fakeClaude(t, "0"))
	ctx := context.Background()
	if _, err := c.StartTeam(ctx, "research-brief", "주제", "", ""); err == nil {
		t.Fatal("a folder is required")
	}
	if _, err := c.StartTeam(ctx, "research-brief", "주제", "", filepath.Join(t.TempDir(), "missing")); err == nil {
		t.Fatal("a missing folder must be rejected")
	}
	if _, err := c.StartTeam(ctx, "research-brief", "  ", "", t.TempDir()); err == nil {
		t.Fatal("an empty goal must be rejected")
	}
	if _, err := c.StartTeam(ctx, "nope", "주제", "", t.TempDir()); err == nil {
		t.Fatal("an unknown template must be rejected")
	}

	runID, err := c.StartTeam(ctx, "perf-tuning", "결제 API 슬로우쿼리 원인 분석", "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return !c.Status().Running })

	ts := s.types()
	if len(ts) == 0 || ts[0] != "run.started" || ts[len(ts)-1] != "run.ended" {
		t.Fatalf("emitted %v", ts)
	}
	first := s.items[0]
	if first.Text != "결제 API 슬로우쿼리 원인 분석" || first.Meta["lead"] != "investigator" || first.Meta["template"] != "성능 튜닝" {
		t.Fatalf("run.started = %+v", first)
	}
	if ms, _ := first.Meta["members"].([]any); len(ms) != 3 {
		t.Fatalf("members = %v", first.Meta["members"])
	}
	for _, it := range s.items {
		if it.RunID != runID {
			t.Fatalf("item from another run: %+v", it)
		}
	}

	// History survives a restart.
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	hist, err := c2.History(context.Background(), 3)
	if err != nil || len(hist) != 3 || hist[2].Type != "run.ended" {
		t.Fatalf("history %v %v", hist, err)
	}
}

func TestConcurrentRunsLimitsAndStop(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "30"))
	defer c.Close()
	ctx := context.Background()
	set := c.Settings()
	set.MaxProjects, set.MaxAgents = 2, 5
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	a, err := c.StartTeam(ctx, "research-brief", "주제 A", "", t.TempDir()) // 2 agents
	if err != nil {
		t.Fatal(err)
	}
	b, err := c.StartTeam(ctx, "research-brief", "주제 B", "", t.TempDir()) // 2+2 <= 5
	if err != nil {
		t.Fatal(err)
	}
	st := c.Status()
	if len(st.RunIDs) != 2 || st.RunIDs[0] != a || st.Agents != 4 || st.CanStart || len(st.Queued) != 0 {
		t.Fatalf("status = %+v", st)
	}

	start := time.Now()
	if err := c.Stop(a); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 15*time.Second {
		t.Fatalf("stop took %v", time.Since(start))
	}
	st = c.Status()
	if len(st.RunIDs) != 1 || st.RunIDs[0] != b || !st.CanStart {
		t.Fatalf("after stopping a: %+v", st)
	}
	if err := c.Stop(a); err == nil {
		t.Fatal("stopping a finished run must fail")
	}
	waitFor(t, func() bool { return s.has("run.ended", a) })
	c.StopAll()
	if c.Status().Running {
		t.Fatal("StopAll must stop everything")
	}
}

func TestQueue(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "30"))
	defer c.Close()
	ctx := context.Background()
	set := c.Settings()
	set.MaxProjects, set.MaxAgents = 2, 5
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	a, _ := c.StartTeam(ctx, "research-brief", "A", "", t.TempDir()) // 2, runs
	b, err := c.StartTeam(ctx, "service-dev", "B", "", t.TempDir())  // 4: 2+4 > 5, waits
	if err != nil {
		t.Fatal(err)
	}
	// C would fit (2+2) but must not jump the queue.
	cc, _ := c.StartTeam(ctx, "research-brief", "C", "", t.TempDir())
	st := c.Status()
	if !slices.Equal(st.RunIDs, []string{a}) || !slices.Equal(st.Queued, []string{b, cc}) || st.CanStart || st.Limit == "" {
		t.Fatalf("status = %+v", st)
	}
	waitFor(t, func() bool { return s.has("run.queued", b) && s.has("run.queued", cc) })
	if _, err := c.SendToAgent(ctx, b, "all", "hi"); err == nil {
		t.Fatal("a waiting run must not take messages")
	}

	if err := c.Stop(cc); err != nil { // cancel while waiting
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.ended", cc) })

	if err := c.Stop(a); err != nil { // frees the slot: B starts
		t.Fatal(err)
	}
	waitFor(t, func() bool { return slices.Equal(c.Status().RunIDs, []string{b}) && s.has("run.started", b) })
	if len(c.Status().Queued) != 0 || s.has("run.started", cc) {
		t.Fatalf("queue = %+v", c.Status())
	}

	// A team bigger than the agent limit can never start.
	set.MaxAgents = 3
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	if _, err := c.StartTeam(ctx, "service-dev", "D", "", t.TempDir()); !errors.Is(err, ErrLimit) {
		t.Fatalf("too big: %v", err)
	}

	// Raising a limit starts waiting runs.
	e, _ := c.StartTeam(ctx, "research-brief", "E", "", t.TempDir()) // 4+2 > 3, waits
	if !slices.Equal(c.Status().Queued, []string{e}) {
		t.Fatalf("E should wait: %+v", c.Status())
	}
	set.MaxAgents = 8
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	if !slices.Contains(c.Status().RunIDs, e) {
		t.Fatalf("E should start after raising the limit: %+v", c.Status())
	}
	f, _ := c.StartTeam(ctx, "research-brief", "F", "", t.TempDir()) // 2 projects running: waits
	c.StopAll()
	waitFor(t, func() bool { return s.has("run.ended", f) && s.has("run.ended", e) })
	if s.has("run.started", f) {
		t.Fatal("StopAll must drop the queue, not start it")
	}
}

func TestOrphansClosedOnOpen(t *testing.T) {
	c, _, cfg, key := newController(t, "claude")
	ctx := context.Background()
	for _, typ := range []domain.EventType{domain.EventRunStarted, domain.EventRunQueued} {
		if _, err := c.bus.Publish(ctx, domain.NewEvent(typ, "run_"+string(typ), "system", "", nil)); err != nil {
			t.Fatal(err)
		}
	}
	done := domain.NewEvent(domain.EventRunStarted, "run_done", "system", "", nil)
	_, _ = c.bus.Publish(ctx, done)
	_, _ = c.bus.Publish(ctx, domain.NewEvent(domain.EventRunEnded, "run_done", "system", "", map[string]any{"reason": "done"}))
	c.Close()

	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	items, _ := c2.History(ctx, 0)
	ended := map[string]int{}
	for _, it := range items {
		if it.Type == "run.ended" {
			ended[it.RunID]++
		}
	}
	if ended["run_run.started"] != 1 || ended["run_run.queued"] != 1 || ended["run_done"] != 1 {
		t.Fatalf("ended = %v", ended)
	}
}

func TestTemplatesPersist(t *testing.T) {
	c, _, cfg, key := newController(t, "claude")
	ctx := context.Background()
	all, err := c.Templates(ctx)
	if err != nil || len(all) != 3 {
		t.Fatalf("templates %v %v", all, err)
	}
	mine := all[1]
	mine.ID, mine.Name = "coupon-team", "쿠폰 팀"
	mine.Roles = mine.Roles[:2]
	if _, err := c.SaveTemplate(ctx, mine); err != nil {
		t.Fatal(err)
	}
	bad := mine
	bad.Roles = []roles.Role{}
	if _, err := c.SaveTemplate(ctx, bad); err == nil {
		t.Fatal("a template without roles must be rejected")
	}
	c.Close()

	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	all, _ = c2.Templates(ctx)
	if len(all) != 4 || all[3].Name != "쿠폰 팀" || len(all[3].Roles) != 2 {
		t.Fatalf("after reopen: %+v", all)
	}
	if err := c2.DeleteTemplate(ctx, "coupon-team"); err != nil {
		t.Fatal(err)
	}
	if all, _ = c2.Templates(ctx); len(all) != 3 {
		t.Fatalf("after delete: %d", len(all))
	}
}

func TestDecideAndNotify(t *testing.T) {
	c, _, _, _ := newController(t, "claude")
	defer c.Close()
	var mu sync.Mutex
	var got []string
	c.Notifier = notify.Func(func(title, sub, body string) error {
		mu.Lock()
		got = append(got, sub+"|"+body)
		mu.Unlock()
		return nil
	})
	if err := c.Decide("nope", true, "", false); err != human.ErrNotPending {
		t.Fatalf("unknown gate: %v", err)
	}
	if err := c.Answer("nope", "  "); err == nil {
		t.Fatal("an empty answer must be rejected")
	}

	done := make(chan bool, 1)
	go func() {
		ok, _, _ := c.broker.Human(context.Background(), commmcp.Identity{AgentID: "a", Role: "executor", RunID: "R"},
			commmcp.PermissionRequest{ToolName: "Bash", GateID: "G1", Input: map[string]any{"command": "rm -rf /"}}, gate.RiskHigh)
		done <- ok
	}()
	for i := 0; i < 200 && len(c.Pending()) == 0; i++ {
		time.Sleep(5 * time.Millisecond)
	}
	if p := c.Pending(); len(p) != 1 || p[0].ID != "G1" {
		t.Fatalf("pending = %+v", p)
	}
	if err := c.Decide("G1", false, "운영에서는 안 됩니다", false); err != nil {
		t.Fatal(err)
	}
	if <-done {
		t.Fatal("rejected gate must not run")
	}
	time.Sleep(20 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(got) != 1 || !strings.Contains(got[0], "셸 명령 (위험 높음)") || strings.Contains(got[0], "rm -rf") {
		t.Fatalf("notification = %v (must not carry the command)", got)
	}
}

func TestSettingsPersistAndApply(t *testing.T) {
	c, _, cfg, key := newController(t, "claude")
	ctx := context.Background()
	s := c.Settings()
	if s.ClaudeBin != "claude" || s.GateWaitMinutes != 10 || !s.NotifyGate || s.ProjectBudget != 300_000 {
		t.Fatalf("defaults = %+v", s)
	}
	bad := s
	bad.DailyLimit = 1
	if _, err := c.SaveSettings(ctx, bad); err == nil {
		t.Fatal("daily limit below project budget must be rejected")
	}
	s.ClaudeBin = "  /opt/claude  "
	s.GateWaitMinutes = 3
	s.NotifyGate = false
	s.Neon = "off"
	saved, err := c.SaveSettings(ctx, s)
	if err != nil || saved.ClaudeBin != "/opt/claude" {
		t.Fatalf("save: %+v %v", saved, err)
	}

	// Gate notifications are off now.
	var mu sync.Mutex
	n := 0
	c.Notifier = notify.Func(func(string, string, string) error { mu.Lock(); n++; mu.Unlock(); return nil })
	c.notifyRequest(human.Request{Kind: human.KindGate, Tool: "Write"})
	c.notifyRequest(human.Request{Kind: human.KindAsk})
	mu.Lock()
	if n != 1 {
		t.Fatalf("notifications = %d, want 1 (ask only)", n)
	}
	mu.Unlock()
	c.Close()

	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	if got := c2.Settings(); got.ClaudeBin != "/opt/claude" || got.GateWaitMinutes != 3 || got.Neon != "off" {
		t.Fatalf("after reopen: %+v", got)
	}
	if r, _ := c2.ResetSettings(ctx); r.ClaudeBin != "claude" {
		t.Fatalf("reset = %+v", r)
	}
}

func TestStorageBackupFolders(t *testing.T) {
	c, _, cfg, _ := newController(t, fakeClaude(t, "0"))
	defer c.Close()
	ctx := context.Background()
	dir := t.TempDir()
	if _, err := c.StartTeam(ctx, "research-brief", "주제", "", dir); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return !c.Status().Running })

	info, err := c.Storage(ctx)
	if err != nil || info.Events == 0 || info.Runs != 1 || info.DataDir != cfg.DataDir {
		t.Fatalf("storage = %+v %v", info, err)
	}
	p, err := c.Backup(ctx)
	if err != nil || !strings.HasPrefix(p, filepath.Join(cfg.DataDir, "backups")) {
		t.Fatalf("backup = %q %v", p, err)
	}
	if info, _ = c.Storage(ctx); info.LastBackup != p {
		t.Fatalf("last backup = %q", info.LastBackup)
	}
	fs, err := c.Folders(ctx)
	if err != nil || len(fs) != 1 || fs[0].Runs != 1 {
		t.Fatalf("folders = %+v %v", fs, err)
	}
	if _, err := c.ClaudeVersion(ctx, "/definitely/not/here"); err == nil {
		t.Fatal("a missing binary must fail")
	}
}

func TestSendToAgent(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "30"))
	defer c.Close()
	ctx := context.Background()
	if _, err := c.SendToAgent(ctx, "run_x", "researcher", "hi"); err == nil {
		t.Fatal("no running project yet")
	}
	runID, err := c.StartTeam(ctx, "research-brief", "주제", "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.SendToAgent(ctx, runID, "coder", "hi"); err == nil {
		t.Fatal("unknown role must be rejected")
	}
	if _, err := c.SendToAgent(ctx, runID, "writer", "   "); err == nil {
		t.Fatal("empty text must be rejected")
	}
	if _, err := c.SendToAgent(ctx, runID, "writer", "요약은 세 줄 말고 다섯 줄로 해 주세요"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool {
		s.mu.Lock()
		defer s.mu.Unlock()
		for _, it := range s.items {
			if it.Type == "message.sent" && it.Meta["from"] == UserRole && it.Meta["to"] == "writer" && strings.Contains(it.Text, "다섯 줄") {
				return true
			}
		}
		return false
	})
	c.Stop(runID)
	if _, err := c.SendToAgent(ctx, runID, "writer", "늦은 메시지"); err == nil {
		t.Fatal("a stopped project must not take messages")
	}
}

func TestAttachMCP(t *testing.T) {
	c, _, _, _ := newController(t, "claude")
	defer c.Close()
	c.mcp.Keychain = &keychain.Mem{}
	ctx := context.Background()
	srv := mcpreg.Server{ID: "db", Name: "DB", Transport: mcpreg.HTTP, URL: "https://db.example/mcp",
		Headers: map[string]string{"Authorization": "Bearer ${TOKEN}"}, Secrets: []string{"TOKEN"},
		Tools: []mcpreg.ToolInfo{{Name: "explain", Risk: gate.RiskRead}, {Name: "note", Risk: gate.RiskLow}, {Name: "ddl", Risk: gate.RiskHigh}}}
	if _, err := c.SaveMCPServer(ctx, srv, map[string]string{"TOKEN": "tok"}); err != nil {
		t.Fatal(err)
	}
	// Save drops tools when the connection is new; put the probed tools back
	// the way a successful test would.
	srv.TestedAt = time.Now()
	c.mcp.Store.PutSetting(ctx, "mcp/db", mustJSON(srv))

	tpl := roles.Builtins()[0] // perf-tuning: investigator, executor, analyst
	tpl.Roles[1].MCP = map[string]roles.Mode{"db": roles.ModeAllow}
	tpl.Roles[2].MCP = map[string]roles.Mode{"db": roles.ModeGate}
	members, err := roles.Members(tpl, "goal")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.attachMCP(ctx, tpl, members); err != nil {
		t.Fatal(err)
	}
	if len(members[0].MCPServers) != 0 {
		t.Fatal("a role without the server must not get it")
	}
	ex, an := members[1], members[2]
	if ex.MCPServers["db"].Headers["Authorization"] != "Bearer ${ARGUS_MCP_DB_TOKEN}" || !slices.Contains(ex.Env, "ARGUS_MCP_DB_TOKEN=tok") {
		t.Fatalf("executor = %+v", ex)
	}
	dec := func(p *gate.Policy, tool string) gate.Decision {
		d, _ := gate.Decide(gate.Tool{Name: tool}, *p)
		return d
	}
	if dec(ex.Policy, "mcp__db__explain") != gate.Allow || dec(ex.Policy, "mcp__db__note") != gate.Allow || dec(ex.Policy, "mcp__db__ddl") != gate.RequireGate {
		t.Fatal("allow mode: reads and low tools run, high tools ask")
	}
	if dec(an.Policy, "mcp__db__explain") != gate.Allow || dec(an.Policy, "mcp__db__note") != gate.RequireGate {
		t.Fatal("gate mode: reads run, the rest ask")
	}
	// The executor's own file tools are unchanged.
	if dec(ex.Policy, "Bash") != gate.RequireGate {
		t.Fatal("role tool policy must survive")
	}

	tpl.Roles[0].MCP = map[string]roles.Mode{"ghost": roles.ModeAllow}
	members, _ = roles.Members(tpl, "goal")
	if err := c.attachMCP(ctx, tpl, members); err == nil {
		t.Fatal("an unregistered server must stop the start")
	}
}

func mustJSON(v any) string {
	b, err := json.Marshal(v)
	if err != nil {
		panic(err)
	}
	return string(b)
}

func tokensEvent(run, role string, n int64, live bool) domain.Event {
	return domain.NewEvent(domain.EventAgentTokens, run, "ag", "", map[string]any{
		"role": role, "in": n, "out": int64(0), "cache_write": int64(0), "cache_read": int64(999_999), "live": live,
	})
}

func budgetLevels(s *sink, run string) []string {
	s.mu.Lock()
	defer s.mu.Unlock()
	var out []string
	for _, it := range s.items {
		if it.Type == "run.budget" && it.RunID == run {
			out = append(out, fmt.Sprint(it.Meta["level"]))
		}
	}
	return out
}

func TestBudgetWarnsThenStops(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "30"))
	defer c.Close()
	ctx := context.Background()
	set := c.Settings()
	set.ProjectBudget, set.DailyLimit = 10_000, 1_000_000
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	run, err := c.StartTeam(ctx, "research-brief", "예산", "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	// Cache reads (999,999 each) must not count.
	_, _ = c.bus.Publish(ctx, tokensEvent(run, "researcher", 5_000, true))
	_, _ = c.bus.Publish(ctx, tokensEvent(run, "writer", 3_500, true)) // 8,500 >= 80%
	waitFor(t, func() bool { return slices.Equal(budgetLevels(s, run), []string{"warn"}) })
	if !slices.Contains(c.Status().RunIDs, run) {
		t.Fatal("a warning must not stop the project")
	}
	_, _ = c.bus.Publish(ctx, tokensEvent(run, "researcher", 7_000, true)) // 10,500: over
	waitFor(t, func() bool { return slices.Equal(budgetLevels(s, run), []string{"warn", "over"}) })
	waitFor(t, func() bool { return !slices.Contains(c.Status().RunIDs, run) })
	_, _ = c.bus.Publish(ctx, tokensEvent(run, "researcher", 9_000, false))
	time.Sleep(100 * time.Millisecond)
	if n := len(budgetLevels(s, run)); n != 2 {
		t.Fatalf("over is announced once, got %d", n)
	}
}

func TestBudgetWarnOnlyKeepsRunning(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "30"))
	defer c.Close()
	ctx := context.Background()
	set := c.Settings()
	set.ProjectBudget, set.DailyLimit, set.BudgetAction = 10_000, 1_000_000, "warn"
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	run, _ := c.StartTeam(ctx, "research-brief", "예산", "", t.TempDir())
	_, _ = c.bus.Publish(ctx, tokensEvent(run, "researcher", 20_000, true))
	waitFor(t, func() bool { return slices.Equal(budgetLevels(s, run), []string{"over"}) })
	time.Sleep(200 * time.Millisecond)
	if !slices.Contains(c.Status().RunIDs, run) {
		t.Fatal("warn-only must keep the project running")
	}
}

func TestDailyLimitBlocksNewProjects(t *testing.T) {
	c, _, cfg, key := newController(t, "claude")
	ctx := context.Background()
	set := c.Settings()
	set.ProjectBudget, set.DailyLimit = 10_000, 10_000
	if _, err := c.SaveSettings(ctx, set); err != nil {
		t.Fatal(err)
	}
	_, _ = c.bus.Publish(ctx, tokensEvent("run_old", "writer", 6_000, false))
	_, _ = c.bus.Publish(ctx, tokensEvent("run_old2", "writer", 4_000, false))
	waitFor(t, func() bool { return c.bud.dayUse() == 10_000 })
	if _, err := c.StartTeam(ctx, "research-brief", "x", "", t.TempDir()); !errors.Is(err, ErrLimit) {
		t.Fatalf("over the daily limit: %v", err)
	}
	c.Close()

	// Today's use survives a restart.
	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	if got := c2.bud.dayUse(); got != 10_000 {
		t.Fatalf("restored day use = %d", got)
	}
	if _, err := c2.StartTeam(ctx, "research-brief", "x", "", t.TempDir()); !errors.Is(err, ErrLimit) {
		t.Fatalf("after restart: %v", err)
	}
}
