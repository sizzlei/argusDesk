package mcpreg

import (
	"context"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"

	"github.com/sizzlei/argusDesk/internal/claude/gate"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
)

// The test binary doubles as a stdio MCP server when MCPREG_STDIO=1.
func TestMain(m *testing.M) {
	if os.Getenv("MCPREG_STDIO") == "1" {
		if os.Getenv("DB_TOKEN") != "s3cret" {
			os.Stderr.WriteString("missing token")
			os.Exit(3)
		}
		_ = testServer().Run(context.Background(), &mcp.StdioTransport{})
		os.Exit(0)
	}
	os.Exit(m.Run())
}

type empty struct{}

func ptr(b bool) *bool { return &b }

func testServer() *mcp.Server {
	s := mcp.NewServer(&mcp.Implementation{Name: "fake-db", Version: "0"}, nil)
	h := func(context.Context, *mcp.CallToolRequest, empty) (*mcp.CallToolResult, empty, error) {
		return nil, empty{}, nil
	}
	mcp.AddTool(s, &mcp.Tool{Name: "explain", Description: "실행계획을 본다\n둘째 줄", Annotations: &mcp.ToolAnnotations{ReadOnlyHint: true}}, h)
	mcp.AddTool(s, &mcp.Tool{Name: "create_index", Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(true)}}, h)
	mcp.AddTool(s, &mcp.Tool{Name: "note", Annotations: &mcp.ToolAnnotations{DestructiveHint: ptr(false)}}, h)
	return s
}

type memStore struct{ m map[string]string }

func (s *memStore) ListSettings(_ context.Context, p string) (map[string]string, error) {
	out := map[string]string{}
	for k, v := range s.m {
		if strings.HasPrefix(k, p) {
			out[k] = v
		}
	}
	return out, nil
}
func (s *memStore) PutSetting(_ context.Context, k, v string) error {
	if s.m == nil {
		s.m = map[string]string{}
	}
	s.m[k] = v
	return nil
}
func (s *memStore) DeleteSetting(_ context.Context, k string) error { delete(s.m, k); return nil }

func TestValidate(t *testing.T) {
	ok := Server{ID: "db-tools", Name: "DB", Transport: Stdio, Command: "db-mcp", Env: map[string]string{"TOKEN": "${DB_TOKEN}"}, Secrets: []string{"DB_TOKEN"}}
	if err := ok.Validate(); err != nil {
		t.Fatal(err)
	}
	bad := map[string]Server{
		"reserved id":       {ID: "argus-comm", Name: "x", Transport: Stdio, Command: "x"},
		"upper id":          {ID: "DB", Name: "x", Transport: Stdio, Command: "x"},
		"no command":        {ID: "db", Name: "x", Transport: Stdio},
		"bad url":           {ID: "db", Name: "x", Transport: HTTP, URL: "ftp://x"},
		"undeclared ref":    {ID: "db", Name: "x", Transport: HTTP, URL: "https://x", Headers: map[string]string{"Authorization": "Bearer ${TOKEN}"}},
		"argus secret":      {ID: "db", Name: "x", Transport: HTTP, URL: "https://x", Secrets: []string{"ARGUS_X"}},
		"env on http":       {ID: "db", Name: "x", Transport: HTTP, URL: "https://x", Env: map[string]string{"A": "b"}},
		"unknown transport": {ID: "db", Name: "x", Transport: "ws", URL: "https://x"},
	}
	for name, s := range bad {
		if err := s.Validate(); err == nil {
			t.Errorf("%s: must be rejected", name)
		}
	}
}

