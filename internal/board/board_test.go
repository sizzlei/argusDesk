package board

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
)

func example(t *testing.T) *config.Config {
	t.Helper()
	c, err := config.Load("../../config/example.yaml")
	if err != nil {
		t.Fatal(err)
	}
	return c
}

var now = time.Date(2026, 11, 25, 12, 0, 0, 0, time.FixedZone("KST", 9*3600))

func tk(key, typ, status, assigneeID, assignee string, ageHours int) model.Ticket {
	at := now.Add(-time.Duration(ageHours) * time.Hour)
	return model.Ticket{Key: key, Summary: key + " 요약", Type: typ, StatusID: status, Status: "s" + status,
		AssigneeID: assigneeID, Assignee: assignee, Created: at, Updated: at}
}

func box(s *model.Snapshot, key string) model.Box {
	for _, b := range s.Boxes {
		if b.Key == key {
			return b
		}
	}
	return model.Box{}
}

func zoneView(s *model.Snapshot, id string) model.ZoneView {
	for _, z := range s.Spaces[0].Zones {
		if z.ID == id {
			return z
		}
	}
	return model.ZoneView{}
}

func TestAssemblePlacesByStatus(t *testing.T) {
	cfg := example(t)
	snap := Assemble(Input{
		Config: cfg, Now: now, Me: "u1",
		Tickets: map[string][]model.Ticket{"requests": {
			tk("REQ-1", "[REQ] 계정 요청", "10001", "", "", 1),
			tk("REQ-2", "[REQ] 계정 요청", "10003", "", "", 10),
			tk("REQ-3", "[REQ] 계정 요청", "10004", "u1", "김하늘", 24*6),
			tk("REQ-4", "[REQ] 기타", "10004", "u2", "이도윤", 2),
			tk("REQ-5", "[REQ] 계정 요청", "99999", "", "", 1),
			tk("REQ-6", "[???] 새 유형", "10002", "", "", 1),
		}},
		Entered:    map[string]time.Time{"REQ-2": now.Add(-4 * time.Hour)},
		StatusName: map[string]string{"10001": "요청 부서 승인 대기", "10002": "검토 중", "10003": "승인 대기", "10004": "작업 대기", "10005": "완료", "10006": "반려"},
		BrowseURL:  func(k string) string { return "https://example.atlassian.net/browse/" + k },
	})

	for key, zone := range map[string]string{"REQ-1": "lobby", "REQ-2": "approval", "REQ-3": "work", "REQ-5": config.UnsortedZone, "REQ-6": "review"} {
		if got := box(snap, key).Zone; got != zone {
			t.Errorf("%s in %q, want %q", key, got, zone)
		}
	}
	if b := box(snap, "REQ-2"); !b.Stale || b.StaleRatio < 1.3 {
		t.Errorf("4h in a 3h zone: %+v", b)
	}
	if b := box(snap, "REQ-3"); !b.Stale || !b.Mine || b.Tag != "orange" {
		t.Errorf("6 days old, created-based, mine: %+v", b)
	}
	if b := box(snap, "REQ-4"); b.Stale {
		t.Errorf("no date on the ticket, so not counted: %+v", b)
	}
	if z := zoneView(snap, "work"); z.Count != 2 || z.StaleCount != 1 || z.StaleAfter != "5d" {
		t.Errorf("work zone: %+v", z)
	}
	if z := zoneView(snap, config.UnsortedZone); z.Count != 1 || z.Kind != config.KindUnsorted {
		t.Errorf("unsorted zone: %+v", z)
	}
	joined := strings.Join(snap.Warnings, "\n")
	if !strings.Contains(joined, "99999") || !strings.Contains(joined, "[???] 새 유형") {
		t.Errorf("warnings: %v", snap.Warnings)
	}
	if got := box(snap, "REQ-1").URL; got != "https://example.atlassian.net/browse/REQ-1" {
		t.Errorf("url = %q", got)
	}
}

