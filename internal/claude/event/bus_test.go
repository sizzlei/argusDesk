package event

import (
	"context"
	"errors"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

type countingSink struct{ seq int64 }

func (s *countingSink) AppendEvent(_ context.Context, e domain.Event) (domain.Event, error) {
	s.seq++
	e.Seq = s.seq
	return e, nil
}

type failingSink struct{}

func (failingSink) AppendEvent(_ context.Context, e domain.Event) (domain.Event, error) {
	return e, errors.New("disk full")
}

func TestPublishPersistsThenDelivers(t *testing.T) {
	b := New(&countingSink{})
	ch, cancel := b.Subscribe(4, nil)
	defer cancel()

	got, err := b.Publish(context.Background(), domain.NewEvent(domain.EventRunStarted, "run1", "system", "", nil))
	if err != nil {
		t.Fatal(err)
	}
	if got.Seq != 1 {
		t.Fatalf("seq = %d, want 1", got.Seq)
	}
	if e := <-ch; e.Seq != 1 {
		t.Fatalf("delivered seq = %d", e.Seq)
	}
}

func TestSinkErrorStopsDelivery(t *testing.T) {
	b := New(failingSink{})
	ch, cancel := b.Subscribe(1, nil)
	defer cancel()
	if _, err := b.Publish(context.Background(), domain.NewEvent(domain.EventRunStarted, "r", "system", "", nil)); err == nil {
		t.Fatal("expected sink error")
	}
	select {
	case e := <-ch:
		t.Fatalf("unexpected delivery %v", e.Type)
	default:
	}
}

func TestFilterAndDrop(t *testing.T) {
	b := New(nil)
	ch, cancel := b.Subscribe(1, ForRun("a"))
	defer cancel()
	ctx := context.Background()
	b.Publish(ctx, domain.NewEvent(domain.EventAgentState, "b", "x", "", nil)) // filtered out
	b.Publish(ctx, domain.NewEvent(domain.EventAgentState, "a", "x", "", nil)) // delivered
	b.Publish(ctx, domain.NewEvent(domain.EventAgentState, "a", "x", "", nil)) // buffer full -> dropped
	if e := <-ch; e.RunID != "a" {
		t.Fatalf("got run %s", e.RunID)
	}
	if b.Dropped() != 1 {
		t.Fatalf("dropped = %d, want 1", b.Dropped())
	}
}

func TestCloseClosesSubscribers(t *testing.T) {
	b := New(nil)
	ch, cancel := b.Subscribe(1, nil)
	b.Close()
	if _, ok := <-ch; ok {
		t.Fatal("channel should be closed")
	}
	cancel() // must not panic after Close
	if _, err := b.Publish(context.Background(), domain.Event{}); !errors.Is(err, ErrClosed) {
		t.Fatalf("err = %v, want ErrClosed", err)
	}
}
