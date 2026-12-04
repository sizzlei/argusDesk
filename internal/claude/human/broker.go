// Package human is where agents wait for a person: approvals for gated
// tools and ask_user questions. A request blocks the agent's tool call
// until the user answers in the app, the timeout passes or the run stops.
package human

import (
	"context"
	"errors"
	"sort"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
)

// Kind of request.
type Kind string

const (
	KindGate Kind = "gate"
	KindAsk  Kind = "ask"
)

// Request is something waiting for the user. It carries no tool input or
// question text: those live in encrypted events, and Requests go to the OS
// notifier, which shows on the lock screen.
type Request struct {
	ID    string    `json:"id"`
	Kind  Kind      `json:"kind"`
	RunID string    `json:"runId"`
	Role  string    `json:"role"`
	Tool  string    `json:"tool,omitempty"` // gate
	Risk  string    `json:"risk,omitempty"` // gate
	At    time.Time `json:"at"`
}

// Answer from the user.
type Answer struct {
	Approve bool   // gate
	Text    string // gate: note to the agent; ask: the answer
}

// DefaultTimeout is how long an agent waits for a person.
const DefaultTimeout = 10 * time.Minute

// ErrNotPending is returned when answering something that is not waiting.
var ErrNotPending = errors.New("이미 처리됐거나 기다리는 요청이 아닙니다")

// Broker matches requests with answers. Safe for concurrent use.
type Broker struct {
	Timeout time.Duration
	// OnRequest is called (in its own goroutine) for every new request,
	// e.g. to show an OS notification. It must not block for long.
	OnRequest func(Request)

	mu      sync.Mutex
	pending map[string]*waiter
}

type waiter struct {
	req Request
	ch  chan Answer
}

func (b *Broker) timeout() time.Duration {
	b.mu.Lock()
	defer b.mu.Unlock()
	if b.Timeout > 0 {
		return b.Timeout
	}
	return DefaultTimeout
}

// SetTimeout changes how long new requests wait (settings screen).
func (b *Broker) SetTimeout(d time.Duration) {
	b.mu.Lock()
	b.Timeout = d
	b.mu.Unlock()
}

func (b *Broker) wait(ctx context.Context, req Request) (Answer, bool, error) {
	w := &waiter{req: req, ch: make(chan Answer, 1)}
	b.mu.Lock()
	if b.pending == nil {
		b.pending = map[string]*waiter{}
	}
	b.pending[req.ID] = w
	b.mu.Unlock()
	defer func() {
		b.mu.Lock()
		delete(b.pending, req.ID)
		b.mu.Unlock()
	}()
	if b.OnRequest != nil {
		go b.OnRequest(req)
	}
	t := time.NewTimer(b.timeout())
	defer t.Stop()
	select {
	case a := <-w.ch:
		return a, true, nil
	case <-t.C:
		return Answer{}, false, nil
	case <-ctx.Done():
		return Answer{}, false, ctx.Err()
	}
}

// Human is a commmcp.HumanFunc: it waits for the user's approval.
func (b *Broker) Human(ctx context.Context, id commmcp.Identity, req commmcp.PermissionRequest, risk gate.Risk) (bool, string, error) {
	if req.GateID == "" {
		return false, "", errors.New("human: gate request without an id")
	}
	a, answered, err := b.wait(ctx, Request{
		ID: req.GateID, Kind: KindGate, RunID: id.RunID, Role: id.Role,
		Tool: req.ToolName, Risk: string(risk), At: time.Now().UTC(),
	})
	if err != nil {
		return false, "Run이 멈춰 승인을 받지 못했습니다", nil
	}
	if !answered {
		return false, "제한 시간 안에 승인이 없어 거절했습니다. 이 작업 없이 진행하거나 리드에게 알리세요", nil
	}
	return a.Approve, a.Text, nil
}

// Ask is a commmcp.Asker: it waits for the user's answer to a question.
func (b *Broker) Ask(ctx context.Context, id commmcp.Identity, askID, _ string, _ []string) (string, bool, error) {
	a, answered, err := b.wait(ctx, Request{ID: askID, Kind: KindAsk, RunID: id.RunID, Role: id.Role, At: time.Now().UTC()})
	if err != nil || !answered {
		return "", false, err
	}
	return a.Text, true, nil
}

// Resolve answers a pending request.
func (b *Broker) Resolve(id string, a Answer) error {
	b.mu.Lock()
	w, ok := b.pending[id]
	if ok {
		delete(b.pending, id) // a second answer must not be accepted
	}
	b.mu.Unlock()
	if !ok {
		return ErrNotPending
	}
	w.ch <- a
	return nil
}

// Pending lists waiting requests, oldest first.
func (b *Broker) Pending() []Request {
	b.mu.Lock()
	defer b.mu.Unlock()
	out := make([]Request, 0, len(b.pending))
	for _, w := range b.pending {
		out = append(out, w.req)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].At.Before(out[j].At) })
	return out
}
