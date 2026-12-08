package jira

import (
	"context"
	"encoding/json"
	"fmt"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
)

// EditForm reads the fields of a ticket this user may change, among ids, in
// the order given: what Jira's edit screen offers, as the waybill's fields,
// each holding what the ticket has now (Default for text, dates and option
// ids, People for a person). Fields Jira does not offer, that the app cannot
// fill in, or whose rich text the form would lose (tables, pictures, links)
// are left out; kept names those last ones.
func (c *Client) EditForm(ctx context.Context, key string, ids []string, loc *time.Location) (fields []CreateField, kept []string, err error) {
	var meta struct {
		Fields map[string]metaField `json:"fields"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/issue/"+url.PathEscape(key)+"/editmeta", nil, &meta); err != nil {
		return nil, nil, err
	}
	var now struct {
		Fields map[string]json.RawMessage `json:"fields"`
	}
	path := "/rest/api/3/issue/" + url.PathEscape(key) + "?fields=" + url.QueryEscape(strings.Join(ids, ","))
	if err := c.do(ctx, http.MethodGet, path, nil, &now); err != nil {
		return nil, nil, err
	}
	fields = []CreateField{}
	for _, id := range ids {
		m, ok := meta.Fields[id]
		if !ok || handled[id] {
			continue
		}
		m.FieldID = id
		f := CreateField{ID: id, Name: m.Name, Required: m.Required, Kind: m.kind()}
		if f.Kind == KindOther || f.Kind == KindLinks || f.Kind == KindUsers {
			continue
		}
		for _, a := range m.Allowed {
			name := a.Value
			if name == "" {
				name = a.Name
			}
			f.Options = append(f.Options, Option{ID: a.ID, Name: name})
		}
		if !current(&f, now.Fields[id], loc) {
			kept = append(kept, f.Name)
			continue
		}
		fields = append(fields, f)
	}
	return fields, kept, nil
}

// current puts what the ticket holds into f, as the form shows it. false: a
// rich text the form would not give back as it is.
func current(f *CreateField, raw json.RawMessage, loc *time.Location) bool {
	if len(raw) == 0 || string(raw) == "null" {
		return true
	}
	type ref struct {
		ID          string `json:"id"`
		AccountID   string `json:"accountId"`
		DisplayName string `json:"displayName"`
	}
	switch f.Kind {
	case KindText, KindDate:
		json.Unmarshal(raw, &f.Default)
	case KindLong:
		var s string
		if json.Unmarshal(raw, &s) == nil { // a plain-text field
			f.Default = s
			return true
		}
		if !plainADF(raw) {
			return false
		}
		f.Default = adfText(raw)
	case KindDateTime:
		var s string
		if json.Unmarshal(raw, &s) == nil && s != "" {
			if t, err := ParseTime(s); err == nil {
				f.Default = t.In(loc).Format("2006-01-02T15:04")
			}
		}
	case KindNumber:
		var n float64
		if json.Unmarshal(raw, &n) == nil {
			f.Default = strconv.FormatFloat(n, 'f', -1, 64)
		}
	case KindOption:
		var r ref
		if json.Unmarshal(raw, &r) == nil {
			f.Default = r.ID
		}
	case KindOptions:
		var rs []ref
		if json.Unmarshal(raw, &rs) == nil {
			ids := make([]string, 0, len(rs))
			for _, r := range rs {
				ids = append(ids, r.ID)
			}
			f.Default = strings.Join(ids, ",")
		}
	case KindUser:
		var r ref
		if json.Unmarshal(raw, &r) == nil && r.AccountID != "" {
			f.People = []Person{{ID: r.AccountID, Name: r.DisplayName}}
		}
	}
	return true
}

// plainADF tells rich text the form gives back unchanged: paragraphs,
// bullet lists, bold and code, line breaks. Anything else (a table, a
// picture, a link, a heading) would be lost by editing it here.
func plainADF(raw json.RawMessage) bool {
	type node struct {
		Type    string            `json:"type"`
		Content []json.RawMessage `json:"content"`
		Marks   []struct {
			Type string `json:"type"`
		} `json:"marks"`
	}
	var walk func(json.RawMessage) bool
	walk = func(r json.RawMessage) bool {
		var n node
		if json.Unmarshal(r, &n) != nil {
			return false
		}
		switch n.Type {
		case "doc", "paragraph", "bulletList", "listItem", "text", "hardBreak":
		default:
			return false
		}
		for _, m := range n.Marks {
			if m.Type != "strong" && m.Type != "code" {
				return false
			}
		}
		for _, c := range n.Content {
			if !walk(c) {
				return false
			}
		}
		return true
	}
	return walk(raw)
}

// UpdateIssue changes the given fields of a ticket. values holds the form by
// field id, only what changed; an empty value clears the field, unless Jira
// wants it filled. offset is the time zone of times typed in ("+0900").
func (c *Client) UpdateIssue(ctx context.Context, key string, fields []CreateField, values map[string]any, offset string) error {
	known := map[string]CreateField{}
	for _, f := range fields {
		known[f.ID] = f
	}
	body := map[string]any{}
	for id, v := range values {
		f, ok := known[id]
		if !ok {
			return fmt.Errorf("이 티켓에서 고칠 수 없는 항목입니다: %s", id)
		}
		val, has, err := fieldValue(f, v, offset)
		if err != nil {
			return err
		}
		if !has {
			if f.Required {
				return fmt.Errorf("%s 항목을 입력해 주세요", f.Name)
			}
			if f.Kind == KindOptions {
				val = []any{}
			} else {
				val = nil
			}
		}
		body[id] = val
	}
	if len(body) == 0 {
		return nil
	}
	return c.do(ctx, http.MethodPut, "/rest/api/3/issue/"+url.PathEscape(key), map[string]any{"fields": body}, nil)
}
