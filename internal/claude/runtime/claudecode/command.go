// Package claudecode runs agents as Claude Code headless processes.
//
// Flags used here, checked against `claude --help` of Claude Code 2.1.334
// on 2026-12-02 (CLAUDE.md rule 7), and run for real with 2.1.170 through
// `argusclaude -probe`. Re-check when the CLI is upgraded.
//
// Isolation: --strict-mcp-config limits MCP servers only. The agent still
// loads the user's plugins, skills and auto-memory (seen in the 2.1.170
// init line). --bare would skip them but also skips OAuth, so it only works
// with an API key; --disable-slash-commands turns skills off. See
// docs/backlog.md.
//
//	-p / --print                 non-interactive mode, prompt as argument
//	--output-format stream-json  one JSON object per line on stdout
//	--verbose                    listed in help; kept with stream-json
//	--mcp-config <file>          MCP servers for this process
//	--strict-mcp-config          ignore every other MCP config on the machine,
//	                             so agents only get servers we assigned
//	--permission-prompt-tool <t> MCP tool that answers permission prompts
//	                             (not listed on its own in 2.1.334 help, but
//	                             referenced by --permission-prompts "host";
//	                             `argusclaude -probe` checks it with a real run)
//	--append-system-prompt <s>   role instructions
//	--model <m>
//	--allowedTools / --disallowedTools  comma or space separated
//	-r / --resume <session-id>   continue a session (roof 1:1 chat: one
//	                             process per turn)
//	--setting-sources <list>     which settings files load (user, project,
//	                             local). Leaving "user" out also leaves out
//	                             the personal skills in ~/.claude/skills
//	--plugin-dir <path>          load a plugin for this session only; its
//	                             skills/ folder brings the role's own skills
//
// The last three checked with `claude --help` and real runs of 2.1.336 on
// 2026-12-05: with "--setting-sources project,local --plugin-dir <p>" the
// init line lists the plugin's skills and none of ~/.claude/skills.
// --disable-slash-commands turns plugin skills off too, so it is not used.
//
// Auto approvals (설비실 "승인 방식: Auto"), checked with `claude --help` of
// 2.1.337 on 2026-12-07 and https://code.claude.com/docs/en/permission-modes:
//
//	--permission-mode auto       a classifier approves what it judges safe;
//	                             those calls never reach the prompt tool.
//	                             Critical-path rm is denied in -p runs.
//	--settings <file-or-json>    more settings for this process; we pass
//	                             permissions.ask (an explicit ask rule is
//	                             never auto-approved in any mode, so those
//	                             tools still reach the prompt tool) and
//	                             permissions.blockWritesOutsideWorkingDirectories
//	                             / blockReadsOutsideWorkingDirectories, the
//	                             folder rule the gate cannot see any more.
//	                             Both keys found in the 2.1.337 binary.
//
// Also available, not used yet: -w/--worktree (git worktree per session),
// --add-dir.
package claudecode

import (
	"encoding/json"
	"errors"
	"os/exec"
	"sort"
	"strings"

	"github.com/sizzlei/argusDesk/internal/claude/sysproc"
)

// CommServerName is the MCP server name every agent gets.
const CommServerName = "argus-comm"

// PermissionTool is the Comm MCP tool that receives permission prompts and
// routes them to internal/gate.
const PermissionTool = "mcp__" + CommServerName + "__approval_prompt"

// Spec describes one agent process.
type Spec struct {
	Bin             string   // path to the claude binary; "" means "claude" on PATH
	Prompt          string   // first user message
	RolePrompt      string   // appended system prompt
	Model           string   // "" = CLI default
	MCPConfigPath   string   // written by WriteMCPConfig
	AllowedTools    []string // pre-approved tools (read-only ones)
	DisallowedTools []string
	WorkDir         string   // inside the project's output folder (workspace.Guard)
	Env             []string // extra KEY=VALUE, e.g. ARGUS_COMM_TOKEN
	Resume          string   // session id to continue ("" = new session)
	// OnlySkills: no personal skills, only those in PluginDir (which may be
	// "": then no skills but the work folder's own .claude/skills).
	OnlySkills bool
	PluginDir  string
	// Auto runs under --permission-mode auto (see the package comment): the
	// work folder is enforced by Claude Code's own settings, and AskTools
	// (the member's MCP servers, as "mcp__<name>") keep going to the gate.
	Auto     bool
	AskTools []string
	// LooseMCP leaves out --strict-mcp-config, for a member that uses a
	// connector of the Claude account: under it claude.ai connectors are not
	// loaded (2.1.337, "MCP servers are restricted to explicitly passed
	// config"). The member's other MCP servers of the machine load too; the
	// gate refuses their tools (gate.Policy.OnlyServers).
	LooseMCP bool
}

