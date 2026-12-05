// Package mcpreg keeps the MCP servers the user registered (설정 > MCP와
// 스킬): how to start or reach them, which secrets they need, and which
// tools they offer. Secrets live in the OS keychain and reach agents only
// as environment variables; the stored definition holds ${NAME} references.
package mcpreg

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os/exec"
	"regexp"
	"sort"
	"strings"
	"time"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
	"github.com/sizzlei/argusDesk/internal/claude/runtime/claudecode"

	"github.com/sizzlei/argusDesk/internal/claude/sysproc"
)

// Transports.
const (
	Stdio = "stdio"
	HTTP  = "http"
)

// AuthOAuth marks a server whose login Claude Code keeps.
const AuthOAuth = "oauth"

// AuthConnector marks a connector of the user's claude.ai account (Slack,
// for one, refuses a sign-in from Claude Code and says so). Claude Code
// loads those by itself; the app passes no config for them.
const AuthConnector = "connector"

// ToolInfo is one tool as the server described it.
type ToolInfo struct {
	Name        string    `json:"name"`
	Description string    `json:"description,omitempty"`
	ReadOnly    bool      `json:"readOnly"`
	Destructive bool      `json:"destructive"`
	Risk        gate.Risk `json:"risk"`
}

// Server is one registered MCP server.
type Server struct {
	ID        string            `json:"id"`   // ASCII; agents see tools as mcp__<id>__<tool>
	Name      string            `json:"name"` // display name
	Transport string            `json:"transport"`
	Command   string            `json:"command,omitempty"` // stdio
	Args      []string          `json:"args,omitempty"`
	URL       string            `json:"url,omitempty"`     // http
	Env       map[string]string `json:"env,omitempty"`     // stdio; values may use ${SECRET}
	Headers   map[string]string `json:"headers,omitempty"` // http; values may use ${SECRET}
	Secrets   []string          `json:"secrets,omitempty"` // names; values in the keychain
	// Auth "oauth": an http server that signs in with OAuth. Claude Code
	// keeps the login (claude mcp login), so the app holds no token.
	Auth      string     `json:"auth,omitempty"`
	Tools     []ToolInfo `json:"tools,omitempty"` // from the last test
	TestedAt  time.Time  `json:"testedAt,omitempty"`
	LastError string     `json:"lastError,omitempty"`
}

var (
	idRe     = regexp.MustCompile(`^[a-z][a-z0-9-]{1,30}$`)
	secretRe = regexp.MustCompile(`^[A-Z][A-Z0-9_]{1,40}$`)
	refRe    = regexp.MustCompile(`\$\{([A-Za-z_][A-Za-z0-9_]*)\}`)
	envKeyRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)
)

