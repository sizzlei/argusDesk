package app

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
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

	id, err := c.ChatStart(ctx, "", "", "")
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
	if _, err := c.ChatStart(ctx, "x", filepath.Join(t.TempDir(), "missing"), ""); err == nil {
		t.Fatal("a missing folder must be rejected")
	}
	dir := t.TempDir()
	id, err := c.ChatStart(ctx, "폴더 대화", dir, "")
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
