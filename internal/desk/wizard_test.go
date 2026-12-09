package desk

import (
	"strings"
	"testing"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/secret"
)

func TestSuggestZone(t *testing.T) {
	for name, want := range map[string]string{
		"요청부서 승인 필요|new":            "approval",
		"DBA 검토 진행중|indeterminate":  "review",
		"DBA 작업 대기|new":             "lobby",
		"[DBA]업무 진행|indeterminate":  "work",
		"DBA 작업 완료|done":            "done",
		"작업 요청 취소|done":             "returns",
		"Backlog|new":               "lobby",
		"In Progress|indeterminate": "work",
		"Won't Do|done":             "returns",
		"[DBA]업무 중단|indeterminate":  "lobby",
	} {
		n, c, _ := strings.Cut(name, "|")
		if got := suggestZone(jira.Status{Name: n, Category: c}); got != want {
			t.Errorf("%s: %s, want %s", n, got, want)
		}
	}
}

func TestWizardBuild(t *testing.T) {
	a := &App{prefs: &secret.Prefs{Site: "example.atlassian.net"}}
	if _, err := a.WizardBuild(WizardSpec{}); err == nil {
		t.Fatal("a floor is needed")
	}
	text, err := a.WizardBuild(WizardSpec{Name: "우리 센터", WeekStart: "thursday", Floors: []WizardFloorSpec{
		{Key: "OPS", Name: "요청 센터", StatusNames: map[string]string{"1": "열림", "3": "진행 중", "5": "완료", "6": "취소"},
			StatusZones: map[string]string{"1": "lobby", "3": "work", "5": "done", "6": "returns", "9": ""},
			Types:       []string{"작업 요청", "[DBA] \"따옴표\""}, DeployField: "duedate", StaleField: "created", WorkDays: 5, ReviewHours: 3},
		{Key: "INT", Name: "내부", Create: true, StatusZones: map[string]string{"1": "lobby", "2": "done"}},
	}})
	if err != nil {
		t.Fatal(err)
	}
	cfg, err := config.Parse([]byte(text))
	if err != nil {
		t.Fatal(err, text)
	}
	if len(cfg.Spaces) != 2 || cfg.Spaces[0].ID != "ops" || !cfg.Spaces[1].Create || cfg.Spaces[0].DeployField != "duedate" || cfg.WeekStartDay().String() != "Thursday" {
		t.Fatalf("%+v\n%s", cfg.Spaces, text)
	}
	if len(cfg.Spaces[0].Zones) != 4 || cfg.Spaces[0].StatusZones["6"] != "returns" || len(cfg.Spaces[0].Types) != 2 {
		t.Fatalf("zones %+v statuses %v\n%s", cfg.Spaces[0].Zones, cfg.Spaces[0].StatusZones, text)
	}
	if _, ok := cfg.Spaces[0].Types["[DBA] \"따옴표\""]; !ok {
		t.Fatalf("type names are quoted: %s", text)
	}
	if !strings.Contains(text, "stale: { after: 5d, from: type_field }") {
		t.Fatalf("workshop limit: %s", text)
	}
	if _, err := a.WizardBuild(WizardSpec{Floors: []WizardFloorSpec{{Key: "X", StatusZones: map[string]string{"1": ""}}}}); err == nil {
		t.Fatal("a floor with no status in a room")
	}
}
