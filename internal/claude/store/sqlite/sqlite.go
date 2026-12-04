// Package sqlite is the personal-mode store: one SQLite file in WAL mode.
// Event payloads are sealed with a per-scope data key (per project, or
// "global" for events whose run has no project yet), and data keys are
// stored wrapped by the master key. Plaintext bodies never reach disk.
package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"net/url"
	"os"
	"path/filepath"
	"sync"
	"time"

	_ "modernc.org/sqlite" // registers the "sqlite" driver (pure Go, no cgo)

	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/store"
)

const globalScope = "global"

var _ store.Store = (*Store)(nil)

// Store implements store.Store on SQLite.
type Store struct {
	db     *sql.DB
	path   string
	master crypto.Key

	mu       sync.Mutex
	byScope  map[string]dataKey // active key per scope
	byID     map[string]crypto.Key
	appendMu sync.Mutex // serialises writers so Seq follows append order
}

type dataKey struct {
	id  string
	key crypto.Key
}

// Options for Open.
type Options struct {
	BusyTimeoutMS int // default 5000
}

// Open creates or opens the database at path and applies migrations.
func Open(path string, master crypto.Key, opt Options) (*Store, error) {
	if opt.BusyTimeoutMS <= 0 {
		opt.BusyTimeoutMS = 5000
	}
	if err := os.MkdirAll(filepath.Dir(path), 0o700); err != nil {
		return nil, err
	}
	q := url.Values{}
	q.Add("_pragma", fmt.Sprintf("busy_timeout(%d)", opt.BusyTimeoutMS))
	q.Add("_pragma", "journal_mode(WAL)")
	q.Add("_pragma", "foreign_keys(1)")
	q.Add("_pragma", "synchronous(NORMAL)")
	q.Set("_txlock", "immediate")
	db, err := sql.Open("sqlite", "file:"+path+"?"+q.Encode())
	if err != nil {
		return nil, err
	}
	s := &Store{db: db, path: path, master: master, byScope: map[string]dataKey{}, byID: map[string]crypto.Key{}}
	if err := s.migrate(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	if err := s.checkMaster(context.Background()); err != nil {
		db.Close()
		return nil, err
	}
	// The DB holds wrapped keys and ciphertext only, but keep it private.
	_ = os.Chmod(path, 0o600)
	return s, nil
}

// ErrWrongMasterKey means the database was written with a different master
// key. Nothing can be read or added until the original key is supplied.
var ErrWrongMasterKey = errors.New("이 DB를 만들 때 쓴 마스터 키와 다릅니다 (ARGUSDESK_CLAUDE_DATA_KEY 확인)")

// checkMaster unwraps one stored data key so a wrong master key fails at
// Open instead of at the first read or write.
func (s *Store) checkMaster(ctx context.Context) error {
	var id string
	var wrapped []byte
	err := s.db.QueryRowContext(ctx, `SELECT id, wrapped FROM data_keys ORDER BY created_at LIMIT 1`).Scan(&id, &wrapped)
	if errors.Is(err, sql.ErrNoRows) {
		return nil // new database
	}
	if err != nil {
		return err
	}
	if _, err := crypto.UnwrapKey(s.master, wrapped, []byte(id)); err != nil {
		return fmt.Errorf("sqlite: %w", ErrWrongMasterKey)
	}
	return nil
}

// Close closes the database.
func (s *Store) Close() error { return s.db.Close() }

func (s *Store) migrate(ctx context.Context) error {
	if _, err := s.db.ExecContext(ctx, `CREATE TABLE IF NOT EXISTS schema_version (version INTEGER NOT NULL)`); err != nil {
		return err
	}
	var v int
	err := s.db.QueryRowContext(ctx, `SELECT version FROM schema_version`).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		if _, err := s.db.ExecContext(ctx, `INSERT INTO schema_version (version) VALUES (0)`); err != nil {
			return err
		}
	} else if err != nil {
		return err
	}
	for i := v; i < len(migrations); i++ {
		tx, err := s.db.BeginTx(ctx, nil)
		if err != nil {
			return err
		}
		if _, err := tx.ExecContext(ctx, migrations[i]); err != nil {
			tx.Rollback()
			return fmt.Errorf("sqlite: migration %d: %w", i+1, err)
		}
		if _, err := tx.ExecContext(ctx, `UPDATE schema_version SET version = ?`, i+1); err != nil {
			tx.Rollback()
			return err
		}
		if err := tx.Commit(); err != nil {
			return err
		}
	}
	return nil
}

