package app

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/mcpreg"
	"github.com/sizzlei/argusDesk/internal/claude/skills"
)

// argsClaude records its arguments (one call per line) and answers.
func argsClaude(t *testing.T) (bin, log string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script")
	}
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "claude"), filepath.Join(dir, "args.log")
	// Team members run at once: a long line is written in pieces (macOS), so
	// one call at a time takes the log (mkdir is atomic).
	script := "#!/bin/sh\nuntil mkdir " + log + ".lock 2>/dev/null; do sleep 0.01; done\n" +
		"echo \"CALL $*\" >> " + log + "\nrmdir " + log + ".lock\n" +
		`echo '{"type":"system","subtype":"init","session_id":"sess-1"}'` + "\n" +
		`echo '{"type":"result","subtype":"success","result":"안녕하세요","num_turns":1}'` + "\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func TestChatTurnsResumeTheSession(t *testing.T) {
	bin, log := argsClaude(t)
	c, s, cfg, key := newController(t, bin)
	ctx := context.Background()

	id, err := c.ChatStart(ctx, "", "", "", false, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.HasPrefix(id, ChatPrefix) {
		t.Fatalf("id = %s", id)
	}
	scratch := filepath.Join(cfg.DataDir, "chats", id)
	if fi, err := os.Stat(scratch); err != nil || !fi.IsDir() {
		t.Fatal("a chat without a folder gets its own")
	}
	if err := c.ChatSend(ctx, id, "  "); err == nil {
		t.Fatal("an empty message must be rejected")
	}
	if err := c.ChatSend(ctx, "chat_nope", "hi"); err == nil {
		t.Fatal("an unknown chat must be rejected")
	}

	if err := c.ChatSend(ctx, id, "첫 질문"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && s.has("chat.turn", id) && countTurns(s, id) == 2 })
	if err := c.ChatSend(ctx, id, "두 번째"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 4 })

	b, err := os.ReadFile(log)
	if err != nil {
		t.Fatal(err)
	}
	lines := strings.Split(string(b), "CALL ")[1:]
	if strings.Contains(lines[0], "--setting-sources") || strings.Contains(lines[0], "--plugin-dir") {
		t.Fatalf("personal skills by default: %q", lines[0])
	}
	if len(lines) != 2 || strings.Contains(lines[0], "--resume") || !strings.Contains(lines[1], "--resume sess-1") {
		t.Fatalf("calls = %q", lines)
	}
	if !strings.Contains(lines[0], "mcp__argus-comm__send_message") || strings.Contains(lines[0], "--allowedTools mcp__argus-comm") {
		t.Fatalf("comm tools must be refused in a chat: %q", lines[0])
	}
	for _, it := range s.items {
		if it.RunID == id && (it.Type == "run.started" || it.Type == "run.ended") {
			t.Fatalf("a chat must not look like a project: %s", it.Type)
		}
	}
	if c.Status().Running {
		t.Fatal("a chat is not a running project")
	}

	// The session survives a restart.
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	if ch := c2.chats[id]; ch == nil || ch.session != "sess-1" || !ch.scratch {
		t.Fatalf("reloaded chat = %+v", ch)
	}
	if err := c2.ChatEnd(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(scratch); !os.IsNotExist(err) {
		t.Fatal("closing a chat removes its own folder")
	}
	if err := c2.ChatSend(ctx, id, "또"); err == nil {
		t.Fatal("a closed chat takes no messages")
	}
}

