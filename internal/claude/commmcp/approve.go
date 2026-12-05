package commmcp

import (
	"context"
	"encoding/json"
	"fmt"
	"path/filepath"
	"sync"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/workspace"
)

// PermissionRequest is what Claude Code sends to --permission-prompt-tool
// when a tool is not pre-approved.
type PermissionRequest struct {
	ToolName  string
	Input     map[string]any
	ToolUseID string
	GateID    string // set by PolicyApprover; the subject of gate.* events
}

// Approval is the answer. When Allow is false, Message is shown to the
// model so it can change course.
type Approval struct {
	Allow        bool
	Message      string
	UpdatedInput map[string]any // nil keeps the input unchanged
}

// Approver decides permission prompts.
type Approver interface {
	Approve(ctx context.Context, id Identity, req PermissionRequest) (Approval, error)
}

// HumanFunc asks a person. It returns whether they approved and an optional
// note for the model. Phase 0 has no approval window yet, so callers plug
// in an automatic rule here; Phase 1 wires the OS notification and the app.
type HumanFunc func(ctx context.Context, id Identity, req PermissionRequest, risk gate.Risk) (bool, string, error)

// PolicyApprover applies the folder rule first, then the gate policy.
// Every prompt is recorded as gate.requested + gate.decided events; the
// tool input goes into the encrypted payload.
type PolicyApprover struct {
	Policy   gate.Policy
	Policies map[string]gate.Policy              // by role; a role without an entry uses Policy
	Guard    func(runID string) *workspace.Guard // nil or nil guard: file tools are denied
	Pub      Publisher
	Human    HumanFunc // nil: anything that needs a person is denied
	Standing *Standing // approvals given for the rest of the run (nil = none)
	// Fewer approvals (settings): writes inside the folder, and shell
	// commands that only read (gate.ReadOnlyShell), pass without asking
	// where the role would have asked. A role that forbids them still does.
	AutoWrite bool
	SafeShell bool
}

// fileTools maps Claude Code tools to the input field holding a path and
// whether the call writes.
var fileTools = map[string]struct {
	field string
	write bool
}{
	"Write": {"file_path", true}, "Edit": {"file_path", true}, "MultiEdit": {"file_path", true},
	"NotebookEdit": {"notebook_path", true},
	"Read":         {"file_path", false}, "Glob": {"path", false}, "Grep": {"path", false},
}

func (p *PolicyApprover) Approve(ctx context.Context, id Identity, req PermissionRequest) (Approval, error) {
	risk := gate.Classify(gate.Tool{Name: req.ToolName})
	gateID := domain.NewID()
	req.GateID = gateID
	input, _ := json.Marshal(req.Input)
	if err := p.publish(ctx, domain.NewEvent(domain.EventGateRequested, id.RunID, id.AgentID, gateID, map[string]any{
		"role": id.Role, "tool": req.ToolName, "risk": string(risk), "tool_use_id": req.ToolUseID,
	}), input); err != nil {
		return Approval{}, err
	}

	ap, by := p.decide(ctx, id, req, &risk)

	decision := "denied"
	if ap.Allow {
		decision = "approved"
	}
	var note []byte
	if ap.Message != "" {
		note = []byte(ap.Message)
	}
	if err := p.publish(ctx, domain.NewEvent(domain.EventGateDecided, id.RunID, id.AgentID, gateID, map[string]any{
		"role": id.Role, "tool": req.ToolName, "risk": string(risk), "decision": decision, "by": by,
	}), note); err != nil {
		return Approval{}, err
	}
	return ap, nil
}

func (p *PolicyApprover) decide(ctx context.Context, id Identity, req PermissionRequest, risk *gate.Risk) (Approval, string) {
	if ft, ok := fileTools[req.ToolName]; ok {
		path, _ := req.Input[ft.field].(string)
		if path == "" && ft.write {
			return Approval{Message: fmt.Sprintf("%s에 %s가 없습니다", req.ToolName, ft.field)}, "guard"
		}
		if path != "" {
			if !filepath.IsAbs(path) {
				return Approval{Message: "절대 경로로 다시 시도하세요: " + path}, "guard"
			}
			var g *workspace.Guard
			if p.Guard != nil {
				g = p.Guard(id.RunID)
			}
			if g == nil {
				return Approval{Message: "이 Run에 할당된 폴더가 없어 파일에 접근할 수 없습니다"}, "guard"
			}
			if _, err := g.Check(path, ft.write); err != nil {
				return Approval{Message: "할당된 폴더 밖이라 접근할 수 없습니다: " + path + ". 출력 폴더 안의 경로를 쓰세요"}, "guard"
			}
		}
	}

	policy := p.Policy
	if rp, ok := p.Policies[id.Role]; ok {
		policy = rp
	}
	d, r := gate.Decide(gate.Tool{Name: req.ToolName}, policy)
	*risk = r
	switch d {
	case gate.Allow:
		return Approval{Allow: true}, "policy"
	case gate.Deny:
		return Approval{Message: req.ToolName + "은(는) 이 역할에 허용되지 않은 도구입니다"}, "policy"
	}
	if ft, ok := fileTools[req.ToolName]; ok && ft.write && p.AutoWrite {
		return Approval{Allow: true}, "auto" // inside the folder: checked above
	}
	if req.ToolName == "Bash" && p.SafeShell {
		if cmd, _ := req.Input["command"].(string); gate.ReadOnlyShell(cmd) {
			return Approval{Allow: true}, "auto"
		}
	}
	if r != gate.RiskHigh && p.Standing.Allowed(id.Role, req.ToolName) {
		return Approval{Allow: true}, "standing" // the path was checked above, as for every call
	}
	if p.Human == nil {
		return Approval{Message: "사람의 승인이 필요한 작업이라 지금은 실행할 수 없습니다"}, "policy"
	}
	ok, note, err := p.Human(ctx, id, req, r)
	if err != nil {
		return Approval{Message: "승인을 받지 못했습니다: " + err.Error()}, "human"
	}
	if !ok && note == "" {
		note = "사용자가 거절했습니다"
	}
	return Approval{Allow: ok, Message: note}, "human"
}

func (p *PolicyApprover) publish(ctx context.Context, e domain.Event, payload []byte) error {
	if p.Pub == nil {
		return nil
	}
	e.Payload = payload
	_, err := p.Pub.Publish(ctx, e)
	return err
}

// AutoHuman is the Phase 0 stand-in for a person: low-risk calls pass,
// high-risk calls are refused.
func AutoHuman(_ context.Context, _ Identity, _ PermissionRequest, risk gate.Risk) (bool, string, error) {
	if risk == gate.RiskHigh {
		return false, "위험도가 높은 작업은 Phase 0에서 자동으로 거절합니다", nil
	}
	return true, "", nil
}

// Standing holds the approvals given for the rest of a run ("계속 허용"):
// a role may use a tool without asking again. High-risk tools never stand.
type Standing struct {
	mu sync.Mutex
	m  map[string]bool
}

func standingKey(role, tool string) string { return role + "\x00" + tool }

// Allow lets role use tool for the rest of the run.
func (s *Standing) Allow(role, tool string) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.m == nil {
		s.m = map[string]bool{}
	}
	s.m[standingKey(role, tool)] = true
}

// Allowed tells whether role may use tool without asking.
func (s *Standing) Allowed(role, tool string) bool {
	if s == nil {
		return false
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.m[standingKey(role, tool)]
}
