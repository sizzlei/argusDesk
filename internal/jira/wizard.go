package jira

import (
	"context"
	"net/http"
	"net/url"
	"strconv"
)

// What the settings wizard reads to suggest a first settings file: the
// projects one can see, and for one project its kinds of ticket with the
// statuses each can be in (and their category: to do, in progress, done).

// Project is a Jira project this user can see.
type Project struct {
	Key         string `json:"key"`
	Name        string `json:"name"`
	ServiceDesk bool   `json:"serviceDesk"` // a Jira Service Management project: tickets come from requesters
}

// Projects lists the projects this user can see, by name.
func (c *Client) Projects(ctx context.Context) ([]Project, error) {
	out := []Project{}
	for start := 0; ; {
		var page struct {
			Values []struct {
				Key  string `json:"key"`
				Name string `json:"name"`
				Type string `json:"projectTypeKey"`
			} `json:"values"`
			Total  int  `json:"total"`
			IsLast bool `json:"isLast"`
		}
		path := "/rest/api/3/project/search?orderBy=name&maxResults=100&startAt=" + strconv.Itoa(start)
		if err := c.do(ctx, http.MethodGet, path, nil, &page); err != nil {
			return nil, err
		}
		for _, p := range page.Values {
			out = append(out, Project{Key: p.Key, Name: p.Name, ServiceDesk: p.Type == "service_desk"})
		}
		start += len(page.Values)
		if page.IsLast || len(page.Values) == 0 || start >= page.Total {
			return out, nil
		}
	}
}

// Status is one status a ticket can be in.
type Status struct {
	ID       string `json:"id"`
	Name     string `json:"name"`
	Category string `json:"category"` // "new" (to do), "indeterminate" (in progress), "done"
}

// TypeStatuses is one kind of ticket of a project and the statuses it can be in.
type TypeStatuses struct {
	ID       string   `json:"id"`
	Name     string   `json:"name"`
	Subtask  bool     `json:"subtask"`
	Statuses []Status `json:"statuses"`
}

// ProjectTypes lists a project's kinds of ticket with their statuses.
func (c *Client) ProjectTypes(ctx context.Context, project string) ([]TypeStatuses, error) {
	var raw []struct {
		ID       string `json:"id"`
		Name     string `json:"name"`
		Subtask  bool   `json:"subtask"`
		Statuses []struct {
			ID       string `json:"id"`
			Name     string `json:"name"`
			Category struct {
				Key string `json:"key"`
			} `json:"statusCategory"`
		} `json:"statuses"`
	}
	if err := c.do(ctx, http.MethodGet, "/rest/api/3/project/"+url.PathEscape(project)+"/statuses", nil, &raw); err != nil {
		return nil, err
	}
	out := make([]TypeStatuses, 0, len(raw))
	for _, t := range raw {
		ts := TypeStatuses{ID: t.ID, Name: t.Name, Subtask: t.Subtask, Statuses: []Status{}}
		for _, s := range t.Statuses {
			ts.Statuses = append(ts.Statuses, Status{ID: s.ID, Name: s.Name, Category: s.Category.Key})
		}
		out = append(out, ts)
	}
	return out, nil
}
