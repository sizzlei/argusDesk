// Package gate is the single place that decides whether an agent action
// needs a human. Claude Code permission prompts and Comm MCP request_gate
// calls both end up here.
package gate

import (
	"regexp"
	"strings"
)

// Risk tiers. Read runs without asking. Low asks, and can be approved from
// the OS notification. High asks, and must be reviewed in the app.
type Risk string

const (
	RiskRead Risk = "read"
	RiskLow  Risk = "low"
	RiskHigh Risk = "high"
)

// Decision for one call.
type Decision string

const (
	Allow       Decision = "allow"
	RequireGate Decision = "gate"
	Deny        Decision = "deny"
)

// Tool describes the call being made. Annotation hints come from the MCP
// server's tool annotations; nil means the server did not say.
type Tool struct {
	Name            string // e.g. "Read", "Bash", "mcp__argus-db-tools__db.explain"
	ReadOnlyHint    *bool
	DestructiveHint *bool
	SQL             string // set when the tool executes SQL
}

// Policy is per role / per project. Overrides win over classification.
type Policy struct {
	Disallowed map[string]bool // tool name -> never allowed
	Overrides  map[string]Risk // tool name -> forced risk (from Role Studio)
	Allow      map[string]bool // tool name -> approved without asking (Role Studio "허용"); never for high risk
	Known      map[string]Risk // tool name -> risk read from the MCP server's annotations (설정 > MCP 테스트)
	AutoRead   bool            // read-only tools run without a gate (default true)
	// GuessReads: MCP servers (by id) whose tools we could not list, as
	// with an OAuth server Claude Code signs in to. A tool of theirs whose
	// name only reads (search, list, get, read…) counts as a read.
	GuessReads map[string]bool
	// OnlyServers: MCP tools of servers not in Servers are refused (a member
	// started without --strict-mcp-config also gets the machine's servers).
	// Servers holds ids, or "~name" for a claude.ai connector (a match
	// inside the server part, which Claude Code prefixes).
	OnlyServers bool
	Servers     map[string]bool
	// ReadOnly: reads run, built-in tools in Allow (web search) run, and
	// everything else is refused without asking: a chat that only reads,
	// like the morning Slack summary.
	ReadOnly bool
}

// DefaultPolicy auto-approves reads.
func DefaultPolicy() Policy { return Policy{AutoRead: true} }

// builtin maps Claude Code's own tools.
var builtin = map[string]Risk{
	"Read": RiskRead, "Glob": RiskRead, "Grep": RiskRead, "LS": RiskRead,
	"TodoWrite": RiskRead, "ToolSearch": RiskRead, "ListMcpResourcesTool": RiskRead, "ReadMcpResourceTool": RiskRead,
	"Write": RiskLow, "Edit": RiskLow, "MultiEdit": RiskLow, "NotebookEdit": RiskLow,
	"WebFetch": RiskLow, "WebSearch": RiskLow,
	"Bash": RiskHigh,
}

// Classify returns the risk of a call without applying a policy.
func Classify(t Tool) Risk {
	if t.SQL != "" {
		return ClassifySQL(t.SQL)
	}
	if r, ok := builtin[t.Name]; ok {
		return r
	}
	if strings.HasPrefix(t.Name, "mcp__argus-comm__") {
		return RiskRead // talking to teammates is always allowed
	}
	if t.DestructiveHint != nil && *t.DestructiveHint {
		return RiskHigh
	}
	if t.ReadOnlyHint != nil && *t.ReadOnlyHint {
		return RiskRead
	}
	return RiskLow // unknown tools ask by default
}

// Decide applies a policy to a call.
func Decide(t Tool, p Policy) (Decision, Risk) {
	if p.Disallowed[t.Name] || (p.OnlyServers && !p.serverOK(t.Name)) {
		return Deny, RiskHigh
	}
	r := Classify(t)
	if k, ok := p.Known[t.Name]; ok && t.SQL == "" {
		r = k
	} else if r == RiskLow && t.SQL == "" && t.ReadOnlyHint == nil && t.DestructiveHint == nil && p.guessed(t.Name) {
		r = RiskRead
	}
	if o, ok := p.Overrides[t.Name]; ok && rank(o) > rank(r) {
		r = o // overrides may only make a tool stricter
	}
	if r == RiskRead && p.AutoRead {
		return Allow, r
	}
	if p.ReadOnly && !(p.Allow[t.Name] && r != RiskHigh && !strings.HasPrefix(t.Name, "mcp__")) {
		return Deny, r // nothing that could change something, and nobody is asked
	}
	if p.Allow[t.Name] && r != RiskHigh {
		return Allow, r // high risk always needs a person (CLAUDE.md rule 4)
	}
	return RequireGate, r
}

// guessed: a tool of a GuessReads server whose name only reads.
func (p Policy) guessed(name string) bool {
	rest, ok := strings.CutPrefix(name, "mcp__")
	if !ok {
		return false
	}
	server, tool, ok := strings.Cut(rest, "__")
	return ok && inSet(p.GuessReads, server) && ReadName(tool)
}

