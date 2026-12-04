package sqlite

import (
	"context"
	"time"
)

// LoadTemplates returns every stored template body by id (roles.Store).
func (s *Store) LoadTemplates(ctx context.Context) (map[string][]byte, error) {
	rows, err := s.db.QueryContext(ctx, `SELECT id, body FROM templates`)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	out := map[string][]byte{}
	for rows.Next() {
		var id, body string
		if err := rows.Scan(&id, &body); err != nil {
			return nil, err
		}
		out[id] = []byte(body)
	}
	return out, rows.Err()
}

// SaveTemplate inserts or replaces a template body.
func (s *Store) SaveTemplate(ctx context.Context, id string, body []byte) error {
	_, err := s.db.ExecContext(ctx,
		`INSERT INTO templates (id, body, updated_at) VALUES (?, ?, ?)
		 ON CONFLICT(id) DO UPDATE SET body = excluded.body, updated_at = excluded.updated_at`,
		id, string(body), time.Now().UnixMilli())
	return err
}

// DeleteTemplate removes a stored template (a builtin falls back to its
// shipped form).
func (s *Store) DeleteTemplate(ctx context.Context, id string) error {
	_, err := s.db.ExecContext(ctx, `DELETE FROM templates WHERE id = ?`, id)
	return err
}
