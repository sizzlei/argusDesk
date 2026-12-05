package claudecode

import (
	"context"
	"errors"
	"fmt"
	"io"
	"os/exec"
	"strings"
	"sync"
	"time"

	"github.com/sizzlei/argusDesk/internal/claude/domain"

	"github.com/sizzlei/argusDesk/internal/claude/sysproc"
)

// Publisher is satisfied by *event.Bus.
type Publisher interface {
	Publish(ctx context.Context, e domain.Event) (domain.Event, error)
}

// Worker runs one agent as a Claude Code process and turns its stream-json
// output into events. A Worker runs once.
type Worker struct {
	RunID   string
	AgentID string
	Role    string
	Spec    Spec
	Pub     Publisher

	// BaseEnv is the environment the process starts from; nil means
	// this process's environment with the login shell's PATH (sysproc.Env). Spec.Env is appended.
	BaseEnv []string
	// StopGrace is how long a cancelled process gets between SIGTERM and
	// SIGKILL. Default 5s.
	StopGrace time.Duration
	// Tee, if set, receives every raw stdout line (debug and probe only:
	// this is plaintext and must not point at a shared location).
	Tee io.Writer

	lastText string // last assistant text, to avoid repeating it as the result

	// Live token estimate: usage per assistant message (lines of one
	// message repeat it, so the max per field is kept) and the total last
	// published. The result line replaces the estimate with exact numbers.
	msgUsage map[string]Usage
	livePub  int64
}

// liveEvery is how much the estimate must grow before another live
// agent.tokens event within the same message.
const liveEvery = 2000

// Result summarizes a finished run.
type Result struct {
	SessionID    string
	Model        string
	CommStatus   string // argus-comm entry of system/init; "" if not reported
	ExitCode     int
	Canceled     bool
	HasResult    bool // a result line arrived
	Success      bool // result line arrived, success subtype, not is_error
	Text         string
	Turns        int
	DurationMS   int64
	CostUSD      float64
	InputTokens  int64 // uncached input
	OutputTokens int64
	CacheWrite   int64 // cache_creation_input_tokens
	CacheRead    int64 // cache_read_input_tokens
	BadLines     int
	Stderr       string // last stderrLimit bytes
}

const stderrLimit = 16 * 1024

