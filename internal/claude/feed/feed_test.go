package feed

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

func ev(t domain.EventType, run string, meta map[string]any, payload string) domain.Event {
	e := domain.NewEvent(t, run, "ag_1", "", meta)
	if payload != "" {
		e.Payload = []byte(payload)
	}
	return e
}

func TestOnlyAllowedTextReachesUI(t *testing.T) {
	msg := FromEvent(ev(domain.EventMessageSent, "R", map[string]any{"from": "researcher", "to": "writer"}, "안녕"))
	if msg.Text != "안녕" || msg.Role != "researcher" {
		t.Fatalf("message item = %+v", msg)
	}
	tool := FromEvent(ev(domain.EventToolCalled, "R", map[string]any{"role": "writer", "tool": "Write"}, `{"content":"secret file body"}`))
	if tool.Text != "" || tool.Meta["tool"] != "Write" || tool.Role != "writer" {
		t.Fatalf("tool input must not reach the UI: %+v", tool)
	}
	res := FromEvent(ev(domain.EventToolResult, "R", map[string]any{"role": "writer"}, "SELECT * FROM users"))
	if res.Text != "" {
		t.Fatal("tool result must not reach the UI")
	}
	long := FromEvent(ev(domain.EventAgentOutput, "R", nil, strings.Repeat("가", MaxText+10)))
	if n := len([]rune(long.Text)); n != MaxText+1 {
		t.Fatalf("long text = %d runes, want cap+ellipsis", n)
	}
}

func TestSinceThenWatch(t *testing.T) {
	st := store.NewMem()
	bus := event.New(st)
	defer bus.Close()
	f := &Feed{Store: st, Bus: bus}
	ctx := context.Background()

	bus.Publish(ctx, ev(domain.EventMessageSent, "R", map[string]any{"from": "a"}, "first"))
	bus.Publish(ctx, ev(domain.EventMessageSent, "OTHER", map[string]any{"from": "a"}, "other run"))

	hist, err := f.Since(ctx, "R", 0, 0)
	if err != nil || len(hist) != 1 || hist[0].Text != "first" || hist[0].Seq != 1 {
		t.Fatalf("history = %+v %v", hist, err)
	}

	got := make(chan Item, 4)
	stop := f.Watch("R", func(it Item) { got <- it })
	bus.Publish(ctx, ev(domain.EventMessageSent, "OTHER", nil, "skip"))
	bus.Publish(ctx, ev(domain.EventAgentOutput, "R", map[string]any{"role": "a"}, "live"))
	select {
	case it := <-got:
		if it.Text != "live" || it.Seq != 4 {
			t.Fatalf("live item = %+v", it)
		}
	case <-time.After(2 * time.Second):
		t.Fatal("no live item")
	}
	stop()
	stop() // calling stop twice is safe
}

func TestGateTextIsNotCut(t *testing.T) {
	big := strings.Repeat("가", MaxText*3)
	e := domain.NewEvent(domain.EventGateRequested, "r", "a", "g", nil)
	e.Payload = []byte(big)
	if it := FromEvent(e); it.Text != big || it.Cut {
		t.Fatalf("gate text cut: %d runes, cut=%v", len([]rune(it.Text)), it.Cut)
	}
	m := domain.NewEvent(domain.EventMessageSent, "r", "a", "", nil)
	m.Payload = []byte(big)
	if it := FromEvent(m); !it.Cut || len([]rune(it.Text)) != MaxText+1 {
		t.Fatalf("message must be cut: cut=%v", it.Cut)
	}
}
