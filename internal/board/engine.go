package board

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
)

// Source is the part of Jira the engine reads. *jira.Client implements it.
type Source interface {
	Fields(ctx context.Context) ([]jira.Field, error)
	ProjectStatuses(ctx context.Context, project string) (map[string]string, error)
	Search(ctx context.Context, jql string, fields []string) ([]jira.Issue, error)
	StatusEnteredAt(ctx context.Context, key, statusID string) (time.Time, bool, error)
	LastPublicComment(ctx context.Context, key string) (author string, at time.Time, ok bool, err error)
	BrowseURL(key string) string
}

// Engine reads Jira and keeps the last snapshot.
type Engine struct {
	cfg *config.Config
	src Source
	me  string
	now func() time.Time

	mu         sync.Mutex
	prepared   bool
	fieldID    map[string]string
	statusName map[string]string
	notes      []string           // problems found while preparing, repeated as warnings
	entered    map[string]entered // ticket key -> status entry time
	replies    map[string]reply   // ticket key -> who wrote last, as of an update time
	// last is read from other goroutines while a refresh is under way, so it
	// does not sit behind mu: a refresh holds mu for as long as Jira takes.
	last atomic.Pointer[model.Snapshot]
	// the field ids found when preparing, readable while a refresh is under way
	ids atomic.Pointer[map[string]string]
	// the status names found when preparing, readable the same way
	names atomic.Pointer[map[string]string]
	// progress hears how far a refresh is, from 0 to 1 (nil = nobody asks)
	progress atomic.Pointer[func(float64)]
}

// OnProgress has fn told how far each refresh is, from 0 to 1. The first
// refresh after starting asks Jira about every ticket and takes a while;
// later ones only ask about tickets that changed.
func (e *Engine) OnProgress(fn func(float64)) { e.progress.Store(&fn) }

func (e *Engine) tell(f float64) {
	if fn := e.progress.Load(); fn != nil {
		(*fn)(min(1, max(0, f)))
	}
}

// lookups is how many per-ticket questions go to Jira at once. The first
// refresh asks two for every ticket; one at a time that is most of the wait.
const lookups = 6

// FieldID is the Jira id of a field the settings name ("duedate" as it is;
// "" when Jira has no such field or the engine has not prepared yet).
func (e *Engine) FieldID(name string) string {
	if name == "duedate" || strings.HasPrefix(name, "customfield_") {
		return name
	}
	if m := e.ids.Load(); m != nil {
		return (*m)[name]
	}
	return ""
}

// reply is what the newest public comment of a ticket said, as of when the
// ticket was last updated: asked again only when the ticket changes.
type reply struct {
	updated time.Time
	at      *time.Time // the requester wrote last, at this time (nil = not the requester)
}

type entered struct {
	status string
	at     time.Time
}

// NewEngine makes an engine for one settings file and one signed-in user.
func NewEngine(cfg *config.Config, src Source, me string) *Engine {
	return &Engine{cfg: cfg, src: src, me: me, now: time.Now, entered: map[string]entered{}, replies: map[string]reply{}}
}

// Last returns the most recent snapshot (nil before the first refresh).
func (e *Engine) Last() *model.Snapshot { return e.last.Load() }

// prepare looks up field ids and status names once, and compares the
// settings file with what Jira has.
func (e *Engine) prepare(ctx context.Context) error {
	if e.prepared {
		return nil
	}
	e.fieldID, e.statusName, e.notes = map[string]string{}, map[string]string{}, nil
	if names := e.cfg.FieldNames(); len(names) > 0 {
		fields, err := e.src.Fields(ctx)
		if err != nil {
			return err
		}
		byName := map[string]string{}
		for _, f := range fields {
			if _, dup := byName[f.Name]; !dup {
				byName[f.Name] = f.ID
			}
		}
		// an id works too: system field names follow each person's Jira language,
		// and two fields can share a name
		for _, f := range fields {
			if _, taken := byName[f.ID]; !taken {
				byName[f.ID] = f.ID
			}
		}
		for _, n := range names {
			if id, ok := byName[n]; ok {
				e.fieldID[n] = id
			} else {
				e.notes = append(e.notes, fmt.Sprintf("Jira에 없는 필드입니다: %s. 이 필드를 쓰는 상자는 묵은 상자로 세지 않습니다.", n))
			}
		}
	}
	ids := make(map[string]string, len(e.fieldID))
	for n, id := range e.fieldID {
		ids[n] = id
	}
	e.ids.Store(&ids)
	for _, sp := range e.cfg.Spaces {
		if sp.Project == "" {
			continue
		}
		st, err := e.src.ProjectStatuses(ctx, sp.Project)
		if err != nil {
			return err
		}
		for id, name := range st {
			e.statusName[id] = name
		}
		var missing []string
		for id := range sp.StatusZones {
			if _, ok := st[id]; !ok {
				missing = append(missing, id)
			}
		}
		if len(missing) > 0 {
			sort.Strings(missing)
			e.notes = append(e.notes, fmt.Sprintf("설정의 상태 ID가 %s 프로젝트에 없습니다: %s", sp.Project, strings.Join(missing, ", ")))
		}
	}
	names := make(map[string]string, len(e.statusName))
	for id, n := range e.statusName {
		names[id] = n
	}
	e.names.Store(&names)
	e.prepared = true
	return nil
}

