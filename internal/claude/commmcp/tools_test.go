package commmcp

import (
	"encoding/json"
	"strings"
	"testing"
)

func TestToolCatalog(t *testing.T) {
	seen := map[string]bool{}
	for _, tool := range Tools {
		if seen[tool.Name] {
			t.Fatalf("duplicate tool %s", tool.Name)
		}
		seen[tool.Name] = true
		if tool.Description == "" {
			t.Errorf("%s has no description", tool.Name)
		}
		if _, err := json.Marshal(tool.InputSchema); err != nil {
			t.Errorf("%s schema: %v", tool.Name, err)
		}
	}
	if n := len(ToolsFor(Phase0)); n != 4 {
		t.Fatalf("phase 0 tools = %d, want 4", n)
	}
	if len(ToolsFor(Phase1)) != len(Tools) {
		t.Fatal("phase 1 should include every tool")
	}
}

func TestValidateSend(t *testing.T) {
	roles := []string{"lead", "researcher", "writer"}
	ok := []struct{ from, to string }{
		{"researcher", "writer"}, {"lead", "all"}, {"writer", "board"},
	}
	for _, c := range ok {
		if err := ValidateSend(c.from, c.to, "hi", roles, true, ""); err != nil {
			t.Errorf("%s->%s: %v", c.from, c.to, err)
		}
	}
	if err := ValidateSend("researcher", "all", "hi", roles, true, ""); err != ErrBroadcastNotAllowed {
		t.Errorf("broadcast by non-lead: %v", err)
	}
	if err := ValidateSend("researcher", "all", "hi", roles, true, "researcher"); err != nil {
		t.Errorf("a team whose lead is researcher may broadcast: %v", err)
	}
	if err := ValidateSend("researcher", "all", "hi", roles, false, ""); err != nil {
		t.Errorf("broadcast allowed by setting: %v", err)
	}
	if err := ValidateSend("researcher", "coder", "hi", roles, true, ""); err == nil || !strings.Contains(err.Error(), "lead, researcher, writer") {
		t.Errorf("unknown role error should list roles: %v", err)
	}
	if err := ValidateSend("writer", "writer", "hi", roles, true, ""); err == nil {
		t.Error("self message must fail")
	}
	if err := ValidateSend("writer", "lead", "   ", roles, true, ""); err == nil {
		t.Error("empty text must fail")
	}
	long := strings.Repeat("가", MaxTextChars+1)
	if err := ValidateSend("writer", "lead", long, roles, true, ""); err == nil || !strings.Contains(err.Error(), "post_artifact") {
		t.Errorf("long text should point to post_artifact: %v", err)
	}
}