func TestChatKeepsAPickedFolder(t *testing.T) {
	bin, _ := argsClaude(t)
	c, _, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	if _, err := c.ChatStart(ctx, "x", filepath.Join(t.TempDir(), "missing"), "", false, nil, ""); err == nil {
		t.Fatal("a missing folder must be rejected")
	}
	dir := t.TempDir()
	id, err := c.ChatStart(ctx, "폴더 대화", dir, "", false, nil, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.ChatEnd(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(dir); err != nil {
		t.Fatal("a picked folder is never removed")
	}
}

func countTurns(s *sink, id string) int {
	s.mu.Lock()
	defer s.mu.Unlock()
	n := 0
	for _, it := range s.items {
		if it.Type == "chat.turn" && it.RunID == id {
			n++
		}
	}
	return n
}

func TestOnlyPickedSkills(t *testing.T) {
	bin, log := argsClaude(t)
	c, s, cfg, _ := newController(t, bin)
	defer c.Close()
	c.Skills = &skills.Store{Dir: filepath.Join(t.TempDir(), "skills"), Trash: filepath.Join(cfg.DataDir, "skills-trash")}
	if _, err := c.Skills.Create("sql-review", "쿼리를 볼 때"); err != nil {
		t.Fatal(err)
	}
	ctx := context.Background()
	if _, err := c.ChatStart(ctx, "x", "", "", true, []string{"Bad"}, ""); err == nil {
		t.Fatal("a bad skill name")
	}
	id, err := c.ChatStart(ctx, "스킬 대화", "", "", true, []string{"sql-review"}, "")
	if err != nil {
		t.Fatal(err)
	}
	if err := c.ChatSend(ctx, id, "봐 줘"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 2 })
	b, _ := os.ReadFile(log)
	plugin := filepath.Join(cfg.DataDir, "plugins", id)
	if !strings.Contains(string(b), "--setting-sources project,local --plugin-dir "+plugin) {
		t.Fatalf("args: %s", b)
	}
	if _, err := os.Stat(filepath.Join(plugin, "skills", "sql-review", "SKILL.md")); err != nil {
		t.Fatal("the skill is handed over in a plugin")
	}
	if err := c.ChatEnd(ctx, id); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(plugin); !os.IsNotExist(err) {
		t.Fatal("the plugin goes with the chat")
	}

	// a team role with skills picked: a missing one stops the start
	tpl, err := c.lib.Get(ctx, "research-brief")
	if err != nil {
		t.Fatal(err)
	}
	tpl.ID, tpl.Name = "skilled", "스킬 팀"
	tpl.Roles[0].OnlySkills, tpl.Roles[0].Skills = true, []string{"sql-review"}
	tpl.Roles[1].OnlySkills, tpl.Roles[1].Skills = true, []string{"gone"}
	if _, err := c.SaveTemplate(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	if _, err := c.StartTeam(ctx, "skilled", "목표", "", t.TempDir()); err == nil || !strings.Contains(err.Error(), "gone") {
		t.Fatalf("missing skill: %v", err)
	}
	if ents, _ := os.ReadDir(filepath.Join(cfg.DataDir, "plugins")); len(ents) != 0 {
		t.Fatal("nothing left behind after a failed start")
	}
	tpl.Roles[1].Skills = nil // only the work folder's own skills
	if _, err := c.SaveTemplate(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	os.WriteFile(log, nil, 0o644)
	run, err := c.StartTeam(ctx, "skilled", "목표", "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.ended", run) })
	b, _ = os.ReadFile(log)
	calls := strings.Split(string(b), "CALL ")[1:]
	with := 0
	for _, l := range calls {
		if strings.Contains(l, "--setting-sources project,local") {
			with++
		}
	}
	if len(calls) != 2 || with != 2 || strings.Count(string(b), "--plugin-dir") != 1 {
		t.Fatalf("calls: %q", calls)
	}
	waitFor(t, func() bool {
		_, err := os.Stat(filepath.Join(cfg.DataDir, "plugins", run))
		return os.IsNotExist(err)
	})
}

func TestStartTicketKeepsTheTicket(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "0"))
	defer c.Close()
	ctx := context.Background()
	if _, err := c.StartTicket(ctx, "research-brief", " ", "x", "목표", "", t.TempDir()); err == nil {
		t.Fatal("a ticket is required")
	}
	run, err := c.StartTicket(ctx, "research-brief", "OPS-12", "OPS-12 인덱스 검토", "긴 목표 본문", "", t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.ended", run) })
	s.mu.Lock()
	for _, it := range s.items {
		if it.RunID == run && it.Type == "run.started" && (it.Meta["ticket"] != "OPS-12" || it.Text != "OPS-12 인덱스 검토") {
			t.Errorf("run.started = %+v", it)
		}
	}
	s.mu.Unlock()
	if err := c.MarkHandoff(ctx, run, "OPS-12"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.handoff", run) })
	if _, err := c.StartTicket(ctx, "research-brief", "OPS-1", "t", strings.Repeat("가", MaxGoalChars+1), "", t.TempDir()); err == nil {
		t.Fatal("too long a goal")
	}
}

func TestChatKeepsTheTicket(t *testing.T) {
	c, s, _, _ := newController(t, fakeClaude(t, "0"))
	defer c.Close()
	ctx := context.Background()
	if _, err := c.ChatOpen(ctx, ChatSpec{Ticket: "OPS 12"}); err == nil {
		t.Fatal("a ticket key has no spaces")
	}
	id, err := c.ChatOpen(ctx, ChatSpec{Title: "OPS-12 인덱스 검토", Ticket: " OPS-12 "})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("chat.started", id) })
	s.mu.Lock()
	for _, it := range s.items {
		if it.RunID == id && it.Type == "chat.started" && it.Meta["ticket"] != "OPS-12" {
			t.Errorf("chat.started = %+v", it)
		}
	}
	s.mu.Unlock()
	if err := c.MarkHandoff(ctx, id, "OPS-12"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.handoff", id) })
}

