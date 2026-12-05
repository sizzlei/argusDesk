// Package feed turns events into what the UI shows. It is the only place
// that decides which decrypted text leaves the core: message bodies, agent
// output, gate notes and task titles/summaries do; tool inputs and results
// do not (they can hold file contents and SQL, and the HUD only needs the
// tool name).
//
// The Wails layer calls Since for the first screen (and after a restart)
// and Watch for live updates, so the UI never misses an event: it reads
// history up to a seq, then follows the bus from there.
package feed

import (
	"context"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
)

// Item is one row for the UI (JSON goes to the frontend as-is).
type Item struct {
	Seq     int64          `json:"seq"`
	ID      string         `json:"id"`
	RunID   string         `json:"runId"`
	Type    string         `json:"type"`
	Actor   string         `json:"actor"`
	Role    string         `json:"role,omitempty"`
	Subject string         `json:"subject,omitempty"`
	At      time.Time      `json:"at"`
	Meta    map[string]any `json:"meta,omitempty"`
	Text    string         `json:"text,omitempty"`
	Cut     bool           `json:"cut,omitempty"` // Text was shortened
}

// withText lists the event types whose payload the UI may show.
var withText = map[domain.EventType]bool{
	domain.EventRunQueued:     true, // run title while it waits
	domain.EventRunStarted:    true, // run title (the user's goal)
	domain.EventRunEnded:      true, // why a run failed to start
	domain.EventTaskPlanned:   true, // {"title","done_when"}
	domain.EventTaskStatus:    true, // the completion summary
	domain.EventMessageSent:   true,
	domain.EventAgentOutput:   true,
	domain.EventGateRequested: true, // what will run: the person approving must see it
	domain.EventGateDecided:   true, // the reason given to the model
	domain.EventAgentState:    true, // report_status note
	domain.EventUserAsked:     true,
	domain.EventUserAnswered:  true,
	domain.EventChatStarted:   true, // chat title
	domain.EventChatTurn:      true, // the user's message, or why a turn failed
	domain.EventChatRoutine:   true, // the daily message
}

// MaxText caps text sent to the UI per item.
const MaxText = 8000

// MaxGateText is the cap for approval requests: the person approving must
// be able to read the whole file or command, so it is much larger.
const MaxGateText = 500_000

// FromEvent converts one event.
func FromEvent(e domain.Event) Item {
	it := Item{
		Seq: e.Seq, ID: e.ID, RunID: e.RunID, Type: string(e.Type), Actor: e.Actor,
		Subject: e.Subject, At: e.At, Meta: e.Meta,
	}
	if r, ok := e.Meta["role"].(string); ok {
		it.Role = r
	} else if r, ok := e.Meta["from"].(string); ok {
		it.Role = r
	}
	if withText[e.Type] && len(e.Payload) > 0 {
		limit := MaxText
		if e.Type == domain.EventGateRequested {
			limit = MaxGateText
		}
		t := []rune(string(e.Payload))
		if len(t) > limit {
			t = append(t[:limit], '…')
			it.Cut = true
		}
		it.Text = string(t)
	}
	return it
}

// EventReader is satisfied by store.Store.
type EventReader interface {
	Events(ctx context.Context, runID string, afterSeq int64, limit int) ([]domain.Event, error)
}

// Feed reads history from the store and live events from the bus.
type Feed struct {
	Store EventReader
	Bus   *event.Bus
}

// Since returns items after afterSeq ("" runID = every run).
func (f *Feed) Since(ctx context.Context, runID string, afterSeq int64, limit int) ([]Item, error) {
	evs, err := f.Store.Events(ctx, runID, afterSeq, limit)
	if err != nil {
		return nil, err
	}
	out := make([]Item, len(evs))
	for i, e := range evs {
		out[i] = FromEvent(e)
	}
	return out, nil
}

// Watch calls fn for every new event of runID ("" = all) until stop is
// called. Delivery is in publish order on one goroutine. If fn is too slow
// the bus drops events for this watcher (Bus.Dropped goes up); the UI keeps
// its last seq and calls Since to fill in, which is always safe because
// items are keyed by seq.
func (f *Feed) Watch(runID string, fn func(Item)) (stop func()) {
	var filter event.Filter
	if runID != "" {
		filter = event.ForRun(runID)
	}
	ch, unsub := f.Bus.Subscribe(1024, filter)
	done := make(chan struct{})
	go func() {
		defer close(done)
		for e := range ch {
			fn(FromEvent(e))
		}
	}()
	return func() {
		unsub()
		<-done
	}
}
