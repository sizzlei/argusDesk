package app

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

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
	script := "#!/bin/sh\necho \"CALL $*\" >> " + log + "\n" +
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
