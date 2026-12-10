package jira

import (
	"context"
	"encoding/json"
	"net/http"
	"net/url"
	"strings"
)

// LinkType is a kind of link the site has, worded from both ends:
// "blocks" (outward) and "is blocked by" (inward).
type LinkType struct {
	ID      string `json:"id"`
	Name    string `json:"name"`
	Inward  string `json:"inward"`
	Outward string `json:"outward"`
}

// LinkKinds lists the kinds of link the site has, with both wordings.
func (c *Client) LinkKinds(ctx context.Context) ([]LinkType, error) {
	var res struct {
		Types []LinkType `json:"issueLinkTypes"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/issueLinkType", nil, &res); err != nil {
		return nil, err
	}
	if res.Types == nil {
		res.Types = []LinkType{}
	}
	return res.Types, nil
}

// Picked is a ticket offered while typing, in any project the user may see.
type Picked struct {
	Key     string `json:"key"`
	Summary string `json:"summary"`
}

// PickIssues is Jira's own ticket picker: keys and titles that match the
// text, the ticket being worked on (current) left out. At most max.
func (c *Client) PickIssues(ctx context.Context, query, current string, max int) ([]Picked, error) {
	q := url.Values{"query": {query}, "showSubTasks": {"true"}, "showSubTaskParent": {"true"}}
	if current != "" {
		q.Set("currentIssueKey", current)
	}
	var res struct {
		Sections []struct {
			Issues []struct {
				Key         string `json:"key"`
				SummaryText string `json:"summaryText"`
			} `json:"issues"`
		} `json:"sections"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/issue/picker?"+q.Encode(), nil, &res); err != nil {
		return nil, err
	}
	out := []Picked{}
	seen := map[string]bool{current: true}
	for _, s := range res.Sections {
		for _, is := range s.Issues {
			if is.Key == "" || seen[is.Key] {
				continue
			}
			seen[is.Key] = true
			out = append(out, Picked{Key: is.Key, Summary: is.SummaryText})
			if len(out) >= max {
				return out, nil
			}
		}
	}
	return out, nil
}

// LinkBody is what Jira takes to link two tickets. The ticket at the inward
// end reads the outward wording: with "Blocks", inward "A" and outward "B"
// make "A blocks B" (and "B is blocked by A").
func LinkBody(typeID, inward, outward string) map[string]any {
	return map[string]any{
		"type":         map[string]string{"id": typeID},
		"inwardIssue":  map[string]string{"key": inward},
		"outwardIssue": map[string]string{"key": outward},
	}
}

// Link links two tickets (see LinkBody for which end is which).
func (c *Client) Link(ctx context.Context, typeID, inward, outward string) error {
	return c.do(ctx, http.MethodPost, "/rest/api/3/issueLink", LinkBody(typeID, inward, outward), nil)
}

// Unlink takes a link away, by its id.
func (c *Client) Unlink(ctx context.Context, id string) error {
	return c.do(ctx, http.MethodDelete, "/rest/api/3/issueLink/"+url.PathEscape(id), nil, nil)
}

// IssueLinks reads a ticket's links as Jira sends them (its "issuelinks" field).
func (c *Client) IssueLinks(ctx context.Context, key string) (json.RawMessage, error) {
	var res struct {
		Fields map[string]json.RawMessage `json:"fields"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/issue/"+url.PathEscape(strings.TrimSpace(key))+"?fields=issuelinks", nil, &res); err != nil {
		return nil, err
	}
	return res.Fields["issuelinks"], nil
}
