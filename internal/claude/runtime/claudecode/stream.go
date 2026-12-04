package claudecode

import (
	"bufio"
	"encoding/json"
	"io"
)

// Line is the subset of a stream-json line the core uses. Unknown fields
// are ignored so CLI upgrades do not break parsing. The shape (type
// system/assistant/user/result, message.content blocks, usage) is written
// from documentation; `argusclaude -probe` saves a real stream so
// testdata/stream_basic.jsonl can be replaced with captured output.
type Line struct {
	Type      string          `json:"type"`    // system | assistant | user | result
	Subtype   string          `json:"subtype"` // e.g. init, success, error_*
	SessionID string          `json:"session_id"`
	Message   *Message        `json:"message"`
	Usage     *Usage          `json:"usage"`
	IsError   bool            `json:"is_error"`
	Raw       json.RawMessage `json:"-"`

	// system/init
	Model      string      `json:"model"`
	MCPServers []MCPStatus `json:"mcp_servers"`

	// result
	Result       string  `json:"result"`
	NumTurns     int     `json:"num_turns"`
	DurationMS   int64   `json:"duration_ms"`
	TotalCostUSD float64 `json:"total_cost_usd"`
}

// MCPStatus is one entry of system/init mcp_servers.
type MCPStatus struct {
	Name   string `json:"name"`
	Status string `json:"status"` // connected | failed | pending ...
}

type Message struct {
	ID      string  `json:"id"`
	Content []Block `json:"content"`
	Usage   *Usage  `json:"usage"`
}

type Block struct {
	Type      string          `json:"type"` // text | tool_use | tool_result | thinking
	Text      string          `json:"text"`
	Name      string          `json:"name"`  // tool_use
	ID        string          `json:"id"`    // tool_use
	Input     json.RawMessage `json:"input"` // tool_use
	ToolUseID string          `json:"tool_use_id"`
	IsError   bool            `json:"is_error"`
	Content   json.RawMessage `json:"content"` // tool_result: string or blocks
}

type Usage struct {
	InputTokens              int64 `json:"input_tokens"` // uncached part only
	OutputTokens             int64 `json:"output_tokens"`
	CacheCreationInputTokens int64 `json:"cache_creation_input_tokens"`
	CacheReadInputTokens     int64 `json:"cache_read_input_tokens"`
}

// Read calls fn for each parsed line. Malformed lines are passed to onBad
// (if set) and skipped; one bad line must not stop the agent's stream.
func Read(r io.Reader, fn func(Line), onBad func([]byte, error)) error {
	sc := bufio.NewScanner(r)
	sc.Buffer(make([]byte, 64*1024), 8*1024*1024) // tool results can be large
	for sc.Scan() {
		b := sc.Bytes()
		if len(b) == 0 {
			continue
		}
		var l Line
		if err := json.Unmarshal(b, &l); err != nil {
			if onBad != nil {
				onBad(append([]byte(nil), b...), err)
			}
			continue
		}
		l.Raw = append(json.RawMessage(nil), b...)
		fn(l)
	}
	return sc.Err()
}

// ToolUses returns the tool_use blocks of an assistant line.
func (l Line) ToolUses() []Block {
	if l.Message == nil {
		return nil
	}
	var out []Block
	for _, b := range l.Message.Content {
		if b.Type == "tool_use" {
			out = append(out, b)
		}
	}
	return out
}
