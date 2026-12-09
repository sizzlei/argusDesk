package desk

import (
	"context"
	"errors"
	"fmt"
	"os"
	"regexp"
	"sort"
	"strconv"
	"strings"
	"time"

	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/secret"
)

// The settings wizard, for working without Argus: signed in to Jira first,
// it reads the projects, their kinds of ticket and statuses, and suggests a
// first settings file. Each project becomes a floor; each status goes to one
// of a fixed set of rooms, chosen by its category and its name. What the
// wizard does not ask (workflow paths, waybill fields, approvers) is added to
// the file by hand later.

// The rooms the wizard offers, in the order they stand on a floor.
var wizardZones = []struct {
	ID, Name, Kind string
}{
	{"lobby", "대기", "wait"},
	{"review", "검토실", "work"},
	{"approval", "승인 데스크", "work"},
	{"work", "작업장", "desk"},
	{"done", "완료", "done"},
	{"returns", "반송함", "returned"},
}

var wizardTags = []string{"blue", "green", "orange", "purple", "teal", "pink", "yellow", "navy", "gray"}

// WizardConnect signs in to Jira with a token typed in, before there are any
// settings, and keeps the token for later starts.
func (a *App) WizardConnect(site, email, token string) (*AppState, error) {
	a.mu.Lock()
	server := a.prefs.Server
	a.mu.Unlock()
	if server != "" {
		return nil, errors.New("Argus에 연결되어 있어 설정은 Argus에서 받습니다")
	}
	site = strings.TrimSuffix(strings.TrimPrefix(strings.TrimPrefix(strings.TrimSpace(site), "https://"), "http://"), "/")
	email, token = strings.TrimSpace(email), strings.TrimSpace(token)
	if site == "" || email == "" || token == "" {
		return nil, errors.New("Jira 주소, 이메일, API 토큰을 모두 입력하세요")
	}
	if err := a.signIn(site, email, token); err != nil {
		return nil, err
	}
	if err := secret.SaveToken(site, email, token); err != nil {
		a.note("Jira 토큰을 자격 증명 저장소에 보관하지 못함: %v", err)
	}
	a.mu.Lock()
	a.prefs.Site, a.prefs.Email = site, email
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	return a.State(), nil
}

// WizardProjects lists the Jira projects the signed-in user can see.
func (a *App) WizardProjects() ([]jira.Project, error) {
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return c.Projects(ctx)
}

// WizardStatus is a status of a project with the room suggested for it.
type WizardStatus struct {
	jira.Status
	Zone  string   `json:"zone"`
	Types []string `json:"types"` // the kinds of ticket that use it
}

// WizardField is a date field the project's tickets are made with.
type WizardField struct {
	ID   string `json:"id"`
	Name string `json:"name"`
	Kind string `json:"kind"` // date | datetime
}

// WizardFloor is what the wizard knows of one project.
type WizardFloor struct {
	Key      string         `json:"key"`
	Name     string         `json:"name"`
	Statuses []WizardStatus `json:"statuses"`
	Types    []string       `json:"types"` // kinds of ticket, sub-tasks last
	Dates    []WizardField  `json:"dates"`
}

var (
	cancelWords   = regexp.MustCompile(`(?i)취소|반려|반송|거절|철회|cancel|reject|declin|won'?t|withdraw|abandon`)
	approvalWords = regexp.MustCompile(`(?i)승인|결재|approv`)
	reviewWords   = regexp.MustCompile(`(?i)검토|리뷰|review|triage|분류|확인 ?중`)
	holdWords     = regexp.MustCompile(`(?i)대기|보류|backlog|waiting|pending|중단|on ?hold`)
)

// suggestZone picks a room for a status by its category and its name.
func suggestZone(s jira.Status) string {
	switch {
	case cancelWords.MatchString(s.Name):
		return "returns"
	case s.Category == "done":
		return "done"
	case approvalWords.MatchString(s.Name):
		return "approval"
	case reviewWords.MatchString(s.Name):
		return "review"
	case s.Category == "new" || holdWords.MatchString(s.Name):
		return "lobby"
	}
	return "work"
}

