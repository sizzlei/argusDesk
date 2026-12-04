package roof

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func write(t *testing.T, dir, place, id string, mod time.Time, ls ...string) {
	t.Helper()
	p := filepath.Join(dir, place)
	if err := os.MkdirAll(p, 0o755); err != nil {
		t.Fatal(err)
	}
	f := filepath.Join(p, id+".jsonl")
	if err := os.WriteFile(f, []byte(strings.Join(ls, "\n")+"\n"), 0o644); err != nil {
		t.Fatal(err)
	}
	if err := os.Chtimes(f, mod, mod); err != nil {
		t.Fatal(err)
	}
}

func TestScan(t *testing.T) {
	dir := t.TempDir()
	now := time.Date(2026, 12, 4, 15, 0, 0, 0, time.UTC)
	ts := func(d time.Duration) string { return now.Add(-d).Format(time.RFC3339) }
	user := func(d time.Duration, text string) string {
		return `{"type":"user","timestamp":"` + ts(d) + `","cwd":"/home/me/work/shop-api","message":{"role":"user","content":"` + text + `"}}`
	}
	// working: the person asked, a tool ran, its result came back
	write(t, dir, "-home-me-work-shop-api", "a", now.Add(-5*time.Second),
		user(10*time.Minute, "인덱스 추가해줘"),
		`{"type":"assistant","timestamp":"`+ts(9*time.Minute)+`","cwd":"/home/me/work/shop-api","message":{"content":[{"type":"text","text":"보겠습니다"},{"type":"tool_use","name":"Bash","input":{"command":"secret"}}],"usage":{"input_tokens":10,"cache_read_input_tokens":1000,"cache_creation_input_tokens":200}}}`,
		`{"type":"user","timestamp":"`+ts(5*time.Second)+`","cwd":"/home/me/work/shop-api","message":{"content":[{"type":"tool_result","content":"ok"}]}}`,
	)
	// a tool running now
	write(t, dir, "-home-me-work-shop-api", "b", now.Add(-3*time.Second),
		user(time.Minute, "빌드"),
		`{"type":"assistant","timestamp":"`+ts(3*time.Second)+`","message":{"content":[{"type":"tool_use","name":"Bash"}]}}`,
	)
	// a question for me
	write(t, dir, "-home-me-notes", "c", now.Add(-2*time.Minute),
		`{"type":"assistant","timestamp":"`+ts(2*time.Minute)+`","cwd":"/home/me/notes","message":{"content":[{"type":"tool_use","name":"AskUserQuestion"}]}}`,
	)
	// answered: my turn
	write(t, dir, "-home-me-notes", "d", now.Add(-time.Hour),
		`{"type":"assistant","timestamp":"`+ts(time.Hour)+`","cwd":"/home/me/notes","message":{"content":[{"type":"text","text":"끝났습니다"}]}}`,
		`{"type":"summary","summary":"x"}`,
		`{"type":"assistant","timestamp":"`+ts(time.Hour)+`","isSidechain":true,"message":{"content":[{"type":"text","text":"sub"}]}}`,
	)
	// too old, and not a session
	write(t, dir, "-home-me-old", "e", now.Add(-48*time.Hour), user(48*time.Hour, "x"))
	_ = os.WriteFile(filepath.Join(dir, "-home-me-notes", "notes.txt"), []byte("x"), 0o644)

	got, err := Scan(dir, now)
	if err != nil {
		t.Fatal(err)
	}
	by := map[string]Session{}
	for _, s := range got {
		by[s.ID] = s
	}
	if len(got) != 4 || got[0].ID != "b" {
		t.Fatalf("sessions = %+v", got)
	}
	if s := by["a"]; s.State != "think" || s.Folder != "shop-api" || s.Context != 1210 || s.Place != "-home-me-work-shop-api" || !s.Started.Equal(now.Add(-10*time.Minute)) {
		t.Errorf("working = %+v", s)
	}
	if s := by["b"]; s.State != "tool" || s.Tool != "Bash" || s.Folder != "shop-api" {
		t.Errorf("tool = %+v", s)
	}
	if s := by["c"]; s.State != "wait" || s.Folder != "notes" {
		t.Errorf("asking = %+v", s)
	}
	if s := by["d"]; s.State != "idle" {
		t.Errorf("answered = %+v", s)
	}
	// nothing of what was said comes out
	for _, s := range got {
		if strings.Contains(s.Tool+s.Folder, "secret") {
			t.Errorf("leaked: %+v", s)
		}
	}
	if none, err := Scan(filepath.Join(dir, "nope"), now); err != nil || len(none) != 0 {
		t.Errorf("missing dir = %v %v", none, err)
	}
}

func TestStateOf(t *testing.T) {
	cases := []struct {
		kind  string
		ps    []part
		quiet time.Duration
		want  string
	}{
		{"assistant", []part{{Type: "tool_use", Name: "Read"}}, 40 * time.Minute, "idle"},
		{"assistant", []part{{Type: "thinking"}}, time.Second, "think"},
		{"user", []part{{Type: "text", Text: "[Request interrupted by user]"}}, time.Second, "idle"},
		{"user", []part{{Type: "text", Text: "go"}}, 20 * time.Minute, "idle"},
		{"assistant", []part{{Type: "tool_use", Name: "ExitPlanMode"}}, time.Hour, "wait"},
	}
	for _, c := range cases {
		if got, _ := stateOf(c.kind, c.ps, c.quiet); got != c.want {
			t.Errorf("%s %+v %v = %s, want %s", c.kind, c.ps, c.quiet, got, c.want)
		}
	}
}

func TestFolderOf(t *testing.T) {
	if got := folderOf("-Users-me-work-shop"); got != "shop" {
		t.Error(got)
	}
}
