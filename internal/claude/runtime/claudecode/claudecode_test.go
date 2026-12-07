package claudecode

import (
	"encoding/json"
	"fmt"
	"slices"
	"strings"
	"testing"
)

func TestArgsAlwaysWireCommAndPermissionTool(t *testing.T) {
	s := Spec{Prompt: "go", MCPConfigPath: "/tmp/mcp.json", AllowedTools: []string{"Read", "Grep"}, Model: "opus"}
	args, err := s.Args()
	if err != nil {
		t.Fatal(err)
	}
	joined := strings.Join(args, " ")
	for _, want := range []string{"-p go", "--output-format stream-json", "--verbose", "--mcp-config /tmp/mcp.json --strict-mcp-config", "--permission-prompt-tool " + PermissionTool, "--allowedTools Read,Grep", "--model opus"} {
		if !strings.Contains(joined, want) {
			t.Errorf("args missing %q: %s", want, joined)
		}
	}
}

func TestArgsValidation(t *testing.T) {
	if _, err := (Spec{MCPConfigPath: "x"}).Args(); err == nil {
		t.Error("empty prompt must fail")
	}
	if _, err := (Spec{Prompt: "x"}).Args(); err == nil {
		t.Error("missing MCP config must fail")
	}
	if _, err := (Spec{Prompt: "x", MCPConfigPath: "y"}).Command(nil); err == nil {
		t.Error("missing WorkDir must fail")
	}
}

func TestCommandEnvAndDir(t *testing.T) {
	cmd, err := Spec{Prompt: "x", MCPConfigPath: "y", WorkDir: "/w", Env: []string{"ARGUS_COMM_TOKEN=t"}}.Command([]string{"PATH=/bin"})
	if err != nil {
		t.Fatal(err)
	}
	if cmd.Dir != "/w" || !slices.Contains(cmd.Env, "ARGUS_COMM_TOKEN=t") || !slices.Contains(cmd.Env, "PATH=/bin") {
		t.Fatalf("dir=%s env=%v", cmd.Dir, cmd.Env)
	}
	for _, a := range cmd.Args {
		if strings.Contains(a, "ARGUS_COMM_TOKEN=t") {
			t.Fatal("token leaked into argv")
		}
	}
}

func TestMCPConfig(t *testing.T) {
	b, err := MCPConfig("http://127.0.0.1:7341/mcp", map[string]MCPServer{"db": {Type: "stdio", Command: "npx", Args: []string{"-y", "db-tools"}}})
	if err != nil {
		t.Fatal(err)
	}
	var v struct {
		MCPServers map[string]MCPServer `json:"mcpServers"`
	}
	if err := json.Unmarshal(b, &v); err != nil {
		t.Fatal(err)
	}
	comm := v.MCPServers[CommServerName]
	if comm.URL == "" || comm.Headers["Authorization"] != "Bearer ${ARGUS_COMM_TOKEN}" {
		t.Fatalf("comm entry = %+v", comm)
	}
	if v.MCPServers["db"].Command != "npx" {
		t.Fatal("extra server missing")
	}
	if _, err := MCPConfig("u", map[string]MCPServer{CommServerName: {}}); err == nil {
		t.Fatal("reserved name must be rejected")
	}
}

func TestReadStream(t *testing.T) {
	in := strings.Join([]string{
		`{"type":"system","subtype":"init","session_id":"s1"}`,
		`{"type":"assistant","message":{"content":[{"type":"text","text":"찾아볼게요"},{"type":"tool_use","id":"tu1","name":"mcp__argus-comm__send_message","input":{"to":"writer","text":"hi"}}],"usage":{"input_tokens":10,"output_tokens":5}}}`,
		`not json`,
		``,
		`{"type":"result","subtype":"success","usage":{"input_tokens":100,"output_tokens":40},"new_field":1}`,
	}, "\n")
	var lines []Line
	var bad int
	err := Read(strings.NewReader(in), func(l Line) { lines = append(lines, l) }, func([]byte, error) { bad++ })
	if err != nil {
		t.Fatal(err)
	}
	if len(lines) != 3 || bad != 1 {
		t.Fatalf("lines=%d bad=%d", len(lines), bad)
	}
	tu := lines[1].ToolUses()
	if len(tu) != 1 || tu[0].Name != "mcp__argus-comm__send_message" {
		t.Fatalf("tool uses = %+v", tu)
	}
	if lines[2].Usage == nil || lines[2].Usage.OutputTokens != 40 {
		t.Fatal("result usage not parsed")
	}
}

func TestLooseMCPDropsStrict(t *testing.T) {
	args, err := Spec{Prompt: "go", MCPConfigPath: "/tmp/mcp.json", LooseMCP: true}.Args()
	if err != nil {
		t.Fatal(err)
	}
	if strings.Contains(strings.Join(args, " "), "--strict-mcp-config") {
		t.Fatalf("a member with a claude.ai connector runs without --strict-mcp-config: %v", args)
	}
}

func TestAutoMode(t *testing.T) {
	args, err := Spec{Prompt: "go", MCPConfigPath: "/tmp/mcp.json", Auto: true, AskTools: []string{"mcp__notes"}}.Args()
	if err != nil {
		t.Fatal(err)
	}
	j := strings.Join(args, " ")
	if !strings.Contains(j, "--permission-prompt-tool "+PermissionTool+" --permission-mode auto --settings ") {
		t.Fatalf("auto keeps the prompt tool for what it does not approve: %v", args)
	}
	set := args[slices.Index(args, "--settings")+1]
	var got struct {
		Permissions map[string]any `json:"permissions"`
	}
	if err := json.Unmarshal([]byte(set), &got); err != nil {
		t.Fatal(err)
	}
	p := got.Permissions
	if p["blockWritesOutsideWorkingDirectories"] != true || p["blockReadsOutsideWorkingDirectories"] != true || fmt.Sprint(p["ask"]) != "[mcp__notes]" {
		t.Fatalf("settings = %s", set)
	}
	plain, _ := Spec{Prompt: "go", MCPConfigPath: "/tmp/mcp.json"}.Args()
	if j := strings.Join(plain, " "); strings.Contains(j, "--permission-mode") || strings.Contains(j, "--settings") {
		t.Fatalf("no auto by default: %v", plain)
	}
}
