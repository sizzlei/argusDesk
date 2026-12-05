package gate

import "testing"

func ptr(b bool) *bool { return &b }

func TestClassifySQL(t *testing.T) {
	cases := []struct {
		sql  string
		want Risk
	}{
		{"SELECT * FROM payment WHERE user_id = 1", RiskRead},
		{"  select 1; ", RiskRead},
		{"EXPLAIN FORMAT=JSON SELECT * FROM payment", RiskRead},
		{"SHOW INDEX FROM payment", RiskRead},
		{"WITH t AS (SELECT 1) SELECT * FROM t", RiskRead},
		{"SELECT 'drop table x' AS note", RiskRead}, // keyword only inside a string
		{"-- delete\nSELECT 1", RiskRead},
		{"DELETE FROM payment", RiskHigh},
		{"CREATE INDEX idx ON payment (user_id)", RiskHigh},
		{"WITH d AS (DELETE FROM t RETURNING *) SELECT * FROM d", RiskHigh},
		{"SELECT * INTO backup FROM payment", RiskHigh},
		{"EXPLAIN ANALYZE DELETE FROM payment", RiskHigh},
		{"SELECT 1; DROP TABLE payment", RiskHigh},
		{"SELECT 1 /* ; */ ; UPDATE t SET a=1", RiskHigh},
		{"SELECT * FROM t FOR UPDATE", RiskHigh},
		{"", RiskHigh},
		{"CALL purge()", RiskHigh},
	}
	for _, c := range cases {
		if got := ClassifySQL(c.sql); got != c.want {
			t.Errorf("ClassifySQL(%q) = %s, want %s", c.sql, got, c.want)
		}
	}
}

func TestClassifyTools(t *testing.T) {
	cases := []struct {
		tool Tool
		want Risk
	}{
		{Tool{Name: "Read"}, RiskRead},
		{Tool{Name: "Write"}, RiskLow},
		{Tool{Name: "Bash"}, RiskHigh},
		{Tool{Name: "mcp__argus-comm__send_message"}, RiskRead},
		{Tool{Name: "mcp__db__explain", ReadOnlyHint: ptr(true)}, RiskRead},
		{Tool{Name: "mcp__db__ddl", DestructiveHint: ptr(true), ReadOnlyHint: ptr(true)}, RiskHigh},
		{Tool{Name: "mcp__jira__create_issue"}, RiskLow},
		{Tool{Name: "mcp__db__query", ReadOnlyHint: ptr(true), SQL: "UPDATE t SET a=1"}, RiskHigh},
	}
	for _, c := range cases {
		if got := Classify(c.tool); got != c.want {
			t.Errorf("Classify(%s) = %s, want %s", c.tool.Name, got, c.want)
		}
	}
}

func TestDecide(t *testing.T) {
	p := DefaultPolicy()
	if d, _ := Decide(Tool{Name: "Read"}, p); d != Allow {
		t.Fatalf("read should be allowed, got %s", d)
	}
	if d, r := Decide(Tool{Name: "Bash"}, p); d != RequireGate || r != RiskHigh {
		t.Fatalf("bash: %s %s", d, r)
	}
	p.Overrides = map[string]Risk{"Read": RiskHigh, "Bash": RiskRead}
	if d, _ := Decide(Tool{Name: "Read"}, p); d != RequireGate {
		t.Fatal("override should make Read stricter")
	}
	if _, r := Decide(Tool{Name: "Bash"}, p); r != RiskHigh {
		t.Fatal("override must never relax a tool")
	}
	p.Disallowed = map[string]bool{"WebFetch": true}
	if d, _ := Decide(Tool{Name: "WebFetch"}, p); d != Deny {
		t.Fatal("disallowed tool must be denied")
	}
}

func TestAllowNeverCoversHighRisk(t *testing.T) {
	p := DefaultPolicy()
	p.Allow = map[string]bool{"Write": true, "Bash": true}
	if d, _ := Decide(Tool{Name: "Write"}, p); d != Allow {
		t.Errorf("allowed Write = %s", d)
	}
	if d, _ := Decide(Tool{Name: "Bash"}, p); d != RequireGate {
		t.Errorf("Bash must still need a person, got %s", d)
	}
	p.Overrides = map[string]Risk{"Read": RiskLow}
	if d, _ := Decide(Tool{Name: "Read"}, p); d != RequireGate {
		t.Errorf("Read forced to low must ask, got %s", d)
	}
}

func TestKnownRiskFromAnnotations(t *testing.T) {
	p := DefaultPolicy()
	p.Known = map[string]Risk{"mcp__db__explain": RiskRead, "mcp__db__ddl": RiskHigh}
	if d, _ := Decide(Tool{Name: "mcp__db__explain"}, p); d != Allow {
		t.Errorf("known read tool = %s", d)
	}
	p.Allow = map[string]bool{"mcp__db__ddl": true}
	if d, _ := Decide(Tool{Name: "mcp__db__ddl"}, p); d != RequireGate {
		t.Errorf("known high tool must ask even when allowed, got %s", d)
	}
	if d, _ := Decide(Tool{Name: "mcp__db__other"}, p); d != RequireGate {
		t.Errorf("unknown tool must ask, got %s", d)
	}
}

