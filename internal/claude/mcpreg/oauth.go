package mcpreg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
	"regexp"
	"runtime"
	"strings"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/sysproc"
)

// OAuth servers (Atlassian, Notion, Linear …) sign in through the browser,
// and Claude Code keeps that login. The app never sees a token: it adds the
// server to Claude Code's user configuration under the same name and URL,
// runs `claude mcp login`, and reads `claude mcp get` for its state.
//
// Commands checked with `claude mcp --help` of 2.1.336 (2026-12-05):
//
//	claude mcp get <name>                    details and a health check ("Status: …")
//	claude mcp add-json -s user <name> <json>
//	claude mcp login <name>                  OAuth in the browser
//
// `mcp login` refuses to run without a terminal ("this isn't an interactive
// terminal"), so it is run under one: script(1) on macOS and Linux, a
// console window of its own on Windows. Checked on 2026-12-05 against a
// local OAuth test server: under script(1) the browser callback completes,
// `mcp get` then says Connected, and an agent started with
// --mcp-config {"<name>": {"type":"http","url":<same url>}} --strict-mcp-config
// (with or without --setting-sources project,local) reports the server
// "connected" and gets its tools; under any other name it is "needs-auth".
//
// Agents get the server in their --mcp-config with the same name and URL
// and no headers, so Claude Code uses the stored login (see below). The
// agent's init line still reports each server's state, and the roof shows
// it when it is not "connected" (a login that expired, a renamed server).

// LoginTimeout is how long a browser sign-in may take.
const LoginTimeout = 5 * time.Minute

func (r *Registry) claude(ctx context.Context, args ...string) (string, error) {
	bin := ""
	if r.ClaudeBin != nil {
		bin = r.ClaudeBin()
	}
	cmd := exec.CommandContext(ctx, sysproc.FindClaude(bin), args...)
	cmd.Env = sysproc.Env()
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	sysproc.Hide(cmd)
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err := cmd.Run()
	return out.String(), err
}

// register adds the server to Claude Code's user configuration if it is not
// there yet. One there under the same name with another URL is an error:
// its login would not be this server's.
func (r *Registry) register(ctx context.Context, s Server) error {
	out, err := r.claude(ctx, "mcp", "get", s.ID)
	if err == nil {
		if u := field(out, "URL"); u != "" && u != s.URL {
			return fmt.Errorf("Claude Code에 %s가 다른 주소(%s)로 이미 있습니다. ID를 바꾸거나 claude mcp remove %s 뒤에 다시 하세요", s.ID, u, s.ID)
		}
		return nil
	}
	cfg, _ := json.Marshal(map[string]string{"type": "http", "url": s.URL})
	if out, err := r.claude(ctx, "mcp", "add-json", "-s", "user", s.ID, string(cfg)); err != nil {
		return fmt.Errorf("Claude Code에 서버를 추가하지 못했습니다: %s", lastLine(out, err))
	}
	return nil
}

// Login opens the browser sign-in for an OAuth server and waits for it.
func (r *Registry) Login(ctx context.Context, id string) (Server, error) {
	s, err := r.Get(ctx, id)
	if err != nil {
		return Server{}, err
	}
	if s.Auth == AuthConnector {
		return r.Test(ctx, id) // the sign-in lives in the Claude account
	}
	if s.Auth != AuthOAuth {
		return Server{}, errors.New("OAuth 서버가 아닙니다")
	}
	if err := r.register(ctx, s); err != nil {
		return Server{}, err
	}
	lctx, cancel := context.WithTimeout(ctx, LoginTimeout)
	defer cancel()
	if out, err := r.login(lctx, s.ID); err != nil {
		if lctx.Err() != nil {
			return Server{}, errors.New("로그인을 5분 안에 마치지 못했습니다")
		}
		if isConnector(out) {
			// it lives in the Claude account (claude.ai connector): use that one
			_, _ = r.claude(ctx, "mcp", "remove", "-s", "user", s.ID) // the entry that cannot sign in
			s.Auth = AuthConnector
			if err := r.put(ctx, s); err != nil {
				return Server{}, err
			}
			return r.Test(ctx, id)
		}
		if strings.Contains(out, "unknown command") || strings.Contains(out, "error: unknown") {
			// Claude Code before `mcp login`: the sign-in is in its own /mcp screen
			ver, _ := r.claude(ctx, "--version")
			return Server{}, &NoLoginError{ID: s.ID, Version: strings.TrimSpace(ver)}
		}
		return Server{}, fmt.Errorf("로그인하지 못했습니다: %s", lastLine(out, err))
	}
	return r.Test(ctx, id)
}

// login runs `claude mcp login id` under a terminal and waits for it.
func (r *Registry) login(ctx context.Context, id string) (string, error) {
	bin := ""
	if r.ClaudeBin != nil {
		bin = r.ClaudeBin()
	}
	claude := sysproc.FindClaude(bin)
	var cmd *exec.Cmd
	switch runtime.GOOS {
	case "darwin":
		cmd = exec.CommandContext(ctx, "/usr/bin/script", "-q", "/dev/null", claude, "mcp", "login", id)
	case "windows":
		// a console of its own is the terminal; /wait returns when it closes
		cmd = exec.CommandContext(ctx, "cmd", "/c", "start", "Claude 로그인", "/wait", claude, "mcp", "login", id)
	default:
		cmd = exec.CommandContext(ctx, "script", "-qec", "'"+strings.ReplaceAll(claude, "'", `'\''`)+"' mcp login "+id, "/dev/null")
	}
	cmd.Env = sysproc.Env()
	if home, err := os.UserHomeDir(); err == nil {
		cmd.Dir = home
	}
	if runtime.GOOS != "windows" {
		sysproc.Hide(cmd)
	}
	// a stdin that never ends: at its end the prompt for a pasted redirect URL would give up
	// (an *os.File, so exec hands it over without a copying goroutine to wait for)
	in, keep, err := os.Pipe()
	if err != nil {
		return "", err
	}
	defer in.Close()
	defer keep.Close()
	cmd.Stdin = in
	var out bytes.Buffer
	cmd.Stdout = &out
	cmd.Stderr = &out
	err = cmd.Run()
	text := ansi.ReplaceAllString(strings.ReplaceAll(out.String(), "\r", ""), "")
	if err == nil && runtime.GOOS != "windows" && !strings.Contains(text, "Authenticated") && strings.Contains(text, "Couldn't") {
		err = errors.New("login failed")
	}
	return text, err
}

