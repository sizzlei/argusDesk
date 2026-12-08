package desk

import (
	"context"
	"errors"
	"slices"
	"time"

	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
)

// A ticket I made can be changed from its window: the title, the description
// and the fields the settings list for its kind, as far as Jira's edit
// screen lets me. The schedule and the approvers have their own controls in
// the window and are not repeated here.

// EditForm is what a ticket of mine can be changed in.
type EditForm struct {
	Key    string             `json:"key"`
	Fields []jira.CreateField `json:"fields"` // each holding what the ticket has now
	// Kept names fields left to Jira: rich text the form would lose (a
	// table, a picture, a link).
	Kept []string `json:"kept"`
}

// editTarget finds the ticket among the boxes, checks it is mine, and lists
// the field ids its form offers.
func (a *App) editTarget(key string, me *jira.User) ([]string, error) {
	a.mu.Lock()
	cfg, engine := a.cfg, a.engine
	a.mu.Unlock()
	if cfg == nil || engine == nil {
		return nil, errors.New("먼저 로그인해 주세요")
	}
	var box *model.Box
	if snap := engine.Last(); snap != nil {
		for i := range snap.Boxes {
			if snap.Boxes[i].Key == key {
				box = &snap.Boxes[i]
			}
		}
	}
	if box == nil {
		return nil, errors.New("센터에 없는 티켓입니다")
	}
	if box.ReporterID == "" || box.ReporterID != me.AccountID {
		return nil, errors.New("내가 만든 티켓만 앱에서 고칠 수 있습니다")
	}
	ids := []string{"summary", "description"}
	sp := cfg.Space(box.Space)
	if sp == nil {
		return ids, nil
	}
	skip := map[string]bool{}
	sched, _ := scheduleFields(sp, box.Type, engine)
	for _, id := range sched {
		skip[id] = true
	}
	for _, n := range sp.Approvers(box.Type) {
		if id := engine.FieldID(n); id != "" {
			skip[id] = true
		}
	}
	if t, ok := sp.Types[box.Type]; ok {
		for _, f := range t.Fields {
			if id := engine.FieldID(f.Name); id != "" && !skip[id] && !slices.Contains(ids, id) {
				ids = append(ids, id)
			}
		}
	}
	return ids, nil
}

// TicketEditForm returns the form a ticket of mine is changed in.
func (a *App) TicketEditForm(key string) (*EditForm, error) {
	c, me, err := a.jira()
	if err != nil {
		return nil, err
	}
	ids, err := a.editTarget(key, me)
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	fields, kept, err := c.EditForm(ctx, key, ids, a.location())
	if err != nil {
		return nil, err
	}
	if len(fields) == 0 {
		return nil, errors.New("Jira가 이 티켓을 고치도록 허락하지 않습니다. Jira에서 확인해 주세요")
	}
	if kept == nil {
		kept = []string{}
	}
	return &EditForm{Key: key, Fields: fields, Kept: kept}, nil
}

// UpdateTicket writes the changed fields of a ticket of mine. values holds
// only what changed, by field id (a string, or a list of option ids); an
// empty value clears the field.
func (a *App) UpdateTicket(key string, values map[string]any) error {
	loc := a.location()
	return a.write(key, func(ctx context.Context, c *jira.Client, me *jira.User) error {
		ids, err := a.editTarget(key, me)
		if err != nil {
			return err
		}
		fields, _, err := c.EditForm(ctx, key, ids, loc)
		if err != nil {
			return err
		}
		for _, f := range fields { // "me" in a person field is me
			if v, _ := values[f.ID].(string); f.Kind == jira.KindUser && v == "me" {
				values[f.ID] = me.AccountID
			}
		}
		return c.UpdateIssue(ctx, key, fields, values, time.Now().In(loc).Format("-0700"))
	})
}

func (a *App) location() *time.Location {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cfg != nil {
		return a.cfg.Location()
	}
	return time.Local
}