// JQL is the query for a space: its configured request types that are open,
// plus the ones finished since the team's week began (week, now): those stay
// on the dock and leave on the truck when the next week starts.
func JQL(sp *config.Space, week time.Weekday, now time.Time) string {
	if sp.JQL != "" {
		return sp.JQL
	}
	names := make([]string, 0, len(sp.Types))
	for n := range sp.Types {
		names = append(names, `"`+strings.ReplaceAll(n, `"`, `\"`)+`"`)
	}
	sort.Strings(names)
	q := fmt.Sprintf(`project = "%s"`, sp.Project)
	if len(names) > 0 {
		q += " AND issuetype in (" + strings.Join(names, ", ") + ")"
	}
	return q + fmt.Sprintf(" AND (statusCategory != Done OR statusCategoryChangedDate >= startOfDay(-%d)) ORDER BY created ASC", SinceWeekStart(week, now))
}

// SinceWeekStart is how many days ago the week that holds now began (0 on its first day).
func SinceWeekStart(week time.Weekday, now time.Time) int {
	return (int(now.Weekday()) - int(week) + 7) % 7
}

// ApprovalJQL finds the tickets of the configured projects that wait for the
// signed-in user's approval. It returns "" when no space names a project.
func ApprovalJQL(cfg *config.Config) string {
	var keys []string
	for _, sp := range cfg.Spaces {
		if sp.Project != "" {
			keys = append(keys, `"`+sp.Project+`"`)
		}
	}
	if len(keys) == 0 {
		return ""
	}
	sort.Strings(keys)
	return "project in (" + strings.Join(keys, ", ") + ") AND approvals = myPending()"
}

// Refresh reads Jira once and returns the new snapshot with what changed.
func (e *Engine) Refresh(ctx context.Context) (*model.Snapshot, []model.Change, error) {
	e.mu.Lock()
	defer e.mu.Unlock()
	if err := e.prepare(ctx); err != nil {
		return nil, nil, err
	}
	fields := e.fields(e.fieldID)

	tickets := map[string][]model.Ticket{}
	alive := map[string]bool{}
	unread := map[string]time.Time{} // tickets whose history could not be read this time
	// The searches first (a tenth of the way), then what each ticket needs
	// asked on its own, several at once (the rest), then the approval search.
	type ask struct {
		t       model.Ticket
		reply   bool // who wrote last
		history bool // when it entered its status
	}
	var asks []ask
	found, err := e.searchAll(ctx, fields)
	if err != nil {
		return nil, nil, err
	}
	for si := range e.cfg.Spaces {
		sp := &e.cfg.Spaces[si]
		for _, is := range found[si] {
			t := toTicket(is)
			alive[t.Key] = true
			tickets[sp.ID] = append(tickets[sp.ID], t)
			a := ask{t: t}
			if c, ok := e.replies[t.Key]; !ok || !c.updated.Equal(t.Updated) {
				a.reply = true
			}
			// The entry time is only needed where a zone counts from it, and
			// only asked again when the status changed.
			if z := sp.Zone(sp.StatusZones[t.StatusID]); z != nil && z.Stale != nil && z.Stale.From == config.FromZoneEntered {
				if c, ok := e.entered[t.Key]; !ok || c.status != t.StatusID {
					a.history = true
				}
			}
			if a.reply || a.history {
				asks = append(asks, a)
			}
		}
	}
	if err := e.askAll(ctx, len(asks), unread, func(i int) (bool, bool, model.Ticket) { return asks[i].reply, asks[i].history, asks[i].t }); err != nil {
		return nil, nil, err
	}
	replied := map[string]time.Time{}
	for key, r := range e.replies {
		switch {
		case !alive[key]:
			delete(e.replies, key)
		case r.at != nil:
			replied[key] = *r.at
		}
	}
	enteredAt := map[string]time.Time{}
	for key, c := range e.entered {
		if !alive[key] {
			delete(e.entered, key)
			continue
		}
		enteredAt[key] = c.at
	}
	for key, at := range unread {
		enteredAt[key] = at
	}

	snap := Assemble(Input{
		Config: e.cfg, Tickets: tickets, Entered: enteredAt, Replied: replied, FieldID: e.fieldID,
		StatusName: e.statusName, Me: e.me, BrowseURL: e.src.BrowseURL, Now: e.now(),
	})
	snap.Warnings = append(append([]string{}, e.notes...), snap.Warnings...)
	// Which of these wait for this user's approval: one more search, answered
	// by Jira's own "pending for me" filter. If Jira refuses it the centre
	// still works, without that mark.
	if jql := ApprovalJQL(e.cfg); jql != "" {
		if mine, err := e.src.Search(ctx, jql, []string{"summary"}); err != nil {
			if errors.Is(err, jira.ErrUnauthorized) {
				return nil, nil, err
			}
			snap.Warnings = append(snap.Warnings, "내 승인 대기 건을 조회하지 못했습니다: "+err.Error())
		} else {
			waiting := map[string]bool{}
			for _, is := range mine {
				waiting[is.Key] = true
			}
			for i := range snap.Boxes {
				snap.Boxes[i].MyApproval = waiting[snap.Boxes[i].Key]
			}
		}
	}
	changes := Diff(e.last.Load(), snap)
	e.last.Store(snap)
	e.tell(1)
	return snap, changes, nil
}