// Validate reports the first problem in words for the form.
func (s Server) Validate() error {
	switch {
	case !idRe.MatchString(s.ID):
		return fmt.Errorf("서버 ID %q는 영문 소문자로 시작하는 2~31자(영문 소문자·숫자·-)여야 합니다", s.ID)
	case s.ID == claudecode.CommServerName:
		return errors.New("argus-comm은 내장 서버 이름이라 쓸 수 없습니다")
	case strings.TrimSpace(s.Name) == "":
		return errors.New("이름을 적어 주세요")
	}
	switch s.Auth {
	case "":
	case AuthOAuth, AuthConnector:
		if s.Transport != HTTP {
			return errors.New("OAuth 로그인은 http 서버에만 쓸 수 있습니다")
		}
		if len(s.Headers) > 0 || len(s.Secrets) > 0 {
			return errors.New("OAuth 서버는 헤더와 비밀값 없이 등록합니다. 로그인은 Claude Code가 보관합니다")
		}
	default:
		return fmt.Errorf("알 수 없는 인증 방식 %q", s.Auth)
	}
	switch s.Transport {
	case Stdio:
		if strings.TrimSpace(s.Command) == "" {
			return errors.New("실행할 명령을 적어 주세요")
		}
		if len(s.Headers) > 0 {
			return errors.New("stdio 서버에는 헤더를 쓸 수 없습니다")
		}
	case HTTP:
		u, err := url.Parse(s.URL)
		if err != nil || (u.Scheme != "https" && u.Scheme != "http") || u.Host == "" {
			return errors.New("URL은 http:// 또는 https:// 로 시작해야 합니다")
		}
		if len(s.Env) > 0 {
			return errors.New("HTTP 서버에는 환경 변수를 쓸 수 없습니다. 토큰은 헤더에 넣으세요")
		}
	default:
		return errors.New("연결 방식은 stdio 또는 http입니다")
	}
	seen := map[string]bool{}
	for _, n := range s.Secrets {
		if !secretRe.MatchString(n) || strings.HasPrefix(n, "ARGUS") {
			return fmt.Errorf("비밀값 이름 %q는 대문자로 시작하는 영문 대문자·숫자·_ 이어야 하고 ARGUS로 시작할 수 없습니다", n)
		}
		seen[n] = true
	}
	for k := range s.Env {
		if !envKeyRe.MatchString(k) {
			return fmt.Errorf("환경 변수 이름 %q가 올바르지 않습니다", k)
		}
	}
	check := func(v string) error {
		for _, m := range refRe.FindAllStringSubmatch(v, -1) {
			if !seen[m[1]] {
				return fmt.Errorf("${%s}를 쓰려면 비밀값 목록에 %s를 추가하세요", m[1], m[1])
			}
		}
		return nil
	}
	for _, v := range s.Env {
		if err := check(v); err != nil {
			return err
		}
	}
	for _, v := range s.Headers {
		if err := check(v); err != nil {
			return err
		}
	}
	for _, a := range s.Args {
		if err := check(a); err != nil {
			return err
		}
	}
	return check(s.URL)
}

// EnvName is the process environment variable that carries a secret to an
// agent. Namespaced per server so two servers can both use TOKEN.
func (s Server) EnvName(secret string) string {
	return "ARGUS_MCP_" + strings.ToUpper(strings.ReplaceAll(s.ID, "-", "_")) + "_" + secret
}

func (s Server) rewrite(v string) string {
	return refRe.ReplaceAllStringFunc(v, func(m string) string {
		name := refRe.FindStringSubmatch(m)[1]
		return "${" + s.EnvName(name) + "}"
	})
}

func (s Server) resolve(v string, secrets map[string]string) string {
	return refRe.ReplaceAllStringFunc(v, func(m string) string {
		return secrets[refRe.FindStringSubmatch(m)[1]]
	})
}

// Config is the --mcp-config entry for agents: secrets stay ${VAR}
// references, filled from the agent's environment by Claude Code.
func (s Server) Config() claudecode.MCPServer {
	c := claudecode.MCPServer{Type: s.Transport}
	switch s.Transport {
	case Stdio:
		c.Command = s.rewrite(s.Command)
		for _, a := range s.Args {
			c.Args = append(c.Args, s.rewrite(a))
		}
		if len(s.Env) > 0 {
			c.Env = map[string]string{}
			for k, v := range s.Env {
				c.Env[k] = s.rewrite(v)
			}
		}
	case HTTP:
		c.URL = s.rewrite(s.URL)
		if len(s.Headers) > 0 {
			c.Headers = map[string]string{}
			for k, v := range s.Headers {
				c.Headers[k] = s.rewrite(v)
			}
		}
	}
	return c
}

// ConnectorKey names a claude.ai connector's tools for the gate: its name,
// lower case letters and digits only, after "~" (a match inside the
// server part of mcp__<server>__<tool>, which Claude Code prefixes).
func (s Server) ConnectorKey() string {
	var b strings.Builder
	for _, r := range strings.ToLower(s.Name) {
		if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
			b.WriteRune(r)
		}
	}
	return "~" + b.String()
}

// ToolName is how agents and the gate see a tool of this server.
func (s Server) ToolName(tool string) string { return "mcp__" + s.ID + "__" + tool }

// Store is the settings table (sqlite.Store).
type Store interface {
	ListSettings(ctx context.Context, prefix string) (map[string]string, error)
	PutSetting(ctx context.Context, key, value string) error
	DeleteSetting(ctx context.Context, key string) error
}

const keyPrefix = "mcp/"

