package human

import (
	"context"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

var lead = commmcp.Identity{AgentID: "ag_l", Role: "lead", RunID: "R"}

func waitPending(t *testing.T, b *Broker, n int) []Request {
	t.Helper()
	for i := 0; i < 200; i++ {
		if p := b.Pending(); len(p) == n {
			return p
		}
		time.Sleep(5 * time.Millisecond)
	}
	t.Fatalf("pending never reached %d (now %d)", n, len(b.Pending()))
	return nil
}

func TestApproveAndReject(t *testing.T) {
	var mu sync.Mutex
	var notified []Request
	b := &Broker{OnRequest: func(r Request) { mu.Lock(); notified = append(notified, r); mu.Unlock() }}
	ctx := context.Background()

	type res struct {
		ok   bool
		note string
	}
	out := make(chan res, 2)
	go func() {
		ok, note, _ := b.Human(ctx, lead, commmcp.PermissionRequest{ToolName: "Write", GateID: "G1"}, gate.RiskLow)
		out <- res{ok, note}
	}()
	p := waitPending(t, b, 1)
	if p[0].ID != "G1" || p[0].Tool != "Write" || p[0].Kind != KindGate {
		t.Fatalf("pending = %+v", p[0])
	}
	if err := b.Resolve("G1", Answer{Approve: true}); err != nil {
		t.Fatal(err)
	}
	if r := <-out; !r.ok {
		t.Fatalf("approve: %+v", r)
	}
	if err := b.Resolve("G1", Answer{Approve: true}); err != ErrNotPending {
		t.Fatalf("second resolve = %v", err)
	}

	go func() {
		ok, note, _ := b.Human(ctx, lead, commmcp.PermissionRequest{ToolName: "Bash", GateID: "G2"}, gate.RiskHigh)
		out <- res{ok, note}
	}()
	waitPending(t, b, 1)
	b.Resolve("G2", Answer{Approve: false, Text: "운영 DB는 안 됩니다"})
	if r := <-out; r.ok || r.note != "운영 DB는 안 됩니다" {
		t.Fatalf("reject: %+v", r)
	}
	time.Sleep(20 * time.Millisecond)
	mu.Lock()
	defer mu.Unlock()
	if len(notified) != 2 {
		t.Fatalf("notified %d times", len(notified))
	}
}

func TestTimeoutAndCancel(t *testing.T) {
	b := &Broker{Timeout: 50 * time.Millisecond}
	ok, note, err := b.Human(context.Background(), lead, commmcp.PermissionRequest{ToolName: "Write", GateID: "G"}, gate.RiskLow)
	if ok || err != nil || !strings.Contains(note, "제한 시간") {
		t.Fatalf("timeout: %v %q %v", ok, note, err)
	}
	if len(b.Pending()) != 0 {
		t.Fatal("timed-out request must not stay pending")
	}

	b.Timeout = time.Minute
	ctx, cancel := context.WithCancel(context.Background())
	time.AfterFunc(30*time.Millisecond, cancel)
	ans, answered, err := b.Ask(ctx, lead, "A", "q", nil)
	if answered || err == nil || ans != "" {
		t.Fatalf("cancel: %q %v %v", ans, answered, err)
	}
}

func TestAskUserThroughService(t *testing.T) {
	st := store.NewMem()
	b := &Broker{}
	svc := &commmcp.Service{
		Pub: event.New(st), Events: st, Asker: b,
		Roles: func(string) []string { return []string{"lead", "writer"} },
	}
	ctx := context.Background()
	if _, err := svc.AskUser(ctx, commmcp.Identity{AgentID: "w", Role: "writer", RunID: "R"}, "q", nil); err == nil {
		t.Fatal("only the lead may ask the user")
	}
	got := make(chan string, 1)
	go func() {
		a, _ := svc.AskUser(ctx, lead, "미사용 기준을 30일로 해도 될까요?", []string{"30일", "90일"})
		got <- a
	}()
	p := waitPending(t, b, 1)
	b.Resolve(p[0].ID, Answer{Text: "90일"})
	if a := <-got; a != "90일" {
		t.Fatalf("answer = %q", a)
	}

	evs, _ := st.Events(ctx, "R", 0, 0)
	var types []string
	for _, e := range evs {
		types = append(types, string(e.Type))
		if e.Type == domain.EventUserAsked && !strings.Contains(string(e.Payload), "30일") {
			t.Fatalf("question must be in the payload: %s", e.Payload)
		}
	}
	if strings.Join(types, " ") != "user.asked user.answered" {
		t.Fatalf("events = %v", types)
	}

	// Without an answer the agent is told to assume, not left hanging.
	b.Timeout = 30 * time.Millisecond
	if a, err := svc.AskUser(ctx, lead, "q", nil); err != nil || a != commmcp.NoAnswer {
		t.Fatalf("timeout answer = %q %v", a, err)
	}
}