func TestGuides(t *testing.T) {
	bin, log := argsClaude(t)
	c, s, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	if _, err := c.SaveGuide(ctx, Guide{Name: " ", Body: "x"}); err == nil {
		t.Fatal("a name is required")
	}
	g, err := c.SaveGuide(ctx, Guide{Name: "DBA 보고 형식", Body: "결론부터 쓴다.\r\n표로 정리한다."})
	if err != nil || g.ID == "" || strings.Contains(g.Body, "\r") {
		t.Fatalf("%+v %v", g, err)
	}
	if _, err := c.SaveGuide(ctx, Guide{Name: "DBA 보고 형식", Body: "x"}); err == nil {
		t.Fatal("names are unique")
	}
	g.Body = "결론부터 쓴다."
	if g, err = c.SaveGuide(ctx, g); err != nil {
		t.Fatal(err)
	}
	if gs, _ := c.Guides(ctx); len(gs) != 1 || gs[0].Body != "결론부터 쓴다." {
		t.Fatalf("%+v", gs)
	}
	if _, err := c.ChatStart(ctx, "x", "", "", false, nil, "guide_nope"); err == nil {
		t.Fatal("an unknown guide")
	}
	id, err := c.ChatStart(ctx, "지침 대화", "", "", false, nil, g.ID)
	if err != nil {
		t.Fatal(err)
	}
	if err := c.ChatSend(ctx, id, "보고해 줘"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return countTurns(s, id) == 2 && len(c.Status().Chatting) == 0 })
	run, err := c.StartProject(ctx, ProjectSpec{Template: "research-brief", Goal: "목표", Dir: t.TempDir(), Guide: g.ID})
	if err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("run.ended", run) })
	b, _ := os.ReadFile(log)
	if n := strings.Count(string(b), "[프로젝트 지침: DBA 보고 형식]"); n != 3 { // the chat turn and both members
		t.Fatalf("guide in %d calls: %s", n, b)
	}
	if err := c.DeleteGuide(ctx, g.ID); err != nil {
		t.Fatal(err)
	}
	if _, err := c.StartProject(ctx, ProjectSpec{Template: "research-brief", Goal: "목표", Dir: t.TempDir(), Guide: g.ID}); err == nil {
		t.Fatal("a removed guide")
	}
}

// mcpClaude is argsClaude that also logs the MCP config it was given.
func mcpClaude(t *testing.T) (bin, log string) {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script")
	}
	dir := t.TempDir()
	bin, log = filepath.Join(dir, "claude"), filepath.Join(dir, "args.log")
	script := "#!/bin/sh\necho \"CALL $*\" >> " + log + "\n" +
		"while [ $# -gt 0 ]; do if [ \"$1\" = \"--mcp-config\" ]; then cat \"$2\" >> " + log + "; fi; shift; done\n" +
		`echo '{"type":"system","subtype":"init","session_id":"sess-1"}'` + "\n" +
		`echo '{"type":"result","subtype":"success","result":"요약입니다","num_turns":1}'` + "\n"
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin, log
}

