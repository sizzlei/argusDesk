package domain

import (
	"sort"
	"testing"
	"time"
)

func TestNewIDLengthAndAlphabet(t *testing.T) {
	id := NewID()
	if len(id) != 26 {
		t.Fatalf("len = %d, want 26", len(id))
	}
	for _, c := range id {
		found := false
		for _, a := range crockford {
			if c == a {
				found = true
				break
			}
		}
		if !found {
			t.Fatalf("unexpected char %q in %s", c, id)
		}
	}
}

func TestNewIDSortsByTime(t *testing.T) {
	base := time.Date(2026, 12, 2, 12, 0, 0, 0, time.UTC)
	var ids []string
	for i := 0; i < 50; i++ {
		ids = append(ids, NewIDAt(base.Add(time.Duration(i)*time.Millisecond)))
	}
	sorted := append([]string(nil), ids...)
	sort.Strings(sorted)
	for i := range ids {
		if ids[i] != sorted[i] {
			t.Fatalf("IDs not time-sortable at %d", i)
		}
	}
}

func TestNewIDUnique(t *testing.T) {
	seen := map[string]bool{}
	now := time.Now()
	for i := 0; i < 10000; i++ {
		id := NewIDAt(now)
		if seen[id] {
			t.Fatalf("duplicate id %s", id)
		}
		seen[id] = true
	}
}
