package commmcp

import (
	"context"
	"encoding/json"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/workspace"
)

func newApprover(t *testing.T, s *Service, human HumanFunc) (string, *PolicyApprover) {
	t.Helper()
	dir, err := filepath.EvalSymlinks(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	g, err := workspace.NewGuard([]domain.Folder{{Path: dir, Access: domain.AccessReadWrite, IsOutput: true}})
	if err != nil {
		t.Fatal(err)
	}
	ap := &PolicyApprover{
		Policy: gate.DefaultPolicy(),
		Guard:  func(string) *workspace.Guard { return g },
		Pub:    s.Pub,
		Human:  human,
	}
	s.Approver = ap
	return dir, ap
}

func TestApproverRules(t *testing.T) {
	s, st := newService(t)
	dir, ap := newApprover(t, s, AutoHuman)
	ctx := context.Background()
	outside := filepath.Join(filepath.Dir(dir), "outside.txt")

	cases := []struct {
		name  string
		req   PermissionRequest
		allow bool
		by    string
	}{
		{"write inside", PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(dir, "a.md"), "content": "x"}}, true, "human"},
		{"write outside", PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": outside}}, false, "guard"},
		{"write dotdot", PermissionRequest{ToolName: "Edit", Input: map[string]any{"file_path": dir + "/../outside.txt"}}, false, "guard"},
		{"relative path", PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": "a.md"}}, false, "guard"},
		{"read inside", PermissionRequest{ToolName: "Read", Input: map[string]any{"file_path": filepath.Join(dir, "a.md")}}, true, "policy"},
		{"read outside", PermissionRequest{ToolName: "Read", Input: map[string]any{"file_path": "/etc/hosts"}}, false, "guard"},
		{"bash is high", PermissionRequest{ToolName: "Bash", Input: map[string]any{"command": "rm -rf /"}}, false, "human"},
		{"unknown mcp tool is low", PermissionRequest{ToolName: "mcp__x__y", Input: map[string]any{}}, true, "human"},
	}
	for _, c := range cases {
		got, err := ap.Approve(ctx, researcher, c.req)
		if err != nil {
			t.Fatalf("%s: %v", c.name, err)
		}
		if got.Allow != c.allow {
			t.Errorf("%s: allow=%v want %v (%s)", c.name, got.Allow, c.allow, got.Message)
		}
		if !got.Allow && got.Message == "" {
			t.Errorf("%s: a denial needs a message for the model", c.name)
		}
	}

	evs, _ := st.Events(ctx, "run1", 0, 0)
	var req, dec int
	for i, e := range evs {
		switch e.Type {
		case domain.EventGateRequested:
			req++
			if !strings.Contains(string(e.Payload), "file_path") && !strings.Contains(string(e.Payload), "command") && string(e.Payload) != "{}" {
				t.Errorf("gate.requested payload must hold the input: %s", e.Payload)
			}
		case domain.EventGateDecided:
			c := cases[dec]
			if e.Meta["by"] != c.by || (e.Meta["decision"] == "approved") != c.allow || e.Subject != evs[i-1].Subject {
				t.Errorf("%s: gate.decided meta=%v", c.name, e.Meta)
			}
			dec++
		}
	}
	if req != len(cases) || dec != len(cases) {
		t.Fatalf("gate events: requested %d decided %d, want %d each", req, dec, len(cases))
	}
}

func TestApproverWithoutHumanDeniesGatedCalls(t *testing.T) {
	s, _ := newService(t)
	dir, ap := newApprover(t, s, nil)
	got, err := ap.Approve(context.Background(), researcher, PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(dir, "a")}})
	if err != nil || got.Allow {
		t.Fatalf("got %+v err %v", got, err)
	}
	ap.Policy.Disallowed = map[string]bool{"Read": true}
	got, _ = ap.Approve(context.Background(), researcher, PermissionRequest{ToolName: "Read", Input: map[string]any{"file_path": filepath.Join(dir, "a")}})
	if got.Allow {
		t.Fatal("disallowed tool must be denied")
	}
}

