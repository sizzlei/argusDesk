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
}

// DefaultPolicy auto-approves reads.
func DefaultPolicy() Policy { return Policy{AutoRead: true} }

// builtin maps Claude Code's own tools.
var builtin = map[string]Risk{
	"Read": RiskRead, "Glob": RiskRead, "Grep": RiskRead, "LS": RiskRead,
	"TodoWrite": RiskRead,
	"Write":     RiskLow, "Edit": RiskLow, "MultiEdit": RiskLow, "NotebookEdit": RiskLow,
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
	if p.Disallowed[t.Name] {
		return Deny, RiskHigh
	}
	r := Classify(t)
	if k, ok := p.Known[t.Name]; ok && t.SQL == "" {
		r = k
	}
	if o, ok := p.Overrides[t.Name]; ok && rank(o) > rank(r) {
		r = o // overrides may only make a tool stricter
	}
	if r == RiskRead && p.AutoRead {
		return Allow, r
	}
	if p.Allow[t.Name] && r != RiskHigh {
		return Allow, r // high risk always needs a person (CLAUDE.md rule 4)
	}
	return RequireGate, r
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
