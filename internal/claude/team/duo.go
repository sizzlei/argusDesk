package team

import "fmt"

// DefaultDuoTopic is used when the user gives no topic.
const DefaultDuoTopic = "MySQL에서 인덱스가 쿼리 성능에 주는 영향"

// DuoDisallowed: agents only talk in Phase 0; file and shell tools are off so the
// scenario stays fast and cheap.
var DuoDisallowed = []string{"Bash", "Write", "Edit", "MultiEdit", "NotebookEdit", "WebFetch", "WebSearch", "Task"}

// DuoMembers is the Phase 0 scenario: Researcher sends three points,
// Writer replies with a three-line summary.
func DuoMembers(topic string) []Member {
	return []Member{
		{
			Role: "researcher",
			RolePrompt: `너는 이 팀의 Researcher다. 다른 에이전트와는 argus-comm 도구로만 소통한다.
파일을 만들거나 웹을 찾지 말고 이미 아는 내용으로 답한다.`,
			Prompt: fmt.Sprintf(`주제: %s
1. 이 주제의 핵심 세 가지를 각각 한 문장으로 정리해 mcp__argus-comm__send_message로 to="writer"에게 보내세요.
2. mcp__argus-comm__read_inbox를 wait_seconds=60으로 불러 writer의 답장을 기다리세요. 비어 있으면 한 번 더 기다리세요.
3. 답장을 받으면 다시 보내지 말고 mcp__argus-comm__report_status로 state="done"을 보고하고 끝내세요.`, topic),
			DisallowedTools: DuoDisallowed,
		},
		{
			Role: "writer",
			RolePrompt: `너는 이 팀의 Writer다. 다른 에이전트와는 argus-comm 도구로만 소통한다.
파일을 만들거나 웹을 찾지 않는다.`,
			Prompt: `1. mcp__argus-comm__read_inbox를 wait_seconds=60으로 불러 researcher의 메시지를 기다리세요. 비어 있으면 최대 세 번까지 다시 기다리세요.
2. 받은 내용을 세 줄로 요약해 mcp__argus-comm__send_message로 to="researcher"에게 보내세요.
3. mcp__argus-comm__report_status로 state="done"을 보고하고 끝내세요.`,
			DisallowedTools: DuoDisallowed,
		},
	}
}
