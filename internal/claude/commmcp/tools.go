// Package commmcp defines the Comm MCP tools that let agents talk to each
// other (docs/comm-mcp.md). The MCP server itself is added in Phase 0 task 4
// with the official Go SDK; this package owns names, schemas, validation and
// recipient resolution so the transport stays thin.
package commmcp

import (
	"errors"
	"fmt"
	"slices"
	"strings"
	"unicode/utf8"
)

// MaxTextChars is the default message length limit (설정 > 에이전트 소통).
const MaxTextChars = 4000

// Phase marks when a tool ships.
type Phase int

const (
	Phase0 Phase = 0
	Phase1 Phase = 1
)

// Tool is one MCP tool definition.
type Tool struct {
	Name        string
	Description string // shown to the model; say when to use it
	InputSchema map[string]any
	Phase       Phase
	Blocking    bool // waits for a human (gate, ask_user)
}

func obj(required []string, props map[string]any) map[string]any {
	return map[string]any{"type": "object", "properties": props, "required": required, "additionalProperties": false}
}

func str(desc string) map[string]any { return map[string]any{"type": "string", "description": desc} }

// Tools is the full catalog, in the order the server registers them.
var Tools = []Tool{
	{Name: "send_message", Phase: Phase0,
		Description: "팀원에게 메시지를 보낸다. to는 역할 이름(예: writer), all(전체, Lead만), board(공유 보드) 중 하나. 4,000자를 넘는 내용은 post_artifact로 파일을 올리고 경로를 보낸다.",
		InputSchema: obj([]string{"to", "text"}, map[string]any{"to": str("받는 역할 이름, all, board"), "text": str("메시지 본문")})},
	{Name: "read_inbox", Phase: Phase0,
		Description: "나에게 온 메시지를 읽는다. 일을 시작할 때와 기다릴 때 부른다. 답을 기다릴 때는 wait_seconds를 주고, 이미 읽은 메시지를 다시 받지 않으려면 마지막으로 받은 메시지 ID를 since로 준다.",
		InputSchema: obj(nil, map[string]any{"since": str("이 메시지 ID 이후만"), "limit": map[string]any{"type": "integer", "minimum": 1, "maximum": 100}, "wait_seconds": map[string]any{"type": "integer", "minimum": 0, "maximum": 60}})},
	{Name: "report_status", Phase: Phase0,
		Description: "지금 상태를 알린다. 기다리기 시작할 때 waiting, 일을 마치면 done.",
		InputSchema: obj([]string{"state"}, map[string]any{"state": map[string]any{"type": "string", "enum": []string{"thinking", "waiting", "done"}}, "note": str("한 줄 설명")})},
	{Name: "approval_prompt", Phase: Phase0, Blocking: true,
		Description: "Claude Code가 권한 확인이 필요할 때 자동으로 부르는 도구. 직접 부르지 않는다.",
		InputSchema: map[string]any{"type": "object", "properties": map[string]any{"tool_name": str("권한을 요청한 도구"), "input": map[string]any{"type": "object"}, "tool_use_id": str("도구 호출 ID")}, "required": []string{"tool_name", "input"}}},
	{Name: "plan_tasks", Phase: Phase1,
		Description: "리드만 쓴다. 목표를 Task로 나눠 역할에 배정한다. 담당자에게 배정 메시지가 자동으로 간다. 다시 부르면 Task가 추가된다.",
		InputSchema: obj([]string{"tasks"}, map[string]any{"tasks": map[string]any{"type": "array"}})},
	{Name: "list_tasks", Phase: Phase1,
		Description: "이 Run의 Task 목록과 상태를 본다. mine=true면 내 Task만.",
		InputSchema: obj(nil, map[string]any{"mine": map[string]any{"type": "boolean"}})},
	{Name: "claim_task", Phase: Phase1,
		Description: "내게 배정된 Task를 시작한다. 먼저 끝나야 하는 Task가 남아 있으면 거절된다.",
		InputSchema: obj([]string{"task"}, map[string]any{"task": str("Task 코드, 예: T3")})},
	{Name: "complete_task", Phase: Phase1,
		Description: "시작한 Task를 끝낸다(done) 또는 막혔다고 알린다(blocked). summary가 리드에게 자동으로 보고된다.",
		InputSchema: obj([]string{"task", "summary"}, map[string]any{"task": str("Task 코드"), "summary": str("결과 요약"), "status": map[string]any{"type": "string", "enum": []string{"done", "blocked"}}})},
	{Name: "post_artifact", Phase: Phase1,
		Description: "출력 폴더에 쓴 파일을 산출물로 등록한다. 같은 경로면 새 버전이 된다.",
		InputSchema: obj([]string{"path"}, map[string]any{"path": str("출력 폴더 기준 상대 경로"), "title": str("제목")})},
	{Name: "request_gate", Phase: Phase1, Blocking: true,
		Description: "사람의 승인이 필요한 행동 전에 부른다. content에는 실제로 실행될 내용(SQL, 명령)을 그대로 넣는다.",
		InputSchema: obj([]string{"tool", "content", "reason"}, map[string]any{"tool": str("실행할 도구"), "content": str("실행될 내용"), "reason": str("왜 필요한지")})},
	{Name: "ask_user", Phase: Phase1, Blocking: true,
		Description: "리드만 쓴다. 사용자의 결정이 꼭 필요할 때만 묻고 답을 기다린다(최대 10분). 고를 수 있으면 options를 준다.",
		InputSchema: obj([]string{"question"}, map[string]any{"question": str("질문"), "options": map[string]any{"type": "array", "items": map[string]any{"type": "string"}}})},
}

// ToolsFor returns tools available in a phase.
func ToolsFor(p Phase) []Tool {
	var out []Tool
	for _, t := range Tools {
		if t.Phase <= p {
			out = append(out, t)
		}
	}
	return out
}

// Recipient kinds for send_message.
const (
	ToAll   = "all"
	ToBoard = "board"
)

var ErrBroadcastNotAllowed = errors.New("all(전체)에게는 리드 역할만 보낼 수 있습니다. 필요한 역할에게 직접 보내세요")

// DefaultLead is the lead role when a team does not name one.
const DefaultLead = "lead"

// ValidateSend checks a send_message call. roles are the roles present in
// the run; sender is the caller's role (taken from its token, not input).
// lead is the team's lead role ("" = DefaultLead).
func ValidateSend(sender, to, text string, roles []string, leadOnlyBroadcast bool, lead string) error {
	if lead == "" {
		lead = DefaultLead
	}
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("text가 비어 있습니다")
	}
	if n := utf8.RuneCountInString(text); n > MaxTextChars {
		return fmt.Errorf("text가 %d자로 %d자를 넘었습니다. post_artifact로 파일을 올리고 경로를 보내세요", n, MaxTextChars)
	}
	switch to {
	case ToBoard:
		return nil
	case ToAll:
		if leadOnlyBroadcast && sender != lead {
			return ErrBroadcastNotAllowed
		}
		return nil
	}
	if to == sender {
		return errors.New("자기 자신에게는 보낼 수 없습니다")
	}
	if !slices.Contains(roles, to) {
		sorted := slices.Clone(roles)
		slices.Sort(sorted)
		return fmt.Errorf("to에 %q가 없습니다. 이 Run의 역할: %s", to, strings.Join(sorted, ", "))
	}
	return nil
}