func TestChatRoutineRunsOncePerDay(t *testing.T) {
	bin, log := mcpClaude(t)
	c, s, cfg, key := newController(t, bin)
	ctx := context.Background()
	if _, err := c.SaveMCPServer(ctx, mcpreg.Server{ID: "slack", Name: "Slack", Transport: "http", URL: "https://mcp.slack.com/mcp", Auth: mcpreg.AuthOAuth}, nil); err != nil {
		t.Fatal(err)
	}
	daily := &Routine{At: "09:00", Prompt: "{어제} 슬랙 요약"}
	for _, bad := range []ChatSpec{
		{MCP: []string{"nope"}},
		{Routine: &Routine{At: "9시", Prompt: "x"}},
		{Routine: &Routine{At: "09:00", Prompt: " "}},
		{Kind: "Bad kind"},
	} {
		if _, err := c.ChatOpen(ctx, bad); err == nil {
			t.Fatalf("must be rejected: %+v", bad)
		}
	}
	id, err := c.ChatOpen(ctx, ChatSpec{Title: "어제 슬랙 요약", MCP: []string{"slack", "slack"}, Kind: "slack", Routine: daily})
	if err != nil {
		t.Fatal(err)
	}
	mon := func(h, m int) time.Time { return time.Date(2026, 12, 7, h, m, 0, 0, time.Local) } // a Monday
	if got := c.runDue(ctx, mon(8, 59)); len(got) != 0 {
		t.Fatalf("too early: %v", got)
	}
	if got := c.runDue(ctx, mon(9, 30)); len(got) != 1 || got[0] != id {
		t.Fatalf("due = %v", got)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 2 })
	if got := c.runDue(ctx, mon(10, 0)); len(got) != 0 {
		t.Fatalf("once a day: %v", got)
	}
	b, _ := os.ReadFile(log)
	if !strings.Contains(string(b), "2026-12-04(금) 00:00 ~ 2026-12-07(월) 09:30 슬랙 요약") || !strings.Contains(string(b), "https://mcp.slack.com/mcp") {
		t.Fatalf("calls = %s", b)
	}
	var shown string
	s.mu.Lock()
	for _, it := range s.items {
		if it.RunID == id && it.Type == "chat.turn" && it.Meta["state"] == "start" {
			shown = it.Text
			if it.Meta["routine"] != "2026-12-07" {
				t.Errorf("turn meta = %v", it.Meta)
			}
		}
	}
	s.mu.Unlock()
	if shown != "매일 09:00 자동 · 2026-12-04(금) 00:00 ~ 2026-12-07(월) 09:30" {
		t.Fatalf("shown = %q", shown)
	}

	// After a restart it remembers today's run, and the routine itself.
	if err := c.Close(); err != nil {
		t.Fatal(err)
	}
	c2, err := Open(cfg, key, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer c2.Close()
	if ch := c2.chats[id]; ch == nil || ch.kind != "slack" || len(ch.mcp) != 1 || ch.routine == nil || ch.ran != "2026-12-07" {
		t.Fatalf("reloaded = %+v", ch)
	}
	if got := c2.runDue(ctx, mon(11, 0)); len(got) != 0 {
		t.Fatalf("ran already today: %v", got)
	}
	if err := c2.ChatSetRoutine(ctx, id, nil); err != nil {
		t.Fatal(err)
	}
	if got := c2.runDue(ctx, mon(9, 0).AddDate(0, 0, 1)); len(got) != 0 {
		t.Fatalf("turned off: %v", got)
	}
	if err := c2.ChatRunRoutine(ctx, id); err == nil {
		t.Fatal("no routine, nothing to run")
	}
}

