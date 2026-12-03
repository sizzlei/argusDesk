package jira

import (
	"encoding/json"
	"strings"
)

// commentText writes a comment's document back as the text the app's comment box
// takes (the way adf reads it): paragraphs, ``` code blocks, "- " points,
// "---" rules, **bold**, `code` and @mentions. ok is false when the document
// holds anything that text cannot carry back (a picture, a table, a link, a
// heading, colour...): such a comment is left to Jira to edit, so an edit
// from the app never drops part of it. The mentions in it are returned too,
// so they stay mentions when the text is sent back.
func commentText(raw json.RawMessage) (text string, mentioned []Person, ok bool) {
	var doc node
	if len(raw) == 0 || json.Unmarshal(raw, &doc) != nil || doc.Type != "doc" {
		return "", nil, false
	}
	w := &adfWriter{ok: true, seen: map[string]bool{}}
	w.blocks(doc.Content, "")
	return strings.TrimRight(w.b.String(), "\n"), w.people, w.ok
}

type node struct {
	Type    string                  `json:"type"`
	Text    string                  `json:"text"`
	Attrs   json.RawMessage         `json:"attrs"`
	Marks   []struct{ Type string } `json:"marks"`
	Content []node                  `json:"content"`
}

type adfWriter struct {
	b      strings.Builder
	ok     bool
	people []Person
	seen   map[string]bool
}

// blocks writes block nodes, each line starting with indent (inside a list).
func (w *adfWriter) blocks(list []node, indent string) {
	for _, n := range list {
		switch n.Type {
		case "paragraph":
			w.b.WriteString(indent)
			w.inline(n.Content)
			w.b.WriteString("\n")
		case "codeBlock":
			var at struct {
				Language string `json:"language"`
			}
			_ = json.Unmarshal(n.Attrs, &at)
			w.b.WriteString("```" + at.Language + "\n")
			for _, t := range n.Content {
				w.b.WriteString(t.Text)
			}
			w.b.WriteString("\n```\n")
		case "rule":
			w.b.WriteString("---\n")
		case "bulletList":
			for _, item := range n.Content {
				if item.Type != "listItem" {
					w.ok = false
					continue
				}
				for j, part := range item.Content {
					switch {
					case part.Type == "paragraph" && j == 0:
						w.b.WriteString(indent + "- ")
						w.inline(part.Content)
						w.b.WriteString("\n")
					case part.Type == "bulletList":
						w.blocks([]node{part}, indent+"  ")
					default:
						w.ok = false // more than one paragraph in a point, or another kind of list
					}
				}
			}
		default:
			w.ok = false // heading, table, panel, quote, picture, numbered list...
		}
	}
}

// inline writes the text of a paragraph.
func (w *adfWriter) inline(list []node) {
	for _, n := range list {
		switch n.Type {
		case "text":
			text := n.Text
			for _, m := range n.Marks {
				switch m.Type {
				case "strong":
					text = "**" + text + "**"
				case "code":
					text = "`" + text + "`"
				default:
					w.ok = false // a link, italics, colour...: lost as text
				}
			}
			w.b.WriteString(text)
		case "hardBreak":
			w.b.WriteString("\n")
		case "mention":
			var at struct {
				ID   string `json:"id"`
				Text string `json:"text"`
			}
			_ = json.Unmarshal(n.Attrs, &at)
			name := strings.TrimPrefix(at.Text, "@")
			if at.ID == "" || name == "" {
				w.ok = false
				continue
			}
			w.b.WriteString("@" + name)
			if !w.seen[at.ID] {
				w.seen[at.ID] = true
				w.people = append(w.people, Person{ID: at.ID, Name: name})
			}
		case "emoji":
			var at struct {
				Text string `json:"text"`
			}
			_ = json.Unmarshal(n.Attrs, &at)
			if at.Text == "" {
				w.ok = false
				continue
			}
			w.b.WriteString(at.Text)
		default:
			w.ok = false // a card, a date, a status lozenge...
		}
	}
}