// AppendEvent seals the payload, stores the event and returns it with Seq.
func (s *Store) AppendEvent(ctx context.Context, e domain.Event) (domain.Event, error) {
	if e.ID == "" {
		e.ID = domain.NewID()
	}
	if e.At.IsZero() {
		e.At = time.Now().UTC()
	}
	meta := e.Meta
	if meta == nil {
		meta = map[string]any{}
	}
	metaJSON, err := json.Marshal(meta)
	if err != nil {
		return e, fmt.Errorf("sqlite: meta: %w", err)
	}

	var keyID sql.NullString
	var sealed []byte
	if len(e.Payload) > 0 {
		dk, err := s.activeKey(ctx, s.scopeOf(ctx, e.RunID))
		if err != nil {
			return e, err
		}
		if sealed, err = crypto.Seal(dk.key, e.Payload, []byte(e.ID)); err != nil {
			return e, err
		}
		keyID = sql.NullString{String: dk.id, Valid: true}
	}

	s.appendMu.Lock()
	defer s.appendMu.Unlock()
	res, err := s.db.ExecContext(ctx,
		`INSERT INTO events (id, run_id, type, actor, subject, meta_json, key_id, payload_enc, at)
		 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		e.ID, e.RunID, string(e.Type), e.Actor, e.Subject, string(metaJSON), keyID, sealed, e.At.UnixMilli())
	if err != nil {
		return e, err
	}
	if e.Seq, err = res.LastInsertId(); err != nil {
		return e, err
	}
	return e, nil
}

// Events returns decrypted events of a run (or all runs) after afterSeq.
func (s *Store) Events(ctx context.Context, runID string, afterSeq int64, limit int) ([]domain.Event, error) {
	query := `SELECT seq, id, run_id, type, actor, subject, meta_json, key_id, payload_enc, at FROM events WHERE seq > ?`
	args := []any{afterSeq}
	if runID != "" {
		query += ` AND run_id = ?`
		args = append(args, runID)
	}
	query += ` ORDER BY seq`
	if limit > 0 {
		query += ` LIMIT ?`
		args = append(args, limit)
	}
	rows, err := s.db.QueryContext(ctx, query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()

	type raw struct {
		e      domain.Event
		meta   string
		keyID  sql.NullString
		sealed []byte
		at     int64
	}
	var raws []raw
	for rows.Next() {
		var r raw
		var typ string
		if err := rows.Scan(&r.e.Seq, &r.e.ID, &r.e.RunID, &typ, &r.e.Actor, &r.e.Subject, &r.meta, &r.keyID, &r.sealed, &r.at); err != nil {
			return nil, err
		}
		r.e.Type = domain.EventType(typ)
		raws = append(raws, r)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	rows.Close() // release the connection before key lookups

	out := make([]domain.Event, 0, len(raws))
	for _, r := range raws {
		e := r.e
		e.At = time.UnixMilli(r.at).UTC()
		if err := json.Unmarshal([]byte(r.meta), &e.Meta); err != nil {
			return nil, fmt.Errorf("sqlite: event %s meta: %w", e.ID, err)
		}
		if r.keyID.Valid {
			k, err := s.keyByID(ctx, r.keyID.String)
			if err != nil {
				return nil, err
			}
			if e.Payload, err = crypto.Open(k, r.sealed, []byte(e.ID)); err != nil {
				return nil, fmt.Errorf("sqlite: event %s: %w", e.ID, err)
			}
		}
		out = append(out, e)
	}
	return out, nil
}

// scopeOf maps a run to its project so each project gets its own data key.
// Runs not yet in the runs table (Phase 0 prototype) use the global scope.
func (s *Store) scopeOf(ctx context.Context, runID string) string {
	if runID == "" {
		return globalScope
	}
	var project string
	if err := s.db.QueryRowContext(ctx, `SELECT project_id FROM runs WHERE id = ?`, runID).Scan(&project); err != nil || project == "" {
		return globalScope
	}
	return project
}

func (s *Store) activeKey(ctx context.Context, scope string) (dataKey, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if dk, ok := s.byScope[scope]; ok {
		return dk, nil
	}
	var id string
	var wrapped []byte
	err := s.db.QueryRowContext(ctx,
		`SELECT id, wrapped FROM data_keys WHERE scope = ? AND retired_at IS NULL ORDER BY created_at DESC LIMIT 1`, scope).
		Scan(&id, &wrapped)
	switch {
	case err == nil:
		k, err := crypto.UnwrapKey(s.master, wrapped, []byte(id))
		if err != nil {
			return dataKey{}, fmt.Errorf("sqlite: data key %s cannot be unwrapped (wrong master key?): %w", id, err)
		}
		dk := dataKey{id: id, key: k}
		s.byScope[scope], s.byID[id] = dk, k
		return dk, nil
	case errors.Is(err, sql.ErrNoRows):
		k, err := crypto.NewKey()
		if err != nil {
			return dataKey{}, err
		}
		id = "dk_" + domain.NewID()
		if wrapped, err = crypto.WrapKey(s.master, k, []byte(id)); err != nil {
			return dataKey{}, err
		}
		if _, err := s.db.ExecContext(ctx,
			`INSERT INTO data_keys (id, scope, wrapped, created_at) VALUES (?, ?, ?, ?)`,
			id, scope, wrapped, time.Now().UnixMilli()); err != nil {
			return dataKey{}, err
		}
		dk := dataKey{id: id, key: k}
		s.byScope[scope], s.byID[id] = dk, k
		return dk, nil
	default:
		return dataKey{}, err
	}
}

func (s *Store) keyByID(ctx context.Context, id string) (crypto.Key, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if k, ok := s.byID[id]; ok {
		return k, nil
	}
	var wrapped []byte
	if err := s.db.QueryRowContext(ctx, `SELECT wrapped FROM data_keys WHERE id = ?`, id).Scan(&wrapped); err != nil {
		return crypto.Key{}, fmt.Errorf("sqlite: data key %s: %w", id, err)
	}
	k, err := crypto.UnwrapKey(s.master, wrapped, []byte(id))
	if err != nil {
		return crypto.Key{}, fmt.Errorf("sqlite: data key %s cannot be unwrapped (wrong master key?): %w", id, err)
	}
	s.byID[id] = k
	return k, nil
}