// WizardFloor reads a project: its statuses with a room suggested for each,
// its kinds of ticket, and the date fields its tickets are made with.
func (a *App) WizardFloor(key string) (*WizardFloor, error) {
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	types, err := c.ProjectTypes(ctx, key)
	if err != nil {
		return nil, err
	}
	f := &WizardFloor{Key: key, Statuses: []WizardStatus{}, Types: []string{}, Dates: []WizardField{}}
	if ps, perr := c.Projects(ctx); perr == nil {
		for _, p := range ps {
			if p.Key == key {
				f.Name = p.Name
			}
		}
	}
	sort.SliceStable(types, func(i, j int) bool { return !types[i].Subtask && types[j].Subtask })
	at := map[string]int{}
	for _, t := range types {
		f.Types = append(f.Types, t.Name)
		for _, s := range t.Statuses {
			if i, ok := at[s.ID]; ok {
				f.Statuses[i].Types = append(f.Statuses[i].Types, t.Name)
				continue
			}
			at[s.ID] = len(f.Statuses)
			f.Statuses = append(f.Statuses, WizardStatus{Status: s, Zone: suggestZone(s), Types: []string{t.Name}})
		}
	}
	// the date fields of the forms the tickets are made with (a few kinds are enough)
	seen := map[string]bool{}
	if its, ierr := c.IssueTypes(ctx, key); ierr == nil {
		for i, t := range its {
			if i >= 12 {
				break
			}
			fields, _, ferr := c.CreateFields(ctx, key, t.ID)
			if ferr != nil {
				continue
			}
			for _, cf := range fields {
				if (cf.Kind == jira.KindDate || cf.Kind == jira.KindDateTime) && !seen[cf.ID] {
					seen[cf.ID] = true
					f.Dates = append(f.Dates, WizardField{ID: cf.ID, Name: cf.Name, Kind: cf.Kind})
				}
			}
		}
	}
	return f, nil
}

// WizardSpec is what the wizard was told.
type WizardSpec struct {
	Name      string            `json:"name"`
	WeekStart string            `json:"weekStart"` // monday … sunday ("" = monday)
	Floors    []WizardFloorSpec `json:"floors"`
}

// WizardFloorSpec is one floor as the wizard was told.
type WizardFloorSpec struct {
	Key         string            `json:"key"`
	Name        string            `json:"name"`
	Create      bool              `json:"create"`      // the team writes its own tickets here
	StatusNames map[string]string `json:"statusNames"` // status id -> name, for comments
	StatusZones map[string]string `json:"statusZones"` // status id -> room id ("" = left out)
	Types       []string          `json:"types"`       // kinds of ticket shown
	DeployField string            `json:"deployField"` // when it goes to production ("" = none)
	StaleField  string            `json:"staleField"`  // the date the workshop counts from ("created" = when it was made)
	WorkDays    int               `json:"workDays"`    // days in the workshop before a box is old (0 = not counted)
	ReviewHours int               `json:"reviewHours"` // hours in review or approval before a box is old (0 = not counted)
}

var floorID = regexp.MustCompile(`[^a-z0-9_-]+`)

// q writes a YAML string.
func q(s string) string { return strconv.Quote(s) }