func TestConfigKeepsSecretsAsReferences(t *testing.T) {
	s := Server{ID: "jira-x", Name: "Jira", Transport: HTTP, URL: "https://mcp.example.com/mcp",
		Headers: map[string]string{"Authorization": "Bearer ${TOKEN}"}, Secrets: []string{"TOKEN"}}
	c := s.Config()
	if c.Headers["Authorization"] != "Bearer ${ARGUS_MCP_JIRA_X_TOKEN}" || c.Type != "http" {
		t.Fatalf("config = %+v", c)
	}
	r := &Registry{Store: &memStore{}, Keychain: &keychain.Mem{}}
	if _, err := r.Save(context.Background(), s, map[string]string{"TOKEN": "tok-123"}); err != nil {
		t.Fatal(err)
	}
	env, err := r.AgentEnv(s)
	if err != nil || len(env) != 1 || env[0] != "ARGUS_MCP_JIRA_X_TOKEN=tok-123" {
		t.Fatalf("env = %v %v", env, err)
	}
	if strings.Contains(r.Store.(*memStore).m["mcp/jira-x"], "tok-123") {
		t.Fatal("secret value must not be stored in settings")
	}
}

func TestProbeHTTPWithHeaderSecret(t *testing.T) {
	srv := testServer()
	h := mcp.NewStreamableHTTPHandler(func(*http.Request) *mcp.Server { return srv }, nil)
	ts := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Header.Get("Authorization") != "Bearer tok-123" {
			http.Error(w, "no", http.StatusUnauthorized)
			return
		}
		h.ServeHTTP(w, r)
	}))
	defer ts.Close()

	r := &Registry{Store: &memStore{}, Keychain: &keychain.Mem{}}
	ctx := context.Background()
	s := Server{ID: "fake-db", Name: "가짜 DB", Transport: HTTP, URL: ts.URL, Headers: map[string]string{"Authorization": "Bearer ${TOKEN}"}, Secrets: []string{"TOKEN"}}
	if _, err := r.Save(ctx, s, map[string]string{"TOKEN": "wrong"}); err != nil {
		t.Fatal(err)
	}
	got, err := r.Test(ctx, "fake-db")
	if err == nil || got.LastError == "" {
		t.Fatal("a wrong token must fail the test")
	}
	r.Save(ctx, s, map[string]string{"TOKEN": "tok-123"})
	got, err = r.Test(ctx, "fake-db")
	if err != nil {
		t.Fatal(err)
	}
	risks := map[string]gate.Risk{}
	for _, ti := range got.Tools {
		risks[ti.Name] = ti.Risk
	}
	if risks["explain"] != gate.RiskRead || risks["create_index"] != gate.RiskHigh || risks["note"] != gate.RiskLow {
		t.Fatalf("risks = %v", risks)
	}
	// Sorted by name: create_index, explain, note. Only the first line of a description is kept.
	if got.Tools[1].Name != "explain" || got.Tools[1].Description != "실행계획을 본다" {
		t.Fatalf("tools = %+v", got.Tools)
	}
	// Saving again without touching the connection keeps the test result.
	again, _ := r.Save(ctx, Server{ID: "fake-db", Name: "새 이름", Transport: HTTP, URL: ts.URL, Headers: s.Headers, Secrets: s.Secrets}, nil)
	if len(again.Tools) != 3 {
		t.Fatalf("tools lost on rename: %+v", again.Tools)
	}
}

func TestProbeStdio(t *testing.T) {
	self, _ := os.Executable()
	r := &Registry{Store: &memStore{}, Keychain: &keychain.Mem{}}
	ctx := context.Background()
	s := Server{ID: "stdio-db", Name: "stdio", Transport: Stdio, Command: self,
		Env: map[string]string{"MCPREG_STDIO": "1", "DB_TOKEN": "${DB_TOKEN}"}, Secrets: []string{"DB_TOKEN"}}
	if _, err := r.Save(ctx, s, map[string]string{"DB_TOKEN": "s3cret"}); err != nil {
		t.Fatal(err)
	}
	got, err := r.Test(ctx, "stdio-db")
	if err != nil || len(got.Tools) != 3 {
		t.Fatalf("stdio probe: %+v %v", got, err)
	}
	all, _ := r.List(ctx)
	if len(all) != 1 || all[0].TestedAt.IsZero() {
		t.Fatalf("list = %+v", all)
	}
	r.Delete(ctx, "stdio-db")
	if all, _ = r.List(ctx); len(all) != 0 {
		t.Fatal("delete")
	}
}
