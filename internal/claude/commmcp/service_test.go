package commmcp

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

func newService(t *testing.T) (*Service, *store.Mem) {
	t.Helper()
	st := store.NewMem()
	return &Service{
		Pub:               event.New(st),
		Events:            st,
		Roles:             func(string) []string { return []string{"lead", "researcher", "writer"} },
		LeadOnlyBroadcast: true,
	}, st
}

var (
	lead       = Identity{AgentID: "ag_lead", Role: "lead", RunID: "run1"}
	researcher = Identity{AgentID: "ag_r", Role: "researcher", RunID: "run1"}
	writer     = Identity{AgentID: "ag_w", Role: "writer", RunID: "run1"}
)

func TestSendAndInbox(t *testing.T) {
	s, st := newService(t)
	ctx := context.Background()

	id1, err := s.Send(ctx, researcher, "writer", "실행계획 요약입니다")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := s.Send(ctx, lead, "all", "T4 기준 변경"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Send(ctx, writer, "researcher", "받았어요"); err != nil {
		t.Fatal(err)
	}
	if _, err := s.Send(ctx, researcher, "board", "slowlog_top3.txt 올림"); err != nil {
		t.Fatal(err)
	}

	in, err := s.Inbox(ctx, writer, "", 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(in) != 3 { // dm from researcher, broadcast from lead, board post
		t.Fatalf("writer inbox = %d: %+v", len(in), in)
	}
	if in[0].ID != id1 || in[0].From != "researcher" || in[0].Text != "실행계획 요약입니다" || in[0].Kind != "dm" {
		t.Fatalf("first message = %+v", in[0])
	}
	for _, m := range in {
		if m.From == "writer" {
			t.Fatal("own messages must not appear in inbox")
		}
	}

	after, _ := s.Inbox(ctx, writer, id1, 0)
	if len(after) != 2 {
		t.Fatalf("since filter = %d", len(after))
	}
	one, _ := s.Inbox(ctx, writer, "", 1)
	if len(one) != 1 {
		t.Fatalf("limit = %d", len(one))
	}
	if _, err := s.Inbox(ctx, writer, "nope", 0); err == nil {
		t.Fatal("unknown since must error")
	}

	// Routing metadata is plaintext meta, the body is payload (encrypted by disk stores).
	evs, _ := st.Events(ctx, "run1", 0, 1)
	if evs[0].Meta["to"] != "writer" || evs[0].Meta["kind"] != "dm" || strings.Contains(evs[0].Meta["to"].(string), "요약") {
		t.Fatalf("meta = %+v", evs[0].Meta)
	}
	if evs[0].Actor != "ag_r" {
		t.Fatalf("actor = %s", evs[0].Actor)
	}
}

func TestSendRules(t *testing.T) {
	s, _ := newService(t)
	ctx := context.Background()
	if _, err := s.Send(ctx, researcher, "all", "x"); err != ErrBroadcastNotAllowed {
		t.Fatalf("non-lead broadcast: %v", err)
	}
	if _, err := s.Send(ctx, researcher, "coder", "x"); err == nil {
		t.Fatal("unknown role must fail")
	}
}

func TestReportStatus(t *testing.T) {
	s, st := newService(t)
	ctx := context.Background()
	if err := s.ReportStatus(ctx, writer, "waiting", "researcher 답 대기"); err != nil {
		t.Fatal(err)
	}
	if err := s.ReportStatus(ctx, writer, "sleeping", ""); err == nil {
		t.Fatal("invalid state must fail")
	}
	evs, _ := st.Events(ctx, "run1", 0, 0)
	if len(evs) != 1 || evs[0].Type != domain.EventAgentState || evs[0].Meta["to"] != "waiting" || string(evs[0].Payload) != "researcher 답 대기" {
		t.Fatalf("events = %+v", evs)
	}
}

func TestRegistry(t *testing.T) {
	r := NewRegistry()
	tok, err := r.Issue(researcher)
	if err != nil {
		t.Fatal(err)
	}
	if len(tok) < 40 {
		t.Fatalf("token too short: %d", len(tok))
	}
	if id, ok := r.Lookup(tok); !ok || id != researcher {
		t.Fatal("lookup failed")
	}
	if _, ok := r.Lookup(tok + "x"); ok {
		t.Fatal("wrong token accepted")
	}
	r.RevokeAgent("ag_r")
	if _, ok := r.Lookup(tok); ok {
		t.Fatal("revoked token accepted")
	}
	if _, err := r.Issue(Identity{AgentID: "a"}); err == nil {
		t.Fatal("incomplete identity must fail")
	}
}

func TestWaitInbox(t *testing.T) {
	s, st := newService(t)
	s.PollInterval = 10 * time.Millisecond
	ctx := context.Background()

	start := time.Now()
	got, err := s.WaitInbox(ctx, writer, "", 0, 1)
	if err != nil || len(got) != 0 || time.Since(start) < 900*time.Millisecond {
		t.Fatalf("empty wait: %v %v after %v", got, err, time.Since(start))
	}

	go func() {
		time.Sleep(50 * time.Millisecond)
		s.Send(ctx, researcher, "writer", "늦게 온 메시지")
	}()
	start = time.Now()
	got, err = s.WaitInbox(ctx, writer, "", 0, 5)
	if err != nil || len(got) != 1 || got[0].Text != "늦게 온 메시지" || time.Since(start) > 2*time.Second {
		t.Fatalf("wait: %v %v after %v", got, err, time.Since(start))
	}

	// since skips what was already read, so the next wait blocks again.
	start = time.Now()
	got, _ = s.WaitInbox(ctx, writer, got[0].ID, 0, 1)
	if len(got) != 0 || time.Since(start) < 900*time.Millisecond {
		t.Fatalf("since wait: %v", got)
	}

	evs, _ := st.Events(ctx, "run1", 0, 0)
	var waiting int
	for _, e := range evs {
		if e.Type == domain.EventAgentState && e.Meta["to"] == "waiting" && e.Meta["via"] == "read_inbox" {
			waiting++
		}
	}
	if waiting != 3 {
		t.Fatalf("waiting states = %d, want 3", waiting)
	}

	ctx2, cancel := context.WithCancel(ctx)
	cancel()
	if _, err := s.WaitInbox(ctx2, lead, "", 0, 5); err == nil {
		t.Fatal("cancelled wait must return an error")
	}
}
