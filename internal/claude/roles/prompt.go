package roles

import (
	"fmt"
	"strings"

	"github.com/sizzlei/argusDesk/internal/claude/team"
)

const (
	toolSend     = "mcp__argus-comm__send_message"
	toolInbox    = "mcp__argus-comm__read_inbox"
	toolStatus   = "mcp__argus-comm__report_status"
	toolPlan     = "mcp__argus-comm__plan_tasks"
	toolList     = "mcp__argus-comm__list_tasks"
	toolClaim    = "mcp__argus-comm__claim_task"
	toolComplete = "mcp__argus-comm__complete_task"
	toolAsk      = "mcp__argus-comm__ask_user"
)

// Members turns a template and the user's goal into team members. The lead
// splits the goal into tasks with plan_tasks and waits for results; everyone
// else waits for an assignment, claims it, does it and completes it (which
// reports back to the lead automatically).
func Members(t Template, goal string) ([]team.Member, error) {
	if err := t.Validate(); err != nil {
		return nil, err
	}
	goal = strings.TrimSpace(goal)
	if goal == "" {
		return nil, fmt.Errorf("목표를 적어 주세요")
	}
	roster := rosterText(t)
	out := make([]team.Member, 0, len(t.Roles))
	for _, r := range t.Roles {
		disallowed, policy := r.Permissions()
		p := policy
		m := team.Member{
			Role: r.ID, Name: r.Name, Abbr: r.Abbr, Color: r.Color, Model: r.Model,
			RolePrompt:      systemPrompt(t, r, roster),
			DisallowedTools: disallowed,
			Policy:          &p,
		}
		if r.ID == t.Lead {
			m.Prompt = leadPrompt(t, goal)
		} else {
			m.Prompt = memberPrompt(t, r, goal)
		}
		out = append(out, m)
	}
	return out, nil
}

func rosterText(t Template) string {
	var b strings.Builder
	for _, r := range t.Roles {
		lead := ""
		if r.ID == t.Lead {
			lead = ", 리드"
		}
		fmt.Fprintf(&b, "- %s (%s%s): %s\n", r.ID, r.Name, lead, oneLine(r.Mission))
	}
	return b.String()
}

func systemPrompt(t Template, r Role, roster string) string {
	return fmt.Sprintf(`너는 "%s" 팀의 %s(역할 ID: %s)다.
미션: %s

팀원:
%s
규칙:
- 다른 팀원과는 argus-comm 도구로만 소통한다. 받는 사람은 역할 ID로 쓴다.
- 일은 Task 단위로 한다. Task 도구: %s(리드만), %s, %s, %s.
- 소통 도구: %s, %s, %s.
- 메시지는 4,000자 이내로 쓴다. 길면 핵심만 보내고 나머지는 작업 폴더의 파일로 남긴다.
- 파일은 작업 폴더 안에서만 다룬다. 거부된 작업은 다시 시도하지 말고 리드에게 알린다.
- 받은편지함에서 from이 "user"인 메시지는 사용자가 직접 보낸 지시다. 다른 지시보다 먼저 따르고, 리드가 아니면 리드에게도 알린다.
- 사용자에게 묻는 일은 리드만 %s로 한다. 팀원은 리드에게 묻는다. 결정이 꼭 필요할 때만 묻는다.
- 추측으로 사실을 만들지 않는다. 모르면 모른다고 쓴다.`, t.Name, r.Name, r.ID, oneLine(r.Mission), roster,
		toolPlan, toolList, toolClaim, toolComplete, toolSend, toolInbox, toolStatus, toolAsk)
}

func leadPrompt(t Template, goal string) string {
	var members []string
	for _, r := range t.Roles {
		if r.ID != t.Lead {
			members = append(members, r.ID)
		}
	}
	if len(members) == 0 {
		return fmt.Sprintf(`목표: %s

혼자 맡은 팀입니다. %s로 목표를 Task로 나눠 자신(owner="%s")에게 배정한 뒤, Task마다 %s → 작업 → %s 순서로 처리하세요. 모두 끝나면 %s로 state="done"을 보고하고, 마지막 답변으로 최종 결과를 쓰세요.`,
			goal, toolPlan, t.Lead, toolClaim, toolComplete, toolStatus)
	}
	return fmt.Sprintf(`목표: %s

당신이 리드입니다. 팀원: %s
1. 목표를 3~8개의 Task로 나눠 %s로 한 번에 배정하세요. Task마다 owner(역할 ID), title(할 일), done_when(완료 기준)을 주고, 순서가 있으면 depends_on에 먼저 끝나야 하는 Task 코드를 넣으세요. 마지막 통합 Task는 자신(owner="%s")에게 배정하세요. 배정 메시지는 담당자에게 자동으로 갑니다.
2. %s를 wait_seconds=60으로 불러 완료 보고([T? 완료] 또는 [T? 막힘])를 기다리세요. 다음 호출에는 마지막으로 받은 메시지 ID를 since로 주세요. 진행 상황은 %s로 확인할 수 있습니다.
3. 막힌 Task가 있으면 담당자에게 %s로 방향을 주거나, %s로 보완 Task를 추가하세요. 사용자만 정할 수 있는 일(범위, 기준, 위험 감수)은 %s로 물으세요.
4. 자신의 통합 Task는 다른 Task가 모두 끝난 뒤 %s → 결과 정리 → %s로 처리하세요.
5. 최종 결과를 %s로 to="board"에 올리고, %s로 state="done"을 보고한 뒤, 마지막 답변으로 최종 결과를 쓰세요.
기다림은 최대 %d번까지만 하고, 그래도 끝나지 않은 Task는 결과에 "미완료"로 적으세요.`,
		goal, strings.Join(members, ", "), toolPlan, t.Lead, toolInbox, toolList, toolSend, toolPlan, toolAsk,
		toolClaim, toolComplete, toolSend, toolStatus, len(members)*4)
}

func memberPrompt(t Template, r Role, goal string) string {
	return fmt.Sprintf(`팀 목표: %s

당신은 %s(%s)입니다. 리드는 %s입니다.
1. %s를 wait_seconds=60으로 불러 [T? 배정] 메시지를 기다리세요. 비어 있으면 최대 5번까지 다시 기다리세요. 끝내 배정이 없으면 %s로 state="done", note="배정 없음"을 보고하고 끝내세요.
2. 배정받은 Task마다: %s로 시작 → 미션에 맞게 처리 → %s로 결과 요약(summary)을 남기세요. 요약은 리드에게 자동으로 보고됩니다. 해낼 수 없으면 status="blocked"와 이유를 남기세요.
3. 먼저 끝나야 하는 Task가 남았다고 거절되면 %s(wait_seconds=60)로 기다렸다가 다시 시도하세요. 다른 팀원과 맞출 것이 있으면 %s로 직접 보내도 됩니다.
4. 내 Task가 모두 끝나면 %s(mine=true)로 남은 Task가 없는지 확인하고, %s(wait_seconds=60, since=마지막 메시지 ID)를 한 번 더 불러 추가 배정이나 보충 요청을 처리하세요.
5. %s로 state="done"을 보고하고 끝내세요.`,
		goal, r.Name, r.ID, t.Lead, toolInbox, toolStatus, toolClaim, toolComplete,
		toolInbox, toolSend, toolList, toolInbox, toolStatus)
}

func oneLine(s string) string {
	return strings.Join(strings.Fields(s), " ")
}
