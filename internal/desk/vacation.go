package desk

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/sizzlei/argusDesk/internal/argus"
	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/game"
	"github.com/sizzlei/argusDesk/internal/gcal"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/secret"
)

// Vacation is one of the signed-in user's holidays.
type Vacation struct {
	ID      string `json:"id"` // the server's id ("" on a server that keeps one per person)
	From    string `json:"from"`
	To      string `json:"to"`
	Kind    string `json:"kind"`    // "연차", "오전반차", ...
	CoverID string `json:"coverId"` // who covers meanwhile (Jira account id)
	Cover   string `json:"cover"`   // that person's name
}

// Vacations are the user's holidays still to come or under way, oldest first.
type Vacations struct {
	List []Vacation `json:"list"`
	// Kinds are the kinds a holiday can be: the built-in ones and the team's own.
	Kinds []config.VacationKind `json:"kinds"`
	// Multi: the team server keeps several per person. An older one keeps one,
	// and registering again replaces it.
	Multi bool `json:"multi"`
	// Offline: the server could not be asked; this is what was saved from here.
	Offline bool `json:"offline"`
	// Calendar says how putting them on the team's calendar went: "" = there
	// is no calendar to put them on, "ok", or why it failed (they are saved).
	Calendar string `json:"calendar"`
}

// teamNames gives the short names of the people in the last snapshot, by account id.
func (a *App) teamNames() map[string]string {
	names := map[string]string{}
	if a.engine != nil {
		if snap := a.engine.Last(); snap != nil {
			for _, m := range snap.Members {
				names[m.ID] = shortName(m.Name)
			}
		}
	}
	return names
}

// todayIn is the day of the team's time zone, "2026-12-01".
func todayIn(cfg *config.Config) string {
	loc := time.Local
	if cfg != nil {
		loc = cfg.Location()
	}
	return time.Now().In(loc).Format("2006-01-02")
}

