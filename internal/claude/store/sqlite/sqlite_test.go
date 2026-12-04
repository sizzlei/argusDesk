package sqlite

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/store/storetest"
)

func newKey(t *testing.T) crypto.Key {
	t.Helper()
	k, err := crypto.NewKey()
	if err != nil {
		t.Fatal(err)
	}
	return k
}

func openTemp(t *testing.T, master crypto.Key) (*Store, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "argus.db")
	s, err := Open(path, master, Options{})
	if err != nil {
		t.Fatal(err)
	}
	return s, path
}

func TestContract(t *testing.T) {
	s, _ := openTemp(t, newKey(t))
	defer s.Close()
	storetest.Run(t, s)
}

func TestReopenKeepsEventsAndDecrypts(t *testing.T) {
	master := newKey(t)
	s, path := openTemp(t, master)
	bus := event.New(s)
	e := domain.NewEvent(domain.EventMessageSent, "run1", "agent_r", "", map[string]any{"to": "writer"})
	e.Payload = []byte("payment는 idx_created_at만 탑니다")
	if _, err := bus.Publish(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	bus.Close()
	s.Close()

	s2, err := Open(path, master, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	got, err := s2.Events(context.Background(), "run1", 0, 0)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 1 || !bytes.Equal(got[0].Payload, e.Payload) {
		t.Fatalf("after reopen: %+v", got)
	}
}

func TestNoPlaintextOnDisk(t *testing.T) {
	s, path := openTemp(t, newKey(t))
	secret := "SECRET-BODY-7f3k92qd"
	e := domain.NewEvent(domain.EventMessageSent, "run1", "a", "", nil)
	e.Payload = []byte(secret)
	if _, err := s.AppendEvent(context.Background(), e); err != nil {
		t.Fatal(err)
	}
	s.Close() // checkpoints WAL into the main file
	for _, f := range []string{path, path + "-wal", path + "-shm"} {
		b, err := os.ReadFile(f)
		if err != nil {
			continue
		}
		if bytes.Contains(b, []byte(secret)) {
			t.Fatalf("plaintext found in %s", filepath.Base(f))
		}
	}
}

func TestWrongMasterKeyFails(t *testing.T) {
	s, path := openTemp(t, newKey(t))
	e := domain.NewEvent(domain.EventMessageSent, "run1", "a", "", nil)
	e.Payload = []byte("x")
	s.AppendEvent(context.Background(), e)
	s.Close()

	if _, err := Open(path, newKey(t), Options{}); !errors.Is(err, ErrWrongMasterKey) {
		t.Fatalf("err = %v, want ErrWrongMasterKey at Open", err)
	}
}

func TestEventsAreAppendOnly(t *testing.T) {
	s, _ := openTemp(t, newKey(t))
	defer s.Close()
	s.AppendEvent(context.Background(), domain.NewEvent(domain.EventRunStarted, "r", "system", "", nil))
	if _, err := s.db.Exec(`UPDATE events SET actor = 'x'`); err == nil {
		t.Fatal("update must be rejected")
	}
	if _, err := s.db.Exec(`DELETE FROM events`); err == nil {
		t.Fatal("delete must be rejected")
	}
}

func TestPerProjectDataKeys(t *testing.T) {
	s, _ := openTemp(t, newKey(t))
	defer s.Close()
	ctx := context.Background()
	for _, stmt := range []string{
		`INSERT INTO projects (id, code, name, goal_enc, team, status, token_budget, owner_id, created_at) VALUES ('p1','EPIC-1','a',x'00','t','running',1,'me',0), ('p2','EPIC-2','b',x'00','t','running',1,'me',0)`,
		`INSERT INTO runs (id, project_id, started_at) VALUES ('r1','p1',0), ('r2','p2',0)`,
	} {
		if _, err := s.db.Exec(stmt); err != nil {
			t.Fatal(err)
		}
	}
	for _, run := range []string{"r1", "r2", "r1"} {
		e := domain.NewEvent(domain.EventMessageSent, run, "a", "", nil)
		e.Payload = []byte("x")
		if _, err := s.AppendEvent(ctx, e); err != nil {
			t.Fatal(err)
		}
	}
	var n int
	s.db.QueryRow(`SELECT COUNT(DISTINCT key_id) FROM events`).Scan(&n)
	if n != 2 {
		t.Fatalf("distinct data keys = %d, want 2 (one per project)", n)
	}
	var scopes int
	s.db.QueryRow(`SELECT COUNT(*) FROM data_keys WHERE scope IN ('p1','p2')`).Scan(&scopes)
	if scopes != 2 {
		t.Fatalf("data_keys for projects = %d", scopes)
	}
}

func TestTemplatesRoundTrip(t *testing.T) {
	key := newKey(t)
	s, path := openTemp(t, key)
	ctx := context.Background()
	if err := s.SaveTemplate(ctx, "a", []byte(`{"id":"a"}`)); err != nil {
		t.Fatal(err)
	}
	if err := s.SaveTemplate(ctx, "a", []byte(`{"id":"a","v":2}`)); err != nil {
		t.Fatal(err)
	}
	s.SaveTemplate(ctx, "b", []byte(`{}`))
	s.DeleteTemplate(ctx, "b")
	s.Close()

	s2, err := Open(path, key, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer s2.Close()
	got, err := s2.LoadTemplates(ctx)
	if err != nil || len(got) != 1 || string(got["a"]) != `{"id":"a","v":2}` {
		t.Fatalf("templates = %q %v", got, err)
	}
}

func TestSettingsStatsBackup(t *testing.T) {
	key := newKey(t)
	s, path := openTemp(t, key)
	ctx := context.Background()
	if _, ok, err := s.GetSetting(ctx, "app"); ok || err != nil {
		t.Fatalf("empty setting: %v %v", ok, err)
	}
	s.PutSetting(ctx, "app", `{"a":1}`)
	s.PutSetting(ctx, "app", `{"a":2}`)
	if v, ok, _ := s.GetSetting(ctx, "app"); !ok || v != `{"a":2}` {
		t.Fatalf("setting = %q", v)
	}
	e := domain.NewEvent(domain.EventRunStarted, "r1", "system", "", nil)
	e.Payload = []byte("백업에도 평문이 없어야 함")
	s.AppendEvent(ctx, e)

	st, err := s.Stats(ctx)
	if err != nil || st.Events != 1 || st.Runs != 1 || st.Bytes == 0 || st.Path != path {
		t.Fatalf("stats = %+v %v", st, err)
	}

	dest := filepath.Join(t.TempDir(), "b", "backup.db")
	if err := s.Backup(ctx, dest); err != nil {
		t.Fatal(err)
	}
	if err := s.Backup(ctx, dest); err == nil {
		t.Fatal("must not overwrite an existing backup")
	}
	raw, _ := os.ReadFile(dest)
	if bytes.Contains(raw, []byte("백업에도")) {
		t.Fatal("backup holds plaintext")
	}
	s.Close()
	b, err := Open(dest, key, Options{})
	if err != nil {
		t.Fatal(err)
	}
	defer b.Close()
	evs, _ := b.Events(ctx, "r1", 0, 0)
	if len(evs) != 1 || string(evs[0].Payload) != "백업에도 평문이 없어야 함" {
		t.Fatalf("backup did not decrypt: %v", evs)
	}
	if _, err := Open(dest, newKey(t), Options{}); err == nil {
		t.Fatal("backup must need the same master key")
	}
}
