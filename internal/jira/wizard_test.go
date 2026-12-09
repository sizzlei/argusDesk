package jira

import (
	"context"
	"io"
	"net/http"
	"strings"
	"testing"
)

func TestProjectsAndTypes(t *testing.T) {
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasPrefix(r.URL.Path, "/rest/api/3/project/search") && r.URL.Query().Get("startAt") == "0":
			io.WriteString(w, `{"values":[{"key":"REQ","name":"요청","projectTypeKey":"service_desk"}],"total":2,"isLast":false}`)
		case strings.HasPrefix(r.URL.Path, "/rest/api/3/project/search"):
			io.WriteString(w, `{"values":[{"key":"OPS","name":"운영","projectTypeKey":"software"}],"total":2,"isLast":true}`)
		case r.URL.Path == "/rest/api/3/project/REQ/statuses":
			io.WriteString(w, `[{"id":"1","name":"작업 요청","subtask":false,"statuses":[{"id":"10","name":"열림","statusCategory":{"key":"new"}},{"id":"11","name":"완료","statusCategory":{"key":"done"}}]}]`)
		}
	})
	ctx := context.Background()
	ps, err := c.Projects(ctx)
	if err != nil || len(ps) != 2 || !ps[0].ServiceDesk || ps[1].ServiceDesk || ps[1].Key != "OPS" {
		t.Fatalf("%+v %v", ps, err)
	}
	ts, err := c.ProjectTypes(ctx, "REQ")
	if err != nil || len(ts) != 1 || len(ts[0].Statuses) != 2 || ts[0].Statuses[1].Category != "done" {
		t.Fatalf("%+v %v", ts, err)
	}
}