// Run starts the process, publishes events until it exits, and returns a
// summary. The returned error is for failures to start or to read; a
// process that ran and failed returns a Result with Success false and a
// nil error. Publish errors are reported once the stream is drained.
func (w *Worker) Run(ctx context.Context) (Result, error) {
	var res Result
	if w.Pub == nil {
		return res, errors.New("claudecode: worker needs a publisher")
	}
	base := w.BaseEnv
	if base == nil {
		base = sysproc.Env() // with the login shell's PATH, for claude and the tools it runs
	}
	cmd, err := w.Spec.Command(base)
	if err != nil {
		return res, err
	}
	setProcGroup(cmd)
	stdout, err := cmd.StdoutPipe()
	if err != nil {
		return res, err
	}
	stderr := &tailBuffer{max: stderrLimit}
	cmd.Stderr = stderr

	if err := cmd.Start(); err != nil {
		return res, fmt.Errorf("claudecode: start %s: %w", cmd.Path, err)
	}

	// Publishing must not depend on ctx: the exit events still have to be
	// recorded after a cancel.
	pubCtx := context.WithoutCancel(ctx)
	var pubErr error
	publish := func(t domain.EventType, subject string, meta map[string]any, payload []byte) {
		e := domain.NewEvent(t, w.RunID, w.AgentID, subject, meta)
		e.Payload = payload
		if _, err := w.Pub.Publish(pubCtx, e); err != nil && pubErr == nil {
			pubErr = err
		}
	}

	publish(domain.EventAgentSpawned, "", map[string]any{"role": w.Role, "pid": cmd.Process.Pid, "model": w.Spec.Model}, nil)

	stopped := make(chan struct{})
	var canceled bool
	var cmu sync.Mutex
	go func() {
		select {
		case <-ctx.Done():
			cmu.Lock()
			canceled = true
			cmu.Unlock()
			grace := w.StopGrace
			if grace <= 0 {
				grace = 5 * time.Second
			}
			interruptGroup(cmd)
			select {
			case <-stopped:
			case <-time.After(grace):
				killGroup(cmd)
			}
		case <-stopped:
		}
	}()

	toolNames := map[string]string{} // tool_use id -> name
	var src io.Reader = stdout
	if w.Tee != nil {
		src = io.TeeReader(stdout, w.Tee)
	}
	readErr := Read(src, func(l Line) {
		w.handle(l, &res, toolNames, publish)
	}, func(_ []byte, _ error) {
		res.BadLines++
	})

	waitErr := cmd.Wait()
	close(stopped)

	cmu.Lock()
	res.Canceled = canceled
	cmu.Unlock()
	res.Stderr = stderr.String()
	res.ExitCode = exitCode(cmd, waitErr)

	reason := "ok"
	switch {
	case res.Canceled:
		reason = "canceled"
	case !res.HasResult:
		reason = "no_result"
	case !res.Success:
		reason = "error"
	}
	meta := map[string]any{"role": w.Role, "code": res.ExitCode, "reason": reason, "bad_lines": res.BadLines}
	var payload []byte
	if reason != "ok" && res.Stderr != "" {
		payload = []byte(res.Stderr)
	}
	final := domain.AgentDone
	if reason != "ok" {
		final = domain.AgentStopped
	}
	publish(domain.EventAgentState, "", map[string]any{"role": w.Role, "to": string(final)}, nil)
	publish(domain.EventAgentExited, "", meta, payload)

	if readErr != nil {
		return res, fmt.Errorf("claudecode: reading stream: %w", readErr)
	}
	if pubErr != nil {
		return res, fmt.Errorf("claudecode: publishing events: %w", pubErr)
	}
	return res, nil
}

// handle maps one stream-json line to events.
func (w *Worker) handle(l Line, res *Result, toolNames map[string]string, publish func(domain.EventType, string, map[string]any, []byte)) {
	if l.SessionID != "" && res.SessionID == "" {
		res.SessionID = l.SessionID
	}
	switch l.Type {
	case "system":
		if l.Subtype != "init" {
			return
		}
		res.Model = l.Model
		others := map[string]any{} // the other MCP servers' states, e.g. an OAuth one not signed in
		for _, s := range l.MCPServers {
			if s.Name == CommServerName {
				res.CommStatus = s.Status
			} else {
				others[s.Name] = s.Status
			}
		}
		meta := map[string]any{
			"role": w.Role, "to": string(domain.AgentThinking),
			"session_id": l.SessionID, "model": l.Model, "comm": res.CommStatus,
		}
		if len(others) > 0 {
			meta["mcp"] = others
		}
		publish(domain.EventAgentState, "", meta, nil)

	case "assistant":
		if l.Message == nil {
			return
		}
		defer w.liveTokens(l.Message, publish)
		for _, b := range l.Message.Content {
			switch b.Type {
			case "text":
				if b.Text != "" {
					w.lastText = b.Text
					publish(domain.EventAgentOutput, "", map[string]any{"role": w.Role}, []byte(b.Text))
				}
			case "tool_use":
				toolNames[b.ID] = b.Name
				publish(domain.EventToolCalled, b.ID, map[string]any{"role": w.Role, "tool": b.Name}, []byte(b.Input))
			}
		}

	case "user":
		if l.Message == nil {
			return
		}
		for _, b := range l.Message.Content {
			if b.Type != "tool_result" {
				continue
			}
			publish(domain.EventToolResult, b.ToolUseID, map[string]any{
				"role": w.Role, "tool": toolNames[b.ToolUseID], "ok": !b.IsError,
			}, []byte(b.Content))
		}

	case "result":
		res.HasResult = true
		res.Success = l.Subtype == "success" && !l.IsError
		res.Text = l.Result
		res.Turns = l.NumTurns
		res.DurationMS = l.DurationMS
		res.CostUSD = l.TotalCostUSD
		if l.Usage != nil {
			res.InputTokens = l.Usage.InputTokens
			res.OutputTokens = l.Usage.OutputTokens
			res.CacheWrite = l.Usage.CacheCreationInputTokens
			res.CacheRead = l.Usage.CacheReadInputTokens
		}
		publish(domain.EventAgentTokens, "", map[string]any{
			"role": w.Role, "in": res.InputTokens, "out": res.OutputTokens,
			"cache_write": res.CacheWrite, "cache_read": res.CacheRead,
			"cost_usd": res.CostUSD, "turns": res.Turns, "duration_ms": res.DurationMS,
			"ok": res.Success, "subtype": l.Subtype,
		}, nil)
		// The result usually repeats the last assistant text; record it
		// once. A different result text is published as the final output.
		if res.Text != "" && strings.TrimSpace(res.Text) != strings.TrimSpace(w.lastText) {
			publish(domain.EventAgentOutput, "result", map[string]any{"role": w.Role, "final": true}, []byte(res.Text))
		}
	}
}