// WizardBuild writes the settings file the wizard was told, checked as the
// app will read it.
func (a *App) WizardBuild(sp WizardSpec) (string, error) {
	a.mu.Lock()
	site := a.prefs.Site
	a.mu.Unlock()
	if site == "" {
		return "", errors.New("먼저 Jira에 연결하세요")
	}
	if len(sp.Floors) == 0 {
		return "", errors.New("층(프로젝트)을 하나 이상 고르세요")
	}
	name := strings.TrimSpace(sp.Name)
	if name == "" {
		name = "argusDesk"
	}
	var b strings.Builder
	w := func(format string, args ...any) { fmt.Fprintf(&b, format+"\n", args...) }
	w("# argusDesk 설정: %s", name)
	w("# 설정 마법사로 만든 첫 설정입니다 (%s). 워크플로우 경로(workflows), 송장 항목(fields),", time.Now().Format("2006-01-02"))
	w("# 승인자(approver_fields)·대상 DB(target_field)는 이 파일에 직접 더합니다. 쓰는 법: https://sizzlei.github.io/argusDesk/settings.html")
	w("")
	w("version: %s # 앱 화면 구석에 표시됩니다. 고칠 때마다 올리세요.", q(time.Now().Format("2006-01-02")+".1"))
	w("name: %s", q(name))
	w("site: %s", q(site))
	w("timezone: \"Asia/Seoul\"")
	w("poll_seconds: 60")
	if ws := strings.ToLower(strings.TrimSpace(sp.WeekStart)); ws != "" && ws != "monday" {
		w("week_start: %s # 한 주가 시작하는 요일: 출고 도크와 주간 배포 일정판", ws)
	}
	w("")
	w("spaces:")
	used := map[string]bool{}
	for fi, f := range sp.Floors {
		id := floorID.ReplaceAllString(strings.ToLower(f.Key), "")
		if id == "" || used[id] {
			id = fmt.Sprintf("floor%d", fi+1)
		}
		used[id] = true
		fname := strings.TrimSpace(f.Name)
		if fname == "" {
			fname = f.Key
		}
		w("  - id: %s", id)
		w("    name: %s", q(fname))
		w("    project: %s", q(f.Key))
		if f.Create {
			w("    create: true # 팀이 직접 만드는 프로젝트: 송장으로 티켓을 만듭니다")
		}
		if f.DeployField != "" {
			w("    deploy_field: %s # 운영 배포 일시: 오늘 배포, 주간 배포 일정판", q(f.DeployField))
		}
		// the rooms in use, in the order they stand
		inUse := map[string]bool{}
		for _, z := range f.StatusZones {
			if z != "" {
				inUse[z] = true
			}
		}
		if len(inUse) == 0 {
			return "", fmt.Errorf("%s: 상태를 하나 이상 구역에 두세요", fname)
		}
		w("    zones:")
		for _, z := range wizardZones {
			if !inUse[z.ID] {
				continue
			}
			stale := ""
			switch {
			case (z.ID == "review" || z.ID == "approval") && f.ReviewHours > 0:
				stale = fmt.Sprintf(", stale: { after: %dh, from: zone_entered }", f.ReviewHours)
			case z.ID == "work" && f.WorkDays > 0:
				stale = fmt.Sprintf(", stale: { after: %dd, from: type_field }", f.WorkDays)
			}
			w("      - { id: %s, name: %s, kind: %s%s }", z.ID, q(z.Name), z.Kind, stale)
		}
		w("    status_zones:")
		ids := make([]string, 0, len(f.StatusZones))
		for sid, z := range f.StatusZones {
			if z != "" {
				ids = append(ids, sid)
			}
		}
		rank := map[string]int{}
		for i, z := range wizardZones {
			rank[z.ID] = i
		}
		sort.SliceStable(ids, func(i, j int) bool {
			zi, zj := rank[f.StatusZones[ids[i]]], rank[f.StatusZones[ids[j]]]
			if zi != zj {
				return zi < zj
			}
			return ids[i] < ids[j]
		})
		for _, sid := range ids {
			comment := ""
			if n := f.StatusNames[sid]; n != "" {
				comment = " # " + strings.ReplaceAll(n, "\n", " ")
			}
			w("      %s: %s%s", q(sid), f.StatusZones[sid], comment)
		}
		if len(f.Types) > 0 {
			w("    types:")
			stale := strings.TrimSpace(f.StaleField)
			if stale == "" {
				stale = "created"
			}
			for ti, t := range f.Types {
				w("      %s:", q(t))
				w("        tag: %s", wizardTags[ti%len(wizardTags)])
				w("        stale_field: %s # 작업장에서 묵은 상자를 세기 시작하는 날짜", q(stale))
			}
		}
		w("")
	}
	out := b.String()
	if _, err := config.Parse([]byte(out)); err != nil {
		return "", err
	}
	return out, nil
}

// WizardSave writes the settings file and starts working from it.
func (a *App) WizardSave(path, text string) (*AppState, error) {
	path = strings.TrimSpace(path)
	if path == "" {
		return nil, errors.New("저장할 곳을 고르세요")
	}
	if _, err := config.Parse([]byte(text)); err != nil {
		return nil, err
	}
	if err := os.WriteFile(path, []byte(text), 0o600); err != nil {
		return nil, fmt.Errorf("설정 파일을 저장하지 못했습니다: %w", err)
	}
	return a.UseConfigFile(path)
}
