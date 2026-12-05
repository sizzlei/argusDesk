package mcpreg

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"os"
	"os/exec"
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
// Agents get the server in their --mcp-config with the same name and URL
// and no headers. Whether Claude Code then uses the stored login there is
// for the first real run to confirm: the agent's init line reports each
// server's state, and the roof shows it when it is not "connected".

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
	if s.Auth != AuthOAuth {
		return Server{}, errors.New("OAuth 서버가 아닙니다")
	}
	if err := r.register(ctx, s); err != nil {
		return Server{}, err
	}
	lctx, cancel := context.WithTimeout(ctx, LoginTimeout)
	defer cancel()
	if out, err := r.claude(lctx, "mcp", "login", s.ID); err != nil {
		if lctx.Err() != nil {
			return Server{}, errors.New("로그인을 5분 안에 마치지 못했습니다")
		}
		if strings.Contains(out, "unknown command") {
			// Claude Code before `mcp login`: the sign-in is in its own /mcp screen
			ver, _ := r.claude(ctx, "--version")
			return Server{}, &NoLoginError{ID: s.ID, Version: strings.TrimSpace(ver)}
		}
		return Server{}, fmt.Errorf("로그인하지 못했습니다: %s", lastLine(out, err))
	}
	return r.Test(ctx, id)
}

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
	if l := strings.TrimSpace(lines[len(lines)-1]); l != "" {
		return l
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