// isConnector: `mcp login` said the service takes no sign-in from Claude
// Code because it is (or should be) a connector of the Claude account.
// Wording of 2.1.337: "This service doesn't accept sign-ins from Claude Code.
// It's already connected through your Claude account, and its tools load as
// a claude.ai connector." (or "Connect it on claude.ai to use it here.").
func isConnector(out string) bool {
	return strings.Contains(out, "doesn't accept sign-ins from Claude Code") || strings.Contains(out, "claude.ai connector")
}

// connectorCheck finds a claude.ai connector in `claude mcp list`.
// Connectors are not loaded under --strict-mcp-config (2.1.337: "claude.ai
// connectors are not loaded in this session (MCP servers are restricted to
// explicitly passed config)"), so agents that use one run without it.
func (r *Registry) connectorCheck(ctx context.Context, s Server) error {
	cctx, cancel := context.WithTimeout(ctx, ProbeTimeout)
	defer cancel()
	out, err := r.claude(cctx, "mcp", "list")
	if err != nil && out == "" {
		return fmt.Errorf("상태를 읽지 못했습니다: %s", lastLine(out, err))
	}
	key := strings.TrimPrefix(s.ConnectorKey(), "~")
	for _, l := range strings.Split(ansi.ReplaceAllString(out, ""), "\n") {
		low := strings.ToLower(l)
		if !strings.Contains(low, "claude.ai") || !strings.Contains(strings.ReplaceAll(low, " ", ""), key) {
			continue
		}
		switch {
		case strings.Contains(l, "✓") || strings.Contains(low, "connected") && !strings.Contains(low, "not connected") && !strings.Contains(low, "disconnected"):
			return nil
		case strings.Contains(low, "auth"):
			return errors.New("claude.ai에서 다시 연결해야 합니다: " + strings.TrimSpace(l))
		default:
			return errors.New(strings.TrimSpace(l))
		}
	}
	return fmt.Errorf("Claude 계정의 커넥터 목록에 %s가 없습니다. claude.ai 설정 > 커넥터에서 연결한 뒤 \"연결 시험\"을 누르세요. 터미널 claude가 같은 계정으로 로그인되어 있어야 합니다", s.Name)
}

// ansi matches terminal colour and link codes in what script(1) captured.
var ansi = regexp.MustCompile("\x1b(\\[[0-9;?]*[A-Za-z]|\\]8;;[^\x07\x1b]*(\x07|\x1b\\\\))")

// cliCheck asks Claude Code how an OAuth server stands.
func (r *Registry) cliCheck(ctx context.Context, s Server) error {
	if err := r.register(ctx, s); err != nil {
		return err
	}
	cctx, cancel := context.WithTimeout(ctx, ProbeTimeout)
	defer cancel()
	out, err := r.claude(cctx, "mcp", "get", s.ID)
	if err != nil {
		return fmt.Errorf("상태를 읽지 못했습니다: %s", lastLine(out, err))
	}
	st := field(out, "Status")
	switch {
	case strings.Contains(st, "Connected"):
		return nil
	case st == "":
		return errors.New("상태를 알 수 없습니다")
	case strings.Contains(strings.ToLower(st), "auth"):
		return errors.New("로그인이 필요합니다: " + st)
	}
	if issue := field(out, "Issue"); issue != "" {
		return fmt.Errorf("%s · %s", st, issue)
	}
	return errors.New(st)
}

// field reads "Name: value" from claude mcp get's output.
func field(out, name string) string {
	for _, l := range strings.Split(out, "\n") {
		l = strings.TrimSpace(l)
		if v, ok := strings.CutPrefix(l, name+":"); ok {
			return strings.TrimSpace(v)
		}
	}
	return ""
}

func lastLine(out string, err error) string {
	lines := strings.Split(strings.TrimSpace(out), "\n")
	for i := len(lines) - 1; i >= 0; i-- {
		l := strings.TrimSpace(lines[i])
		// the waiting line says nothing about why it ended
		if l != "" && !strings.HasPrefix(l, "Waiting for authorization") {
			return l
		}
	}
	return err.Error()
}

// NoLoginError: the installed Claude Code has no `mcp login`. The server is
// already added to it, so signing in from its own /mcp screen works, or
// updating Claude Code brings the command.
type NoLoginError struct {
	ID      string
	Version string
}

func (e *NoLoginError) Error() string {
	v := e.Version
	if v == "" {
		v = "설치된 버전"
	}
	return fmt.Sprintf("이 PC의 Claude Code(%s)에는 로그인 명령이 없습니다. 터미널에서 claude를 실행해 /mcp → %s → Authenticate로 로그인한 뒤 \"연결 시험\"을 누르세요. 또는 claude update로 Claude Code를 올리면 여기서 바로 로그인됩니다.", v, e.ID)
}
