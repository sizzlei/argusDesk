package jira

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"time"
)

// SaysNo tells an option that means "not yet" or "no" from one that means
// yes, by its name: "배포 일정 미정", "미확정", "N", "No", "아니오", "해당 없음".
func SaysNo(name string) bool {
	n := strings.ToLower(strings.TrimSpace(name))
	if n == "n" || n == "no" || n == "false" || n == "x" {
		return true
	}
	for _, w := range []string{"미정", "미확정", "미완료", "아니", "해당 없음", "해당없음", "없음", "보류", "not ", "none"} {
		if strings.Contains(n, w) {
			return true
		}
	}
	return false
}

// EditField is one field of a ticket the team may change from its window,
// with what it holds now.
type EditField struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Kind     string   `json:"kind"`     // "date" | "datetime" | "checkbox" | "option" | "user" | "users" | "other"
	Options  []Option `json:"options"`  // for checkbox and option
	Value    string   `json:"value"`    // date "2026-11-27", date-time "2026-11-27T14:00" (local), "" = empty
	Chosen   []string `json:"chosen"`   // option ids ticked; for a person field the account ids in it
	People   []Person `json:"people"`   // for a person field: who is in it now
	Editable bool     `json:"editable"` // false: Jira does not let this user change it here
	// Role is what the field means to the centre, filled in by the app:
	// "deploy" (when it goes to production), "date" (another date of the
	// schedule) or "confirm" (the box that says the deployment date is settled).
	Role string `json:"role"`
	// For a yes-or-no field: the option that says yes, the one that says no
	// ("" when there is none, as in a checkbox: then clearing it says no).
	Yes string `json:"yes"`
	No  string `json:"no"`
}