func TestRoute(t *testing.T) {
	cfg := example(t)
	names := map[string]string{"10001": "요청 부서 승인 대기", "10002": "검토 중", "10003": "승인 대기", "10004": "작업 대기", "10006": "반려"}
	wf := cfg.Space("requests").Workflows["standard"]
	got := ""
	for _, s := range route(&wf, "10003", names) {
		got += fmt.Sprintf("%s:%s ", s.Name, s.State)
	}
	want := "요청 부서 승인 대기:done 검토 중:done 승인 대기:current 작업 대기:next 반려:next "
	if got != want {
		t.Errorf("route\n got %s\nwant %s", got, want)
	}
	// A cancelled ticket is reached through from_any: only itself is shown.
	if steps := route(&wf, "10007", names); len(steps) != 1 || steps[0].State != "current" {
		t.Errorf("cancelled: %+v", steps)
	}
}

func TestMembersStandWhereTheyWork(t *testing.T) {
	cfg := example(t)
	snap := Assemble(Input{Config: cfg, Now: now, Me: "u1", Tickets: map[string][]model.Ticket{"requests": {
		tk("REQ-1", "[REQ] 기타", "10005", "u1", "김하늘", 0), // finished just now
		tk("REQ-2", "[REQ] 기타", "10002", "u1", "김하늘", 5), // older, but still open
		tk("REQ-3", "[REQ] 기타", "10005", "u2", "이도윤", 1), // only finished work
	}}})
	if len(snap.Members) != 2 {
		t.Fatalf("members: %+v", snap.Members)
	}
	me, other := snap.Members[0], snap.Members[1]
	if me.Zone != "review" || !me.Me || me.Count != 1 {
		t.Errorf("open work wins over a newer finished box: %+v", me)
	}
	if other.Zone != "dock" || other.Count != 0 {
		t.Errorf("with nothing open, stand at the last box: %+v", other)
	}
}

func TestDiff(t *testing.T) {
	cfg := example(t)
	mk := func(ts ...model.Ticket) *model.Snapshot {
		return Assemble(Input{Config: cfg, Now: now, Tickets: map[string][]model.Ticket{"requests": ts}})
	}
	a := mk(tk("REQ-1", "[REQ] 기타", "10002", "", "", 1), tk("REQ-2", "[REQ] 기타", "10004", "", "", 1), tk("REQ-3", "[REQ] 기타", "10004", "", "", 1))
	b := mk(tk("REQ-1", "[REQ] 기타", "10003", "", "", 1), tk("REQ-2", "[REQ] 기타", "10004", "u1", "김하늘", 1), tk("REQ-4", "[REQ] 기타", "10002", "", "", 1))
	got := ""
	for _, c := range Diff(a, b) {
		got += c.Kind + ":" + c.Key + " "
	}
	if want := "moved:REQ-1 moved:REQ-2 added:REQ-4 removed:REQ-3 "; got != want {
		t.Errorf("diff = %s, want %s", got, want)
	}
	if len(Diff(nil, b)) != 0 {
		t.Error("the first snapshot has no changes")
	}
}

// fake is a Jira that answers from memory and counts history lookups.
type fake struct {
	issues  []jira.Issue
	pending []jira.Issue // what waits for this user's approval
	history int
	broken  error // what a history lookup fails with (nil = it works)
	// who wrote the newest public comment, by ticket key
	replies  map[string]string
	comments int
	mu       sync.Mutex // the engine asks about several tickets at once
}

func (f *fake) Fields(context.Context) ([]jira.Field, error) {
	return []jira.Field{{ID: "customfield_1", Name: "작업 완료 요청일시"}}, nil
}
func (f *fake) ProjectStatuses(context.Context, string) (map[string]string, error) {
	return map[string]string{"10001": "요청 부서 승인 대기", "10002": "검토 중", "10003": "승인 대기", "10004": "작업 대기", "10005": "완료", "10006": "반려"}, nil
}
func (f *fake) Search(_ context.Context, jql string, _ []string) ([]jira.Issue, error) {
	if strings.Contains(jql, "myPending()") {
		return f.pending, nil
	}
	return f.issues, nil
}
func (f *fake) StatusEnteredAt(context.Context, string, string) (time.Time, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.history++
	if f.broken != nil {
		return time.Time{}, false, f.broken
	}
	return now.Add(-4 * time.Hour), true, nil
}
func (f *fake) LastPublicComment(_ context.Context, key string) (string, time.Time, bool, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.comments++
	if r, ok := f.replies[key]; ok {
		return r, now.Add(-time.Hour), true, nil
	}
	return "", time.Time{}, false, nil
}
func (f *fake) BrowseURL(k string) string { return "https://x/browse/" + k }

