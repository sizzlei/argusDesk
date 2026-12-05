package domain

import (
	"crypto/rand"
	"encoding/binary"
	"strings"
	"time"
)

// EventType names follow docs/data-model.md.
type EventType string

const (
	EventProjectCreated EventType = "project.created"
	EventRunQueued      EventType = "run.queued" // waiting for a free slot
	EventRunStarted     EventType = "run.started"
	EventRunEnded       EventType = "run.ended"
	EventRunBudget      EventType = "run.budget" // budget warning or overrun
	EventAgentSpawned   EventType = "agent.spawned"
	EventAgentExited    EventType = "agent.exited"
	EventAgentState     EventType = "agent.state"
	EventAgentTokens    EventType = "agent.tokens"
	EventAgentOutput    EventType = "agent.output" // assistant text, payload only
	EventTaskPlanned    EventType = "task.planned"
	EventTaskClaimed    EventType = "task.claimed"
	EventTaskStatus     EventType = "task.status"
	EventMessageSent    EventType = "message.sent"
	EventArtifactPosted EventType = "artifact.posted"
	EventToolCalled     EventType = "tool.called"
	EventToolResult     EventType = "tool.result"
	EventGateRequested  EventType = "gate.requested"
	EventGateDecided    EventType = "gate.decided"
	EventUserAsked      EventType = "user.asked"
	EventUserAnswered   EventType = "user.answered"
	// 1:1 chats on the roof (RunID = chat id, "chat_..."): kept apart from
	// run.* so a chat is never drawn as a project.
	EventChatStarted EventType = "chat.started" // payload: title
	EventChatTurn    EventType = "chat.turn"    // meta state start|end; start payload: the user's message
	EventChatEnded   EventType = "chat.ended"   // the user closed the chat
	EventChatSaved   EventType = "chat.saved"   // meta path (a routine's answer written to a file) or error
	EventChatRoutine EventType = "chat.routine" // meta at, payload the daily message; or meta off
	// A project handed over from a ticket (the cargo lift): its result was
	// put on the ticket as an internal note. Meta: ticket.
	EventRunHandoff EventType = "run.handoff"
)

// Event is the single source of truth. Meta is plaintext metadata (token
// counts, states, names). Payload is the sensitive body; stores encrypt it
// before writing and callers must not put secrets in Meta.
type Event struct {
	Seq     int64 // assigned by the store, 0 before persistence
	ID      string
	RunID   string
	Type    EventType
	Actor   string // agent id, "user" or "system"
	Subject string // what the event is about (task id, message id ...)
	Meta    map[string]any
	Payload []byte
	At      time.Time
}

// NewEvent fills ID and timestamp.
func NewEvent(t EventType, runID, actor, subject string, meta map[string]any) Event {
	now := time.Now().UTC()
	return Event{ID: NewIDAt(now), RunID: runID, Type: t, Actor: actor, Subject: subject, Meta: meta, At: now}
}

// crockford is the ULID alphabet (no I, L, O, U).
const crockford = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

// NewID returns a 26-character, time-sortable ID in ULID layout
// (48-bit millisecond timestamp + 80 random bits, Crockford base32).
func NewID() string { return NewIDAt(time.Now()) }

// NewIDAt is NewID with an explicit time, for deterministic ordering in tests.
func NewIDAt(t time.Time) string {
	var b [16]byte
	ms := uint64(t.UnixMilli())
	binary.BigEndian.PutUint16(b[0:2], uint16(ms>>32))
	binary.BigEndian.PutUint32(b[2:6], uint32(ms))
	if _, err := rand.Read(b[6:]); err != nil {
		panic("domain: crypto/rand failed: " + err.Error())
	}
	return encodeBase32(b)
}

func encodeBase32(b [16]byte) string {
	// 128 bits -> 26 chars; the first char carries only 3 bits.
	var sb strings.Builder
	sb.Grow(26)
	hi := binary.BigEndian.Uint64(b[0:8])
	lo := binary.BigEndian.Uint64(b[8:16])
	for i := 25; i >= 0; i-- {
		shift := uint(i * 5)
		var v uint64
		switch {
		case shift >= 64:
			v = hi >> (shift - 64)
		case shift+5 > 64:
			v = (lo >> shift) | (hi << (64 - shift))
		default:
			v = lo >> shift
		}
		sb.WriteByte(crockford[v&31])
	}
	return sb.String()
}

// BudgetTokens is what budgets count: uncached input, cache writes and
// output. Cache reads are left out: they are cheap and would dwarf the
// rest (one long session reads the same context hundreds of times).
func BudgetTokens(in, cacheWrite, out int64) int64 { return in + cacheWrite + out }

// TokensOf reads BudgetTokens from agent.tokens meta. Meta numbers are
// int64 when published and float64 after a JSON round trip.
func TokensOf(meta map[string]any) int64 {
	n := func(k string) int64 {
		switch v := meta[k].(type) {
		case int64:
			return v
		case int:
			return int64(v)
		case float64:
			return int64(v)
		}
		return 0
	}
	return BudgetTokens(n("in"), n("cache_write"), n("out"))
}