func exitCode(cmd *exec.Cmd, err error) int {
	if cmd.ProcessState != nil {
		return cmd.ProcessState.ExitCode()
	}
	if err != nil {
		return -1
	}
	return 0
}

// tailBuffer keeps the last max bytes written.
type tailBuffer struct {
	mu  sync.Mutex
	max int
	buf []byte
}

func (t *tailBuffer) Write(p []byte) (int, error) {
	t.mu.Lock()
	defer t.mu.Unlock()
	t.buf = append(t.buf, p...)
	if over := len(t.buf) - t.max; over > 0 {
		t.buf = append([]byte(nil), t.buf[over:]...)
	}
	return len(p), nil
}

func (t *tailBuffer) String() string {
	t.mu.Lock()
	defer t.mu.Unlock()
	return string(t.buf)
}

// liveTokens publishes a running estimate while the agent works, so
// budgets apply before it exits. Streamed output counts lag behind; the
// result line has the exact totals.
func (w *Worker) liveTokens(m *Message, publish func(domain.EventType, string, map[string]any, []byte)) {
	if m.Usage == nil || m.ID == "" {
		return
	}
	if w.msgUsage == nil {
		w.msgUsage = map[string]Usage{}
	}
	prev, seen := w.msgUsage[m.ID]
	u := *m.Usage
	u.InputTokens = max(u.InputTokens, prev.InputTokens)
	u.OutputTokens = max(u.OutputTokens, prev.OutputTokens)
	u.CacheCreationInputTokens = max(u.CacheCreationInputTokens, prev.CacheCreationInputTokens)
	u.CacheReadInputTokens = max(u.CacheReadInputTokens, prev.CacheReadInputTokens)
	w.msgUsage[m.ID] = u

	var sum Usage
	for _, x := range w.msgUsage {
		sum.InputTokens += x.InputTokens
		sum.OutputTokens += x.OutputTokens
		sum.CacheCreationInputTokens += x.CacheCreationInputTokens
		sum.CacheReadInputTokens += x.CacheReadInputTokens
	}
	total := domain.BudgetTokens(sum.InputTokens, sum.CacheCreationInputTokens, sum.OutputTokens)
	if total <= w.livePub || (seen && total-w.livePub < liveEvery) {
		return
	}
	w.livePub = total
	publish(domain.EventAgentTokens, "", map[string]any{
		"role": w.Role, "live": true, "in": sum.InputTokens, "out": sum.OutputTokens,
		"cache_write": sum.CacheCreationInputTokens, "cache_read": sum.CacheReadInputTokens,
	}, nil)
}
