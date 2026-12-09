package desk

import (
	"context"
	"errors"
	"fmt"
	"github.com/sizzlei/argusDesk/internal/config"
	"sort"
	"strings"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/jira"
)

// Some spaces only receive tickets; in others the team writes its own (the
// settings mark those with "create: true"). For those the app offers a form,
// laid out like a waybill, and makes the ticket in Jira.

// CreateForm is the waybill for one kind of ticket.
type CreateForm struct {
	Space  string             `json:"space"`
	Type   string             `json:"type"`
	Fields []jira.CreateField `json:"fields"` // what is filled in here: everything on Jira's own form the app can fill
	// Auto names fields the app cannot show that Jira fills in by itself.
	Auto []string `json:"auto"`
	// Blocked names required fields the app cannot fill in. With any, the
	// ticket has to be made in Jira: JiraURL is the page for it.
	Blocked []string `json:"blocked"`
	// Missing names fields the settings ask for that Jira's create screen
	// for this kind does not have: they cannot be filled in when it is made.
	Missing []string `json:"missing"`
	JiraURL string   `json:"jiraUrl"`
}

type createMeta struct {
	cfg    *config.Config // the settings it was read under: new settings read it again
	typeID string
	assign bool // the form takes an assignee; otherwise the ticket is assigned once made
	fields []jira.CreateField
	form   *CreateForm
	at     time.Time
}

var (
	metaMu    sync.Mutex
	metaCache = map[string]*createMeta{} // by project + "/" + type name
)

// createMetaFor reads what Jira wants for one kind of ticket. It is kept for
// ten minutes: the form is opened far more often than it changes.
func (a *App) createMetaFor(ctx context.Context, spaceID, typeName string) (*createMeta, string, error) {
	a.mu.Lock()
	cfg, client := a.cfg, a.client
	a.mu.Unlock()
	if cfg == nil || client == nil {
		return nil, "", errors.New("먼저 로그인해 주세요")
	}
	sp := cfg.Space(spaceID)
	if sp == nil || !sp.Create {
		return nil, "", errors.New("이 층에서는 티켓을 만들 수 없습니다")
	}
	if _, ok := sp.Types[typeName]; !ok {
		return nil, "", errors.New("설정에 없는 유형입니다")
	}
	id := sp.Project + "/" + typeName
	metaMu.Lock()
	m := metaCache[id]
	metaMu.Unlock()
	if m != nil && m.cfg == cfg && time.Since(m.at) < 10*time.Minute {
		return m, sp.Project, nil
	}
	types, err := client.IssueTypes(ctx, sp.Project)
	if err != nil {
		return nil, "", err
	}
	typeID := ""
	for _, t := range types {
		if t.Name == typeName {
			typeID = t.ID
		}
	}
	if typeID == "" {
		return nil, "", fmt.Errorf("%s 프로젝트에서 %q 유형으로 티켓을 만들 수 없습니다. 권한이나 설정의 유형 이름을 확인해 주세요", sp.Project, typeName)
	}
	fields, assign, err := client.CreateFields(ctx, sp.Project, typeID)
	if err != nil {
		return nil, "", err
	}
	m = &createMeta{cfg: cfg, typeID: typeID, assign: assign, at: time.Now(), form: &CreateForm{Space: spaceID, Type: typeName, Fields: []jira.CreateField{}, Blocked: []string{}, Auto: []string{}, Missing: []string{}}}
	// The settings may name the fields of this kind: then the waybill asks
	// for the title, the description and those marked create, in their order.
	if listed := sp.Types[typeName].Fields; len(listed) > 0 {
		fields = pickFields(fields, listed, m.form)
	}
	// Jira's own form for the kind is what the waybill shows: the title, the
	// description, the dates (asked for or not, side by side), what must be
	// filled in, then what may be.
	rank := func(f jira.CreateField) int {
		switch {
		case f.ID == "summary":
			return 0
		case f.ID == "description":
			return 1
		case f.Kind == jira.KindDate || f.Kind == jira.KindDateTime:
			return 2
		case f.Required:
			return 3
		}
		return 4
	}
	if len(sp.Types[typeName].Fields) == 0 {
		sort.SliceStable(fields, func(i, j int) bool { return rank(fields[i]) < rank(fields[j]) })
	}
	for _, f := range fields {
		// Several people can only be sent as Jira set them up.
		fillable := f.Kind != jira.KindOther && (f.Kind != jira.KindUsers || len(f.People) > 0)
		switch {
		case fillable:
			m.fields = append(m.fields, f)
			m.form.Fields = append(m.form.Fields, f)
		case f.Required && !f.HasDefault:
			m.form.Blocked = append(m.form.Blocked, f.Name)
		case f.Required:
			m.form.Auto = append(m.form.Auto, f.Name)
		}
	}
	if pid, err := client.ProjectID(ctx, sp.Project); err == nil {
		m.form.JiraURL = client.CreateURL(pid, typeID)
	}
	metaMu.Lock()
	metaCache[id] = m
	metaMu.Unlock()
	return m, sp.Project, nil
}

