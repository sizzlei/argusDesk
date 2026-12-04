package sqlite

import (
	"context"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// GetSetting returns a stored setting value.
func (s *Store) GetSetting(ctx context.Context, key string) (string, bool, error) {
	var v string
	err := s.db.QueryRowContext(ctx, `SELECT value FROM settings WHERE key = ?`, key).Scan(&v)
	if errors.Is(err, sql.ErrNoRows) {
		return "", false, nil
	}
	return v, err == nil, err
}

// PutSetting stores a setting value.
func (s *Store) PutSetting(ctx context.Context, key, value string) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`,
		key, value, time.Now().UnixMilli())
	return err
}

// ListSettings returns settings whose key starts with prefix.
func (s *Store) ListSettings(ctx context.Context, prefix string) (map[string]string, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT key, value FROM settings WHERE substr(key, 1, ?) = ?`, len(prefix), prefix)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string]string{}
	for rows.Next() {
		var k, v string
		if err := rows.Scan(&k, &v); err != nil {
			return nil, err
		}
		out[k] = v
	}
	return out, rows.Err()
}

// DeleteSetting removes a setting.
func (s *Store) DeleteSetting(ctx context.Context, key string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM settings WHERE key = ?`, key)
	return err
}

// Stats describes the database for the settings screen.
type Stats struct {
	Path      string `json:"path"`
	Bytes     int64  `json:"bytes"`    // main file
	WALBytes  int64  `json:"walBytes"` // -wal file
	Events    int64  `json:"events"`
	Runs      int64  `json:"runs"`
	DataKeys  int64  `json:"dataKeys"`
	Templates int64  `json:"templates"`
}

// Stats counts rows and measures files.
func (s *Store) Stats(ctx context.Context) (Stats, error) {
	st := Stats{Path: s.path}
	q := func(sqlText string, dst *int64) error { return s.db.QueryRowContext(ctx, sqlText).Scan(dst) }
	if err := q(`SELECT COUNT(*) FROM events`, &st.Events); err != nil {
		return st, err
	}
	if err := q(`SELECT COUNT(DISTINCT run_id) FROM events WHERE type = 'run.started'`, &st.Runs); err != nil {
		return st, err
	}
	if err := q(`SELECT COUNT(*) FROM data_keys`, &st.DataKeys); err != nil {
		return st, err
	}
	if err := q(`SELECT COUNT(*) FROM templates`, &st.Templates); err != nil {
		return st, err
	}
	if fi, err := os.Stat(s.path); err == nil {
		st.Bytes = fi.Size()
	}
	if fi, err := os.Stat(s.path + "-wal"); err == nil {
		st.WALBytes = fi.Size()
	}
	return st, nil
}

// Backup writes a consistent snapshot with VACUUM INTO. The copy holds the
// same wrapped keys and ciphertext as the original: it opens only with the
// same master key.
func (s *Store) Backup(ctx context.Context, dest string) error {
	if err := os.MkdirAll(filepath.Dir(dest), 0o700); err != nil {
		return err
	}
	if _, err := os.Stat(dest); err == nil {
		return errors.New("sqlite: backup file already exists: " + dest)
	}
	if _, err := s.db.ExecContext(ctx, `VACUUM INTO ?`, dest); err != nil {
		return err
	}
	return os.Chmod(dest, 0o600)
}

// EventsOfType returns events of one type at or after since, without
// payloads (meta only, nothing decrypted). Used for token totals.
func (s *Store) EventsOfType(ctx context.Context, typ domain.EventType, since time.Time) ([]domain.Event, error) {
	rows, err := s.db.QueryContext(ctx,
		`SELECT seq, id, run_id, type, actor, subject, meta_json, at FROM events WHERE type = ? AND at >= ? ORDER BY seq`,
		string(typ), since.UnixMilli())
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []domain.Event
	for rows.Next() {
		var e domain.Event
		var t, meta string
		var at int64
		if err := rows.Scan(&e.Seq, &e.ID, &e.RunID, &t, &e.Actor, &e.Subject, &meta, &at); err != nil {
			return nil, err
		}
		e.Type = domain.EventType(t)
		e.At = time.UnixMilli(at).UTC()
		if err := json.Unmarshal([]byte(meta), &e.Meta); err != nil {
			return nil, fmt.Errorf("sqlite: event %s meta: %w", e.ID, err)
		}
		out = append(out, e)
	}
	return out, rows.Err()
}
