package jira

import (
	"context"
	"encoding/json"
	"net/http"
	"strings"
	"testing"
)

func TestPickIssues(t *testing.T) {
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/api/3/issue/picker" || r.URL.Query().Get("query") != "인덱스" || r.URL.Query().Get("currentIssueKey") != "REQ-1" {
			t.Errorf("asked %s", r.URL)
		}
		w.Write([]byte(`{"sections":[
		 {"issues":[{"key":"REQ-2","summaryText":"인덱스 추가"},{"key":"REQ-1","summaryText":"나 자신"}]},
		 {"issues":[{"key":"REQ-2","summaryText":"인덱스 추가"},{"key":"OPS-3","summaryText":"인덱스 점검"},{"key":"OPS-4","summaryText":"넘침"}]}]}`))
	})
	got, err := c.PickIssues(context.Background(), "인덱스", "REQ-1", 2)
	if err != nil {
		t.Fatal(err)
	}
	if len(got) != 2 || got[0].Key != "REQ-2" || got[1].Key != "OPS-3" || got[1].Summary != "인덱스 점검" {
		t.Errorf("once each, not the ticket itself, at most two: %+v", got)
	}
}

func TestLinkAndUnlink(t *testing.T) {
	var calls []string
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.Method == http.MethodPost {
			var body map[string]map[string]string
			json.NewDecoder(r.Body).Decode(&body)
			if body["type"]["id"] != "10000" || body["inwardIssue"]["key"] != "REQ-1" || body["outwardIssue"]["key"] != "OPS-3" {
				t.Errorf("body %v", body)
			}
			w.WriteHeader(http.StatusCreated)
		}
	})
	if err := c.Link(context.Background(), "10000", "REQ-1", "OPS-3"); err != nil {
		t.Fatal(err)
	}
	if err := c.Unlink(context.Background(), "77"); err != nil {
		t.Fatal(err)
	}
	if strings.Join(calls, ",") != "POST /rest/api/3/issueLink,DELETE /rest/api/3/issueLink/77" {
		t.Errorf("calls %v", calls)
	}
}