// KeychainService holds MCP secrets; the account is "<server>/<NAME>".
const KeychainService = "argusdesk-claude-mcp"

// Registry stores servers and their secrets.
type Registry struct {
	Store    Store
	Keychain keychain.Store
	// ClaudeBin is the claude to run for OAuth servers ("" = "claude").
	ClaudeBin func() string
}

// ErrNotFound is returned for an unknown server.
var ErrNotFound = errors.New("등록된 MCP 서버가 아닙니다")

// List returns servers sorted by name.
func (r *Registry) List(ctx context.Context) ([]Server, error) {
	rows, err := r.Store.ListSettings(ctx, keyPrefix)
	if err != nil {
		return nil, err
	}
	out := []Server{}
	for _, v := range rows {
		var s Server
		if json.Unmarshal([]byte(v), &s) == nil {
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

// Get returns one server.
func (r *Registry) Get(ctx context.Context, id string) (Server, error) {
	all, err := r.List(ctx)
	if err != nil {
		return Server{}, err
	}
	for _, s := range all {
		if s.ID == id {
			return s, nil
		}
	}
	return Server{}, fmt.Errorf("%w: %s", ErrNotFound, id)
}

// Save stores a server. secrets holds new values by name; a name listed
// in s.Secrets but missing here keeps its stored value.
func (r *Registry) Save(ctx context.Context, s Server, secrets map[string]string) (Server, error) {
	s.ID = strings.TrimSpace(s.ID)
	if err := s.Validate(); err != nil {
		return Server{}, err
	}
	if prev, err := r.Get(ctx, s.ID); err == nil {
		// Keep the last test result unless the connection itself changed.
		if prev.Transport == s.Transport && prev.Command == s.Command && prev.URL == s.URL && strings.Join(prev.Args, "\x00") == strings.Join(s.Args, "\x00") {
			s.Tools, s.TestedAt, s.LastError = prev.Tools, prev.TestedAt, prev.LastError
		} else {
			s.Tools, s.TestedAt, s.LastError = nil, time.Time{}, ""
		}
	}
	for name, v := range secrets {
		if v == "" {
			continue
		}
		if !contains(s.Secrets, name) {
			return Server{}, fmt.Errorf("비밀값 %s가 목록에 없습니다", name)
		}
		if err := r.Keychain.Set(KeychainService, s.ID+"/"+name, v); err != nil {
			return Server{}, fmt.Errorf("비밀값 %s를 키체인에 저장하지 못했습니다: %w", name, err)
		}
	}
	if err := r.put(ctx, s); err != nil {
		return Server{}, err
	}
	return s, nil
}

func (r *Registry) put(ctx context.Context, s Server) error {
	b, err := json.Marshal(s)
	if err != nil {
		return err
	}
	return r.Store.PutSetting(ctx, keyPrefix+s.ID, string(b))
}

// Delete removes a server definition. Keychain items stay (macOS asks the
// user before deleting them); they are overwritten if the ID is reused.
func (r *Registry) Delete(ctx context.Context, id string) error {
	return r.Store.DeleteSetting(ctx, keyPrefix+id)
}

// Secrets loads a server's secret values from the keychain.
func (r *Registry) Secrets(s Server) (map[string]string, error) {
	out := map[string]string{}
	for _, n := range s.Secrets {
		v, err := r.Keychain.Get(KeychainService, s.ID+"/"+n)
		if err != nil {
			return nil, fmt.Errorf("%s의 비밀값 %s를 키체인에서 찾지 못했습니다. 설정에서 다시 입력하세요", s.Name, n)
		}
		out[n] = v
	}
	return out, nil
}

// AgentEnv is the KEY=VALUE list an agent process needs for this server.
func (r *Registry) AgentEnv(s Server) ([]string, error) {
	sec, err := r.Secrets(s)
	if err != nil {
		return nil, err
	}
	env := make([]string, 0, len(sec))
	for n, v := range sec {
		env = append(env, s.EnvName(n)+"="+v)
	}
	sort.Strings(env)
	return env, nil
}

// Test connects to the server, lists its tools and stores the result.
func (r *Registry) Test(ctx context.Context, id string) (Server, error) {
	s, err := r.Get(ctx, id)
	if err != nil {
		return Server{}, err
	}
	var sec map[string]string
	if s.Auth == AuthConnector {
		err = r.connectorCheck(ctx, s)
	} else if s.Auth == AuthOAuth {
		// Claude Code holds the login: ask it how the server stands
		err = r.cliCheck(ctx, s)
	} else if sec, err = r.Secrets(s); err == nil {
		s.Tools, err = Probe(ctx, s, sec)
	}
	s.TestedAt = time.Now().UTC()
	s.LastError = ""
	if err != nil {
		s.Tools = nil
		s.LastError = err.Error()
	}
	if perr := r.put(ctx, s); perr != nil {
		return Server{}, perr
	}
	return s, err
}

type headerRT struct {
	h    map[string]string
	base http.RoundTripper
}

func (t headerRT) RoundTrip(req *http.Request) (*http.Response, error) {
	req = req.Clone(req.Context())
	for k, v := range t.h {
		req.Header.Set(k, v)
	}
	return t.base.RoundTrip(req)
}

// ProbeTimeout bounds a connection test.
const ProbeTimeout = 30 * time.Second

// Probe connects with real secret values and lists tools.
func Probe(ctx context.Context, s Server, secrets map[string]string) ([]ToolInfo, error) {
	ctx, cancel := context.WithTimeout(ctx, ProbeTimeout)
	defer cancel()
	var t mcp.Transport
	switch s.Transport {
	case Stdio:
		args := make([]string, len(s.Args))
		for i, a := range s.Args {
			args[i] = s.resolve(a, secrets)
		}
		cmd := exec.CommandContext(ctx, s.resolve(s.Command, secrets), args...)
		cmd.Env = append(sysproc.Env(), envList(s.Env, func(v string) string { return s.resolve(v, secrets) })...)
		sysproc.Hide(cmd)
		t = &mcp.CommandTransport{Command: cmd}
	case HTTP:
		h := map[string]string{}
		for k, v := range s.Headers {
			h[k] = s.resolve(v, secrets)
		}
		t = &mcp.StreamableClientTransport{
			Endpoint:   s.resolve(s.URL, secrets),
			HTTPClient: &http.Client{Transport: headerRT{h: h, base: http.DefaultTransport}},
			MaxRetries: -1,
		}
	default:
		return nil, errors.New("알 수 없는 연결 방식")
	}
	c := mcp.NewClient(&mcp.Implementation{Name: "argusdesk-test", Version: "0.1.0"}, nil)
	cs, err := c.Connect(ctx, t, nil)
	if err != nil {
		return nil, fmt.Errorf("연결하지 못했습니다: %w", err)
	}
	defer cs.Close()
	var out []ToolInfo
	for tool, err := range cs.Tools(ctx, nil) {
		if err != nil {
			return nil, fmt.Errorf("도구 목록을 읽지 못했습니다: %w", err)
		}
		ti := ToolInfo{Name: tool.Name, Description: firstLine(tool.Description)}
		g := gate.Tool{Name: s.ToolName(tool.Name)}
		if a := tool.Annotations; a != nil {
			ti.ReadOnly = a.ReadOnlyHint
			ti.Destructive = a.DestructiveHint != nil && *a.DestructiveHint
			ro := a.ReadOnlyHint
			g.ReadOnlyHint, g.DestructiveHint = &ro, a.DestructiveHint
		}
		ti.Risk = gate.Classify(g)
		out = append(out, ti)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Name < out[j].Name })
	return out, nil
}

func envList(m map[string]string, f func(string) string) []string {
	out := make([]string, 0, len(m))
	for k, v := range m {
		out = append(out, k+"="+f(v))
	}
	return out
}

func firstLine(s string) string {
	s = strings.TrimSpace(s)
	if i := strings.IndexByte(s, '\n'); i >= 0 {
		s = s[:i]
	}
	if r := []rune(s); len(r) > 140 {
		s = string(r[:140]) + "…"
	}
	return s
}

func contains(xs []string, x string) bool {
	for _, v := range xs {
		if v == x {
			return true
		}
	}
	return false
}
