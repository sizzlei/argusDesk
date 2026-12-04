package commmcp

import (
	"context"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/modelcontextprotocol/go-sdk/auth"
	"github.com/modelcontextprotocol/go-sdk/mcp"
)

// ServerName is the MCP server name agents see (mcp__argus-comm__<tool>).
const ServerName = "argus-comm"

// Version of the Comm MCP server.
const Version = "0.1.0"

type sendIn struct {
	To   string `json:"to" jsonschema:"받는 역할 ID(예: writer), all(전체, 리드만), board(공유 보드)"`
	Text string `json:"text" jsonschema:"메시지 본문, 4000자 이하"`
}

type sendOut struct {
	MessageID string `json:"message_id"`
}

type inboxIn struct {
	Since string `json:"since,omitempty" jsonschema:"이 메시지 ID 이후의 메시지만"`
	Limit int    `json:"limit,omitempty" jsonschema:"최대 개수, 기본 20, 최대 100"`
	Wait  int    `json:"wait_seconds,omitempty" jsonschema:"새 메시지가 없으면 최대 몇 초 기다릴지, 0~60"`
}

type inboxOut struct {
	Messages []InboxMessage `json:"messages"`
}

type statusIn struct {
	State string `json:"state" jsonschema:"thinking, waiting, done 중 하나"`
	Note  string `json:"note,omitempty" jsonschema:"한 줄 설명"`
}

type statusOut struct {
	OK bool `json:"ok"`
}

type planIn struct {
	Tasks []PlanItem `json:"tasks" jsonschema:"나눌 Task 목록"`
}

type planOut struct {
	Codes []string `json:"codes"`
}

type listIn struct {
	Mine bool `json:"mine,omitempty" jsonschema:"true면 내게 배정된 Task만"`
}

type listOut struct {
	Tasks []Task `json:"tasks"`
}

type claimIn struct {
	Task string `json:"task" jsonschema:"Task 코드, 예: T3"`
}

type claimOut struct {
	Task Task `json:"task"`
}

type askIn struct {
	Question string   `json:"question" jsonschema:"사용자에게 물을 질문, 1000자 이하"`
	Options  []string `json:"options,omitempty" jsonschema:"고를 수 있는 답 목록(최대 6개). 사용자는 직접 답할 수도 있다"`
}

type askOut struct {
	Answer string `json:"answer"`
}

type completeIn struct {
	Task    string `json:"task" jsonschema:"Task 코드"`
	Summary string `json:"summary" jsonschema:"결과 요약, 리드에게 그대로 보고된다"`
	Status  string `json:"status,omitempty" jsonschema:"done(기본) 또는 blocked"`
}

// approvalOut is the reply format Claude Code expects from a permission
// prompt tool: exactly one text block whose text is JSON with behavior
// allow (+ updatedInput) or deny (+ message). Claude Code 2.1.170 rejects
// the reply if structuredContent is present too ("Expected a single text
// block"), so the handler builds the result itself instead of returning a
// typed output.
type approvalOut struct {
	Behavior     string         `json:"behavior"`
	UpdatedInput map[string]any `json:"updatedInput,omitempty"`
	Message      string         `json:"message,omitempty"`
}

func describe(name string) string {
	for _, t := range Tools {
		if t.Name == name {
			return t.Description
		}
	}
	return ""
}

func ptr[T any](v T) *T { return &v }

var errNoIdentity = errors.New("에이전트 신원을 확인할 수 없습니다. ARGUS_COMM_TOKEN으로 연결했는지 확인하세요")

// identity reads the caller from the verified bearer token.
func identity(req *mcp.CallToolRequest) (Identity, error) {
	if req == nil || req.Extra == nil || req.Extra.TokenInfo == nil {
		return Identity{}, errNoIdentity
	}
	ti := req.Extra.TokenInfo
	role, _ := ti.Extra["role"].(string)
	run, _ := ti.Extra["run"].(string)
	if ti.UserID == "" || role == "" || run == "" {
		return Identity{}, errNoIdentity
	}
	return Identity{AgentID: ti.UserID, Role: role, RunID: run}, nil
}