func TestReadName(t *testing.T) {
	for name, want := range map[string]bool{
		"slack_read_channel": true, "slack_search_public_and_private": true, "slack_read_user_profile": true,
		"searchJiraIssuesUsingJql": false, "getJiraIssue": true, "list_projects": true,
		"slack_send_message": false, "slack_send_message_draft": false, "slack_create_canvas": false,
		"slack_update_canvas": false, "read_and_mark": false, "delete_page": false, "search_and_purge": false,
		"messages": false, "": false,
	} {
		if got := ReadName(name); got != want {
			t.Errorf("ReadName(%q) = %v, want %v", name, got, want)
		}
	}
}

func TestGuessReadsOnlyForNamedServers(t *testing.T) {
	p := DefaultPolicy()
	p.GuessReads = map[string]bool{"slack": true}
	if d, _ := Decide(Tool{Name: "mcp__slack__slack_read_channel"}, p); d != Allow {
		t.Fatal("a read-named tool of a guessed server runs")
	}
	if d, _ := Decide(Tool{Name: "mcp__slack__slack_send_message"}, p); d != RequireGate {
		t.Fatal("sending still asks")
	}
	if d, _ := Decide(Tool{Name: "mcp__other__slack_read_channel"}, p); d != RequireGate {
		t.Fatal("other servers are not guessed")
	}
	f := false
	if d, _ := Decide(Tool{Name: "mcp__slack__slack_read_channel", ReadOnlyHint: &f}, p); d != RequireGate {
		t.Fatal("annotations win over the name")
	}
	p.Known = map[string]Risk{"mcp__slack__slack_read_canvas": RiskLow}
	if d, _ := Decide(Tool{Name: "mcp__slack__slack_read_canvas"}, p); d != RequireGate {
		t.Fatal("a known risk wins over the name")
	}
}

func TestOnlyServersAndConnectors(t *testing.T) {
	p := DefaultPolicy()
	p.OnlyServers = true
	p.Servers = map[string]bool{"~slack": true, "wiki": true}
	p.GuessReads = map[string]bool{"~slack": true}
	if d, _ := Decide(Tool{Name: "mcp__claude_ai_Slack__slack_read_channel"}, p); d != Allow {
		t.Fatal("the connector's reads run")
	}
	if d, _ := Decide(Tool{Name: "mcp__claude_ai_Slack__slack_send_message"}, p); d != RequireGate {
		t.Fatal("the connector's sends ask")
	}
	if d, _ := Decide(Tool{Name: "mcp__wiki__search"}, p); d == Deny {
		t.Fatal("a given server is not refused")
	}
	if d, _ := Decide(Tool{Name: "mcp__github__list_repos"}, p); d != Deny {
		t.Fatal("a server of the machine not given is refused")
	}
	if d, _ := Decide(Tool{Name: "mcp__argus-comm__send_message"}, p); d == Deny {
		t.Fatal("the Comm MCP is always there")
	}
	if d, _ := Decide(Tool{Name: "Read"}, p); d != Allow {
		t.Fatal("built-in tools are not MCP")
	}
}

// The Slack MCP server's tools (2026-12): reads pass, the rest asks.
func TestSlackToolNames(t *testing.T) {
	reads := []string{"slack_read_channel", "slack_read_thread", "slack_read_canvas", "slack_read_file", "slack_read_list", "slack_read_list_comments", "slack_read_user_profile", "slack_search_channels", "slack_search_emojis", "slack_search_public", "slack_search_public_and_private", "slack_search_users", "slack_list_user_channels", "slack_list_channel_members", "slack_get_reactions"}
	asks := []string{"slack_send_message", "slack_send_message_draft", "slack_schedule_message", "slack_add_reaction", "slack_create_canvas", "slack_update_canvas", "slack_create_conversation", "slack_create_list", "slack_update_list", "slack_add_list_record", "slack_update_list_record", "slack_add_list_comment", "slack_update_list_comment", "slack_get_file_upload_url", "slack_complete_file_upload"}
	for _, n := range reads {
		if !ReadName(n) {
			t.Errorf("%s should read", n)
		}
	}
	for _, n := range asks {
		if ReadName(n) {
			t.Errorf("%s must ask", n)
		}
	}
}

func TestReadOnlyNeverAsks(t *testing.T) {
	p := DefaultPolicy()
	p.ReadOnly = true
	p.Allow = map[string]bool{"WebSearch": true, "mcp__slack__slack_send_message": true}
	p.GuessReads = map[string]bool{"~slack": true}
	for name, want := range map[string]Decision{
		"mcp__claude_ai_Slack__slack_read_channel": Allow,
		"mcp__claude_ai_Slack__slack_send_message": Deny,
		"mcp__claude_ai_Slack__slack_add_reaction": Deny,
		"mcp__slack__slack_send_message":           Deny, // allowed MCP tools do not open read-only
		"WebSearch":                                Allow,
		"ToolSearch":                               Allow,
		"Write":                                    Deny,
		"Bash":                                     Deny,
	} {
		if d, _ := Decide(Tool{Name: name}, p); d != want {
			t.Errorf("%s = %s, want %s", name, d, want)
		}
	}
}
