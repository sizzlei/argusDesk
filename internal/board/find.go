package board

import (
	"context"
	"errors"
	"regexp"
	"slices"
	"sort"
	"strings"

	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
)

// FindLimit is how many tickets a lookup in Jira shows at most.
const FindLimit = 30

// firstPager is a source that can stop after the first page of a search.
type firstPager interface {
	SearchFirst(ctx context.Context, jql string, fields []string, max int) ([]jira.Issue, error)
}

var (
	keyLike  = regexp.MustCompile(`^[A-Za-z][A-Za-z0-9_]*-\d+$`)
	onlyNum  = regexp.MustCompile(`^\d+$`)
	textJunk = regexp.MustCompile(`[+\-&|!(){}\[\]^~*?:\\/"']+`)
)

// fields is what a search asks Jira for: what a box shows, and the fields the
// settings name (ids, as found when preparing).
func (e *Engine) fields(ids map[string]string) []string {
	f := []string{"summary", "status", "issuetype", "priority", "assignee", "reporter", "created", "updated", "duedate", "issuelinks"}
	for _, id := range ids {
		if !slices.Contains(f, id) {
			f = append(f, id)
		}
	}
	return f
}

// FindJQL is the Jira query for a lookup: the configured projects, finished
// tickets included, newest change first. A key ("ABC-12") is matched as a key;
// a bare number as that number in every project, or as text; anything else as
// text (summary, description, comments). "" when there is nothing to look for.
func FindJQL(projects []string, query string) string {
	q := strings.TrimSpace(query)
	if q == "" || len(projects) == 0 {
		return ""
	}
	quoted := make([]string, len(projects))
	for i, p := range projects {
		quoted[i] = `"` + p + `"`
	}
	scope := "project in (" + strings.Join(quoted, ", ") + ")"
	const order = " ORDER BY updated DESC"
	if keyLike.MatchString(q) {
		return scope + ` AND key = "` + strings.ToUpper(q) + `"` + order
	}
	text := strings.Join(strings.Fields(textJunk.ReplaceAllString(q, " ")), " ")
	var or []string
	if onlyNum.MatchString(q) {
		keys := make([]string, len(projects))
		for i, p := range projects {
			keys[i] = `"` + p + "-" + q + `"`
		}
		or = append(or, "issuekey in ("+strings.Join(keys, ", ")+")")
	}
	if text != "" {
		or = append(or, `text ~ "`+text+`"`)
	}
	if len(or) == 0 {
		return ""
	}
	return scope + " AND (" + strings.Join(or, " OR ") + ")" + order
}

// projects are the Jira projects the settings' floors read, in order, once each.
func (e *Engine) projects() []string {
	var out []string
	for _, sp := range e.cfg.Spaces {
		if sp.Project != "" && !slices.Contains(out, sp.Project) {
			out = append(out, sp.Project)
		}
	}
	return out
}

// Find looks a ticket up in Jira, open or long finished, and returns it as a
// box of the floor its project belongs to, worked out the same way as on the
// floor. It does not wait for a refresh under way, nor change what the engine
// keeps. A ticket of a type no floor takes is still shown, as unsorted.
func (e *Engine) Find(ctx context.Context, query string) ([]model.Box, error) {
	jql := FindJQL(e.projects(), query)
	if jql == "" {
		return []model.Box{}, nil
	}
	ids := map[string]string{}
	if m := e.ids.Load(); m != nil {
		ids = *m
	}
	names := map[string]string{}
	if m := e.names.Load(); m != nil {
		names = *m
	}
	fields := e.fields(ids)
	var found []jira.Issue
	var err error
	if p, ok := e.src.(firstPager); ok {
		found, err = p.SearchFirst(ctx, jql, fields, FindLimit)
	} else {
		found, err = e.src.Search(ctx, jql, fields)
	}
	if err != nil {
		// a word Jira cannot search for (too short, only stop words) is no failure
		var je *jira.HTTPError
		if errors.As(err, &je) && je.Code == 400 && !keyLike.MatchString(strings.TrimSpace(query)) {
			return []model.Box{}, nil
		}
		return nil, err
	}
	if len(found) > FindLimit {
		found = found[:FindLimit]
	}
	// each ticket to the first floor of its project that takes its type
	tickets := map[string][]model.Ticket{}
	order := map[string]int{}
	for i, is := range found {
		t := toTicket(is)
		order[t.Key] = i
		project, _, _ := strings.Cut(t.Key, "-")
		home := ""
		for _, sp := range e.cfg.Spaces {
			if sp.Project != project {
				continue
			}
			if home == "" {
				home = sp.ID
			}
			if _, ok := sp.Types[t.Type]; ok {
				home = sp.ID
				break
			}
		}
		if home != "" {
			tickets[home] = append(tickets[home], t)
		}
	}
	snap := Assemble(Input{
		Config: e.cfg, Tickets: tickets, FieldID: ids, StatusName: names, Me: e.me,
		BrowseURL: e.src.BrowseURL, Now: e.now(),
	})
	sort.SliceStable(snap.Boxes, func(i, j int) bool { return order[snap.Boxes[i].Key] < order[snap.Boxes[j].Key] })
	return snap.Boxes, nil
}
