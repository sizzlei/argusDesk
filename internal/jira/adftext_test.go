package jira

import (
	"context"
	"encoding/json"
	"io"
	"net/http"
	"testing"
)

func TestCommentTextRoundTrip(t *testing.T) {
	text := "확인했습니다 @이도윤 님 👍\n**주의**: `idx_a` 먼저\n- 스테이지\n  - 운영\n---\n```sql\nALTER TABLE t ADD c INT;\n```"
	doc := adf(text)
	withMentions(doc, []Person{{ID: "u2", Name: "이도윤"}})
	raw, _ := json.Marshal(doc)
	got, people, ok := commentText(raw)
	if !ok || got != text {
		t.Fatalf("ok %v\n got %q\nwant %q", ok, got, text)
	}
	if len(people) != 1 || people[0] != (Person{ID: "u2", Name: "이도윤"}) {
		t.Fatalf("mentions: %+v", people)
	}
}

// What the box cannot write back is left to Jira, so an edit never drops it.
func TestCommentTextRefusesWhatItCannotCarry(t *testing.T) {
	for _, raw := range []string{
		`{"type":"doc","content":[{"type":"mediaSingle","content":[{"type":"media"}]}]}`,
		`{"type":"doc","content":[{"type":"paragraph","content":[{"type":"text","text":"여기","marks":[{"type":"link","attrs":{"href":"https://x"}}]}]}]}`,
		`{"type":"doc","content":[{"type":"heading","content":[{"type":"text","text":"제목"}]}]}`,
		`{"type":"doc","content":[{"type":"table"}]}`,
		`not json`,
	} {
		if _, _, ok := commentText(json.RawMessage(raw)); ok {
			t.Errorf("%s: taken as editable", raw)
		}
	}
}

func TestEditAndDeleteComment(t *testing.T) {
	var calls []string
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		calls = append(calls, r.Method+" "+r.URL.Path)
		if r.Method == http.MethodPut {
			var in struct {
				Body map[string]any `json:"body"`
			}
			b, _ := io.ReadAll(r.Body)
			if json.Unmarshal(b, &in) != nil || in.Body["type"] != "doc" {
				t.Errorf("body: %s", b)
			}
		}
		w.WriteHeader(http.StatusNoContent)
	})
	if err := c.EditComment(context.Background(), "REQ-1", "100", "고쳤습니다", nil); err != nil {
		t.Fatal(err)
	}
	if err := c.DeleteComment(context.Background(), "REQ-1", "100"); err != nil {
		t.Fatal(err)
	}
	if len(calls) != 2 || calls[0] != "PUT /rest/api/3/issue/REQ-1/comment/100" || calls[1] != "DELETE /rest/api/3/issue/REQ-1/comment/100" {
		t.Fatalf("calls: %v", calls)
	}
}
