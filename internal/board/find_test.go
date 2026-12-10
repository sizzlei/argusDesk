package board

import (
	"context"
	"strings"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/jira"
)

func TestFindJQL(t *testing.T) {
	ps := []string{"REQ", "OPS"}
	cases := []struct{ q, want, not string }{
		{"req-12", `project in ("REQ", "OPS") AND key = "REQ-12" ORDER BY updated DESC`, ""},
		{"  인덱스 추가 ", `text ~ "인덱스 추가"`, "statusCategory"},
		{"12", `issuekey in ("REQ-12", "OPS-12") OR text ~ "12"`, ""},
		{`a"b) OR project = X`, `text ~ "a b OR project = X"`, `"b)`},
	}
	for _, c := range cases {
		got := FindJQL(ps, c.q)
		if !strings.Contains(got, c.want) || (c.not != "" && strings.Contains(got, c.not)) {
			t.Errorf("%q: %s", c.q, got)
		}
	}
	for _, q := range []string{"", "   ", `"*?`} {
		if got := FindJQL(ps, q); got != "" {
			t.Errorf("%q should look for nothing: %s", q, got)
		}
	}
	if FindJQL(nil, "x") != "" {
		t.Error("no project, nothing to look in")
	}
}

// pager is a fake Jira that also answers one page at a time, and keeps the query.
type pager struct {
	fake
	jql string
	max int
}

func (p *pager) SearchFirst(_ context.Context, jql string, _ []string, max int) ([]jira.Issue, error) {
	p.jql, p.max = jql, max
	return p.issues, nil
}

func TestFind(t *testing.T) {
	p := &pager{fake: fake{issues: []jira.Issue{issue("REQ-9", "10005", "완료"), issue("REQ-3", "10002", "검토 중")}}}
	e := NewEngine(example(t), p, "u1")
	e.now = func() time.Time { return now }
	if _, _, err := e.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	boxes, err := e.Find(context.Background(), "가짜")
	if err != nil {
		t.Fatal(err)
	}
	if !strings.Contains(p.jql, `text ~ "가짜"`) || p.max != FindLimit {
		t.Errorf("asked %q for %d", p.jql, p.max)
	}
	if len(boxes) != 2 || boxes[0].Key != "REQ-9" || boxes[0].Zone != "dock" || boxes[0].Space != "requests" || boxes[0].URL == "" {
		t.Fatalf("Jira's order and the floor's zones: %+v", boxes)
	}
	if boxes[0].Urgent || boxes[1].Zone != "review" {
		t.Errorf("worked out as on the floor: %+v", boxes[1])
	}
	// the floor keeps what it had
	if len(e.Last().Boxes) != 2 {
		t.Error("a lookup does not change the snapshot")
	}
	if none, err := e.Find(context.Background(), "  "); err != nil || len(none) != 0 {
		t.Errorf("blank: %v %v", none, err)
	}
}
