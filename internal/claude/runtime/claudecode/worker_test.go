package claudecode

import (
	"context"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strconv"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// The test binary doubles as a fake `claude`: when ARGUS_FAKE_CLAUDE is set
// it prints a fixture as stream-json and exits, instead of running tests.
func TestMain(m *testing.M) {
	if os.Getenv("ARGUS_FAKE_CLAUDE") == "1" {
		os.Exit(fakeClaude())
	}
	os.Exit(m.Run())
}

func fakeClaude() int {
	if out := os.Getenv("ARGUS_FAKE_ARGS_OUT"); out != "" {
		_ = os.WriteFile(out, []byte(strings.Join(os.Args[1:], "\n")), 0o600)
	}
	if os.Getenv("ARGUS_COMM_TOKEN") == "" {
		fmt.Fprintln(os.Stderr, "no token")
		return 3
	}
	if f := os.Getenv("ARGUS_FAKE_FIXTURE"); f != "" {
		b, err := os.ReadFile(f)
		if err != nil {
			fmt.Fprintln(os.Stderr, err)
			return 4
		}
		os.Stdout.Write(b)
	}
	fmt.Fprintln(os.Stderr, "fake stderr line")
	if os.Getenv("ARGUS_FAKE_HANG") == "1" {
		time.Sleep(time.Minute)
	}
	code, _ := strconv.Atoi(os.Getenv("ARGUS_FAKE_EXIT"))
	return code
}

type recorder struct {
	mu     sync.Mutex
	events []domain.Event
}

func (r *recorder) Publish(_ context.Context, e domain.Event) (domain.Event, error) {
	r.mu.Lock()
	defer r.mu.Unlock()
	e.Seq = int64(len(r.events) + 1)
	r.events = append(r.events, e)
	return e, nil
}

func (r *recorder) types() []domain.EventType {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []domain.EventType
	for _, e := range r.events {
		out = append(out, e.Type)
	}
	return out
}

// typesNoLive skips live token estimates, which depend on usage fields.
func (r *recorder) typesNoLive() []domain.EventType {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []domain.EventType
	for _, e := range r.events {
		if e.Type == domain.EventAgentTokens && e.Meta["live"] == true {
			continue
		}
		out = append(out, e.Type)
	}
	return out
}

func (r *recorder) find(t domain.EventType) []domain.Event {
	r.mu.Lock()
	defer r.mu.Unlock()
	var out []domain.Event
	for _, e := range r.events {
		if e.Type == t {
			out = append(out, e)
		}
	}
	return out
}

func fakeWorker(t *testing.T, fixture string, env ...string) (*Worker, *recorder, string) {
	t.Helper()
	self, err := os.Executable()
	if err != nil {
		t.Fatal(err)
	}
	dir := t.TempDir()
	argsOut := filepath.Join(dir, "args.txt")
	fx := ""
	if fixture != "" {
		fx, _ = filepath.Abs(filepath.Join("testdata", fixture))
	}
	rec := &recorder{}
	w := &Worker{
		RunID: "R1", AgentID: "A1", Role: "researcher", Pub: rec,
		BaseEnv: []string{"PATH=" + os.Getenv("PATH"), "HOME=" + dir},
		Spec: Spec{
			Bin: self, Prompt: "go", MCPConfigPath: filepath.Join(dir, "mcp.json"), WorkDir: dir,
			Env: append([]string{
				"ARGUS_FAKE_CLAUDE=1", "ARGUS_FAKE_FIXTURE=" + fx, "ARGUS_FAKE_ARGS_OUT=" + argsOut,
				"ARGUS_COMM_TOKEN=secret-token-value",
			}, env...),
		},
		StopGrace: 300 * time.Millisecond,
	}
	return w, rec, argsOut
}

func TestWorkerMapsStreamToEvents(t *testing.T) {
	w, rec, argsOut := fakeWorker(t, "stream_basic.jsonl")
	res, err := w.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !res.Success || res.SessionID != "sess-1" || res.CommStatus != "connected" || res.Text != "보냈습니다." {
		t.Fatalf("result = %+v", res)
	}
	if res.InputTokens != 900 || res.OutputTokens != 150 || res.Turns != 3 || res.BadLines != 1 || res.ExitCode != 0 {
		t.Fatalf("result numbers = %+v", res)
	}

	want := []domain.EventType{
		domain.EventAgentSpawned,
		domain.EventAgentState,  // init -> thinking
		domain.EventAgentOutput, // text
		domain.EventToolCalled,  // send_message
		domain.EventToolResult,
		domain.EventToolCalled, // Write
		domain.EventToolResult,
		domain.EventAgentTokens,
		domain.EventAgentOutput, // final result
		domain.EventAgentState,  // done
		domain.EventAgentExited,
	}
	if got := rec.typesNoLive(); !slices.Equal(got, want) {
		t.Fatalf("event types\n got  %v\n want %v", got, want)
	}

	calls := rec.find(domain.EventToolCalled)
	if calls[0].Meta["tool"] != "mcp__argus-comm__send_message" || calls[0].Subject != "toolu_1" {
		t.Errorf("tool.called meta = %v subject %q", calls[0].Meta, calls[0].Subject)
	}
	if !strings.Contains(string(calls[0].Payload), "초안 근거") {
		t.Errorf("tool input must travel in the payload: %s", calls[0].Payload)
	}
	results := rec.find(domain.EventToolResult)
	if results[1].Meta["tool"] != "Write" || results[1].Meta["ok"] != false {
		t.Errorf("tool.result meta = %v", results[1].Meta)
	}
	exited := rec.find(domain.EventAgentExited)[0]
	if exited.Meta["reason"] != "ok" || exited.Payload != nil {
		t.Errorf("agent.exited = %v payload %q", exited.Meta, exited.Payload)
	}
	if st := rec.find(domain.EventAgentState); st[len(st)-1].Meta["to"] != "done" {
		t.Errorf("last state = %v", st[len(st)-1].Meta)
	}

	// The token travels only through the environment.
	args, _ := os.ReadFile(argsOut)
	if strings.Contains(string(args), "secret-token-value") {
		t.Error("token leaked into argv")
	}
	for _, e := range rec.events {
		for _, v := range e.Meta {
			if s, ok := v.(string); ok && strings.Contains(s, "secret-token-value") {
				t.Errorf("token leaked into meta of %s", e.Type)
			}
		}
	}
}

func TestWorkerReportsFailureWithoutResult(t *testing.T) {
	w, rec, _ := fakeWorker(t, "", "ARGUS_FAKE_EXIT=2")
	res, err := w.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res.Success || res.HasResult || res.ExitCode != 2 || !strings.Contains(res.Stderr, "fake stderr") {
		t.Fatalf("result = %+v", res)
	}
	exited := rec.find(domain.EventAgentExited)[0]
	if exited.Meta["reason"] != "no_result" || exited.Meta["code"] != 2 || !strings.Contains(string(exited.Payload), "fake stderr") {
		t.Errorf("agent.exited = %v payload %q", exited.Meta, exited.Payload)
	}
}

func TestWorkerSeesCommFailure(t *testing.T) {
	w, rec, _ := fakeWorker(t, "stream_comm_failed.jsonl", "ARGUS_FAKE_EXIT=1")
	res, err := w.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if res.CommStatus != "failed" || res.Success || !res.HasResult {
		t.Fatalf("result = %+v", res)
	}
	if st := rec.find(domain.EventAgentState)[0]; st.Meta["comm"] != "failed" {
		t.Errorf("init state meta = %v", st.Meta)
	}
	if rec.find(domain.EventAgentExited)[0].Meta["reason"] != "error" {
		t.Error("failed result must exit with reason error")
	}
}

func TestWorkerStopsOnCancel(t *testing.T) {
	w, rec, _ := fakeWorker(t, "stream_comm_failed.jsonl", "ARGUS_FAKE_HANG=1")
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(200*time.Millisecond, cancel)
	start := time.Now()
	res, err := w.Run(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if took := time.Since(start); took > 5*time.Second {
		t.Fatalf("cancel took %v", took)
	}
	if !res.Canceled {
		t.Fatalf("result = %+v", res)
	}
	if rec.find(domain.EventAgentExited)[0].Meta["reason"] != "canceled" {
		t.Error("reason must be canceled")
	}
}

func TestWorkerTee(t *testing.T) {
	w, _, _ := fakeWorker(t, "stream_basic.jsonl")
	var sb strings.Builder
	w.Tee = &sb
	if _, err := w.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(sb.String(), "not json at all") {
		t.Error("tee must receive raw lines, including bad ones")
	}
}

func TestTailBuffer(t *testing.T) {
	b := &tailBuffer{max: 4}
	b.Write([]byte("abc"))
	b.Write([]byte("def"))
	if b.String() != "cdef" {
		t.Fatalf("got %q", b.String())
	}
}

// stream_real_2_1_170.jsonl is trimmed from a real `argusclaude -probe` run
// on Claude Code 2.1.170 (paths and account details removed). It pins the
// shapes we depend on: init reports argus-comm as "pending", unknown line
// types (rate_limit_event, system/thinking_tokens) and thinking blocks
// appear, tool_result content is either a string or a block list.
func TestWorkerRealStream(t *testing.T) {
	w, rec, _ := fakeWorker(t, "stream_real_2_1_170.jsonl")
	res, err := w.Run(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if !res.Success || res.BadLines != 0 || res.CommStatus != "pending" || res.Model != "claude-opus-4-8[1m]" {
		t.Fatalf("result = %+v", res)
	}
	if res.InputTokens != 5164 || res.OutputTokens != 3474 || res.CacheWrite != 45326 || res.CacheRead != 148978 {
		t.Fatalf("tokens = %+v", res)
	}
	calls := rec.find(domain.EventToolCalled)
	if len(calls) != 4 {
		t.Fatalf("tool.called = %d, want 4 (ToolSearch, send, Write, status)", len(calls))
	}
	byTool := map[string]bool{}
	for _, e := range rec.find(domain.EventToolResult) {
		byTool[e.Meta["tool"].(string)] = e.Meta["ok"].(bool)
	}
	if !byTool["mcp__argus-comm__send_message"] || byTool["Write"] || !byTool["ToolSearch"] {
		t.Fatalf("tool results = %v", byTool)
	}
	if outs := rec.find(domain.EventAgentOutput); len(outs) != 2 {
		t.Fatalf("agent.output = %d, want 2 (text + final result; thinking is skipped)", len(outs))
	}
}

func TestResultNotRepeatedWhenSameAsLastText(t *testing.T) {
	rec := &recorder{}
	w := &Worker{Role: "r", Pub: rec}
	var res Result
	pub := func(ty domain.EventType, s string, m map[string]any, p []byte) {
		rec.Publish(context.Background(), domain.Event{Type: ty, Subject: s, Meta: m, Payload: p})
	}
	names := map[string]string{}
	w.handle(Line{Type: "assistant", Message: &Message{Content: []Block{{Type: "text", Text: "요약입니다"}}}}, &res, names, pub)
	w.handle(Line{Type: "result", Subtype: "success", Result: "요약입니다\n"}, &res, names, pub)
	if n := len(rec.find(domain.EventAgentOutput)); n != 1 {
		t.Fatalf("agent.output = %d, want 1", n)
	}
}

func TestLiveTokens(t *testing.T) {
	w, rec, _ := fakeWorker(t, "stream_real_2_1_170.jsonl")
	if _, err := w.Run(context.Background()); err != nil {
		t.Fatal(err)
	}
	var live []int64
	var final int64
	for _, e := range rec.find(domain.EventAgentTokens) {
		if e.Meta["live"] == true {
			live = append(live, domain.TokensOf(e.Meta))
		} else {
			final = domain.TokensOf(e.Meta)
		}
	}
	// msg_1: 4892 + 18208 + 2; msg_2 adds 2 + 23989 + 6. Lines repeating
	// msg_1 must not count twice; msg_3/4 add little and share a message
	// threshold only when new.
	if len(live) < 2 || live[0] != 4892+18208+2 || live[1] != live[0]+2+23989+6 {
		t.Fatalf("live = %v", live)
	}
	if !slices.IsSorted(live) {
		t.Fatalf("live estimate must only grow: %v", live)
	}
	if final != 5164+45326+3474 {
		t.Fatalf("final = %d", final)
	}
}
