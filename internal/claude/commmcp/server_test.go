package commmcp

import (
	"context"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"

	"github.com/modelcontextprotocol/go-sdk/mcp"
)

type bearer struct {
	token string
	base  http.RoundTripper
}

func (b bearer) RoundTrip(r *http.Request) (*http.Response, error) {
	r = r.Clone(r.Context())
	r.Header.Set("Authorization", "Bearer "+b.token)
	return b.base.RoundTrip(r)
}

func connect(t *testing.T, url, token string) (*mcp.ClientSession, error) {
	t.Helper()
	c := mcp.NewClient(&mcp.Implementation{Name: "test-agent", Version: "0"}, nil)
	return c.Connect(context.Background(), &mcp.StreamableClientTransport{
		Endpoint:   url,
		HTTPClient: &http.Client{Transport: bearer{token: token, base: http.DefaultTransport}},
		MaxRetries: -1,
	}, nil)
}

func text(t *testing.T, res *mcp.CallToolResult) string {
	t.Helper()
	var b strings.Builder
	for _, c := range res.Content {
		if tc, ok := c.(*mcp.TextContent); ok {
			b.WriteString(tc.Text)
		}
	}
	return b.String()
}

func TestServerEndToEnd(t *testing.T) {
	svc, _ := newService(t)
	reg := NewRegistry()
	srv := httptest.NewServer(Handler(svc, reg))
	defer srv.Close()

	rTok, _ := reg.Issue(researcher)
	wTok, _ := reg.Issue(writer)

	if _, err := connect(t, srv.URL, "wrong-token"); err == nil {
		t.Fatal("connecting with an unknown token must fail")
	}

	rs, err := connect(t, srv.URL, rTok)
	if err != nil {
		t.Fatal(err)
	}
	defer rs.Close()

	ctx := context.Background()
	tools, err := rs.ListTools(ctx, nil)
	if err != nil {
		t.Fatal(err)
	}
	names := map[string]*mcp.Tool{}
	for _, tl := range tools.Tools {
		names[tl.Name] = tl
	}
	for _, n := range []string{"send_message", "read_inbox", "report_status"} {
		if names[n] == nil {
			t.Fatalf("tool %s not listed", n)
		}
	}
	if a := names["read_inbox"].Annotations; a == nil || !a.ReadOnlyHint {
		t.Fatal("read_inbox must be annotated read-only")
	}

	res, err := rs.CallTool(ctx, &mcp.CallToolParams{Name: "send_message", Arguments: map[string]any{"to": "writer", "text": "실행계획 요약입니다"}})
	if err != nil || res.IsError {
		t.Fatalf("send: err=%v result=%s", err, text(t, res))
	}

	bad, err := rs.CallTool(ctx, &mcp.CallToolParams{Name: "send_message", Arguments: map[string]any{"to": "all", "text": "x"}})
	if err != nil || !bad.IsError || !strings.Contains(text(t, bad), "리드") {
		t.Fatalf("non-lead broadcast should be a tool error, got err=%v text=%s", err, text(t, bad))
	}

	ws, err := connect(t, srv.URL, wTok)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	inbox, err := ws.CallTool(ctx, &mcp.CallToolParams{Name: "read_inbox", Arguments: map[string]any{}})
	if err != nil || inbox.IsError {
		t.Fatalf("inbox: err=%v", err)
	}
	if got := text(t, inbox); !strings.Contains(got, "실행계획 요약입니다") || !strings.Contains(got, "researcher") {
		t.Fatalf("writer inbox = %s", got)
	}

	st, err := ws.CallTool(ctx, &mcp.CallToolParams{Name: "report_status", Arguments: map[string]any{"state": "done"}})
	if err != nil || st.IsError {
		t.Fatalf("status: err=%v text=%s", err, text(t, st))
	}

	reg.RevokeAgent(writer.AgentID)
	if _, err := ws.CallTool(ctx, &mcp.CallToolParams{Name: "read_inbox", Arguments: map[string]any{}}); err == nil {
		t.Fatal("calls after revocation must fail")
	}
}
