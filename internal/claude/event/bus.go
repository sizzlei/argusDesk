// Package event is the in-process event bus. Every state change in
// ArgusClaude is published here; the bus first hands the event to a Sink
// (the store, which assigns Seq and persists it) and then fans it out to
// subscribers such as the UI bridge and the notifier.
package event

import (
	"context"
	"errors"
	"sync"
	"sync/atomic"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Sink persists an event and returns it with Seq assigned.
type Sink interface {
	AppendEvent(ctx context.Context, e domain.Event) (domain.Event, error)
}

// Filter decides whether a subscriber wants an event. Nil means all.
type Filter func(domain.Event) bool

// ErrClosed is returned by Publish after Close.
var ErrClosed = errors.New("event: bus closed")

type subscriber struct {
	ch     chan domain.Event
	filter Filter
}

// Bus is safe for concurrent use.
type Bus struct {
	sink    Sink
	mu      sync.RWMutex
	subs    map[int]*subscriber
	next    int
	closed  bool
	dropped atomic.Int64
}

// New returns a bus that persists through sink. sink may be nil in tests.
func New(sink Sink) *Bus {
	return &Bus{sink: sink, subs: map[int]*subscriber{}}
}

// Publish persists the event, then delivers it to every matching subscriber.
// Delivery never blocks the publisher: a subscriber whose buffer is full
// misses the event and Dropped() goes up. Subscribers that must not miss
// anything (replay) read from the store instead.
func (b *Bus) Publish(ctx context.Context, e domain.Event) (domain.Event, error) {
	b.mu.RLock()
	closed := b.closed
	b.mu.RUnlock()
	if closed {
		return e, ErrClosed
	}
	if b.sink != nil {
		var err error
		if e, err = b.sink.AppendEvent(ctx, e); err != nil {
			return e, err
		}
	}
	b.mu.RLock()
	defer b.mu.RUnlock()
	if b.closed { // closed while persisting; channels may already be closed
		return e, ErrClosed
	}
	for _, s := range b.subs {
		if s.filter != nil && !s.filter(e) {
			continue
		}
		select {
		case s.ch <- e:
		default:
			b.dropped.Add(1)
		}
	}
	return e, nil
}

// Subscribe returns a channel of events and a cancel function.
func (b *Bus) Subscribe(buffer int, f Filter) (<-chan domain.Event, func()) {
	if buffer < 1 {
		buffer = 1
	}
	b.mu.Lock()
	defer b.mu.Unlock()
	id := b.next
	b.next++
	s := &subscriber{ch: make(chan domain.Event, buffer), filter: f}
	b.subs[id] = s
	var once sync.Once
	return s.ch, func() {
		once.Do(func() {
			b.mu.Lock()
			defer b.mu.Unlock()
			if _, ok := b.subs[id]; ok {
				delete(b.subs, id)
				close(s.ch)
			}
		})
	}
}

// Dropped reports how many deliveries were skipped because a subscriber
// was too slow.
func (b *Bus) Dropped() int64 { return b.dropped.Load() }

// Close stops the bus and closes every subscriber channel.
func (b *Bus) Close() {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.closed {
		return
	}
	b.closed = true
	for id, s := range b.subs {
		close(s.ch)
		delete(b.subs, id)
	}
}

// ForRun returns a filter for one run's events.
func ForRun(runID string) Filter {
	return func(e domain.Event) bool { return e.RunID == runID }
}
