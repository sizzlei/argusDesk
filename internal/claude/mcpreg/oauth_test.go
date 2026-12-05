package mcpreg

import (
	"context"
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/keychain"
)

func TestField(t *testing.T) {
	out := "sentry:\n  Scope: User config\n  Status: × Failed to connect\n  Issue: 403\n  URL: https://mcp.sentry.dev/mcp\n"
	if field(out, "Status") != "× Failed to connect" || field(out, "URL") != "https://mcp.sentry.dev/mcp" || field(out, "Nope") != "" {
		t.Fatal(field(out, "Status"))
	}
}

func TestOAuthValidate(t *testing.T) {
	s := Server{ID: "linear", Name: "Linear", Transport: HTTP, URL: "https://mcp.linear.app/mcp", Auth: AuthOAuth}
	if err := s.Validate(); err != nil {
		t.Fatal(err)
	}
	s.Headers = map[string]string{"Authorization": "x"}
	if s.Validate() == nil {
		t.Fatal("no headers with OAuth")
	}
	s.Headers, s.Transport, s.Command = nil, Stdio, "npx"
	if s.Validate() == nil {
		t.Fatal("OAuth is for http")
	}
}

// fakeCLI answers "mcp get" as not found until "mcp add-json" ran, then as
// needing a login until "mcp login" ran.
func fakeCLI(t *testing.T) string {
	t.Helper()
	if runtime.GOOS == "windows" {
		t.Skip("the fake claude is a shell script")
	}
	dir := t.TempDir()
	bin := filepath.Join(dir, "claude")
	script := `#!/bin/sh
D="` + dir + `"
case "$2" in
get)
  [ -f "$D/added" ] || { echo "No MCP server found with name: $3"; exit 1; }
  if [ -f "$D/in" ]; then st="✓ Connected"; else st="! Needs authentication"; fi
  printf '%s:\n  Scope: User config\n  Status: %s\n  Type: http\n  URL: https://mcp.example.com/mcp\n' "$3" "$st";;
add-json) echo "$5" > "$D/added";;
login) touch "$D/in"; echo "Authenticated";;
esac
`
	if err := os.WriteFile(bin, []byte(script), 0o755); err != nil {
		t.Fatal(err)
	}
	return bin
}

func TestOAuthLoginFlow(t *testing.T) {
	bin := fakeCLI(t)
	r := &Registry{Store: &memStore{}, Keychain: &keychain.Mem{}, ClaudeBin: func() string { return bin }}
	ctx := context.Background()
	s := Server{ID: "notes", Name: "노트", Transport: HTTP, URL: "https://mcp.example.com/mcp", Auth: AuthOAuth}
	if _, err := r.Save(ctx, s, nil); err != nil {
		t.Fatal(err)
	}
	got, err := r.Test(ctx, "notes")
	if err == nil || !strings.Contains(got.LastError, "로그인이 필요합니다") {
		t.Fatalf("before login: %+v %v", got, err)
	}
	if got, err = r.Login(ctx, "notes"); err != nil || got.LastError != "" {
		t.Fatalf("after login: %+v %v", got, err)
	}
	// the same name under another URL in Claude Code is refused
	s.URL = "https://other.example.com/mcp"
	if _, err := r.Save(ctx, s, nil); err != nil {
		t.Fatal(err)
	}
	if _, err := r.Test(ctx, "notes"); err == nil || !strings.Contains(err.Error(), "다른 주소") {
		t.Fatalf("other URL: %v", err)
	}
}