// Args builds the argument list. It never includes secrets: tokens travel
// through Env only.
func (s Spec) Args() ([]string, error) {
	if strings.TrimSpace(s.Prompt) == "" {
		return nil, errors.New("claudecode: prompt is empty")
	}
	if s.MCPConfigPath == "" {
		return nil, errors.New("claudecode: MCP config is required (Comm MCP is mandatory)")
	}
	args := []string{
		"-p", s.Prompt,
		"--output-format", "stream-json",
		"--verbose",
		"--mcp-config", s.MCPConfigPath,
	}
	if !s.LooseMCP {
		args = append(args, "--strict-mcp-config")
	}
	args = append(args, "--permission-prompt-tool", PermissionTool)
	if s.Auto {
		perm := map[string]any{"blockWritesOutsideWorkingDirectories": true, "blockReadsOutsideWorkingDirectories": true}
		if len(s.AskTools) > 0 {
			perm["ask"] = s.AskTools
		}
		b, err := json.Marshal(map[string]any{"permissions": perm})
		if err != nil {
			return nil, err
		}
		args = append(args, "--permission-mode", "auto", "--settings", string(b))
	}
	if s.OnlySkills {
		args = append(args, "--setting-sources", "project,local")
	}
	if s.PluginDir != "" {
		args = append(args, "--plugin-dir", s.PluginDir)
	}
	if s.Resume != "" {
		args = append(args, "--resume", s.Resume)
	}
	if s.RolePrompt != "" {
		args = append(args, "--append-system-prompt", s.RolePrompt)
	}
	if s.Model != "" {
		args = append(args, "--model", s.Model)
	}
	if len(s.AllowedTools) > 0 {
		args = append(args, "--allowedTools", strings.Join(s.AllowedTools, ","))
	}
	if len(s.DisallowedTools) > 0 {
		args = append(args, "--disallowedTools", strings.Join(s.DisallowedTools, ","))
	}
	return args, nil
}

// Command returns a ready-to-start *exec.Cmd. The caller owns stdout
// (stream-json) and process lifecycle.
func (s Spec) Command(baseEnv []string) (*exec.Cmd, error) {
	args, err := s.Args()
	if err != nil {
		return nil, err
	}
	if s.WorkDir == "" {
		return nil, errors.New("claudecode: WorkDir is required (an assigned folder)")
	}
	// "claude" is looked for on the login shell's PATH and where its
	// installers put it: an app opened from the Finder has a short PATH
	bin := sysproc.FindClaude(s.Bin)
	cmd := exec.Command(bin, args...)
	cmd.Dir = s.WorkDir
	cmd.Env = append(append([]string(nil), baseEnv...), s.Env...)
	return cmd, nil
}

// MCPServer is one entry in the MCP config file.
type MCPServer struct {
	Type    string            `json:"type"` // "stdio" or "http"
	Command string            `json:"command,omitempty"`
	Args    []string          `json:"args,omitempty"`
	Env     map[string]string `json:"env,omitempty"`
	URL     string            `json:"url,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
}

// MCPConfig builds the JSON for --mcp-config. The Comm MCP entry is always
// present. Secret values must be references like "${ARGUS_COMM_TOKEN}"
// resolved from the process environment, never literal tokens (verify that
// the installed Claude Code expands ${VAR} in MCP config files).
func MCPConfig(commURL string, extra map[string]MCPServer) ([]byte, error) {
	if commURL == "" {
		return nil, errors.New("claudecode: Comm MCP URL is required")
	}
	servers := map[string]MCPServer{
		CommServerName: {
			Type:    "http",
			URL:     commURL,
			Headers: map[string]string{"Authorization": "Bearer ${ARGUS_COMM_TOKEN}"},
		},
	}
	names := make([]string, 0, len(extra))
	for n := range extra {
		names = append(names, n)
	}
	sort.Strings(names)
	for _, n := range names {
		if n == CommServerName {
			return nil, errors.New("claudecode: server name argus-comm is reserved")
		}
		servers[n] = extra[n]
	}
	return json.MarshalIndent(map[string]any{"mcpServers": servers}, "", "  ")
}
