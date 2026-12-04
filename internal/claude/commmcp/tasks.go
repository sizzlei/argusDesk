package commmcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strconv"
	"strings"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Task states.
const (
	TaskQueued  = "queued"
	TaskRunning = "running"
	TaskDone    = "done"
	TaskBlocked = "blocked"
)

// Limits for planning.
const (
	MaxTasksPerRun  = 30
	MaxTaskTitle    = 120
	MaxTaskDoneWhen = 400
	MaxTaskSummary  = 4000
	MessageKindTask = "task" // auto messages about assignments and results
)

// PlanItem is one task the lead plans.
type PlanItem struct {
	Owner     string   `json:"owner" jsonschema:"담당 역할 ID"`
	Title     string   `json:"title" jsonschema:"할 일, 120자 이하"`
	DoneWhen  string   `json:"done_when" jsonschema:"완료 기준, 400자 이하"`
	DependsOn []string `json:"depends_on,omitempty" jsonschema:"먼저 끝나야 하는 Task 코드 목록(예: T1)"`
}

// Task is the current state of one task, folded from events.
type Task struct {
	Code      string   `json:"code"`
	Owner     string   `json:"owner"`
	Title     string   `json:"title"`
	DoneWhen  string   `json:"done_when"`
	DependsOn []string `json:"depends_on,omitempty"`
	Status    string   `json:"status"`
	ClaimedBy string   `json:"claimed_by,omitempty"`
	Summary   string   `json:"summary,omitempty"`
}

type taskBody struct {
	Title    string `json:"title"`
	DoneWhen string `json:"done_when"`
}

// Tasks folds the run's task events into current state, in plan order.
func (s *Service) Tasks(ctx context.Context, runID string) ([]Task, error) {
	events, err := s.Events.Events(ctx, runID, 0, 0)
	if err != nil {
		return nil, err
	}
	var order []string
	byCode := map[string]*Task{}
	for _, e := range events {
		code, _ := e.Meta["code"].(string)
		switch e.Type {
		case domain.EventTaskPlanned:
			var b taskBody
			_ = json.Unmarshal(e.Payload, &b)
			owner, _ := e.Meta["owner"].(string)
			t := &Task{Code: code, Owner: owner, Title: b.Title, DoneWhen: b.DoneWhen, Status: TaskQueued, DependsOn: strings1(e.Meta["depends_on"])}
			byCode[code] = t
			order = append(order, code)
		case domain.EventTaskClaimed:
			if t := byCode[code]; t != nil {
				t.Status = TaskRunning
				t.ClaimedBy, _ = e.Meta["role"].(string)
			}
		case domain.EventTaskStatus:
			if t := byCode[code]; t != nil {
				t.Status, _ = e.Meta["to"].(string)
				t.Summary = string(e.Payload)
			}
		}
	}
	out := make([]Task, 0, len(order))
	for _, c := range order {
		out = append(out, *byCode[c])
	}
	return out, nil
}

// strings1 reads a []string that may have come back from JSON as []any.
func strings1(v any) []string {
	switch x := v.(type) {
	case []string:
		return x
	case []any:
		out := make([]string, 0, len(x))
		for _, s := range x {
			if str, ok := s.(string); ok {
				out = append(out, str)
			}
		}
		return out
	}
	return nil
}

// PlanTasks adds tasks to the run. Only the lead may plan. Each owner gets
// a message about the assignment, so members can simply wait on their inbox.
func (s *Service) PlanTasks(ctx context.Context, id Identity, items []PlanItem) ([]string, error) {
	lead := s.LeadRole
	if lead == "" {
		lead = DefaultLead
	}
	if id.Role != lead {
		return nil, fmt.Errorf("Task는 리드(%s)만 나눌 수 있습니다. list_tasks로 내 Task를 확인하세요", lead)
	}
	if len(items) == 0 {
		return nil, errors.New("tasks가 비어 있습니다")
	}
	s.taskMu.Lock()
	defer s.taskMu.Unlock()

	existing, err := s.Tasks(ctx, id.RunID)
	if err != nil {
		return nil, err
	}
	if len(existing)+len(items) > MaxTasksPerRun {
		return nil, fmt.Errorf("한 Run의 Task는 %d개까지입니다 (지금 %d개)", MaxTasksPerRun, len(existing))
	}
	roles := s.Roles(id.RunID)
	known := map[string]bool{}
	for _, t := range existing {
		known[t.Code] = true
	}
	// Validate everything before writing anything.
	codes := make([]string, len(items))
	for i := range items {
		codes[i] = "T" + strconv.Itoa(len(existing)+i+1)
		known[codes[i]] = true
	}
	for i, it := range items {
		it.Title, it.DoneWhen = strings.TrimSpace(it.Title), strings.TrimSpace(it.DoneWhen)
		switch {
		case !slices.Contains(roles, it.Owner):
			return nil, fmt.Errorf("%d번째 Task의 owner %q가 팀에 없습니다. 이 Run의 역할: %s", i+1, it.Owner, strings.Join(roles, ", "))
		case it.Title == "" || utf8.RuneCountInString(it.Title) > MaxTaskTitle:
			return nil, fmt.Errorf("%d번째 Task의 title은 1~%d자여야 합니다", i+1, MaxTaskTitle)
		case it.DoneWhen == "" || utf8.RuneCountInString(it.DoneWhen) > MaxTaskDoneWhen:
			return nil, fmt.Errorf("%d번째 Task의 done_when(완료 기준)은 1~%d자여야 합니다", i+1, MaxTaskDoneWhen)
		}
		for _, d := range it.DependsOn {
			if !known[d] || d == codes[i] {
				return nil, fmt.Errorf("%d번째 Task의 depends_on %q가 없거나 자기 자신입니다", i+1, d)
			}
		}
		items[i] = it
	}

	for i, it := range items {
		body, _ := json.Marshal(taskBody{Title: it.Title, DoneWhen: it.DoneWhen})
		meta := map[string]any{"code": codes[i], "owner": it.Owner, "role": id.Role}
		if len(it.DependsOn) > 0 {
			meta["depends_on"] = it.DependsOn
		}
		e := domain.NewEvent(domain.EventTaskPlanned, id.RunID, id.AgentID, codes[i], meta)
		e.Payload = body
		if _, err := s.Pub.Publish(ctx, e); err != nil {
			return nil, err
		}
		if it.Owner != id.Role {
			msg := fmt.Sprintf("[%s 배정] %s\n완료 기준: %s", codes[i], it.Title, it.DoneWhen)
			if len(it.DependsOn) > 0 {
				msg += "\n먼저 끝나야 하는 Task: " + strings.Join(it.DependsOn, ", ")
			}
			if err := s.notify(ctx, id, it.Owner, msg); err != nil {
				return nil, err
			}
		}
	}
	return codes, nil
}

