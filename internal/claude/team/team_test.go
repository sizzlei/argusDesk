package team

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"strconv"
	"strings"
	"testing"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

// The test binary doubles as a scripted `claude`. Each prompt line is a
// command run against the real Comm MCP over HTTP, the way Claude Code
// would, and every step is printed as stream-json:
//
//	send <to> <text>   send_message
//	wait <seconds>     read_inbox with wait_seconds and since=<last id>
//	expect <text>      the last inbox must contain text (else exit 5)
//	write <path>       approval_prompt for Write, then write the file if allowed
//	status <state>     report_status
//	plan <owner> <title...>    plan_tasks with one task (done_when = title)
//	claim <code>               claim_task (retries while dependencies wait)
//	complete <code> <text...>  complete_task
func TestMain(m *testing.M) {
	if os.Getenv("ARGUS_FAKE_CLAUDE") == "1" {
		os.Exit(fakeClaude())
	}
	os.Exit(m.Run())
}

type bearer struct{ tok string }

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.tok)
	return http.DefaultTransport.RoundTrip(r)
}

func emit(v any) {
	b, _ := json.Marshal(v)
	fmt.Println(string(b))
}

func fakeClaude() int {
	var cfgPath, prompt string
	for i, a := range os.Args {
		switch a {
		case "--mcp-config":
			cfgPath = os.Args[i+1]
		case "-p":
			prompt = os.Args[i+1]
		}
	}
	raw, err := os.ReadFile(cfgPath)
	if err != nil {
		fmt.Fprintln(os.Stderr, err)
		return 2
	}
	var cfg struct {
		MCPServers map[string]struct {
			URL     string            `json:"url"`
			Headers map[string]string `json:"headers"`
		} `json:"mcpServers"`
	}
	json.Unmarshal(raw, &cfg)
	comm := cfg.MCPServers["argus-comm"]
	tok := strings.TrimPrefix(os.ExpandEnv(comm.Headers["Authorization"]), "Bearer ")

	ctx := context.Background()
	c := mcp.NewClient(&mcp.Implementation{Name: "fake-claude", Version: "0"}, nil)
	cs, err := c.Connect(ctx, &mcp.StreamableClientTransport{Endpoint: comm.URL, HTTPClient: &http.Client{Transport: bearer{tok}}, MaxRetries: -1}, nil)
	status := "connected"
	if err != nil {
		status = "failed"
	}
	emit(map[string]any{"type": "system", "subtype": "init", "session_id": "fake", "model": "fake", "mcp_servers": []any{map[string]any{"name": "argus-comm", "status": status}}})
	if err != nil {
		emit(map[string]any{"type": "result", "subtype": "error_during_execution", "is_error": true})
		return 1
	}
	defer cs.Close()

	n := 0
	call := func(name string, args map[string]any) (string, bool) {
		n++
		id := "toolu_" + strconv.Itoa(n)
		full := "mcp__argus-comm__" + name
		emit(map[string]any{"type": "assistant", "message": map[string]any{"content": []any{map[string]any{"type": "tool_use", "id": id, "name": full, "input": args}}}})
		r, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: name, Arguments: args})
		var b strings.Builder
		isErr := err != nil
		if r != nil {
			isErr = isErr || r.IsError
			for _, ct := range r.Content {
				if t, ok := ct.(*mcp.TextContent); ok {
					b.WriteString(t.Text)
				}
			}
		}
		emit(map[string]any{"type": "user", "message": map[string]any{"content": []any{map[string]any{"type": "tool_result", "tool_use_id": id, "is_error": isErr, "content": b.String()}}}})
		return b.String(), !isErr
	}

	since, lastInbox := "", ""
	for _, line := range strings.Split(prompt, "\n") {
		f := strings.Fields(line)
		if len(f) == 0 {
			continue
		}
		switch f[0] {
		case "send":
			call("send_message", map[string]any{"to": f[1], "text": strings.Join(f[2:], " ")})
		case "wait":
			sec, _ := strconv.Atoi(f[1])
			out, _ := call("read_inbox", map[string]any{"since": since, "wait_seconds": sec})
			lastInbox = out
			var got struct {
				Messages []struct{ ID string } `json:"messages"`
			}
			json.Unmarshal([]byte(out), &got)
			if k := len(got.Messages); k > 0 {
				since = got.Messages[k-1].ID
			}
		case "expect":
			if !strings.Contains(lastInbox, strings.Join(f[1:], " ")) {
				fmt.Fprintf(os.Stderr, "expected %q in %s\n", strings.Join(f[1:], " "), lastInbox)
				return 5
			}
		case "write":
			out, _ := call("approval_prompt", map[string]any{"tool_name": "Write", "input": map[string]any{"file_path": f[1], "content": "ok"}})
			if strings.Contains(out, `"allow"`) {
				os.WriteFile(f[1], []byte("ok"), 0o644)
			}
		case "status":
			call("report_status", map[string]any{"state": f[1]})
		case "plan":
			title := strings.Join(f[2:], " ")
			call("plan_tasks", map[string]any{"tasks": []any{map[string]any{"owner": f[1], "title": title, "done_when": title}}})
		case "claim":
			for i := 0; i < 50; i++ {
				if _, ok := call("claim_task", map[string]any{"task": f[1]}); ok {
					break
				}
				time.Sleep(50 * time.Millisecond)
			}
		case "complete":
			call("complete_task", map[string]any{"task": f[1], "summary": strings.Join(f[2:], " ")})
		}
	}
	emit(map[string]any{"type": "result", "subtype": "success", "result": "done", "num_turns": n, "usage": map[string]any{"input_tokens": 1, "output_tokens": 1}})
	return 0
}