// serverOK: not an MCP tool, the Comm MCP, or one of Servers.
func (p Policy) serverOK(name string) bool {
	rest, ok := strings.CutPrefix(name, "mcp__")
	if !ok {
		return true
	}
	server, _, _ := strings.Cut(rest, "__")
	return server == "argus-comm" || inSet(p.Servers, server)
}

// inSet: server is a key, or contains a "~key" (letters and digits only).
func inSet(set map[string]bool, server string) bool {
	if set[server] {
		return true
	}
	flat := ""
	for k, on := range set {
		if !on || !strings.HasPrefix(k, "~") || len(k) < 2 {
			continue
		}
		if flat == "" {
			var b strings.Builder
			for _, r := range strings.ToLower(server) {
				if (r >= 'a' && r <= 'z') || (r >= '0' && r <= '9') {
					b.WriteRune(r)
				}
			}
			flat = b.String()
		}
		if strings.Contains(flat, k[1:]) {
			return true
		}
	}
	return false
}

// Words in a tool name. readWords make it a read only when no other word
// could change something: an unknown verb asks, as before.
var (
	readWords = map[string]bool{"read": true, "search": true, "list": true, "get": true, "fetch": true, "find": true, "view": true, "lookup": true, "show": true, "describe": true, "history": true}
	nounWords = map[string]bool{"slack": true, "public": true, "private": true, "and": true, "or": true, "all": true, "my": true, "user": true, "users": true, "profile": true, "channel": true, "channels": true, "thread": true, "threads": true, "message": true, "messages": true, "canvas": true, "file": true, "files": true, "info": true, "by": true, "id": true, "ids": true, "members": true, "member": true, "conversation": true, "conversations": true, "replies": true, "emoji": true, "team": true, "workspace": true, "page": true, "pages": true, "issue": true, "issues": true, "project": true, "projects": true, "comments": true, "details": true, "content": true, "space": true, "spaces": true, "resources": true, "accessible": true, "recent": true,
		"jira": true, "confluence": true, "notion": true, "linear": true, "github": true, "sentry": true, "atlassian": true, "repo": true, "repos": true, "repository": true, "pull": true, "request": true, "requests": true, "commit": true, "commits": true, "branch": true, "branches": true, "event": true, "events": true, "error": true, "errors": true, "log": true, "logs": true, "document": true, "documents": true, "doc": true, "docs": true, "comment": true, "teams": true, "label": true, "labels": true, "status": true, "fields": true, "field": true, "type": true, "types": true, "metadata": true, "site": true, "sites": true, "me": true, "self": true, "for": true, "of": true, "in": true, "reactions": true, "emojis": true, "list": true, "lists": true}
	wordSplit = regexp.MustCompile(`[^a-zA-Z0-9]+|([a-z0-9])([A-Z])`)
)

// ReadName reports whether a tool's name says it only reads: a read verb
// (search, list, get, read…) and nothing but plain nouns besides. So
// slack_read_channel and searchJiraIssues are reads; slack_send_message,
// slack_create_canvas and read_and_mark are not.
func ReadName(tool string) bool {
	words := strings.Fields(strings.ToLower(wordSplit.ReplaceAllString(tool, "$1 $2")))
	verb := false
	for _, w := range words {
		switch {
		case readWords[w]:
			verb = true
		case nounWords[w]:
		default:
			return false
		}
	}
	return verb
}

func rank(r Risk) int {
	switch r {
	case RiskRead:
		return 0
	case RiskLow:
		return 1
	default:
		return 2
	}
}

var (
	lineComment  = regexp.MustCompile(`--[^\n]*`)
	blockComment = regexp.MustCompile(`(?s)/\*.*?\*/`)
	quoted       = regexp.MustCompile(`'(?:[^']|'')*'|"(?:[^"]|"")*"|` + "`[^`]*`")
	writeWords   = regexp.MustCompile(`(?i)\b(insert|update|delete|merge|replace|upsert|into|create|alter|drop|truncate|rename|grant|revoke|lock|call|exec|execute|load|copy|vacuum|analyze|optimize|kill|set|reset)\b`)
)

// readStarts are statement openers that only read. Anything else is high.
var readStarts = map[string]bool{"select": true, "show": true, "explain": true, "describe": true, "desc": true, "with": true}

// ClassifySQL is conservative: only a single statement that starts with a
// read keyword and contains no write keyword anywhere is RiskRead. This
// catches "WITH ... DELETE", "SELECT ... INTO", "EXPLAIN ANALYZE <dml>" and
// stacked statements. False positives (a gate for a harmless query) are
// acceptable; false negatives are not.
func ClassifySQL(sql string) Risk {
	s := blockComment.ReplaceAllString(sql, " ")
	s = lineComment.ReplaceAllString(s, " ")
	s = quoted.ReplaceAllString(s, "''")
	s = strings.TrimSpace(s)
	s = strings.TrimRight(s, "; \t\n")
	if s == "" {
		return RiskHigh
	}
	if strings.Contains(s, ";") {
		return RiskHigh // multiple statements
	}
	first := strings.ToLower(strings.Fields(s)[0])
	if !readStarts[first] {
		return RiskHigh
	}
	if writeWords.MatchString(s) {
		return RiskHigh
	}
	return RiskRead
}
