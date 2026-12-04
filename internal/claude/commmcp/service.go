package commmcp

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/base64"
	"errors"
	"fmt"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Identity is who is calling. It comes from the bearer token the agent got
// at spawn time, never from tool arguments.
type Identity struct {
	AgentID string
	Role    string
	RunID   string
}

// Registry maps per-agent bearer tokens to identities.
type Registry struct {
	mu     sync.RWMutex
	tokens map[string]Identity
}

func NewRegistry() *Registry { return &Registry{tokens: map[string]Identity{}} }

// Issue creates a token for an agent. Pass it to the agent process as the
// ARGUS_COMM_TOKEN environment variable only.
func (r *Registry) Issue(id Identity) (string, error) {
	if id.AgentID == "" || id.Role == "" || id.RunID == "" {
		return "", errors.New("commmcp: identity needs agent, role and run")
	}
	var b [32]byte
	if _, err := rand.Read(b[:]); err != nil {
		return "", err
	}
	tok := base64.RawURLEncoding.EncodeToString(b[:])
	r.mu.Lock()
	r.tokens[tok] = id
	r.mu.Unlock()
	return tok, nil
}

// Lookup returns the identity for a token. Comparison is constant-time per
// candidate so response timing does not leak token prefixes.
func (r *Registry) Lookup(token string) (Identity, bool) {
	r.mu.RLock()
	defer r.mu.RUnlock()
	var found Identity
	ok := false
	for t, id := range r.tokens {
		if subtle.ConstantTimeCompare([]byte(t), []byte(token)) == 1 {
			found, ok = id, true
		}
	}
	return found, ok
}

// Revoke invalidates a token (agent exited or was stopped).
func (r *Registry) Revoke(token string) {
	r.mu.Lock()
	delete(r.tokens, token)
	r.mu.Unlock()
}

// RevokeAgent invalidates every token of an agent.
func (r *Registry) RevokeAgent(agentID string) {
	r.mu.Lock()
	for t, id := range r.tokens {
		if id.AgentID == agentID {
			delete(r.tokens, t)
		}
	}
	r.mu.Unlock()
}

// Publisher is satisfied by *event.Bus.
type Publisher interface {
	Publish(ctx context.Context, e domain.Event) (domain.Event, error)
}

// EventReader is satisfied by store.Store.
type EventReader interface {
	Events(ctx context.Context, runID string, afterSeq int64, limit int) ([]domain.Event, error)
}

// Service implements the tool behaviour independent of the MCP transport.
type Service struct {
	Pub               Publisher
	Events            EventReader
	Roles             func(runID string) []string // roles present in a run
	LeadOnlyBroadcast bool
	LeadRole          string   // role allowed to broadcast; "" = DefaultLead
	Asker             Asker    // answers ask_user; nil = the agent is told to assume
	Approver          Approver // answers approval_prompt; nil denies everything
	PollInterval      time.Duration
	taskMu            sync.Mutex // serializes task changes (fold, check, publish) // read_inbox wait polling; default 300ms
}

// MaxWaitSeconds caps read_inbox wait_seconds.
const MaxWaitSeconds = 60

// WaitInbox is Inbox that, when nothing new is there yet, keeps checking
// for up to waitSeconds. While it waits the agent shows as waiting.
func (s *Service) WaitInbox(ctx context.Context, id Identity, since string, limit, waitSeconds int) ([]InboxMessage, error) {
	msgs, err := s.Inbox(ctx, id, since, limit)
	if err != nil || len(msgs) > 0 || waitSeconds <= 0 {
		return msgs, err
	}
	if waitSeconds > MaxWaitSeconds {
		waitSeconds = MaxWaitSeconds
	}
	every := s.PollInterval
	if every <= 0 {
		every = 300 * time.Millisecond
	}
	s.publishState(ctx, id, domain.AgentWaiting)
	defer s.publishState(context.WithoutCancel(ctx), id, domain.AgentThinking)

	deadline := time.NewTimer(time.Duration(waitSeconds) * time.Second)
	defer deadline.Stop()
	tick := time.NewTicker(every)
	defer tick.Stop()
	for {
		select {
		case <-ctx.Done():
			return nil, ctx.Err()
		case <-deadline.C:
			return nil, nil
		case <-tick.C:
			if msgs, err = s.Inbox(ctx, id, since, limit); err != nil || len(msgs) > 0 {
				return msgs, err
			}
		}
	}
}