// EditFields reads the given fields of a ticket: whether this user may edit
// them (Jira's edit screen), how, and what they hold now. Date-times are
// shown in loc.
func (c *Client) EditFields(ctx context.Context, key string, ids []string, loc *time.Location) ([]EditField, error) {
	if len(ids) == 0 {
		return []EditField{}, nil
	}
	var meta struct {
		Fields map[string]struct {
			Name   string `json:"name"`
			Schema struct {
				Type  string `json:"type"`
				Items string `json:"items"`
			} `json:"schema"`
			AllowedValues []struct {
				ID    string `json:"id"`
				Value string `json:"value"`
				Name  string `json:"name"`
			} `json:"allowedValues"`
		} `json:"fields"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/issue/"+url.PathEscape(key)+"/editmeta", nil, &meta); err != nil {
		return nil, err
	}
	var now struct {
		Fields map[string]json.RawMessage `json:"fields"`
		Names  map[string]string          `json:"names"`
	}
	path := "/rest/api/3/issue/" + url.PathEscape(key) + "?expand=names&fields=" + url.QueryEscape(strings.Join(ids, ","))
	if err := c.do(ctx, http.MethodGet, path, nil, &now); err != nil {
		return nil, err
	}
	out := make([]EditField, 0, len(ids))
	for _, id := range ids {
		f := EditField{ID: id, Name: now.Names[id], Kind: "other", Options: []Option{}, Chosen: []string{}, People: []Person{}}
		m, editable := meta.Fields[id]
		if editable {
			f.Editable = true
			if m.Name != "" {
				f.Name = m.Name
			}
			switch {
			case m.Schema.Type == "date":
				f.Kind = "date"
			case m.Schema.Type == "datetime":
				f.Kind = "datetime"
			case m.Schema.Type == "user":
				f.Kind = "user"
			case m.Schema.Type == "array" && m.Schema.Items == "user":
				f.Kind = "users"
			case m.Schema.Type == "array" && m.Schema.Items == "option":
				f.Kind = "checkbox"
			case m.Schema.Type == "option":
				f.Kind = "option"
			}
			for _, v := range m.AllowedValues {
				name := v.Value
				if name == "" {
					name = v.Name
				}
				f.Options = append(f.Options, Option{ID: v.ID, Name: name})
			}
		}
		raw := now.Fields[id]
		if people, ok := personValue(raw); ok {
			if f.Kind == "other" {
				f.Kind = "users" // shown, not changed: Jira's edit screen does not have it
			}
			f.People = people
			for _, p := range people {
				f.Chosen = append(f.Chosen, p.ID)
			}
			out = append(out, f)
			continue
		}
		if f.Kind == "user" || f.Kind == "users" {
			out = append(out, f) // empty
			continue
		}
		var s string
		if json.Unmarshal(raw, &s) == nil && s != "" {
			if t, err := ParseTime(s); err == nil {
				if f.Kind == "other" {
					f.Kind = "datetime"
				}
				f.Value = t.In(loc).Format("2006-01-02T15:04")
			} else {
				if f.Kind == "other" && len(s) == 10 {
					f.Kind = "date"
				}
				f.Value = s
			}
		}
		var many []struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(raw, &many) == nil {
			for _, o := range many {
				f.Chosen = append(f.Chosen, o.ID)
			}
			if f.Kind == "other" && len(many) > 0 {
				f.Kind = "checkbox"
			}
		}
		var one struct {
			ID string `json:"id"`
		}
		if json.Unmarshal(raw, &one) == nil && one.ID != "" {
			f.Chosen = []string{one.ID}
		}
		for _, o := range f.Options {
			switch {
			case SaysNo(o.Name):
				if f.No == "" {
					f.No = o.ID
				}
			case f.Yes == "":
				f.Yes = o.ID
			}
		}
		out = append(out, f)
	}
	return out, nil
}

// personValue reads a person field's value: one person or a list of them.
// ok is false when the value is not people (an empty list is people).
func personValue(raw json.RawMessage) ([]Person, bool) {
	type user struct {
		AccountID   string `json:"accountId"`
		DisplayName string `json:"displayName"`
	}
	var one user
	if json.Unmarshal(raw, &one) == nil && one.AccountID != "" {
		return []Person{{ID: one.AccountID, Name: one.DisplayName}}, true
	}
	var many []user
	if json.Unmarshal(raw, &many) != nil || len(many) == 0 || many[0].AccountID == "" {
		return nil, false
	}
	out := make([]Person, 0, len(many))
	for _, u := range many {
		out = append(out, Person{ID: u.AccountID, Name: u.DisplayName})
	}
	return out, true
}

// SetField writes one field of a ticket. value is a date ("2026-11-27"), a
// local date-time ("2026-11-27T14:00", read in loc) or "" to clear; chosen are
// option ids for a checkbox or select field.
func (c *Client) SetField(ctx context.Context, key, id, kind, value string, chosen []string, loc *time.Location) error {
	var v any
	switch kind {
	case "date":
		if value != "" {
			if _, err := time.Parse("2006-01-02", value); err != nil {
				return fmt.Errorf("날짜는 2026-11-27 형식이어야 합니다 (%q)", value)
			}
			v = value
		}
	case "datetime":
		if value != "" {
			t, err := time.ParseInLocation("2006-01-02T15:04", value, loc)
			if err != nil {
				return fmt.Errorf("날짜와 시각을 읽을 수 없습니다 (%q)", value)
			}
			v = t.Format("2006-01-02T15:04:05.000-0700")
		}
	case "checkbox":
		list := []any{}
		for _, o := range chosen {
			list = append(list, map[string]string{"id": o})
		}
		v = list
	case "option":
		if len(chosen) > 0 {
			v = map[string]string{"id": chosen[0]}
		}
	case "user":
		if len(chosen) > 0 && chosen[0] != "" {
			v = map[string]string{"accountId": chosen[0]}
		}
	case "users":
		list := []any{}
		for _, p := range chosen {
			if p != "" {
				list = append(list, map[string]string{"accountId": p})
			}
		}
		v = list
	default:
		return errors.New("이 필드는 앱에서 바꿀 수 없습니다. Jira에서 바꿔 주세요")
	}
	body := map[string]any{"fields": map[string]any{id: v}}
	return c.do(ctx, http.MethodPut, "/rest/api/3/issue/"+url.PathEscape(key), body, nil)
}

// FieldAnswers reads what a ticket holds in the given fields (those of the
// screen it was made with), each as text for reading: options by name,
// people by name, dates in loc, rich text as the comment box writes it.
// Empty fields are left out, as an unanswered question of a form is.
func (c *Client) FieldAnswers(ctx context.Context, key string, fields []CreateField, loc *time.Location) ([]Answer, error) {
	out := []Answer{}
	var ids []string
	for _, f := range fields {
		if !strings.Contains(f.ID, ".") { // "issuelinks.type" and the like are parts of a field
			ids = append(ids, f.ID)
		}
	}
	if len(ids) == 0 {
		return out, nil
	}
	var now struct {
		Fields   map[string]json.RawMessage `json:"fields"`
		Rendered map[string]json.RawMessage `json:"renderedFields"`
	}
	path := "/rest/api/3/issue/" + url.PathEscape(key) + "?fields=" + url.QueryEscape(strings.Join(ids, ",")) + "&expand=renderedFields"
	if err := c.do(ctx, http.MethodGet, path, nil, &now); err != nil {
		return nil, err
	}
	for _, f := range fields {
		raw := now.Fields[f.ID]
		if v := answerText(raw, loc); v != "" {
			a := Answer{Label: f.Name, Value: v}
			// rich text is drawn as Jira draws it, so code shows as code only
			// where it was written as code
			var doc struct {
				Type string `json:"type"`
			}
			var html string
			if json.Unmarshal(raw, &doc) == nil && doc.Type == "doc" && json.Unmarshal(now.Rendered[f.ID], &html) == nil {
				a.HTML = strings.TrimSpace(html)
			}
			out = append(out, a)
		}
	}
	return out, nil
}

// answerText writes one field's value for reading ("" = empty).
func answerText(raw json.RawMessage, loc *time.Location) string {
	if len(raw) == 0 || string(raw) == "null" {
		return ""
	}
	var s string
	if json.Unmarshal(raw, &s) == nil {
		if t, err := ParseTime(s); err == nil && len(s) > 10 {
			return t.In(loc).Format("2006-01-02 15:04")
		}
		return strings.TrimSpace(s)
	}
	var n json.Number
	if json.Unmarshal(raw, &n) == nil {
		return n.String()
	}
	var b bool
	if json.Unmarshal(raw, &b) == nil {
		if b {
			return "예"
		}
		return "아니요"
	}
	var list []json.RawMessage
	if json.Unmarshal(raw, &list) == nil {
		var parts []string
		for _, item := range list {
			if v := answerText(item, loc); v != "" {
				parts = append(parts, v)
			}
		}
		return strings.Join(parts, ", ")
	}
	var obj struct {
		Type        string          `json:"type"` // "doc": rich text
		Value       string          `json:"value"`
		Name        string          `json:"name"`
		DisplayName string          `json:"displayName"`
		Key         string          `json:"key"`
		Child       json.RawMessage `json:"child"` // the second level of a cascading choice
	}
	if json.Unmarshal(raw, &obj) != nil {
		return ""
	}
	switch {
	case obj.Type == "doc":
		return adfText(raw)
	case obj.Value != "":
		if c := answerText(obj.Child, loc); c != "" {
			return obj.Value + " > " + c
		}
		return obj.Value
	case obj.DisplayName != "":
		return obj.DisplayName
	case obj.Name != "":
		return obj.Name
	}
	return obj.Key
}