func issue(key, status, statusName string) jira.Issue {
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	return jira.Issue{Key: key, Fields: map[string]json.RawMessage{
		"summary":       raw("가짜 요청"),
		"status":        raw(map[string]string{"id": status, "name": statusName}),
		"issuetype":     raw(map[string]string{"name": "[REQ] 기타"}),
		"priority":      raw(map[string]string{"name": "Medium"}),
		"assignee":      raw(map[string]string{"accountId": "u1", "displayName": "김하늘"}),
		"reporter":      raw(map[string]string{"accountId": "r9", "displayName": "박서준"}),
		"created":       raw("2026-11-25T09:00:00.000+0900"),
		"updated":       raw("2026-11-25T10:00:00.000+0900"),
		"customfield_1": raw("2026-11-30T18:00:00.000+0900"),
	}}
}

func TestEngineRefresh(t *testing.T) {
	f := &fake{issues: []jira.Issue{issue("REQ-1", "10002", "검토 중"), issue("REQ-2", "10004", "작업 대기")}}
	e := NewEngine(example(t), f, "u1")
	e.now = func() time.Time { return now }

	snap, changes, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	b := box(snap, "REQ-1")
	if b.Zone != "review" || !b.Stale || b.Assignee != "김하늘" || b.Reporter != "박서준" || !b.Mine || b.Created.IsZero() {
		t.Errorf("first box: %+v", b)
	}
	if len(changes) != 0 || f.history != 1 {
		t.Errorf("first refresh: %d changes, %d history lookups (only the review box needs one)", len(changes), f.history)
	}
	// "배포 일정 확정" is not a field of the fake Jira: reported once, as a warning.
	if w := strings.Join(snap.Warnings, "\n"); !strings.Contains(w, "배포 일정 확정") || !strings.Contains(w, "10007") {
		t.Errorf("warnings: %v", snap.Warnings)
	}

	// Nothing moved: no new history lookup.
	if _, _, err := e.Refresh(context.Background()); err != nil || f.history != 1 {
		t.Errorf("second refresh: err %v, %d history lookups", err, f.history)
	}
	// The box moves to approval: one more lookup, one change.
	f.issues[0] = issue("REQ-1", "10003", "승인 대기")
	_, changes, err = e.Refresh(context.Background())
	if err != nil || f.history != 2 || len(changes) != 1 || changes[0].Kind != "moved" || changes[0].ToZone != "approval" {
		t.Errorf("after the move: err %v, %d lookups, changes %+v", err, f.history, changes)
	}
}

func TestJQL(t *testing.T) {
	sp := example(t).Space("requests")
	q := JQL(sp, time.Monday, time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC)) // a Thursday: the week began three days ago
	for _, want := range []string{`project = "REQ"`, `"[REQ] 기타"`, "statusCategory != Done", "startOfDay(-3)"} {
		if !strings.Contains(q, want) {
			t.Errorf("jql lacks %q: %s", want, q)
		}
	}
	sp.JQL = "filter = 1"
	if JQL(sp, time.Monday, time.Now()) != "filter = 1" {
		t.Error("a jql in the file replaces the generated one")
	}
}

func TestDoneJQLAndDones(t *testing.T) {
	cfg := example(t)
	sp := &cfg.Spaces[0]
	since := time.Date(2026, 1, 1, 0, 0, 0, 0, time.UTC)
	q := DoneJQL(sp, since)
	if !strings.Contains(q, `statusCategoryChangedDate >= "2026-01-01"`) || !strings.Contains(q, "status in (") {
		t.Fatalf("jql = %s", q)
	}
	var typeName string
	for n := range sp.Types {
		typeName = n
		break
	}
	raw := func(v any) json.RawMessage { b, _ := json.Marshal(v); return b }
	f := &fake{issues: []jira.Issue{{Key: "A-1", Fields: map[string]json.RawMessage{
		"assignee":                 raw(map[string]string{"accountId": "u1"}),
		"issuetype":                raw(map[string]string{"name": typeName}),
		"created":                  raw("2026-11-24T09:00:00.000+0900"),
		"statuscategorychangedate": raw("2026-11-25T10:00:00.000+0900"),
	}}, {Key: "A-2", Fields: map[string]json.RawMessage{}}}}
	got, err := Dones(context.Background(), cfg, f, since)
	if err != nil || len(got) != 1 || got[0].AssigneeID != "u1" || got[0].XP != 10 || got[0].At.IsZero() {
		t.Fatalf("got %+v, err %v", got, err)
	}
}