func TestRoutineRange(t *testing.T) {
	r := &Routine{At: "08:30", Prompt: "요약해 줘"}
	wed := time.Date(2026, 12, 9, 8, 30, 0, 0, time.Local)
	from := rangeStart(time.Time{}, wed, nil) // the first time: from the start of the day before
	text, span := routineText(r, from, wed)
	if span != "2026-12-08(화) 00:00 ~ 2026-12-09(수) 08:30" || !strings.HasPrefix(text, "요약해 줘\n\n(기간: "+span) || !strings.Contains(text, fmt.Sprint(from.Unix())) {
		t.Fatalf("%q %q", text, span)
	}
	last := time.Date(2026, 12, 8, 17, 5, 0, 0, time.Local)
	if got := rangeStart(last, wed, nil); !got.Equal(last) {
		t.Fatalf("from the last run's end: %v", got)
	}
	if got := rangeStart(last.AddDate(0, 0, -10), wed, nil); !got.Equal(from) {
		t.Fatalf("after a long time away, the day before: %v", got)
	}
}

func TestRoutineSavesMarkdown(t *testing.T) {
	bin, _ := argsClaude(t)
	c, s, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	dir := t.TempDir()
	id, err := c.ChatOpen(ctx, ChatSpec{Title: "슬랙 요약", Routine: &Routine{At: "23:59", Prompt: "{기간} 요약", Save: true, SaveDir: dir}})
	if err != nil {
		t.Fatal(err)
	}
	if _, err := c.ChatOpen(ctx, ChatSpec{Routine: &Routine{At: "09:00", Prompt: "x", Save: true, SaveDir: "relative"}}); err == nil {
		t.Fatal("a save folder must be a full path")
	}
	if err := c.ChatRunRoutine(ctx, id); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return s.has("chat.saved", id) })
	files, _ := filepath.Glob(filepath.Join(dir, "*.md"))
	if len(files) != 1 || !strings.HasSuffix(files[0], " 슬랙 요약.md") {
		t.Fatalf("files = %v", files)
	}
	b, _ := os.ReadFile(files[0])
	if !strings.HasPrefix(string(b), "# 슬랙 요약\n\n- 기간: ") || !strings.Contains(string(b), "안녕하세요") {
		t.Fatalf("file = %s", b)
	}
	// the next run starts where this one ended
	c.mu.Lock()
	until := c.chats[id].until
	c.mu.Unlock()
	if until.IsZero() || c.ChatSaveDir(id) != dir {
		t.Fatalf("until = %v, dir = %q", until, c.ChatSaveDir(id))
	}
}

func TestChatWithAClaudeAIConnector(t *testing.T) {
	bin, log := mcpClaude(t)
	c, s, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	if _, err := c.SaveMCPServer(ctx, mcpreg.Server{ID: "slack", Name: "Slack", Transport: "http", URL: "https://mcp.slack.com/mcp", Auth: mcpreg.AuthConnector}, nil); err != nil {
		t.Fatal(err)
	}
	id, err := c.ChatOpen(ctx, ChatSpec{MCP: []string{"slack"}, Kind: "slack"})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.ChatSend(ctx, id, "어제 요약"); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 2 })
	b, _ := os.ReadFile(log)
	if strings.Contains(string(b), "--strict-mcp-config") || strings.Contains(string(b), "mcp.slack.com") {
		t.Fatalf("a connector comes from the Claude account, without strict config: %s", b)
	}
}

func TestRunRoutineNowSaysSo(t *testing.T) {
	bin, _ := argsClaude(t)
	c, s, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	id, err := c.ChatOpen(ctx, ChatSpec{Routine: &Routine{At: "23:59", Prompt: "{어제} 요약"}})
	if err != nil {
		t.Fatal(err)
	}
	if err := c.ChatRunRoutine(ctx, id); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 2 })
	today := nowFunc().Format("2006-01-02")
	s.mu.Lock()
	defer s.mu.Unlock()
	for _, it := range s.items {
		if it.RunID == id && it.Type == "chat.turn" && it.Meta["state"] == "start" {
			if !strings.HasPrefix(it.Text, "지금 실행 · ") || it.Meta["routine"] != today {
				t.Fatalf("%q %v", it.Text, it.Meta)
			}
			return
		}
	}
	t.Fatal("no turn")
}