func (s *Service) publishState(ctx context.Context, id Identity, st domain.AgentState) {
	e := domain.NewEvent(domain.EventAgentState, id.RunID, id.AgentID, "", map[string]any{"role": id.Role, "to": string(st), "via": "read_inbox"})
	_, _ = s.Pub.Publish(ctx, e)
}

// InboxMessage is what read_inbox returns.
type InboxMessage struct {
	ID   string `json:"id"`
	From string `json:"from"`
	Kind string `json:"kind"`
	Text string `json:"text"`
	At   string `json:"at"`
}

// Send validates and publishes a message.sent event. The body travels in
// the encrypted payload; only routing metadata is plaintext.
func (s *Service) Send(ctx context.Context, id Identity, to, text string) (string, error) {
	if err := ValidateSend(id.Role, to, text, s.Roles(id.RunID), s.LeadOnlyBroadcast, s.LeadRole); err != nil {
		return "", err
	}
	kind := domain.MessageDM
	switch to {
	case ToAll:
		kind = domain.MessageBroadcast
	case ToBoard:
		kind = domain.MessageBoard
	}
	e := domain.NewEvent(domain.EventMessageSent, id.RunID, id.AgentID, "", map[string]any{
		"from": id.Role, "to": to, "kind": string(kind),
	})
	e.Payload = []byte(text)
	e, err := s.Pub.Publish(ctx, e)
	if err != nil {
		return "", fmt.Errorf("메시지를 저장하지 못했습니다: %w", err)
	}
	return e.ID, nil
}

// Inbox returns messages for the caller's role: direct messages, broadcasts
// and board posts from others, oldest first, after the message `since`.
func (s *Service) Inbox(ctx context.Context, id Identity, since string, limit int) ([]InboxMessage, error) {
	if limit <= 0 {
		limit = 20
	}
	if limit > 100 {
		limit = 100
	}
	events, err := s.Events.Events(ctx, id.RunID, 0, 0)
	if err != nil {
		return nil, err
	}
	start := 0
	if since != "" {
		start = -1
		for i, e := range events {
			if e.ID == since {
				start = i + 1
				break
			}
		}
		if start < 0 {
			return nil, fmt.Errorf("since에 해당하는 메시지 %q가 없습니다. since 없이 다시 부르세요", since)
		}
	}
	var out []InboxMessage
	for _, e := range events[start:] {
		if e.Type != domain.EventMessageSent {
			continue
		}
		from, _ := e.Meta["from"].(string)
		to, _ := e.Meta["to"].(string)
		kind, _ := e.Meta["kind"].(string)
		if from == id.Role || (to != id.Role && to != ToAll && to != ToBoard) {
			continue
		}
		out = append(out, InboxMessage{ID: e.ID, From: from, Kind: kind, Text: string(e.Payload), At: e.At.UTC().Format(time.RFC3339)})
		if len(out) == limit {
			break
		}
	}
	return out, nil
}

// ReportStatus records an agent.state event. The free-text note is a
// payload (encrypted), the state itself is metadata.
func (s *Service) ReportStatus(ctx context.Context, id Identity, state, note string) error {
	switch domain.AgentState(state) {
	case domain.AgentThinking, domain.AgentWaiting, domain.AgentDone:
	default:
		return fmt.Errorf("state는 thinking, waiting, done 중 하나여야 합니다 (받은 값: %q)", state)
	}
	e := domain.NewEvent(domain.EventAgentState, id.RunID, id.AgentID, "", map[string]any{"role": id.Role, "to": state})
	if note != "" {
		e.Payload = []byte(note)
	}
	_, err := s.Pub.Publish(ctx, e)
	return err
}