func newTeam(t *testing.T, members ...Member) (*Team, *store.Mem) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	st := store.NewMem()
	return &Team{
		RunID: "R1", Dir: t.TempDir(), ClaudeBin: self, Members: members,
		Pub: event.New(st), Events: st, Human: commmcp.AutoHuman,
		BaseEnv:      []string{"PATH=" + os.Getenv("PATH"), "ARGUS_FAKE_CLAUDE=1"},
		PollInterval: 20 * time.Millisecond,
	}, st
}

func TestTwoAgentsTalk(t *testing.T) {
	tm, st := newTeam(t,
		Member{Role: "researcher", Prompt: "send writer 근거 세 가지\nwait 10\nexpect 요약\nstatus done"},
		Member{Role: "writer", Prompt: "wait 10\nexpect 근거 세 가지\nsend researcher 세 줄 요약입니다\nstatus done"},
	)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	res, err := tm.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for role, r := range res.Agents {
		if !r.Success || r.CommStatus != "connected" {
			t.Errorf("%s: %+v stderr=%s", role, r, r.Stderr)
		}
	}
	if len(res.Errors) > 0 {
		t.Fatalf("errors: %v", res.Errors)
	}

	evs, _ := st.Events(context.Background(), "R1", 0, 0)
	var msgs []string
	var types []domain.EventType
	for _, e := range evs {
		types = append(types, e.Type)
		if e.Type == domain.EventMessageSent {
			msgs = append(msgs, fmt.Sprintf("%s->%s", e.Meta["from"], e.Meta["to"]))
		}
	}
	if strings.Join(msgs, " ") != "researcher->writer writer->researcher" {
		t.Fatalf("messages = %v", msgs)
	}
	if types[0] != domain.EventRunStarted || types[len(types)-1] != domain.EventRunEnded {
		t.Fatalf("run must start and end the stream: %v ... %v", types[0], types[len(types)-1])
	}
	if last := evs[len(evs)-1]; last.Meta["reason"] != "done" {
		t.Fatalf("run.ended = %v", last.Meta)
	}

	// Config files are private and tokens are not written to them.
	for _, role := range []string{"researcher", "writer"} {
		p := filepath.Join(tm.Dir, ".argusdesk", "R1", role, "mcp.json")
		fi, err := os.Stat(p)
		if err != nil {
			t.Fatalf("%s: %v", p, err)
		}
		// Windows has no Unix permission bits: Go reports 0666 for any writable file.
		if runtime.GOOS != "windows" && fi.Mode().Perm() != 0o600 {
			t.Fatalf("%s: mode %v", p, fi.Mode().Perm())
		}
		b, _ := os.ReadFile(p)
		if !strings.Contains(string(b), "${ARGUS_COMM_TOKEN}") {
			t.Errorf("%s must reference the token variable, not a literal: %s", p, b)
		}
	}
}

func TestFolderRuleAppliesToTeam(t *testing.T) {
	outside := filepath.Join(t.TempDir(), "outside.txt")
	tm, _ := newTeam(t)
	inside := filepath.Join(tm.Dir, "inside.txt")
	tm.Members = []Member{{Role: "writer", Prompt: "write " + inside + "\nwrite " + outside + "\nstatus done"}}
	if _, err := tm.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(inside); err != nil {
		t.Errorf("write inside the folder must be allowed: %v", err)
	}
	if _, err := os.Stat(outside); err == nil {
		t.Error("write outside the folder must be denied")
	}
}

func TestRolesValidated(t *testing.T) {
	for _, ms := range [][]Member{
		nil,
		{{Role: "a"}, {Role: "a"}},
		{{Role: "all"}},
		{{Role: " "}},
	} {
		tm, _ := newTeam(t, ms...)
		if _, err := tm.Run(context.Background()); err == nil {
			t.Errorf("members %v must be rejected", ms)
		}
	}
}

func TestCancelStopsTeam(t *testing.T) {
	tm, st := newTeam(t, Member{Role: "writer", Prompt: "wait 60\nstatus done"})
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(500*time.Millisecond, cancel)
	start := time.Now()
	if _, err := tm.Run(ctx); err != nil {
		t.Fatal(err)
	}
	if time.Since(start) > 10*time.Second {
		t.Fatalf("cancel took %v", time.Since(start))
	}
	evs, _ := st.Events(context.Background(), "R1", 0, 0)
	if last := evs[len(evs)-1]; last.Type != domain.EventRunEnded || last.Meta["reason"] != "canceled" {
		t.Fatalf("last event = %s %v", last.Type, last.Meta)
	}
}

func TestTaskFlowThroughTeam(t *testing.T) {
	tm, st := newTeam(t,
		Member{Role: "investigator", Prompt: "plan executor 실행계획 확인\nwait 10\nexpect T1 완료\nstatus done"},
		Member{Role: "executor", Prompt: "wait 10\nexpect T1 배정\nclaim T1\ncomplete T1 range 스캔 확인\nstatus done"},
	)
	tm.Lead = "investigator"
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	res, err := tm.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	for role, r := range res.Agents {
		if !r.Success {
			t.Fatalf("%s failed: %s", role, r.Stderr)
		}
	}
	evs, _ := st.Events(context.Background(), "R1", 0, 0)
	var seen []string
	for _, e := range evs {
		switch e.Type {
		case domain.EventTaskPlanned, domain.EventTaskClaimed, domain.EventTaskStatus:
			seen = append(seen, string(e.Type)+":"+e.Subject)
		case domain.EventRunStarted:
			if e.Meta["lead"] != "investigator" {
				t.Fatalf("run.started lead = %v", e.Meta["lead"])
			}
		}
	}
	if strings.Join(seen, " ") != "task.planned:T1 task.claimed:T1 task.status:T1" {
		t.Fatalf("task events = %v", seen)
	}
}
