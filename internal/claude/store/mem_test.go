package store_test

import (
	"context"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/store"
	"github.com/sizzlei/argusDesk/internal/claude/store/storetest"
)

var (
	_ store.Store = (*store.Mem)(nil)
	_ event.Sink  = (*store.Mem)(nil)
)

func TestMemContract(t *testing.T) { storetest.Run(t, store.NewMem()) }

func TestMemCopiesPayload(t *testing.T) {
	m := store.NewMem()
	p := []byte("body")
	m.AppendEvent(context.Background(), domain.Event{RunID: "r", Payload: p})
	p[0] = 'X'
	got, _ := m.Events(context.Background(), "r", 0, 0)
	if string(got[0].Payload) != "body" {
		t.Fatal("store must not alias caller memory")
	}
}
