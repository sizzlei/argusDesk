package desk

import (
	"encoding/json"
	"testing"

	"github.com/sizzlei/argusDesk/internal/argus"
)

func TestOverlaps(t *testing.T) {
	list := []Vacation{{ID: "a", From: "2026-12-01", To: "2026-12-03"}, {ID: "b", From: "2026-12-24", To: "2026-12-24"}}
	cases := []struct {
		id, from, to string
		bad          bool
	}{
		{"", "2026-12-04", "2026-12-23", false},
		{"", "2026-12-03", "2026-12-04", true}, // touches the last day
		{"", "2026-11-30", "2026-12-25", true},
		{"a", "2026-12-02", "2026-12-05", false}, // the one being changed does not count
		{"a", "2026-12-20", "2026-12-24", true},
	}
	for _, c := range cases {
		if err := overlaps(list, c.id, c.from, c.to); (err != nil) != c.bad {
			t.Errorf("%+v: %v", c, err)
		}
	}
}

// An older server says nothing of "vacations"; a newer one gives a list, empty or not.
func TestMeTellsTheServerKind(t *testing.T) {
	var old, none, some argus.Me
	json.Unmarshal([]byte(`{"vacation":{"from":"2026-12-01","to":"2026-12-01"}}`), &old)
	json.Unmarshal([]byte(`{"vacation":null,"vacations":[]}`), &none)
	json.Unmarshal([]byte(`{"vacations":[{"id":"7","from":"2026-12-01","to":"2026-12-02"}]}`), &some)
	if old.Vacations != nil || none.Vacations == nil || len(*some.Vacations) != 1 || (*some.Vacations)[0].ID != "7" {
		t.Fatalf("old %v, none %v, some %v", old.Vacations, none.Vacations, some.Vacations)
	}
}
