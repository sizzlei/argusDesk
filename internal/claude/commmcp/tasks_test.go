package commmcp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"strings"
	"sync"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

func TestTaskFlow(t *testing.T) {
	s, st := newService(t)
	ctx := context.Background()

	if _, err := s.PlanTasks(ctx, writer, []PlanItem{{Owner: "writer", Title: "x", DoneWhen: "y"}}); err == nil || !strings.Contains(err.Error(), "리드") {
		t.Fatalf("non-lead plan: %v", err)
	}
	if _, err := s.PlanTasks(ctx, lead, []PlanItem{{Owner: "coder", Title: "x", DoneWhen: "y"}}); err == nil {
		t.Fatal("unknown owner must be rejected")
	}
	if _, err := s.PlanTasks(ctx, lead, []PlanItem{{Owner: "writer", Title: "x", DoneWhen: "y", DependsOn: []string{"T9"}}}); err == nil {
		t.Fatal("unknown dependency must be rejected")
	}
	codes, err := s.PlanTasks(ctx, lead, []PlanItem{
		{Owner: "researcher", Title: "슬로우로그 수집", DoneWhen: "상위 10개 쿼리"},
		{Owner: "writer", Title: "보고서 초안", DoneWhen: "한 페이지", DependsOn: []string{"T1"}},
		{Owner: "lead", Title: "통합", DoneWhen: "최종안", DependsOn: []string{"T1", "T2"}},
	})
	if err != nil || strings.Join(codes, ",") != "T1,T2,T3" {
		t.Fatalf("plan: %v %v", codes, err)
	}

	// Owners got assignment messages; the lead did not message itself.
	inbox, _ := s.Inbox(ctx, writer, "", 0)
	if len(inbox) != 1 || inbox[0].Kind != MessageKindTask || !strings.Contains(inbox[0].Text, "[T2 배정] 보고서 초안") || !strings.Contains(inbox[0].Text, "T1") {
		t.Fatalf("writer inbox = %+v", inbox)
	}

	if _, err := s.ClaimTask(ctx, writer, "T1"); err == nil {
		t.Fatal("claiming someone else's task must fail")
	}
	if _, err := s.ClaimTask(ctx, writer, "T2"); err == nil || !strings.Contains(err.Error(), "T1") {
		t.Fatalf("dependency not done: %v", err)
	}
	if err := s.CompleteTask(ctx, researcher, "T1", "", "끝"); err == nil {
		t.Fatal("completing before claiming must fail")
	}
	if _, err := s.ClaimTask(ctx, researcher, "t1"); err != nil { // codes are case-insensitive
		t.Fatal(err)
	}
	if err := s.CompleteTask(ctx, researcher, "T1", "", "상위 10개 정리 완료"); err != nil {
		t.Fatal(err)
	}
	leadInbox, _ := s.Inbox(ctx, lead, "", 0)
	if len(leadInbox) != 1 || !strings.Contains(leadInbox[0].Text, "[T1 완료]") {
		t.Fatalf("lead inbox = %+v", leadInbox)
	}
	if _, err := s.ClaimTask(ctx, writer, "T2"); err != nil {
		t.Fatal(err)
	}
	if err := s.CompleteTask(ctx, writer, "T2", "blocked", "근거 부족"); err != nil {
		t.Fatal(err)
	}
	if err := s.CompleteTask(ctx, writer, "T2", "maybe", "x"); err == nil {
		t.Fatal("bad status must fail")
	}

	tasks, _ := s.Tasks(ctx, "run1")
	got := map[string]string{}
	for _, tk := range tasks {
		got[tk.Code] = tk.Status
	}
	if got["T1"] != TaskDone || got["T2"] != TaskBlocked || got["T3"] != TaskQueued {
		t.Fatalf("states = %v", got)
	}
	if tasks[0].Summary != "상위 10개 정리 완료" || tasks[1].DependsOn[0] != "T1" {
		t.Fatalf("task = %+v", tasks[0])
	}

	// Titles and summaries are payloads (encrypted at rest), not metadata.
	evs, _ := st.Events(ctx, "run1", 0, 0)
	for _, e := range evs {
		for _, v := range e.Meta {
			if sv, ok := v.(string); ok && (strings.Contains(sv, "슬로우로그") || strings.Contains(sv, "정리 완료")) {
				t.Fatalf("task text leaked into meta of %s", e.Type)
			}
		}
	}
}

func TestConcurrentClaimsAreSerialized(t *testing.T) {
	s, _ := newService(t)
	ctx := context.Background()
	s.PlanTasks(ctx, lead, []PlanItem{{Owner: "researcher", Title: "a", DoneWhen: "b"}})
	var wg sync.WaitGroup
	for i := 0; i < 8; i++ {
		wg.Add(1)
		go func() { defer wg.Done(); s.ClaimTask(ctx, researcher, "T1") }()
	}
	wg.Wait()
	evs, _ := s.Events.Events(ctx, "run1", 0, 0)
	n := 0
	for _, e := range evs {
		if e.Type == "task.claimed" {
			n++
		}
	}
	if n != 1 {
		t.Fatalf("task.claimed events = %d, want 1", n)
	}
}

func TestTaskToolsOverMCP(t *testing.T) {
	s, _ := newService(t)
	reg := NewRegistry()
	srv := httptest.NewServer(Handler(s, reg))
	defer srv.Close()
	ltok, _ := reg.Issue(lead)
	rtok, _ := reg.Issue(researcher)
	ls, err := connect(t, srv.URL, ltok)
	if err != nil {
		t.Fatal(err)
	}
	defer ls.Close()
	rs, _ := connect(t, srv.URL, rtok)
	defer rs.Close()
	ctx := context.Background()

	res, err := ls.CallTool(ctx, &mcp.CallToolParams{Name: "plan_tasks", Arguments: map[string]any{
		"tasks": []any{map[string]any{"owner": "researcher", "title": "실행계획 비교", "done_when": "두 쿼리의 EXPLAIN 비교"}},
	}})
	if err != nil || res.IsError || !strings.Contains(text(t, res), "T1") {
		t.Fatalf("plan: %v %s", err, text(t, res))
	}
	res, _ = rs.CallTool(ctx, &mcp.CallToolParams{Name: "list_tasks", Arguments: map[string]any{"mine": true}})
	var lo struct{ Tasks []Task }
	json.Unmarshal([]byte(text(t, res)), &lo)
	if len(lo.Tasks) != 1 || lo.Tasks[0].Title != "실행계획 비교" {
		t.Fatalf("list: %s", text(t, res))
	}
	if res, _ = rs.CallTool(ctx, &mcp.CallToolParams{Name: "claim_task", Arguments: map[string]any{"task": "T1"}}); res.IsError {
		t.Fatalf("claim: %s", text(t, res))
	}
	if res, _ = rs.CallTool(ctx, &mcp.CallToolParams{Name: "complete_task", Arguments: map[string]any{"task": "T1", "summary": "range 스캔 확인"}}); res.IsError {
		t.Fatalf("complete: %s", text(t, res))
	}
	res, _ = rs.CallTool(ctx, &mcp.CallToolParams{Name: "plan_tasks", Arguments: map[string]any{"tasks": []any{map[string]any{"owner": "researcher", "title": "x", "done_when": "y"}}}})
	if !res.IsError {
		t.Fatal("a member must not plan")
	}
}
