package desk

import (
	"encoding/json"
	"testing"

	"github.com/sizzlei/argusDesk/internal/board"
)

// Jira words a link from the end each ticket stands at: a ticket at the
// outward end of "Blocks" gets the other at its inward end and reads "is
// blocked by". The ends chosen for a link must read back as chosen.
func TestLinkEndsReadBack(t *testing.T) {
	read := func(key, inward, outward string) string {
		// what Jira sends in key's issuelinks for that link
		other, side := outward, "outwardIssue"
		if key == outward {
			other, side = inward, "inwardIssue"
		}
		raw, _ := json.Marshal([]map[string]any{{
			"id":   "5",
			"type": map[string]string{"name": "Blocks", "inward": "is blocked by", "outward": "blocks"},
			side:   map[string]any{"key": other, "fields": map[string]any{"summary": "x"}},
		}})
		l := board.LinksOf(raw)
		if len(l) != 1 || l[0].ID != "5" || l[0].Key != other {
			t.Fatalf("read back %+v", l)
		}
		return l[0].Relation
	}
	in, out := linkEnds("REQ-1", "OPS-3", true) // REQ-1 blocks OPS-3
	if r := read("REQ-1", in, out); r != "blocks" {
		t.Errorf("REQ-1 reads %q", r)
	}
	if r := read("OPS-3", in, out); r != "is blocked by" {
		t.Errorf("OPS-3 reads %q", r)
	}
	in, out = linkEnds("REQ-1", "OPS-3", false) // REQ-1 is blocked by OPS-3
	if r := read("REQ-1", in, out); r != "is blocked by" {
		t.Errorf("REQ-1 reads %q", r)
	}
}
