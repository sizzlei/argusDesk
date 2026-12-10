package jira

import (
	"regexp"
	"strings"
)

// The marks the app's text boxes take, the same everywhere a long text is
// written (comments, the waybill, a ticket's description):
//
//	**굵게**   *기울임*   ~~취소선~~   `코드`   [글](https://주소)
//
// `code` is read first and nothing inside it is anything else. A * that has
// a space after it (SELECT * FROM) is just a star.

// span is a run of text with the marks on it.
type span struct {
	text  string
	marks []string // strong, em, strike, code, link
	href  string   // for link
}

func (s span) has(m string) bool {
	for _, x := range s.marks {
		if x == m {
			return true
		}
	}
	return false
}

var linkAt = regexp.MustCompile(`^\[([^\]\n]+)\]\((https?://[^)\s]+)\)`)

// spans reads one line into marked runs.
func spans(line string) []span {
	parts := strings.Split(line, "`")
	if len(parts)%2 == 0 { // an unclosed ` is just text
		parts = []string{line}
	}
	var out []span
	for i, p := range parts {
		if p == "" {
			continue
		}
		if i%2 == 1 {
			out = append(out, span{text: p, marks: []string{"code"}})
			continue
		}
		out = append(out, marked(p, nil, "")...)
	}
	return out
}

// marked reads text outside code: links, then **, ~~ and * pairs, each of
// which may hold the others.
func marked(s string, marks []string, href string) []span {
	var out []span
	var plain strings.Builder
	flush := func() {
		if plain.Len() > 0 {
			out = append(out, span{text: plain.String(), marks: append([]string(nil), marks...), href: href})
			plain.Reset()
		}
	}
	with := func(m string) []string { return append(append([]string(nil), marks...), m) }
	for i := 0; i < len(s); {
		rest := s[i:]
		if href == "" {
			if m := linkAt.FindStringSubmatch(rest); m != nil {
				flush()
				out = append(out, marked(m[1], with("link"), m[2])...)
				i += len(m[0])
				continue
			}
		}
		if strings.HasPrefix(rest, "**") {
			if end := strings.Index(rest[2:], "**"); end > 0 {
				flush()
				out = append(out, marked(rest[2:2+end], with("strong"), href)...)
				i += end + 4
				continue
			}
		}
		if strings.HasPrefix(rest, "~~") {
			if end := strings.Index(rest[2:], "~~"); end > 0 {
				flush()
				out = append(out, marked(rest[2:2+end], with("strike"), href)...)
				i += end + 4
				continue
			}
		}
		if rest[0] == '*' && !strings.HasPrefix(rest, "**") && len(rest) > 1 && rest[1] != ' ' && rest[1] != '*' {
			if end := emEnd(rest); end > 0 {
				flush()
				out = append(out, marked(rest[1:end], with("em"), href)...)
				i += end + 1
				continue
			}
		}
		plain.WriteByte(s[i])
		i++
	}
	flush()
	return out
}

// emEnd finds the * that closes one at the start of s: not part of **, with
// no space before it. 0 when there is none.
func emEnd(s string) int {
	for j := 2; j < len(s); j++ {
		if s[j] != '*' {
			continue
		}
		if j+1 < len(s) && s[j+1] == '*' {
			j++ // a ** inside: bold, read later
			continue
		}
		if s[j-1] != ' ' {
			return j
		}
	}
	return 0
}

// adfInline turns one line into text nodes with their marks.
func adfInline(line string) []any {
	out := []any{}
	for _, s := range spans(line) {
		n := map[string]any{"type": "text", "text": s.text}
		if len(s.marks) > 0 {
			ms := []any{}
			for _, m := range s.marks {
				if m == "link" {
					ms = append(ms, map[string]any{"type": "link", "attrs": map[string]any{"href": s.href}})
				} else {
					ms = append(ms, map[string]any{"type": m})
				}
			}
			n["marks"] = ms
		}
		out = append(out, n)
	}
	return out
}

// textMarks writes a text node back with its marks, as spans reads it. ok is
// false for a mark the text box has no way to write (colour, underline...),
// or code together with another mark.
func textMarks(text string, marks []string, href string) (string, bool) {
	has := map[string]bool{}
	for _, m := range marks {
		has[m] = true
	}
	if has["code"] {
		return "`" + text + "`", len(marks) == 1
	}
	ok := true
	for m := range has {
		switch m {
		case "strong", "em", "strike", "link":
		default:
			ok = false
		}
	}
	if has["strike"] {
		text = "~~" + text + "~~"
	}
	if has["em"] {
		text = "*" + text + "*"
	}
	if has["strong"] {
		text = "**" + text + "**"
	}
	if has["link"] {
		if !strings.HasPrefix(href, "http://") && !strings.HasPrefix(href, "https://") {
			return text, false
		}
		text = "[" + text + "](" + href + ")"
	}
	return text, ok
}

// wikiInline writes one line in Jira's wiki markup (the older API used for
// comments on tickets that are not service desk requests).
func wikiInline(line string, people []Person) string {
	var b strings.Builder
	for _, s := range spans(line) {
		if s.has("code") {
			b.WriteString("{{" + s.text + "}}")
			continue
		}
		var t strings.Builder
		if s.has("link") {
			t.WriteString(s.text)
		} else {
			for _, part := range splitMentions(s.text, people) {
				if part.who != nil {
					t.WriteString("[~accountid:" + part.who.ID + "]")
				} else {
					t.WriteString(part.text)
				}
			}
		}
		text := t.String()
		if s.has("strike") {
			text = "-" + text + "-"
		}
		if s.has("em") {
			text = "_" + text + "_"
		}
		if s.has("strong") {
			text = "*" + text + "*"
		}
		if s.has("link") {
			text = "[" + text + "|" + s.href + "]"
		}
		b.WriteString(text)
	}
	return b.String()
}