func TestRefreshMarksMyApprovals(t *testing.T) {
	cfg := example(t)
	f := &fake{issues: []jira.Issue{issue("A-1", "10003", "승인 대기"), issue("A-2", "10003", "승인 대기")}}
	e := NewEngine(cfg, f, "u1")
	if _, _, err := e.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	f.pending = []jira.Issue{{Key: "A-2"}}
	snap, changes, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if box(snap, "A-1").MyApproval || !box(snap, "A-2").MyApproval {
		t.Fatalf("marks: %v %v", box(snap, "A-1").MyApproval, box(snap, "A-2").MyApproval)
	}
	if len(changes) != 1 || changes[0].Kind != "approval" || changes[0].Key != "A-2" {
		t.Fatalf("changes = %+v", changes)
	}
	if q := ApprovalJQL(cfg); !strings.Contains(q, "approvals = myPending()") || !strings.Contains(q, "project in (") {
		t.Fatalf("jql = %s", q)
	}
}

func TestOneBrokenHistoryDoesNotStopTheCentre(t *testing.T) {
	f := &fake{issues: []jira.Issue{issue("REQ-1", "10002", "검토 중")}, broken: errors.New("HTTP 500")}
	e := NewEngine(example(t), f, "u1")
	e.now = func() time.Time { return now }
	snap, _, err := e.Refresh(context.Background())
	if err != nil || len(snap.Boxes) != 1 {
		t.Fatalf("the refresh failed with one ticket's history: %v", err)
	}
	// asked again next time, and then it is kept
	f.broken = nil
	if _, _, err := e.Refresh(context.Background()); err != nil || f.history != 2 {
		t.Fatalf("history lookups: %d, %v", f.history, err)
	}
	if _, _, err := e.Refresh(context.Background()); err != nil || f.history != 2 {
		t.Fatalf("a history that was read is asked for again: %d", f.history)
	}
	// a refused sign-in still stops it
	f2 := &fake{issues: []jira.Issue{issue("REQ-1", "10002", "검토 중")}, broken: jira.ErrUnauthorized}
	if _, _, err := NewEngine(example(t), f2, "u1").Refresh(context.Background()); !errors.Is(err, jira.ErrUnauthorized) {
		t.Fatalf("a refused sign-in was swallowed: %v", err)
	}
	if e.Last() == nil {
		t.Error("the last snapshot is not kept")
	}
}

func TestRequesterReply(t *testing.T) {
	f := &fake{issues: []jira.Issue{issue("REQ-1", "10002", "검토 중"), issue("REQ-2", "10004", "작업 대기")}, replies: map[string]string{"REQ-1": "r9", "REQ-2": "u1"}}
	e := NewEngine(example(t), f, "u1")
	e.now = func() time.Time { return now }
	snap, _, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]bool{}
	for _, b := range snap.Boxes {
		got[b.Key] = b.Reply != nil
	}
	if !got["REQ-1"] || got["REQ-2"] {
		t.Fatalf("replies = %v (REQ-1: the requester wrote last; REQ-2: the team did)", got)
	}
	asked := f.comments
	if _, _, err := e.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	if f.comments != asked {
		t.Fatalf("comments read again for unchanged tickets: %d -> %d", asked, f.comments)
	}

	// The requester writes again on REQ-2: it changes, is read again, and is told.
	f.replies["REQ-2"] = "r9"
	f.issues[1].Fields["updated"] = json.RawMessage(`"2026-11-25T11:00:00.000+0900"`)
	snap, changes, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	found := false
	for _, c := range changes {
		found = found || (c.Key == "REQ-2" && c.Kind == "reply")
	}
	if !found {
		t.Fatalf("no reply change in %+v", changes)
	}
	notes := Notes(snap, changes, nil)
	if len(notes) == 0 || notes[0].Kind != "reply" {
		t.Fatalf("notes = %+v", notes)
	}
}