// ClaimTask starts a task. The owner claims it; dependencies must be done.
func (s *Service) ClaimTask(ctx context.Context, id Identity, code string) (Task, error) {
	s.taskMu.Lock()
	defer s.taskMu.Unlock()
	tasks, err := s.Tasks(ctx, id.RunID)
	if err != nil {
		return Task{}, err
	}
	t, err := findTask(tasks, code)
	if err != nil {
		return Task{}, err
	}
	if t.Owner != id.Role {
		return Task{}, fmt.Errorf("%s는 %s의 Task입니다. 내 Task는 list_tasks로 확인하세요", t.Code, t.Owner)
	}
	switch t.Status {
	case TaskRunning:
		return t, nil // claiming twice is harmless
	case TaskDone:
		return Task{}, fmt.Errorf("%s는 이미 끝났습니다", t.Code)
	}
	var waiting []string
	for _, d := range t.DependsOn {
		if dt, _ := findTask(tasks, d); dt.Status != TaskDone {
			waiting = append(waiting, d)
		}
	}
	if len(waiting) > 0 {
		return Task{}, fmt.Errorf("%s는 %s가 끝나야 시작할 수 있습니다. read_inbox로 기다리세요", t.Code, strings.Join(waiting, ", "))
	}
	e := domain.NewEvent(domain.EventTaskClaimed, id.RunID, id.AgentID, t.Code, map[string]any{"code": t.Code, "role": id.Role})
	if _, err := s.Pub.Publish(ctx, e); err != nil {
		return Task{}, err
	}
	t.Status, t.ClaimedBy = TaskRunning, id.Role
	return t, nil
}

// CompleteTask finishes (done) or gives up on (blocked) a task the caller
// claimed, and reports to the lead.
func (s *Service) CompleteTask(ctx context.Context, id Identity, code, status, summary string) error {
	if status == "" {
		status = TaskDone
	}
	if status != TaskDone && status != TaskBlocked {
		return fmt.Errorf("status는 done 또는 blocked여야 합니다 (받은 값: %q)", status)
	}
	summary = strings.TrimSpace(summary)
	if summary == "" || utf8.RuneCountInString(summary) > MaxTaskSummary {
		return fmt.Errorf("summary는 1~%d자여야 합니다. 길면 핵심만 쓰고 나머지는 파일로 남기세요", MaxTaskSummary)
	}
	s.taskMu.Lock()
	defer s.taskMu.Unlock()
	tasks, err := s.Tasks(ctx, id.RunID)
	if err != nil {
		return err
	}
	t, err := findTask(tasks, code)
	if err != nil {
		return err
	}
	if t.Status != TaskRunning || t.ClaimedBy != id.Role {
		return fmt.Errorf("%s를 먼저 claim_task로 시작하세요", t.Code)
	}
	e := domain.NewEvent(domain.EventTaskStatus, id.RunID, id.AgentID, t.Code, map[string]any{"code": t.Code, "to": status, "role": id.Role})
	e.Payload = []byte(summary)
	if _, err := s.Pub.Publish(ctx, e); err != nil {
		return err
	}
	lead := s.LeadRole
	if lead == "" {
		lead = DefaultLead
	}
	if id.Role == lead {
		return nil
	}
	label := "완료"
	if status == TaskBlocked {
		label = "막힘"
	}
	return s.notify(ctx, id, lead, fmt.Sprintf("[%s %s] %s\n%s", t.Code, label, t.Title, summary))
}

func findTask(tasks []Task, code string) (Task, error) {
	code = strings.ToUpper(strings.TrimSpace(code))
	for _, t := range tasks {
		if t.Code == code {
			return t, nil
		}
	}
	var codes []string
	for _, t := range tasks {
		codes = append(codes, t.Code)
	}
	if len(codes) == 0 {
		return Task{}, errors.New("아직 Task가 없습니다. 리드의 배정을 read_inbox로 기다리세요")
	}
	return Task{}, fmt.Errorf("Task %q가 없습니다. 있는 Task: %s", code, strings.Join(codes, ", "))
}

// notify sends an automatic task message (kind "task") without the length
// and broadcast checks of send_message; the text is built here.
func (s *Service) notify(ctx context.Context, from Identity, to, text string) error {
	e := domain.NewEvent(domain.EventMessageSent, from.RunID, from.AgentID, "", map[string]any{
		"from": from.Role, "to": to, "kind": MessageKindTask,
	})
	e.Payload = []byte(text)
	_, err := s.Pub.Publish(ctx, e)
	return err
}
