package roles

import (
	"context"
	"slices"
	"strings"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/gate"
)

func TestBuiltinsAreValid(t *testing.T) {
	want := map[string][]string{
		"perf-tuning":    {"investigator", "executor", "analyst"},
		"service-dev":    {"planner", "backend", "frontend", "qa"},
		"research-brief": {"researcher", "writer"},
	}
	for _, tp := range Builtins() {
		if err := tp.Validate(); err != nil {
			t.Fatalf("%s: %v", tp.ID, err)
		}
		var ids []string
		for _, r := range tp.Roles {
			ids = append(ids, r.ID)
		}
		if !slices.Equal(ids, want[tp.ID]) {
			t.Errorf("%s roles = %v", tp.ID, ids)
		}
	}
}

func TestValidateRejects(t *testing.T) {
	base := Builtins()[0]
	mut := func(f func(*Template)) Template {
		c := base
		c.Roles = slices.Clone(base.Roles)
		for i := range c.Roles {
			c.Roles[i].Tools = map[string]Mode{}
			for k, v := range base.Roles[i].Tools {
				c.Roles[i].Tools[k] = v
			}
		}
		f(&c)
		return c
	}
	cases := map[string]Template{
		"korean role id":  mut(func(t *Template) { t.Roles[0].ID = "조사관"; t.Lead = "조사관" }),
		"reserved id":     mut(func(t *Template) { t.Roles[1].ID = "board" }),
		"duplicate id":    mut(func(t *Template) { t.Roles[1].ID = t.Roles[0].ID }),
		"lead missing":    mut(func(t *Template) { t.Lead = "nobody" }),
		"shell allowed":   mut(func(t *Template) { t.Roles[0].Tools["shell"] = ModeAllow }),
		"bad mode":        mut(func(t *Template) { t.Roles[0].Tools["read"] = "maybe" }),
		"unknown group":   mut(func(t *Template) { t.Roles[0].Tools["ftp"] = ModeAllow }),
		"bad color":       mut(func(t *Template) { t.Roles[0].Color = "red" }),
		"long abbr":       mut(func(t *Template) { t.Roles[0].Abbr = "TOOLONG" }),
		"empty mission":   mut(func(t *Template) { t.Roles[0].Mission = "  " }),
		"bad model":       mut(func(t *Template) { t.Roles[0].Model = "gpt" }),
		"too many roles":  mut(func(t *Template) { t.Roles = append(t.Roles, t.Roles...); t.Roles = append(t.Roles, t.Roles[0]) }),
		"bad template id": mut(func(t *Template) { t.ID = "Perf Tuning" }),
	}
	for name, tp := range cases {
		if err := tp.Validate(); err == nil {
			t.Errorf("%s: must be rejected", name)
		}
	}
}

func TestPermissions(t *testing.T) {
	r := Role{Tools: map[string]Mode{"read": ModeGate, "write": ModeAllow, "shell": ModeGate}}
	disallowed, p := r.Permissions()
	for _, tool := range []string{"WebSearch", "WebFetch", "Task"} {
		if !slices.Contains(disallowed, tool) {
			t.Errorf("%s must be disallowed when not set", tool)
		}
	}
	if slices.Contains(disallowed, "Bash") || slices.Contains(disallowed, "Write") {
		t.Errorf("gated/allowed tools must stay available: %v", disallowed)
	}
	check := func(tool string, want gate.Decision) {
		t.Helper()
		if d, _ := gate.Decide(gate.Tool{Name: tool}, p); d != want {
			t.Errorf("%s: %s, want %s", tool, d, want)
		}
	}
	check("Write", gate.Allow)      // allow -> no person
	check("Edit", gate.Allow)       // same group
	check("Read", gate.RequireGate) // read set to gate asks
	check("Bash", gate.RequireGate) // high risk always asks
	check("Task", gate.Deny)
	check("AskUserQuestion", gate.Deny)
	if !slices.Contains(disallowed, "AskUserQuestion") {
		t.Error("AskUserQuestion must always be disallowed")
	}
}

func TestMembersPrompts(t *testing.T) {
	tp := Builtins()[1] // service-dev
	ms, err := Members(tp, "쿠폰 발급 API와 화면 만들기")
	if err != nil {
		t.Fatal(err)
	}
	if len(ms) != 4 || ms[0].Role != "planner" || ms[0].Name != "기획자" || ms[0].Color == "" {
		t.Fatalf("members = %+v", ms[0])
	}
	lead, qa := ms[0], ms[3]
	for _, want := range []string{"리드", "backend, frontend, qa", "to=\"board\"", "mcp__argus-comm__plan_tasks", `owner="planner"`, "최대 12번"} {
		if !strings.Contains(lead.Prompt, want) {
			t.Errorf("lead prompt missing %q:\n%s", want, lead.Prompt)
		}
	}
	for _, want := range []string{"리드는 planner", "mcp__argus-comm__claim_task", "mcp__argus-comm__complete_task", "쿠폰 발급"} {
		if !strings.Contains(qa.Prompt, want) {
			t.Errorf("member prompt missing %q:\n%s", want, qa.Prompt)
		}
	}
	for _, want := range []string{"qa (QA)", "planner (기획자, 리드)", "mcp__argus-comm__send_message"} {
		if !strings.Contains(qa.RolePrompt, want) {
			t.Errorf("system prompt missing %q:\n%s", want, qa.RolePrompt)
		}
	}
	if qa.Policy == nil || !slices.Contains(qa.DisallowedTools, "WebSearch") {
		t.Errorf("permissions not applied: %+v", qa)
	}
	if _, err := Members(tp, "  "); err == nil {
		t.Error("an empty goal must be rejected")
	}
}

func TestLibrary(t *testing.T) {
	ctx := context.Background()
	l := &Library{Store: &MemStore{}}
	all, _ := l.List(ctx)
	if len(all) != 3 || !all[0].Builtin || all[0].Modified {
		t.Fatalf("list = %+v", all)
	}

	// Change a builtin, then reset it.
	perf := all[0]
	perf.Name = "DB 성능 튜닝"
	saved, err := l.Save(ctx, perf)
	if err != nil || saved.Version != 1 || !saved.Modified {
		t.Fatalf("save builtin: %+v %v", saved, err)
	}
	got, _ := l.Get(ctx, "perf-tuning")
	if got.Name != "DB 성능 튜닝" || !got.Modified {
		t.Fatalf("get = %+v", got)
	}
	l.Delete(ctx, "perf-tuning")
	got, _ = l.Get(ctx, "perf-tuning")
	if got.Name != "성능 튜닝" || got.Modified {
		t.Fatalf("reset = %+v", got)
	}

	// A user template.
	mine := Builtins()[2]
	mine.ID, mine.Name = "my-team", "내 팀"
	if _, err := l.Save(ctx, mine); err != nil {
		t.Fatal(err)
	}
	again, _ := l.Save(ctx, mine)
	if again.Version != 2 || again.Builtin {
		t.Fatalf("second save = %+v", again)
	}
	all, _ = l.List(ctx)
	if len(all) != 4 || all[3].ID != "my-team" {
		t.Fatalf("list = %v", all)
	}
	bad := mine
	bad.Lead = "x"
	if _, err := l.Save(ctx, bad); err == nil {
		t.Fatal("invalid template must not be saved")
	}
	if _, err := l.Get(ctx, "nope"); err == nil {
		t.Fatal("unknown id must fail")
	}
}
