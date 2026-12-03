package jira

import (
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"time"
)

func TestEditFieldsAndSetField(t *testing.T) {
	seoul, _ := time.LoadLocation("Asia/Seoul")
	var put map[string]any
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		switch {
		case strings.HasSuffix(r.URL.Path, "/editmeta"):
			_, _ = io.WriteString(w, `{"fields":{
				"customfield_1":{"name":"배포 일시","schema":{"type":"datetime"}},
				"customfield_2":{"name":"배포 확정","schema":{"type":"array","items":"option"},"allowedValues":[{"id":"9","value":"확정"}]},
				"customfield_3":{"name":"확정 여부","schema":{"type":"option"},"allowedValues":[{"id":"34927","value":"배포 일정 확정"},{"id":"34928","value":"배포 일정 미정"}]}}}`)
		case r.Method == http.MethodGet:
			_, _ = io.WriteString(w, `{"fields":{"customfield_1":"2026-11-27T14:30:00.000+0900","customfield_2":null,"customfield_3":{"id":"34928","value":"배포 일정 미정"},"duedate":"2026-11-28"},
				"names":{"customfield_1":"배포 일시","customfield_2":"배포 확정","duedate":"기한"}}`)
		case r.Method == http.MethodPut:
			b, _ := io.ReadAll(r.Body)
			_ = json.Unmarshal(b, &put)
			w.WriteHeader(http.StatusNoContent)
		}
	})
	ctx := context.Background()
	got, err := c.EditFields(ctx, "A-1", []string{"customfield_1", "customfield_2", "duedate", "customfield_3"}, seoul)
	if err != nil {
		t.Fatal(err)
	}
	if got[0].Kind != "datetime" || got[0].Value != "2026-11-27T14:30" || !got[0].Editable {
		t.Errorf("date-time = %+v", got[0])
	}
	if got[1].Kind != "checkbox" || len(got[1].Options) != 1 || len(got[1].Chosen) != 0 {
		t.Errorf("checkbox = %+v", got[1])
	}
	if got[2].Editable || got[2].Value != "2026-11-28" || got[2].Name != "기한" {
		t.Errorf("not on the edit screen = %+v", got[2])
	}

	if r := got[3]; r.Kind != "option" || r.Yes != "34927" || r.No != "34928" || len(r.Chosen) != 1 || r.Chosen[0] != "34928" {
		t.Errorf("radio = %+v", r)
	}
	if got[1].Yes != "9" || got[1].No != "" {
		t.Errorf("checkbox yes/no = %q %q", got[1].Yes, got[1].No)
	}

	if err := c.SetField(ctx, "A-1", "customfield_1", "datetime", "2026-11-28T09:00", nil, seoul); err != nil {
		t.Fatal(err)
	}
	if v := put["fields"].(map[string]any)["customfield_1"]; v != "2026-11-28T09:00:00.000+0900" {
		t.Errorf("date-time sent = %v", v)
	}
	if err := c.SetField(ctx, "A-1", "customfield_2", "checkbox", "", []string{"9"}, seoul); err != nil {
		t.Fatal(err)
	}
	if v, _ := json.Marshal(put["fields"].(map[string]any)["customfield_2"]); string(v) != `[{"id":"9"}]` {
		t.Errorf("checkbox sent = %s", v)
	}
	if err := c.SetField(ctx, "A-1", "customfield_1", "datetime", "", nil, seoul); err != nil {
		t.Fatal(err)
	}
	if v, has := put["fields"].(map[string]any)["customfield_1"]; !has || v != nil {
		t.Errorf("clearing sent = %v", put)
	}
}

func TestFieldAnswers(t *testing.T) {
	loc, _ := time.LoadLocation("Asia/Seoul")
	c := server(t, func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path != "/rest/api/3/issue/INT-1" || r.URL.Query().Get("fields") != "customfield_1,customfield_2,customfield_3,customfield_4,customfield_5,duedate,customfield_6" {
			t.Errorf("unexpected %s", r.URL)
		}
		io.WriteString(w, `{"fields":{
		 "customfield_1":{"value":"운영","child":{"value":"주문"}},
		 "customfield_2":[{"value":"order_db"},{"value":"member_db"}],
		 "customfield_3":"2026-12-04T14:00:00.000+0900",
		 "customfield_4":{"type":"doc","version":1,"content":[{"type":"paragraph","content":[{"type":"text","text":"사유입니다"}]}]},
		 "customfield_5":null,
		 "duedate":"2026-12-05",
		 "customfield_6":{"accountId":"u2","displayName":"이도윤"}}}`)
	})
	fields := []CreateField{{ID: "customfield_1", Name: "환경"}, {ID: "customfield_2", Name: "대상 DB"}, {ID: "customfield_3", Name: "희망 일시"}, {ID: "customfield_4", Name: "사유"}, {ID: "customfield_5", Name: "비어 있음"}, {ID: "duedate", Name: "기한"}, {ID: "customfield_6", Name: "검토자"}, {ID: "issuelinks.type", Name: "연결 종류"}}
	got, err := c.FieldAnswers(context.Background(), "INT-1", fields, loc)
	if err != nil {
		t.Fatal(err)
	}
	want := []Answer{{"환경", "운영 > 주문"}, {"대상 DB", "order_db, member_db"}, {"희망 일시", "2026-12-04 14:00"}, {"사유", "사유입니다"}, {"기한", "2026-12-05"}, {"검토자", "이도윤"}}
	if fmt.Sprint(got) != fmt.Sprint(want) {
		t.Fatalf("got  %v\nwant %v", got, want)
	}
}