func TestUrgentArrival(t *testing.T) {
	f := &fake{issues: []jira.Issue{issue("REQ-1", "10002", "검토 중")}}
	e := NewEngine(example(t), f, "u1")
	e.now = func() time.Time { return now }
	if _, _, err := e.Refresh(context.Background()); err != nil {
		t.Fatal(err)
	}
	hot := issue("REQ-2", "10001", "요청 부서 승인 대기")
	hot.Fields["priority"] = json.RawMessage(`{"name":"Highest"}`)
	f.issues = append(f.issues, hot)
	snap, changes, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	notes := Notes(snap, changes, nil)
	if len(notes) == 0 || notes[0].Kind != "urgent" || notes[0].Key != "REQ-2" {
		t.Fatalf("notes = %+v", notes)
	}
	for _, b := range snap.Boxes {
		if (b.Key == "REQ-2") != b.Urgent {
			t.Fatalf("%s urgent = %v", b.Key, b.Urgent)
		}
	}
}

func TestDeployDate(t *testing.T) {
	cfg := example(t)
	cfg.Spaces[0].DeployField = "작업 완료 요청일시"
	b := Assemble(Input{Config: cfg, Tickets: map[string][]model.Ticket{cfg.Spaces[0].ID: {toTicket(issue("REQ-1", "10002", "검토 중"))}},
		FieldID: map[string]string{"작업 완료 요청일시": "customfield_1"}, Me: "u1", BrowseURL: func(k string) string { return k }, Now: now})
	if len(b.Boxes) != 1 || b.Boxes[0].Deploy != "2026-11-30T18:00:00.000+0900" {
		t.Fatalf("deploy = %+v", b.Boxes)
	}
}

func TestSinceWeekStart(t *testing.T) {
	thu := time.Date(2026, 11, 26, 9, 0, 0, 0, time.UTC) // Thursday
	for week, want := range map[time.Weekday]int{time.Monday: 3, time.Thursday: 0, time.Friday: 6, time.Sunday: 4} {
		if got := SinceWeekStart(week, thu); got != want {
			t.Errorf("week from %v: %d, want %d", week, got, want)
		}
	}
}

// The first refresh asks about every ticket, several at once, and says how
// far it is; a refresh with nothing changed asks nothing and still ends at 1.
func TestRefreshTellsProgress(t *testing.T) {
	var issues []jira.Issue
	for i := range 40 {
		issues = append(issues, issue(fmt.Sprintf("REQ-%d", i+1), "10002", "검토 중"))
	}
	f := &fake{issues: issues, replies: map[string]string{"REQ-7": "r9"}}
	e := NewEngine(example(t), f, "u1")
	e.now = func() time.Time { return now }
	var mu sync.Mutex
	var seen []float64
	e.OnProgress(func(p float64) {
		mu.Lock()
		seen = append(seen, p)
		mu.Unlock()
	})
	snap, _, err := e.Refresh(context.Background())
	if err != nil {
		t.Fatal(err)
	}
	if f.comments != 40 || f.history != 40 {
		t.Errorf("asked %d comments and %d histories, want 40 each", f.comments, f.history)
	}
	if box(snap, "REQ-7").Reply == nil || box(snap, "REQ-8").Reply != nil {
		t.Error("the answers went to the wrong tickets")
	}
	if len(seen) < 40 || seen[len(seen)-1] != 1 {
		t.Fatalf("progress: %v", seen)
	}
	for i := 1; i < len(seen)-1; i++ {
		if seen[i] < 0 || seen[i] > 1 {
			t.Fatalf("progress out of range: %v", seen[i])
		}
	}
	seen = nil
	if _, _, err := e.Refresh(context.Background()); err != nil || f.comments != 40 || f.history != 40 || seen[len(seen)-1] != 1 {
		t.Fatalf("second refresh asked again (%d, %d) or did not end at 1: %v %v", f.comments, f.history, seen, err)
	}
}

