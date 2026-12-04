// Package store defines persistence. Phase 0 adds a SQLite implementation
// (internal/store/sqlite) behind the same interface; the in-memory Mem
// store here is for tests and for running the core without a database.
//
// Implementations that write to disk must encrypt Event.Payload and message
// bodies with internal/crypto before writing (see docs/data-model.md).
package store

import (
	"context"
	"sync"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Store is what the core needs from persistence. It grows as phases land.
type Store interface {
	// AppendEvent assigns Seq and persists the event (append-only).
	AppendEvent(ctx context.Context, e domain.Event) (domain.Event, error)
	// Events returns events of one run with Seq > afterSeq, oldest first.
	// runID "" means all runs. limit <= 0 means no limit.
	Events(ctx context.Context, runID string, afterSeq int64, limit int) ([]domain.Event, error)
	Close() error
}

// Mem is an in-memory Store. Safe for concurrent use.
type Mem struct {
	mu     sync.RWMutex
	seq    int64
	events []domain.Event
}

// NewMem returns an empty in-memory store.
func NewMem() *Mem { return &Mem{} }

func (m *Mem) AppendEvent(_ context.Context, e domain.Event) (domain.Event, error) {
	m.mu.Lock()
	defer m.mu.Unlock()
	m.seq++
	e.Seq = m.seq
	e.Payload = append([]byte(nil), e.Payload...)
	m.events = append(m.events, e)
	return e, nil
}

func (m *Mem) Events(_ context.Context, runID string, afterSeq int64, limit int) ([]domain.Event, error) {
	m.mu.RLock()
	defer m.mu.RUnlock()
	var out []domain.Event
	for _, e := range m.events {
		if e.Seq <= afterSeq || (runID != "" && e.RunID != runID) {
			continue
		}
		e.Payload = append([]byte(nil), e.Payload...)
		out = append(out, e)
		if limit > 0 && len(out) == limit {
			break
		}
	}
	return out, nil
}

func (m *Mem) Close() error { return nil }
