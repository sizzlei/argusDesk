package roles

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"
)

// Store keeps user templates and changed builtins as JSON. Templates hold
// no secrets, so they are stored as plaintext.
type Store interface {
	LoadTemplates(ctx context.Context) (map[string][]byte, error)
	SaveTemplate(ctx context.Context, id string, body []byte) error
	DeleteTemplate(ctx context.Context, id string) error
}

// Library merges builtins with stored templates.
type Library struct {
	Store Store
	Now   func() time.Time
}

// ErrNotFound is returned for an unknown template ID.
var ErrNotFound = errors.New("템플릿을 찾을 수 없습니다")

func builtinIDs() map[string]Template {
	m := map[string]Template{}
	for _, t := range Builtins() {
		m[t.ID] = t
	}
	return m
}

// List returns builtins first (in shipped order), then user templates by name.
func (l *Library) List(ctx context.Context) ([]Template, error) {
	stored, err := l.Store.LoadTemplates(ctx)
	if err != nil {
		return nil, err
	}
	var out []Template
	for _, b := range Builtins() {
		b.Builtin = true
		if raw, ok := stored[b.ID]; ok {
			var t Template
			if err := json.Unmarshal(raw, &t); err == nil {
				t.Builtin, t.Modified = true, true
				b = t
			}
		}
		out = append(out, b)
	}
	builtin := builtinIDs()
	var custom []Template
	for id, raw := range stored {
		if _, ok := builtin[id]; ok {
			continue
		}
		var t Template
		if err := json.Unmarshal(raw, &t); err != nil {
			continue // a broken row must not hide the others
		}
		custom = append(custom, t)
	}
	sort.Slice(custom, func(i, j int) bool { return custom[i].Name < custom[j].Name })
	return append(out, custom...), nil
}

// Get returns one template.
func (l *Library) Get(ctx context.Context, id string) (Template, error) {
	all, err := l.List(ctx)
	if err != nil {
		return Template{}, err
	}
	for _, t := range all {
		if t.ID == id {
			return t, nil
		}
	}
	return Template{}, fmt.Errorf("%w: %s", ErrNotFound, id)
}

// Save validates and stores a template, bumping its version.
func (l *Library) Save(ctx context.Context, t Template) (Template, error) {
	t.ID = strings.TrimSpace(t.ID)
	if err := t.Validate(); err != nil {
		return Template{}, err
	}
	prev, err := l.Get(ctx, t.ID)
	if err == nil {
		t.Version = prev.Version + 1
	} else if errors.Is(err, ErrNotFound) {
		t.Version = 1
	} else {
		return Template{}, err
	}
	_, isBuiltin := builtinIDs()[t.ID]
	t.Builtin, t.Modified = isBuiltin, isBuiltin
	now := time.Now
	if l.Now != nil {
		now = l.Now
	}
	t.UpdatedAt = now().UTC()
	body, err := json.Marshal(t)
	if err != nil {
		return Template{}, err
	}
	if err := l.Store.SaveTemplate(ctx, t.ID, body); err != nil {
		return Template{}, err
	}
	return t, nil
}

// Delete removes a user template, or resets a builtin to its shipped form.
func (l *Library) Delete(ctx context.Context, id string) error {
	return l.Store.DeleteTemplate(ctx, id)
}

// MemStore is an in-memory Store for tests and the CLI.
type MemStore struct{ m map[string][]byte }

func (s *MemStore) LoadTemplates(context.Context) (map[string][]byte, error) {
	out := map[string][]byte{}
	for k, v := range s.m {
		out[k] = v
	}
	return out, nil
}

func (s *MemStore) SaveTemplate(_ context.Context, id string, body []byte) error {
	if s.m == nil {
		s.m = map[string][]byte{}
	}
	s.m[id] = append([]byte(nil), body...)
	return nil
}

func (s *MemStore) DeleteTemplate(_ context.Context, id string) error {
	delete(s.m, id)
	return nil
}