// The target field may be a list to pick from, one choice or plain text.
func TestTargets(t *testing.T) {
	cfg := example(t)
	cfg.Spaces[0].TargetField = "대상 DB"
	cases := map[string][]string{
		`[{"value":"order_db"},{"value":"member_db"},{"value":"order_db"}]`: {"order_db", "member_db"},
		`{"value":"order_db"}`:            {"order_db"},
		`"order_db, member_db\nstock_db"`: {"order_db", "member_db", "stock_db"},
		`null`:                            nil,
	}
	for raw, want := range cases {
		tk := toTicket(issue("REQ-1", "10002", "검토 중"))
		tk.Custom["customfield_9"] = json.RawMessage(raw)
		b := Assemble(Input{Config: cfg, Tickets: map[string][]model.Ticket{cfg.Spaces[0].ID: {tk}},
			FieldID: map[string]string{"대상 DB": "customfield_9"}, Me: "u1", Now: now})
		if got := b.Boxes[0].Targets; fmt.Sprint(got) != fmt.Sprint(want) {
			t.Errorf("%s: targets = %q, want %q", raw, got, want)
		}
	}
	if !slices.Contains(cfg.FieldNames(), "대상 DB") {
		t.Error("the target field is not looked up")
	}
}

func TestArrivedJQL(t *testing.T) {
	cfg := example(t)
	from := time.Date(2026, 11, 30, 0, 0, 0, 0, time.UTC)
	q := ArrivedJQL(&cfg.Spaces[0], from, from.AddDate(0, 0, 7))
	if !strings.Contains(q, `created >= "2026-11-30" AND created < "2026-12-07"`) || !strings.Contains(q, "issuetype in (") {
		t.Fatalf("jql = %s", q)
	}
	if ArrivedJQL(&config.Space{}, from, from) != "" {
		t.Error("a floor without a project has a query")
	}
}

// Links are read from the end facing the ticket, other projects included;
// a blocker counts until Jira's category says it is done.
func TestLinks(t *testing.T) {
	raw := json.RawMessage(`[
	 {"type":{"name":"Blocks","inward":"is blocked by","outward":"blocks"},"inwardIssue":{"key":"SEC-412","fields":{"summary":"보안 검토","status":{"name":"검토 중","statusCategory":{"key":"indeterminate"}},"issuetype":{"name":"작업"}}}},
	 {"type":{"name":"Blocks","inward":"is blocked by","outward":"blocks"},"outwardIssue":{"key":"REQ-9","fields":{"summary":"후속","status":{"name":"대기","statusCategory":{"key":"new"}}}}},
	 {"type":{"name":"Relates","inward":"relates to","outward":"relates to"},"outwardIssue":{"key":"REQ-2","fields":{"summary":"관련","status":{"name":"완료","statusCategory":{"key":"done"}}}}}
	]`)
	got := linksOf(raw)
	if len(got) != 3 || got[0].Key != "SEC-412" || got[0].Relation != "is blocked by" || !got[0].Blocker || got[0].Category != "indeterminate" {
		t.Fatalf("first: %+v", got)
	}
	if got[1].Relation != "blocks" || got[1].Blocker || got[2].Relation != "relates to" || got[2].Blocker {
		t.Fatalf("others: %+v", got[1:])
	}
	cfg := example(t)
	tk := toTicket(issue("REQ-1", "10002", "검토 중"))
	tk.Links = got
	b := Assemble(Input{Config: cfg, Tickets: map[string][]model.Ticket{cfg.Spaces[0].ID: {tk}}, Me: "u1", Now: now})
	if !b.Boxes[0].Blocked || len(b.Boxes[0].Links) != 3 {
		t.Fatalf("box: blocked %v, %d links", b.Boxes[0].Blocked, len(b.Boxes[0].Links))
	}
	tk.Links[0].Category = "done"
	if b := Assemble(Input{Config: cfg, Tickets: map[string][]model.Ticket{cfg.Spaces[0].ID: {tk}}, Me: "u1", Now: now}); b.Boxes[0].Blocked {
		t.Error("a finished blocker still blocks")
	}
}
