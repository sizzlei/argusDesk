package desk

import (
	"fmt"
	"testing"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/jira"
)

// The settings pick the waybill's fields and their order; what Jira requires stays.
func TestPickFields(t *testing.T) {
	screen := []jira.CreateField{
		{ID: "customfield_9", Name: "희망 일시"},
		{ID: "summary", Name: "요약", Required: true},
		{ID: "customfield_1", Name: "대상 DB"},
		{ID: "customfield_2", Name: "작업 사유"},
		{ID: "customfield_3", Name: "보안 분류", Required: true},
		{ID: "customfield_4", Name: "기본값 있음", Required: true, HasDefault: true},
		{ID: "description", Name: "설명"},
	}
	listed := []config.TypeField{
		{Name: "작업 사유", Create: true},
		{Name: "대상 db", Create: true, Required: true},
		{Name: "검토 결과"},
		{Name: "없는 필드", Create: true},
	}
	form := &CreateForm{Missing: []string{}}
	got := pickFields(screen, listed, form)
	var ids []string
	for _, f := range got {
		ids = append(ids, fmt.Sprintf("%s:%v:%v", f.ID, f.Required, f.Forced))
	}
	want := "[summary:true:false description:false:false customfield_2:false:false customfield_1:true:false customfield_3:true:true]"
	if fmt.Sprint(ids) != want {
		t.Fatalf("got  %v\nwant %s", ids, want)
	}
	if fmt.Sprint(form.Missing) != "[없는 필드]" {
		t.Fatalf("missing: %v", form.Missing)
	}
}

// A field named twice in the settings, by its name and by its id, is asked
// once and is not reported missing.
func TestPickFieldsNamedTwice(t *testing.T) {
	screen := []jira.CreateField{
		{ID: "summary", Name: "요약", Required: true, Kind: jira.KindText},
		{ID: "customfield_21992", Name: "설명", Required: true, Kind: jira.KindLong},
	}
	form := &CreateForm{}
	got := pickFields(screen, []config.TypeField{{Name: "설명", Create: true}, {Name: "customfield_21992", Create: true}}, form)
	if len(got) != 2 || got[1].ID != "customfield_21992" || len(form.Missing) != 0 {
		t.Fatalf("got %+v, missing %v", got, form.Missing)
	}
}
