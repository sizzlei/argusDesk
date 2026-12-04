// Package roof reads what Claude Code is doing on this computer, for the roof
// garden: one entry per session, with the folder it works in and what it is
// doing now. Claude Code keeps each session as a file of JSON lines under
// ~/.claude/projects/<folder, encoded>/<session id>.jsonl. That layout is not
// a published interface, so everything here is read leniently: a line that
// cannot be understood is skipped, and a session that cannot be read at all
// is left out.
//
// What a session says stays on this computer: only its folder's name, its
// state, the name of a running tool and token counts leave this package.
package roof

import (
	"bufio"
	"bytes"
	"encoding/json"
	"io"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"
)

// Session is one Claude Code session, as the roof shows it.
type Session struct {
	ID      string    `json:"id"`
	Place   string    `json:"place"`  // the folder it works in, as Claude Code names its directory: groups sessions of one folder
	Folder  string    `json:"folder"` // that folder's last part, shown on the planter
	State   string    `json:"state"`  // "think" | "tool" | "wait" | "idle"
	Tool    string    `json:"tool,omitempty"`
	Started time.Time `json:"started"`
	Last    time.Time `json:"last"`    // when it last wrote anything
	Context int       `json:"context"` // tokens in its context at its last answer
	Helpers int       `json:"helpers"` // sub-agents it ran in the last minutes
}

// Window is how far back a session counts: older ones are not read.
const Window = 24 * time.Hour

// Dir is where Claude Code keeps its sessions: CLAUDE_CONFIG_DIR, or .claude
// in the home folder (the same on Windows: %USERPROFILE%\.claude).
func Dir() string {
	if d := os.Getenv("CLAUDE_CONFIG_DIR"); d != "" {
		return filepath.Join(d, "projects")
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return ""
	}
	return filepath.Join(home, ".claude", "projects")
}

// Scan reads the sessions under dir that wrote something within Window of
// now, newest first. A missing dir is no sessions, not an error.
func Scan(dir string, now time.Time) ([]Session, error) {
	out := []Session{}
	if dir == "" {
		return out, nil
	}
	places, err := os.ReadDir(dir)
	if os.IsNotExist(err) {
		return out, nil
	}
	if err != nil {
		return nil, err
	}
	for _, p := range places {
		if !p.IsDir() {
			continue
		}
		files, err := os.ReadDir(filepath.Join(dir, p.Name()))
		if err != nil {
			continue
		}
		for _, f := range files {
			if f.IsDir() || !strings.HasSuffix(f.Name(), ".jsonl") {
				continue
			}
			info, err := f.Info()
			if err != nil || now.Sub(info.ModTime()) > Window || info.Size() == 0 {
				continue
			}
			s, ok := read(filepath.Join(dir, p.Name(), f.Name()), info, now)
			if !ok {
				continue
			}
			s.ID = strings.TrimSuffix(f.Name(), ".jsonl")
			s.Place = p.Name()
			if s.Folder == "" {
				s.Folder = folderOf(p.Name())
			}
			out = append(out, s)
		}
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Last.After(out[j].Last) })
	return out, nil
}

// line is the part of a session line the roof reads.
type line struct {
	Type      string    `json:"type"` // "user", "assistant", and others that are skipped
	Timestamp time.Time `json:"timestamp"`
	Cwd       string    `json:"cwd"`
	Sidechain bool      `json:"isSidechain"` // a sub-agent's line
	Message   struct {
		Content json.RawMessage `json:"content"` // a string, or a list of parts
		Usage   *struct {
			Input       int `json:"input_tokens"`
			CacheRead   int `json:"cache_read_input_tokens"`
			CacheCreate int `json:"cache_creation_input_tokens"`
		} `json:"usage"`
	} `json:"message"`
}

type part struct {
	Type string `json:"type"` // "text", "tool_use", "tool_result", "thinking"
	Name string `json:"name"` // the tool, for tool_use
	Text string `json:"text"`
}

// asking are the tools with which Claude stops to ask the person something.
var asking = map[string]bool{"AskUserQuestion": true, "ExitPlanMode": true}

const (
	head = 32 << 10  // read from the start: when it began and where
	tail = 128 << 10 // read from the end: what it does now
)

