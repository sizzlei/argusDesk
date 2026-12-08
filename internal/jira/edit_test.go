package jira

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestEditFormAndUpdate(t *testing.T) {
	var put map[string]any
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/editmeta"):
			io.WriteString(w, `{"fields":{
				"summary":{"name":"요약","required":true,"schema":{"type":"string","system":"summary"}},
				"description":{"name":"설명","schema":{"type":"string","system":"description"}},
				"customfield_1":{"name":"작업 구분","schema":{"type":"option","custom":"x:select"},"allowedValues":[{"id":"10","value":"점검"},{"id":"11","value":"변경"}]},
				"customfield_2":{"name":"메모","schema":{"type":"string","custom":"x:textarea"}},
				"duedate":{"name":"기한","schema":{"type":"date","system":"duedate"}}}}`)
		case r.Method == http.MethodGet:
			io.WriteString(w, `{"fields":{
				"summary":"점검 계획",
				"description":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"첫 줄 "},{"type":"text","text":"굵게","marks":[{"type":"strong"}]}]}]},
				"customfield_1":{"id":"11","value":"변경"},
				"customfield_2":{"type":"doc","version":1,"content":[{"type":"table","content":[]}]},
				"duedate":"2026-12-10"}}`)
		case r.Method == http.MethodPut:
			json.NewDecoder(r.Body).Decode(&put)
			w.WriteHeader(http.StatusNoContent)
		}
	})
	ctx := context.Background()
	fields, kept, err := c.EditForm(ctx, "INT-1", []string{"summary", "description", "customfield_1", "customfield_2", "duedate", "customfield_9"}, time.UTC)
	if err != nil {
		t.Fatal(err)
	}
	got := map[string]string{}
	for _, f := range fields {
		got[f.ID] = f.Default
	}
	if len(fields) != 4 || got["summary"] != "점검 계획" || got["description"] != "첫 줄 **굵게**" || got["customfield_1"] != "11" || got["duedate"] != "2026-12-10" {
		t.Fatalf("fields = %+v", fields)
	}
	if len(kept) != 1 || kept[0] != "메모" {
		t.Fatalf("a table would be lost: kept = %v", kept)
	}
	if err := c.UpdateIssue(ctx, "INT-1", fields, map[string]any{"summary": " ", "duedate": ""}, "+0900"); err == nil || !strings.Contains(err.Error(), "요약") {
		t.Fatalf("a required field is not cleared: %v", err)
	}
	if err := c.UpdateIssue(ctx, "INT-1", fields, map[string]any{"summary": "새 제목", "duedate": "", "customfield_1": "10"}, "+0900"); err != nil {
		t.Fatal(err)
	}
	f := put["fields"].(map[string]any)
	if f["summary"] != "새 제목" || f["duedate"] != nil || f["customfield_1"].(map[string]any)["id"] != "10" {
		t.Fatalf("put = %v", put)
	}
	if _, ok := f["description"]; ok {
		t.Fatal("only what changed is sent")
	}
}