// searchAll runs every space's search at once (they do not depend on each
// other) and returns the hits in the order of the spaces.
func (e *Engine) searchAll(ctx context.Context, fields []string) ([][]jira.Issue, error) {
	n := len(e.cfg.Spaces)
	found := make([][]jira.Issue, n)
	errs := make([]error, n)
	now := e.now().In(e.cfg.Location())
	var wg sync.WaitGroup
	var mu sync.Mutex
	done := 0
	for si := range e.cfg.Spaces {
		wg.Add(1)
		go func() {
			defer wg.Done()
			found[si], errs[si] = e.src.Search(ctx, JQL(&e.cfg.Spaces[si], e.cfg.WeekStartDay(), now), fields)
			mu.Lock()
			done++
			f := 0.1 * float64(done) / float64(n)
			mu.Unlock()
			e.tell(f)
		}()
	}
	wg.Wait()
	for _, err := range errs {
		if err != nil {
			return nil, err
		}
	}
	return found, nil
}

// askAll asks Jira what each ticket needs on its own, a few at a time, and
// keeps the answers. A refused sign-in, a rate limit or the end of ctx stops
// the lot; any other failure leaves that ticket to be asked next time.
func (e *Engine) askAll(ctx context.Context, n int, unread map[string]time.Time, at func(int) (bool, bool, model.Ticket)) error {
	if n == 0 {
		e.tell(0.95)
		return nil
	}
	type answer struct {
		comment             bool
		author              string
		wrote               time.Time
		found               bool
		history, historyErr bool
		entered             time.Time
		seen                bool
	}
	answers := make([]answer, n)
	ctx, stop := context.WithCancel(ctx)
	defer stop()
	var (
		wg    sync.WaitGroup
		mu    sync.Mutex
		fatal error
		done  int
	)
	stopping := func(err error) bool {
		var limited *jira.RateLimitError
		if errors.Is(err, jira.ErrUnauthorized) || errors.As(err, &limited) || ctx.Err() != nil {
			mu.Lock()
			if fatal == nil {
				fatal = err
				if fatal == nil {
					fatal = ctx.Err()
				}
			}
			mu.Unlock()
			stop()
			return true
		}
		return false
	}
	next := make(chan int)
	for range min(lookups, n) {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for i := range next {
				reply, history, t := at(i)
				var a answer
				if reply {
					author, wrote, ok, err := e.src.LastPublicComment(ctx, t.Key)
					if err != nil && stopping(err) {
						continue
					}
					a.comment, a.author, a.wrote, a.found = err == nil, author, wrote, ok
				}
				if history {
					when, ok, err := e.src.StatusEnteredAt(ctx, t.Key, t.StatusID)
					if err != nil && stopping(err) {
						continue
					}
					a.history, a.historyErr, a.entered, a.seen = true, err != nil, when, ok
				}
				answers[i] = a
				mu.Lock()
				done++
				f := 0.1 + 0.85*float64(done)/float64(n)
				mu.Unlock()
				e.tell(f)
			}
		}()
	}
	for i := range n {
		if ctx.Err() != nil {
			break
		}
		next <- i
	}
	close(next)
	wg.Wait()
	if fatal != nil {
		return fatal
	}
	for i, a := range answers {
		_, _, t := at(i)
		if a.comment {
			r := reply{updated: t.Updated}
			if a.found && a.author != "" && a.author == t.ReporterID && t.ReporterID != t.AssigneeID {
				w := a.wrote
				r.at = &w
			}
			e.replies[t.Key] = r
		}
		switch {
		case !a.history:
		case a.historyErr:
			// One ticket's history failing does not take the centre down: the
			// box counts from when it was created, and is asked again next time.
			unread[t.Key] = t.Created
		case a.seen:
			e.entered[t.Key] = entered{status: t.StatusID, at: a.entered}
		default:
			e.entered[t.Key] = entered{status: t.StatusID, at: t.Created}
		}
	}
	return nil
}