func TestRoutineWeekdays(t *testing.T) {
	r, err := checkRoutine(&Routine{At: "16:30", Prompt: "주간 보고", Days: []int{5, 5}})
	if err != nil || len(r.Days) != 1 {
		t.Fatalf("%+v %v", r, err)
	}
	if all, _ := checkRoutine(&Routine{At: "09:00", Prompt: "x", Days: []int{0, 1, 2, 3, 4, 5, 6}}); all.Days != nil {
		t.Fatal("all seven days is every day")
	}
	if _, err := checkRoutine(&Routine{At: "09:00", Prompt: "x", Days: []int{7}}); err == nil {
		t.Fatal("no eighth day")
	}
	fri := time.Date(2026, 12, 11, 16, 30, 0, 0, time.Local)
	thu := fri.AddDate(0, 0, -1)
	if !r.on(fri) || r.on(thu) {
		t.Fatal("Fridays only")
	}
	// the first run of a Friday routine covers the week since last Friday
	if got := rangeStart(time.Time{}, fri, r.Days); !got.Equal(time.Date(2026, 12, 4, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("from = %v", got)
	}
	// weekdays only: on a Monday, from Friday
	mon := time.Date(2026, 12, 14, 8, 30, 0, 0, time.Local)
	if got := rangeStart(time.Time{}, mon, []int{1, 2, 3, 4, 5}); !got.Equal(time.Date(2026, 12, 11, 0, 0, 0, 0, time.Local)) {
		t.Fatalf("from = %v", got)
	}
	c, _, _, _ := newController(t, "")
	defer c.Close()
	id, err := c.ChatOpen(context.Background(), ChatSpec{Kind: "job", Routine: &Routine{At: "09:00", Prompt: "x", Days: []int{5}}})
	if err != nil {
		t.Fatal(err)
	}
	if got := c.runDue(context.Background(), thu.Add(time.Hour)); len(got) != 0 {
		t.Fatalf("not on Thursday: %v", got)
	}
	_ = id
}

func TestChatAutoMode(t *testing.T) {
	bin, log := mcpClaude(t)
	c, s, _, _ := newController(t, bin)
	defer c.Close()
	ctx := context.Background()
	if _, err := c.SaveMCPServer(ctx, mcpreg.Server{ID: "slack", Name: "Slack", Transport: "http", URL: "https://mcp.slack.com/mcp", Auth: mcpreg.AuthConnector}, nil); err != nil {
		t.Fatal(err)
	}
	turn := func(sp ChatSpec) string {
		t.Helper()
		_ = os.Remove(log)
		id, err := c.ChatOpen(ctx, sp)
		if err != nil {
			t.Fatal(err)
		}
		if err := c.ChatSend(ctx, id, "안녕"); err != nil {
			t.Fatal(err)
		}
		waitFor(t, func() bool { return len(c.Status().Chatting) == 0 && countTurns(s, id) == 2 })
		b, _ := os.ReadFile(log)
		return string(b)
	}
	if got := turn(ChatSpec{Auto: true}); !strings.Contains(got, "--permission-mode auto") || !strings.Contains(got, "blockWritesOutsideWorkingDirectories") {
		t.Fatalf("an auto chat runs in auto mode, the folder kept by Claude Code: %s", got)
	}
	if got := turn(ChatSpec{}); strings.Contains(got, "--permission-mode") {
		t.Fatalf("not without asking: %s", got)
	}
	if got := turn(ChatSpec{Auto: true, ReadOnly: true}); strings.Contains(got, "--permission-mode") {
		t.Fatalf("a read-only chat keeps the gate: %s", got)
	}
	if got := turn(ChatSpec{Auto: true, MCP: []string{"slack"}}); strings.Contains(got, "--permission-mode") {
		t.Fatalf("a chat with claude.ai connectors keeps the gate: %s", got)
	}
}
