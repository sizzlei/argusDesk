// Package storetest holds the behaviour every store.Store must have. Each
// implementation's tests call Run so Mem and SQLite stay interchangeable.
package storetest

import (
	"bytes"
	"context"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

// Run checks ordering, filtering, limits and payload round-trips.
func Run(t *testing.T, s store.Store) {
	t.Helper()
	ctx := context.Background()

	var ids []string
	for i, run := range []string{"a", "b", "a", "a"} {
		e := domain.NewEvent(domain.EventMessageSent, run, "agent_x", "", map[string]any{"i": float64(i), "to": "writer"})
		e.Payload = []byte("본문 " + run)
		got, err := s.AppendEvent(ctx, e)
		if err != nil {
			t.Fatalf("append %d: %v", i, err)
		}
		if got.Seq != int64(i+1) {
			t.Fatalf("seq = %d, want %d", got.Seq, i+1)
		}
		ids = append(ids, got.ID)
	}

	all, err := s.Events(ctx, "", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(all) != 4 {
		t.Fatalf("all = %d, want 4", len(all))
	}
	for i, e := range all {
		if e.ID != ids[i] || e.Seq != int64(i+1) {
			t.Fatalf("order broken at %d", i)
		}
	}

	runA, _ := s.Events(ctx, "a", 0, 0)
	if len(runA) != 3 {
		t.Fatalf("run a = %d, want 3", len(runA))
	}
	if !bytes.Equal(runA[0].Payload, []byte("본문 a")) {
		t.Fatalf("payload = %q", runA[0].Payload)
	}
	if runA[0].Meta["to"] != "writer" || runA[0].Type != domain.EventMessageSent || runA[0].Actor != "agent_x" {
		t.Fatalf("fields not preserved: %+v", runA[0])
	}

	after, _ := s.Events(ctx, "a", 1, 1)
	if len(after) != 1 || after[0].Seq != 3 {
		t.Fatalf("after/limit = %+v", after)
	}

	empty := domain.NewEvent(domain.EventRunStarted, "c", "system", "", nil)
	got, err := s.AppendEvent(ctx, empty)
	if err != nil {
		t.Fatal(err)
	}
	back, _ := s.Events(ctx, "c", 0, 0)
	if len(back) != 1 || back[0].ID != got.ID || len(back[0].Payload) != 0 {
		t.Fatalf("event without payload: %+v", back)
	}
}