// toTicket reads the fields the centre uses out of a search hit.
func toTicket(is jira.Issue) model.Ticket {
	t := model.Ticket{Key: is.Key, Custom: map[string]json.RawMessage{}}
	str := func(name string) string {
		var s string
		_ = json.Unmarshal(is.Fields[name], &s)
		return s
	}
	t.Summary = str("summary")
	t.Due = str("duedate")
	t.Created, _ = jira.ParseTime(str("created"))
	t.Updated, _ = jira.ParseTime(str("updated"))

	var named struct {
		ID          string `json:"id"`
		Name        string `json:"name"`
		AccountID   string `json:"accountId"`
		DisplayName string `json:"displayName"`
	}
	obj := func(name string) {
		named.ID, named.Name, named.AccountID, named.DisplayName = "", "", "", ""
		_ = json.Unmarshal(is.Fields[name], &named)
	}
	obj("status")
	t.StatusID, t.Status = named.ID, named.Name
	obj("issuetype")
	t.Type = named.Name
	obj("priority")
	t.Priority = named.Name
	obj("assignee")
	t.AssigneeID, t.Assignee = named.AccountID, named.DisplayName
	obj("reporter")
	t.Reporter, t.ReporterID = named.DisplayName, named.AccountID
	t.Links = linksOf(is.Fields["issuelinks"])

	for id, raw := range is.Fields {
		if strings.HasPrefix(id, "customfield_") {
			t.Custom[id] = raw
		}
	}
	return t
}

// linksOf reads a ticket's issue links. Jira words each from both ends
// ("blocks" / "is blocked by"); the end facing this ticket is kept. Links to
// tickets the user may not see are not sent by Jira at all.
// LinksOf reads a ticket's "issuelinks" field, as on the floor.
func LinksOf(raw json.RawMessage) []model.Link {
	out := linksOf(raw)
	if out == nil {
		out = []model.Link{}
	}
	return out
}

func linksOf(raw json.RawMessage) []model.Link {
	var list []struct {
		ID   string `json:"id"`
		Type struct {
			Name    string `json:"name"`
			Inward  string `json:"inward"`
			Outward string `json:"outward"`
		} `json:"type"`
		Inward  *linked `json:"inwardIssue"`
		Outward *linked `json:"outwardIssue"`
	}
	if len(raw) == 0 || json.Unmarshal(raw, &list) != nil {
		return nil
	}
	var out []model.Link
	for _, l := range list {
		other, relation := l.Outward, l.Type.Outward
		if l.Inward != nil {
			// the other ticket is at the inward end: this one "is blocked by" it
			other, relation = l.Inward, l.Type.Inward
		}
		if other == nil || other.Key == "" {
			continue
		}
		blocks := strings.EqualFold(l.Type.Name, "Blocks") || strings.Contains(strings.ToLower(l.Type.Inward), "blocked") || strings.Contains(l.Type.Inward, "차단")
		out = append(out, model.Link{
			ID:       l.ID,
			Key:      other.Key,
			Summary:  other.Fields.Summary,
			Status:   other.Fields.Status.Name,
			Category: other.Fields.Status.Category.Key,
			Relation: relation,
			Blocker:  blocks && l.Inward != nil,
			Type:     other.Fields.Type.Name,
		})
	}
	return out
}

// linked is the other end of an issue link, as Jira sends it.
type linked struct {
	Key    string `json:"key"`
	Fields struct {
		Summary string `json:"summary"`
		Status  struct {
			Name     string `json:"name"`
			Category struct {
				Key string `json:"key"`
			} `json:"statusCategory"`
		} `json:"status"`
		Type struct {
			Name string `json:"name"`
		} `json:"issuetype"`
	} `json:"fields"`
}