// CreateForm returns the waybill for one kind of ticket in a space.
func (a *App) CreateForm(spaceID, typeName string) (*CreateForm, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	m, _, err := a.createMetaFor(ctx, spaceID, typeName)
	if err != nil {
		return nil, err
	}
	return m.form, nil
}

// CreateTicket makes a ticket from a filled-in waybill and returns its key.
// values holds the form by field id (a string, or a list of option ids);
// assignee is "me", an account id, or "" for nobody.
func (a *App) CreateTicket(spaceID, typeName string, values map[string]any, assignee string) (string, error) {
	c, me, err := a.jira()
	if err != nil {
		return "", err
	}
	if assignee == "me" {
		if err := a.spent(); err != nil {
			return "", fmt.Errorf("%s 담당자를 비우거나 다른 사람으로 정해 주세요", strings.TrimSuffix(err.Error(), "."))
		}
		assignee = me.AccountID
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	m, project, err := a.createMetaFor(ctx, spaceID, typeName)
	if err != nil {
		return "", err
	}
	if len(m.form.Blocked) > 0 {
		return "", fmt.Errorf("이 유형은 앱에서 입력할 수 없는 필수 항목(%s)이 있어 Jira에서 만들어야 합니다", strings.Join(m.form.Blocked, ", "))
	}
	a.mu.Lock()
	offset := time.Now().In(a.cfg.Location()).Format("-0700")
	a.mu.Unlock()
	for _, f := range m.fields { // "me" in a person field is me
		if v, _ := values[f.ID].(string); f.Kind == jira.KindUser && v == "me" {
			values[f.ID] = me.AccountID
		}
	}
	with := assignee
	if !m.assign {
		with = "" // Jira refuses an assignee its form does not hold
	}
	key, err := c.CreateIssue(ctx, project, m.typeID, m.fields, values, with, offset)
	if err != nil {
		return "", err
	}
	if assignee != "" && !m.assign {
		if err := c.Assign(ctx, key, assignee); err != nil {
			a.notify.touched(key)
			a.Refresh()
			return key, fmt.Errorf("%s 티켓은 만들었지만 담당자를 정하지 못했습니다: %w", key, err)
		}
	}
	a.notify.touched(key) // my own new box is not news to me
	a.Refresh()
	return key, nil
}

// TeamPeople lists the team, for assigning a ticket to someone: the people
// registered on the team server (their Jira account, signed in to Jira
// through Argus), whether or not they hold a ticket now. Their names are
// asked of Jira once per run. Without the team server, whoever has a ticket in
// the centre stands in. Myself aside; sorted by name.
func (a *App) TeamPeople() ([]jira.Person, error) {
	a.mu.Lock()
	server, team, tag := a.srv.client, a.srv.team, a.srv.teamTag
	seen := map[string]string{} // names the centre already has
	if a.engine != nil {
		if snap := a.engine.Last(); snap != nil {
			for _, m := range snap.Members {
				seen[m.ID] = m.Name
			}
		}
	}
	a.mu.Unlock()
	if team == nil && server != nil {
		ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
		if got, changed, err := server.Team(ctx, &tag); err == nil && changed {
			team = got
			a.mu.Lock()
			a.srv.team, a.srv.teamTag = got, tag
			a.mu.Unlock()
		}
		cancel()
	}
	names := map[string]string{}
	if team == nil {
		names = seen // no team server: those with tickets
	} else {
		var missing []string
		a.mu.Lock()
		for _, m := range team.Members {
			id := m.JiraAccountID
			switch {
			case id == "":
			case a.srv.names[id] != "":
				names[id] = a.srv.names[id]
			case seen[id] != "":
				names[id] = seen[id]
			default:
				names[id] = ""
				missing = append(missing, id)
			}
		}
		a.mu.Unlock()
		if len(missing) > 0 {
			if c, _, err := a.jira(); err == nil {
				ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
				got, err := c.People(ctx, missing)
				cancel()
				if err == nil {
					a.mu.Lock()
					if a.srv.names == nil {
						a.srv.names = map[string]string{}
					}
					for _, p := range got {
						a.srv.names[p.ID], names[p.ID] = p.Name, p.Name
					}
					a.mu.Unlock()
				}
			}
		}
	}
	a.mu.Lock()
	if a.me != nil {
		delete(names, a.me.AccountID) // "나에게 배정" is a button of its own
	}
	a.mu.Unlock()
	out := make([]jira.Person, 0, len(names))
	for id, n := range names {
		if n != "" { // closed accounts have no name from Jira: not offered
			out = append(out, jira.Person{ID: id, Name: n})
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// FindAssignable looks up, by a part of their name, the people a ticket can
// be given to: those Jira lets be assigned in its project (the service desk's
// agents), not everyone on the site.
func (a *App) FindAssignable(key, query string) ([]jira.Person, error) {
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return c.Assignable(ctx, strings.TrimSpace(key), strings.TrimSpace(query))
}

// FindPeople looks people up in Jira by a part of their name, for the person
// fields of a waybill.
func (a *App) FindPeople(query string) ([]jira.Person, error) {
	query = strings.TrimSpace(query)
	if query == "" {
		return []jira.Person{}, nil
	}
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	return c.FindPeople(ctx, query)
}

// pickFields keeps, of Jira's create screen, the title, the description and
// the fields the settings mark create, in the settings' order (required there
// makes them required here). A field Jira requires that the settings left
// out is kept too, marked Forced, or the ticket could not be made. Fields the
// settings name that the screen does not have are noted in form.Missing.
func pickFields(screen []jira.CreateField, listed []config.TypeField, form *CreateForm) []jira.CreateField {
	match := func(f jira.CreateField, name string) bool {
		return f.ID == name || strings.EqualFold(strings.TrimSpace(f.Name), strings.TrimSpace(name))
	}
	var out []jira.CreateField
	used := map[string]bool{}
	for _, id := range []string{"summary", "description"} {
		for _, f := range screen {
			if f.ID == id {
				out = append(out, f)
				used[f.ID] = true
			}
		}
	}
	for _, want := range listed {
		if !want.Create {
			continue
		}
		found := false
		for _, f := range screen {
			if used[f.ID] && match(f, want.Name) {
				found = true // the same field named twice ("설명" and its id): asked once
				break
			}
			if !used[f.ID] && match(f, want.Name) {
				f.Required = f.Required || want.Required
				out = append(out, f)
				used[f.ID] = true
				found = true
				break
			}
		}
		if !found {
			form.Missing = append(form.Missing, want.Name)
		}
	}
	for _, f := range screen {
		if !used[f.ID] && f.Required && !f.HasDefault {
			f.Forced = true
			out = append(out, f)
			used[f.ID] = true
		}
	}
	return out
}