// NewMCPServer registers the Phase 0 tools on an MCP server backed by svc.
// Tool errors are returned as tool results (IsError) so the model can read
// the message and correct itself.
func NewMCPServer(svc *Service) *mcp.Server {
	s := mcp.NewServer(&mcp.Implementation{Name: ServerName, Version: Version}, nil)

	mcp.AddTool(s, &mcp.Tool{
		Name:        "send_message",
		Description: describe("send_message"),
		Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false), OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in sendIn) (*mcp.CallToolResult, sendOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, sendOut{}, err
		}
		msgID, err := svc.Send(ctx, id, in.To, in.Text)
		return nil, sendOut{MessageID: msgID}, err
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "read_inbox",
		Description: describe("read_inbox"),
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in inboxIn) (*mcp.CallToolResult, inboxOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, inboxOut{}, err
		}
		msgs, err := svc.WaitInbox(ctx, id, in.Since, in.Limit, in.Wait)
		if msgs == nil {
			msgs = []InboxMessage{}
		}
		return nil, inboxOut{Messages: msgs}, err
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "report_status",
		Description: describe("report_status"),
		Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false), IdempotentHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in statusIn) (*mcp.CallToolResult, statusOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, statusOut{}, err
		}
		if err := svc.ReportStatus(ctx, id, in.State, in.Note); err != nil {
			return nil, statusOut{}, err
		}
		return nil, statusOut{OK: true}, nil
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "plan_tasks",
		Description: describe("plan_tasks"),
		Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false), OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in planIn) (*mcp.CallToolResult, planOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, planOut{}, err
		}
		codes, err := svc.PlanTasks(ctx, id, in.Tasks)
		return nil, planOut{Codes: codes}, err
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "list_tasks",
		Description: describe("list_tasks"),
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in listIn) (*mcp.CallToolResult, listOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, listOut{}, err
		}
		all, err := svc.Tasks(ctx, id.RunID)
		if err != nil {
			return nil, listOut{}, err
		}
		out := []Task{}
		for _, t := range all {
			if !in.Mine || t.Owner == id.Role {
				out = append(out, t)
			}
		}
		return nil, listOut{Tasks: out}, nil
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "claim_task",
		Description: describe("claim_task"),
		Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false), IdempotentHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in claimIn) (*mcp.CallToolResult, claimOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, claimOut{}, err
		}
		t, err := svc.ClaimTask(ctx, id, in.Task)
		return nil, claimOut{Task: t}, err
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "complete_task",
		Description: describe("complete_task"),
		Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false), OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in completeIn) (*mcp.CallToolResult, statusOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, statusOut{}, err
		}
		if err := svc.CompleteTask(ctx, id, in.Task, in.Status, in.Summary); err != nil {
			return nil, statusOut{}, err
		}
		return nil, statusOut{OK: true}, nil
	})

	mcp.AddTool(s, &mcp.Tool{
		Name:        "ask_user",
		Description: describe("ask_user"),
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in askIn) (*mcp.CallToolResult, askOut, error) {
		id, err := identity(req)
		if err != nil {
			return nil, askOut{}, err
		}
		ans, err := svc.AskUser(ctx, id, in.Question, in.Options)
		return nil, askOut{Answer: ans}, err
	})

	// The input is a plain map: Claude Code may add fields over time and a
	// strict schema would reject the prompt instead of answering it.
	mcp.AddTool(s, &mcp.Tool{
		Name:        "approval_prompt",
		Description: describe("approval_prompt"),
		Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true, OpenWorldHint: ptr(false)},
	}, func(ctx context.Context, req *mcp.CallToolRequest, in map[string]any) (*mcp.CallToolResult, any, error) {
		id, err := identity(req)
		if err != nil {
			return nil, nil, err
		}
		reply := func(o approvalOut) (*mcp.CallToolResult, any, error) {
			b, err := json.Marshal(o)
			if err != nil {
				return nil, nil, err
			}
			return &mcp.CallToolResult{Content: []mcp.Content{&mcp.TextContent{Text: string(b)}}}, nil, nil
		}
		pr := PermissionRequest{}
		pr.ToolName, _ = in["tool_name"].(string)
		pr.Input, _ = in["input"].(map[string]any)
		pr.ToolUseID, _ = in["tool_use_id"].(string)
		if pr.ToolName == "" {
			return nil, nil, errors.New("tool_name이 없습니다")
		}
		if pr.Input == nil {
			pr.Input = map[string]any{}
		}
		deny := approvalOut{Behavior: "deny", Message: "승인 정책이 설정되지 않아 거절합니다"}
		if svc.Approver == nil {
			return reply(deny)
		}
		ap, err := svc.Approver.Approve(ctx, id, pr)
		if err != nil {
			deny.Message = "승인 처리 중 오류: " + err.Error()
			return reply(deny)
		}
		if !ap.Allow {
			if ap.Message == "" {
				ap.Message = "거절되었습니다"
			}
			return reply(approvalOut{Behavior: "deny", Message: ap.Message})
		}
		upd := ap.UpdatedInput
		if upd == nil {
			upd = pr.Input
		}
		return reply(approvalOut{Behavior: "allow", UpdatedInput: upd})
	})

	return s
}

// Handler serves the Comm MCP over Streamable HTTP, behind per-agent bearer
// tokens. Mount it on a localhost-only listener (config.Validate enforces
// the address); the SDK's DNS-rebinding protection stays on.
func Handler(svc *Service, reg *Registry) http.Handler {
	server := NewMCPServer(svc)
	h := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return server }, nil)
	verify := func(_ context.Context, token string, _ *http.Request) (*auth.TokenInfo, error) {
		id, ok := reg.Lookup(token)
		if !ok {
			return nil, auth.ErrInvalidToken
		}
		return &auth.TokenInfo{
			UserID: id.AgentID,
			Extra:  map[string]any{"role": id.Role, "run": id.RunID},
		}, nil
	}
	return auth.RequireBearerToken(verify, &auth.RequireBearerTokenOptions{AllowMissingExpiration: true})(h)
}