// MyVacations returns the user's holidays and the kinds one can be. The team
// server is asked, so holidays registered from another computer show too;
// when it cannot be reached, what was last saved from this computer stands in.
func (a *App) MyVacations() *Vacations {
	a.mu.Lock()
	cfg, server := a.cfg, a.srv.client
	names := a.teamNames()
	v := &Vacations{List: []Vacation{}, Kinds: []config.VacationKind{}, Offline: true}
	if cfg != nil {
		v.Kinds = cfg.VacationKinds()
	}
	if a.prefs.VacationFrom != "" && a.prefs.VacationTo >= todayIn(cfg) {
		v.List = append(v.List, Vacation{From: a.prefs.VacationFrom, To: a.prefs.VacationTo, Kind: a.prefs.VacationKind, CoverID: a.prefs.VacationCoverID, Cover: a.prefs.VacationCover})
	}
	a.mu.Unlock()
	if server == nil {
		return v
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	list, multi, err := a.readVacations(ctx, server, cfg, names)
	if err != nil {
		return v
	}
	v.List, v.Multi, v.Offline = list, multi, false
	a.keepFirst(list)
	return v
}

// readVacations asks the server for the user's holidays still to come.
func (a *App) readVacations(ctx context.Context, server *argus.Client, cfg *config.Config, names map[string]string) ([]Vacation, bool, error) {
	me, err := server.Me(ctx)
	if err != nil {
		return nil, false, err
	}
	var spans []argus.Span
	multi := me.Vacations != nil
	switch {
	case multi:
		spans = *me.Vacations
	case me.Vacation != nil:
		spans = []argus.Span{*me.Vacation}
	}
	today := todayIn(cfg)
	list := []Vacation{}
	for _, h := range spans {
		if h.From == "" || h.To < today {
			continue // over: history, not something to change
		}
		list = append(list, Vacation{ID: h.ID, From: h.From, To: h.To, Kind: h.Kind, CoverID: h.Cover, Cover: names[h.Cover]})
	}
	sort.SliceStable(list, func(i, j int) bool { return list[i].From < list[j].From })
	return list, multi, nil
}

// keepFirst saves the first holiday on this computer, shown while the server cannot be reached.
func (a *App) keepFirst(list []Vacation) {
	a.mu.Lock()
	defer a.mu.Unlock()
	var f Vacation
	if len(list) > 0 {
		f = list[0]
	}
	a.prefs.VacationFrom, a.prefs.VacationTo = f.From, f.To
	a.prefs.VacationKind, a.prefs.VacationCoverID, a.prefs.VacationCover = f.Kind, f.CoverID, f.Cover
	_ = secret.SavePrefs(a.prefs)
}

// SaveVacation records a holiday: its days (both included), what kind it is
// and who covers meanwhile (a Jira account id, "" = nobody named). id "" adds
// one; otherwise that one is changed. It is saved on the team server, where
// the whole team sees it, and with a calendar registered there the team's
// calendar is brought in line with all of the user's holidays.
func (a *App) SaveVacation(id, from, to, kind, coverID string) (*Vacations, error) {
	from, to, kind = strings.TrimSpace(from), strings.TrimSpace(to), strings.TrimSpace(kind)
	a.mu.Lock()
	cfg, me, server := a.cfg, a.me, a.srv.client
	names := a.teamNames()
	a.mu.Unlock()
	if from == "" || to == "" {
		return nil, errors.New("시작일과 종료일을 모두 입력해 주세요")
	}
	f, err1 := time.Parse("2006-01-02", from)
	t, err2 := time.Parse("2006-01-02", to)
	if err1 != nil || err2 != nil {
		return nil, errors.New("날짜는 2026-12-01 형식이어야 합니다")
	}
	if t.Before(f) {
		return nil, errors.New("종료일이 시작일보다 빠릅니다")
	}
	if to < todayIn(cfg) {
		return nil, errors.New("이미 지난 날짜입니다")
	}
	if t.Sub(f) > 365*24*time.Hour {
		return nil, errors.New("휴가 한 건은 366일까지 등록할 수 있습니다")
	}
	if cfg == nil {
		return nil, errors.New("설정을 먼저 불러와 주세요")
	}
	k, ok := cfg.VacationKind(kind)
	if !ok {
		return nil, errors.New("휴가 구분을 골라 주세요")
	}
	if k.Half && from != to {
		return nil, fmt.Errorf("%s는 하루만 등록할 수 있습니다", k.Name)
	}
	if coverID != "" {
		if me != nil && coverID == me.AccountID {
			return nil, errors.New("대무자는 본인이 될 수 없습니다")
		}
		if names[coverID] == "" {
			return nil, errors.New("대무자를 팀원 중에서 골라 주세요")
		}
	}
	if server == nil {
		return nil, errors.New("먼저 Argus에 로그인해 주세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	list, multi, err := a.readVacations(ctx, server, cfg, names)
	if err != nil {
		return nil, fmt.Errorf("Argus에서 휴가를 읽지 못했습니다: %w", err)
	}
	if err := overlaps(list, id, from, to); err != nil {
		return nil, err
	}
	if multi && id == "" && len(list) >= maxVacations {
		return nil, fmt.Errorf("앞으로 남은 휴가는 %d건까지 둘 수 있습니다", maxVacations)
	}
	span := argus.Span{From: from, To: to, Kind: kind, Cover: coverID}
	switch {
	case !multi && id == "" && len(list) > 0:
		return nil, errors.New("지금 Argus 서버는 휴가를 한 건만 보관합니다. 등록된 휴가를 바꾸거나 취소해 주세요")
	case !multi:
		err = server.SetVacation(ctx, span)
	case id == "":
		err = server.AddVacation(ctx, span)
	default:
		err = server.ChangeVacation(ctx, id, span)
	}
	var refused *argus.Refused
	switch {
	case err == nil:
	case errors.As(err, &refused) && (refused.Code == "vacation_overlap" || refused.Code == "too_many_vacations"):
		return nil, errors.New(refused.Message) // the server's own words say it best
	case id != "" && errors.Is(err, argus.ErrNotFound):
		// changed or cancelled from another computer, or over by now
		return nil, errors.New("그 휴가는 다른 곳에서 취소됐거나 이미 끝났습니다. 목록을 다시 불러왔습니다")
	default:
		return nil, fmt.Errorf("Argus에 휴가를 저장하지 못했습니다: %w", err)
	}
	return a.afterVacation(ctx, server, cfg, me, names), nil
}

// maxVacations is how many holidays still to come the team server keeps per person.
const maxVacations = 20

// DeleteVacation cancels one holiday (by id; on a server that keeps one per
// person, that one), and takes it off the team's calendar.
func (a *App) DeleteVacation(id string) (*Vacations, error) {
	a.mu.Lock()
	cfg, me, server := a.cfg, a.me, a.srv.client
	names := a.teamNames()
	a.mu.Unlock()
	if server == nil {
		return nil, errors.New("먼저 Argus에 로그인해 주세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 40*time.Second)
	defer cancel()
	var err error
	if id == "" {
		err = server.ClearVacation(ctx)
	} else {
		err = server.DeleteVacation(ctx, id)
	}
	if err != nil {
		return nil, fmt.Errorf("Argus에서 휴가를 지우지 못했습니다: %w", err)
	}
	return a.afterVacation(ctx, server, cfg, me, names), nil
}

// afterVacation reads the holidays again, brings the team calendar in line
// with them and lets the centre know (a holiday under way moves the avatar).
func (a *App) afterVacation(ctx context.Context, server *argus.Client, cfg *config.Config, me *jira.User, names map[string]string) *Vacations {
	a.mu.Lock()
	a.srv.teamTag = ""
	a.mu.Unlock()
	v := &Vacations{List: []Vacation{}, Kinds: cfg.VacationKinds()}
	list, multi, err := a.readVacations(ctx, server, cfg, names)
	if err == nil {
		v.List, v.Multi = list, multi
		a.keepFirst(list)
		v.Calendar = a.holidaysOnCalendar(ctx, server, me, cfg, list)
	} else {
		v.Offline = true
	}
	a.gameForce.Store(true)
	a.Refresh()
	return v
}

// overlaps refuses a holiday whose days touch another of the same person's
// (the one being changed aside).
func overlaps(list []Vacation, id, from, to string) error {
	for _, o := range list {
		if id != "" && o.ID == id {
			continue
		}
		if from <= o.To && o.From <= to {
			when := o.From
			if o.To != o.From {
				when += " ~ " + o.To
			}
			return fmt.Errorf("이미 등록된 휴가(%s)와 날짜가 겹칩니다", when)
		}
	}
	return nil
}

// holidaysOnCalendar makes the team's shared calendar show the user's
// holidays, with the key the server hands out. The key is used for this one
// call and not kept. It returns "" when the server has no calendar, "ok", or
// why it failed.
func (a *App) holidaysOnCalendar(ctx context.Context, server *argus.Client, me *jira.User, cfg *config.Config, list []Vacation) string {
	if me == nil {
		return ""
	}
	key, err := server.Calendar(ctx)
	if errors.Is(err, argus.ErrNotFound) {
		return ""
	}
	if err != nil {
		return err.Error()
	}
	k := gcal.Key{ClientID: key.ClientID, ClientSecret: key.ClientSecret, RefreshToken: key.RefreshToken, CalendarID: key.CalendarID}
	days := make([]gcal.Holiday, 0, len(list))
	for _, v := range list {
		days = append(days, gcal.Holiday{Title: game.HolidayTitle(shortName(me.DisplayName), v.Kind, v.Cover), From: v.From, To: v.To})
	}
	if err := gcal.SetHolidays(ctx, &k, me.AccountID, days, todayIn(cfg)); err != nil {
		return err.Error()
	}
	return "ok"
}