func TestApprovalPromptOverMCP(t *testing.T) {
	s, _ := newService(t)
	dir, _ := newApprover(t, s, AutoHuman)
	reg := NewRegistry()
	srv := httptest.NewServer(Handler(s, reg))
	defer srv.Close()
	tok, _ := reg.Issue(researcher)
	cs, err := connect(t, srv.URL, tok)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	ctx := context.Background()

	call := func(args map[string]any) map[string]any {
		t.Helper()
		res, err := cs.CallTool(ctx, &mcp.CallToolParams{Name: "approval_prompt", Arguments: args})
		if err != nil || res.IsError {
			t.Fatalf("call: err=%v text=%s", err, text(t, res))
		}
		// Claude Code accepts exactly one text block and nothing else.
		if len(res.Content) != 1 || res.StructuredContent != nil {
			t.Fatalf("reply must be a single text block without structuredContent: %d blocks, structured=%v", len(res.Content), res.StructuredContent)
		}
		var out map[string]any
		if err := json.Unmarshal([]byte(text(t, res)), &out); err != nil {
			t.Fatalf("reply must be JSON text: %q", text(t, res))
		}
		return out
	}

	input := map[string]any{"file_path": filepath.Join(dir, "ok.md"), "content": "hi"}
	allow := call(map[string]any{"tool_name": "Write", "input": input, "tool_use_id": "toolu_9", "extra_field_from_newer_cli": true})
	if allow["behavior"] != "allow" {
		t.Fatalf("allow reply = %v", allow)
	}
	if upd, _ := allow["updatedInput"].(map[string]any); upd["content"] != "hi" {
		t.Fatalf("allow must echo the input as updatedInput: %v", allow)
	}

	// an absolute path outside the folder on every OS ("/etc/passwd" is not absolute on Windows)
	deny := call(map[string]any{"tool_name": "Write", "input": map[string]any{"file_path": filepath.Join(t.TempDir(), "passwd")}})
	if deny["behavior"] != "deny" || !strings.Contains(deny["message"].(string), "폴더 밖") {
		t.Fatalf("deny reply = %v", deny)
	}

	res, _ := cs.CallTool(ctx, &mcp.CallToolParams{Name: "approval_prompt", Arguments: map[string]any{"input": map[string]any{}}})
	if res == nil || !res.IsError {
		t.Fatal("missing tool_name must be a tool error")
	}
}

func TestApprovalPromptWithoutApproverDenies(t *testing.T) {
	s, _ := newService(t)
	reg := NewRegistry()
	srv := httptest.NewServer(Handler(s, reg))
	defer srv.Close()
	tok, _ := reg.Issue(researcher)
	cs, err := connect(t, srv.URL, tok)
	if err != nil {
		t.Fatal(err)
	}
	defer cs.Close()
	res, err := cs.CallTool(context.Background(), &mcp.CallToolParams{Name: "approval_prompt", Arguments: map[string]any{"tool_name": "Read", "input": map[string]any{}}})
	if err != nil || !strings.Contains(text(t, res), `"deny"`) {
		t.Fatalf("err=%v text=%s", err, text(t, res))
	}
}

func TestStandingApprovals(t *testing.T) {
	s, _ := newService(t)
	asked := 0
	dir, ap := newApprover(t, s, func(context.Context, Identity, PermissionRequest, gate.Risk) (bool, string, error) {
		asked++
		return false, "아니요", nil
	})
	ap.Standing = &Standing{}
	ap.Standing.Allow(researcher.Role, "Write")
	ap.Standing.Allow(researcher.Role, "Bash")
	ctx := context.Background()
	w := PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(dir, "a.md"), "content": "x"}}
	if got, _ := ap.Approve(ctx, researcher, w); !got.Allow {
		t.Fatal("a standing approval lets the write through")
	}
	out := PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(filepath.Dir(dir), "x.md"), "content": "x"}}
	if got, _ := ap.Approve(ctx, researcher, out); got.Allow {
		t.Fatal("never outside the folder")
	}
	if got, _ := ap.Approve(ctx, researcher, PermissionRequest{ToolName: "Bash", Input: map[string]any{"command": "ls"}}); got.Allow || asked != 1 {
		t.Fatalf("the shell is always asked: %v %d", got, asked)
	}
	other := researcher
	other.Role = "writer"
	if got, _ := ap.Approve(ctx, other, w); got.Allow || asked != 2 {
		t.Fatal("another role is asked")
	}
}

func TestFewerApprovals(t *testing.T) {
	s, _ := newService(t)
	asked := 0
	dir, ap := newApprover(t, s, func(context.Context, Identity, PermissionRequest, gate.Risk) (bool, string, error) {
		asked++
		return false, "", nil
	})
	ctx := context.Background()
	w := PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(dir, "a.md"), "content": "x"}}
	ls := PermissionRequest{ToolName: "Bash", Input: map[string]any{"command": "ls -la && git status"}}
	rm := PermissionRequest{ToolName: "Bash", Input: map[string]any{"command": "rm -rf build"}}
	for _, r := range []PermissionRequest{w, ls} {
		if got, _ := ap.Approve(ctx, researcher, r); got.Allow {
			t.Fatal("asked by default")
		}
	}
	ap.AutoWrite, ap.SafeShell = true, true
	asked = 0
	for _, r := range []PermissionRequest{w, ls} {
		if got, _ := ap.Approve(ctx, researcher, r); !got.Allow {
			t.Fatalf("passes: %v", r)
		}
	}
	if got, _ := ap.Approve(ctx, researcher, rm); got.Allow || asked != 1 {
		t.Fatal("a command that changes things is still asked")
	}
	out := PermissionRequest{ToolName: "Write", Input: map[string]any{"file_path": filepath.Join(filepath.Dir(dir), "x.md"), "content": "x"}}
	if got, _ := ap.Approve(ctx, researcher, out); got.Allow {
		t.Fatal("never outside the folder")
	}
	ap.Policy.Disallowed = map[string]bool{"Write": true}
	if got, _ := ap.Approve(ctx, researcher, w); got.Allow {
		t.Fatal("a role that forbids writing still does")
	}
}