func read(path string, info os.FileInfo, now time.Time) (Session, bool) {
	f, err := os.Open(path)
	if err != nil {
		return Session{}, false
	}
	defer f.Close()
	s := Session{Last: info.ModTime()}
	// the first lines: when it began and in which folder
	first := make([]byte, head)
	n, _ := io.ReadFull(f, first)
	for _, l := range lines(first[:n], false) {
		if !l.Timestamp.IsZero() && s.Started.IsZero() {
			s.Started = l.Timestamp
		}
		if l.Cwd != "" && s.Folder == "" {
			s.Folder = filepath.Base(filepath.Clean(l.Cwd))
		}
	}
	// the last lines: what it is doing now
	from := info.Size() - tail
	if from < 0 {
		from = 0
	}
	buf := make([]byte, info.Size()-from)
	if _, err := f.ReadAt(buf, from); err != nil && err != io.EOF {
		return Session{}, false
	}
	var last *line
	var lastParts []part
	helpers := map[string]bool{}
	for _, l := range lines(buf, from > 0) {
		if l.Sidechain {
			if now.Sub(l.Timestamp) < 5*time.Minute {
				helpers[l.Timestamp.Format("15:04")] = true // a rough count: minutes with a sub-agent at work
			}
			continue
		}
		if l.Type != "user" && l.Type != "assistant" {
			continue
		}
		if l.Cwd != "" {
			s.Folder = filepath.Base(filepath.Clean(l.Cwd))
		}
		if l.Type == "assistant" && l.Message.Usage != nil {
			u := l.Message.Usage
			s.Context = u.Input + u.CacheRead + u.CacheCreate
		}
		ll := l
		last = &ll
		lastParts = parts(l.Message.Content)
	}
	if last == nil {
		return Session{}, false
	}
	if s.Started.IsZero() {
		s.Started = last.Timestamp
	}
	if len(helpers) > 0 {
		s.Helpers = 1
	}
	s.State, s.Tool = stateOf(last.Type, lastParts, now.Sub(info.ModTime()))
	return s, true
}

// stateOf tells what a session is doing from its newest line and how long ago
// it was written.
func stateOf(kind string, ps []part, quiet time.Duration) (state, tool string) {
	if kind == "assistant" {
		for i := len(ps) - 1; i >= 0; i-- {
			if ps[i].Type != "tool_use" {
				continue
			}
			if asking[ps[i].Name] {
				return "wait", ps[i].Name // a question for the person
			}
			if quiet > 30*time.Minute {
				return "idle", "" // left unanswered long ago: the session was closed
			}
			return "tool", ps[i].Name
		}
		if len(ps) > 0 && ps[len(ps)-1].Type == "thinking" && quiet < 10*time.Minute {
			return "think", ""
		}
		return "idle", "" // it answered: the person's turn
	}
	// the person's message or a tool's result: Claude is on it
	for _, p := range ps {
		if p.Type == "text" && strings.HasPrefix(p.Text, "[Request interrupted") {
			return "idle", ""
		}
	}
	if quiet > 10*time.Minute {
		return "idle", "" // nothing since: stopped or closed
	}
	return "think", ""
}

func parts(raw json.RawMessage) []part {
	raw = bytes.TrimSpace(raw)
	if len(raw) == 0 {
		return nil
	}
	if raw[0] == '"' {
		var s string
		_ = json.Unmarshal(raw, &s)
		return []part{{Type: "text", Text: s}}
	}
	var ps []part
	_ = json.Unmarshal(raw, &ps)
	return ps
}

// lines parses JSON lines; when cut, the first (partial) line is dropped.
func lines(b []byte, cut bool) []line {
	sc := bufio.NewScanner(bytes.NewReader(b))
	sc.Buffer(make([]byte, 0, 64<<10), len(b)+1)
	var out []line
	firstLine := true
	for sc.Scan() {
		if firstLine && cut {
			firstLine = false
			continue
		}
		firstLine = false
		var l line
		if json.Unmarshal(sc.Bytes(), &l) == nil {
			out = append(out, l)
		}
	}
	return out
}

// folderOf guesses a folder's name from Claude Code's directory name for it,
// where the path's separators became "-": "-Users-me-work-shop" → "shop".
// The cwd in the session's lines is better and used when there is one.
func folderOf(place string) string {
	parts := strings.Split(strings.Trim(place, "-"), "-")
	return parts[len(parts)-1]
}
