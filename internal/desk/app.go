package desk

import (
	"context"
	"encoding/base64"
	"errors"
	"fmt"
	argusdesk "github.com/sizzlei/argusDesk"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/sizzlei/argusDesk/internal/board"
	"github.com/sizzlei/argusDesk/internal/config"
	"github.com/sizzlei/argusDesk/internal/game"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
	"github.com/sizzlei/argusDesk/internal/secret"
	"github.com/sizzlei/argusDesk/internal/update"
	"github.com/wailsapp/wails/v3/pkg/application"
)

// Event names sent to the screen.
const (
	evSnapshot = "board:snapshot" // BoardEvent
	evError    = "board:error"    // BoardError
	evProgress = "update:progress"
	evLoad     = "board:progress" // float64: how far a refresh of Jira is, 0 to 1
	evGame     = "game:stats"     // *game.Stats
	evServer   = "server:state"   // *AppState, when the team server changed something on its own
	evFeed     = "server:feed"    // *ServerFeed
)

// App is the service bound to the screen: every exported method can be
// called from the frontend as
// "github.com/sizzlei/argusDesk/internal/desk.App.<Method>".
type App struct {
	app *application.App

	mu          sync.Mutex
	syncMu      sync.Mutex // held while the team server is being asked (see syncServer)
	prefs       *secret.Prefs
	cfg         *config.Config
	cfgError    string // why the chosen file could not be used ("" = fine)
	cfgFallback bool   // running on the last good copy instead of the chosen file
	client      *jira.Client
	me          *jira.User
	authError   string
	engine      *board.Engine
	stopPolling context.CancelFunc
	saved       map[string]bool // attached files saved to the Downloads folder in this run
	diary       diary           // what the app did lately (see diary.go)
	kick        chan struct{}

	srv  serverState  // the optional team server
	pres presence     // where the user stands, and the team (through the server)
	wx   weatherState // the weather outside, read from the internet

	notify notifier
	tray   *tray // the menu bar / notification area icon (nil in tests)

	roof roofCore // the roof garden's multi-agent part, opened when the roof is turned on

	gameStats *game.Stats
	// The season's finished tickets, kept between reads (see seasonDones).
	dones      map[string]game.Done
	donesCfg   *config.Config
	donesSince time.Time
	donesFull  time.Time
	gameAt     time.Time // when the statistics were last read
	gameBusy   atomic.Bool
	gameForce  atomic.Bool // read the statistics again at the next refresh

	updating atomic.Bool
	restart  func() error
}

// AppState is what the screen needs to decide which page to show.
type AppState struct {
	Version       string `json:"version"`
	ConfigName    string `json:"configName"`
	ConfigVersion string `json:"configVersion"`
	// ConfigFileVersion is the version written in the settings themselves,
	// when ConfigVersion is the team server's.
	ConfigFileVersion string `json:"configFileVersion"`
	ConfigError       string `json:"configError"`
	ConfigLoaded      bool   `json:"configLoaded"`
	UsingLastGood     bool   `json:"usingLastGood"`
	Site              string `json:"site"`
	Email             string `json:"email"`
	SignedIn          bool   `json:"signedIn"`
	Me                string `json:"me"`
	MeID              string `json:"meId"` // the signed-in Jira account
	AuthError         string `json:"authError"`
	PollSeconds       int    `json:"pollSeconds"`
	Notify            bool   `json:"notify"`        // the user wants notifications
	NotifyProblem     string `json:"notifyProblem"` // why the system will not show them ("" = fine)

	Server        string `json:"server"`        // team server address ("" = none)
	ServerBusy    bool   `json:"serverBusy"`    // waiting for the browser sign-in
	ServerNeeds   string `json:"serverNeeds"`   // "" | login | jira | config | forbidden | disabled
	ServerProblem string `json:"serverProblem"` // the last thing that went wrong with the server

	// Local: working without Argus, from a settings file and a Jira token
	// typed into the app. Team features (holidays, the team calendar,
	// sharing where one is, Argus notices) are hidden until Argus is connected.
	Local      bool   `json:"local"`
	ConfigPath string `json:"configPath"` // the settings file picked (Local)
}

// BoardEvent carries a fresh snapshot and what changed since the last one.
type BoardEvent struct {
	Snapshot *model.Snapshot `json:"snapshot"`
	Changes  []model.Change  `json:"changes"`
	Notes    []board.Note    `json:"notes"` // what is worth telling the user, for the notification centre
}

// BoardError reports a failed refresh. Auth means the token must be entered again.
type BoardError struct {
	Message string `json:"message"`
	Auth    bool   `json:"auth"`
}

// ServiceStartup runs once when the application starts: it restores the
// settings file and the sign-in from the last run.
func (a *App) ServiceStartup(ctx context.Context, options application.ServiceOptions) error {
	go update.Cleanup() // leftovers of the previous self-update
	a.notify.log = a.note
	a.notify.start(ctx, options)
	a.kick = make(chan struct{}, 1)
	go a.watchWeather(ctx)
	a.prefs, _ = secret.LoadPrefs()
	a.note("시작: 버전 %s", argusdesk.Version)
	switch {
	case a.prefs.Server != "":
		a.restoreServer() // the settings and the Jira key come from the team server
	case a.prefs.ConfigPath != "":
		a.note("Argus 없이 시작: 설정 파일 %s", filepath.Base(a.prefs.ConfigPath))
		a.restoreLocal()
	default:
		a.note("기억해 둔 Argus도 설정 파일도 없음: 첫 화면에서 묻습니다")
		return nil // nothing to pick up: the first page asks
	}
	if a.prefs.Site != "" && a.prefs.Email != "" {
		token, err := secret.LoadToken(a.prefs.Site, a.prefs.Email)
		if err != nil {
			a.note("보관해 둔 Jira 토큰을 읽지 못함: %v", err)
		}
		if err == nil {
			// Checked in the background so a slow network does not delay the window.
			go func() {
				a.note("보관해 둔 Jira 토큰으로 로그인 시도")
				if err := a.signIn(a.prefs.Site, a.prefs.Email, token); err != nil {
					a.emitError(err)
				}
			}()
		}
	}
	return nil
}

// ServiceShutdown stops the polling loop, and tells the server the user left.
func (a *App) ServiceShutdown() error {
	_ = a.RoofClose() // agents stop with the app
	a.leave()
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.stopPolling != nil {
		a.stopPolling()
	}
	return nil
}

// State reports where the app stands.
func (a *App) State() *AppState {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.stateLocked()
}

func (a *App) stateLocked() *AppState {
	s := &AppState{
		Version:       argusdesk.Version,
		ConfigError:   a.cfgError,
		UsingLastGood: a.cfgFallback,
		Site:          a.prefs.Site,
		Email:         a.prefs.Email,
		AuthError:     a.authError,
		Notify:        !a.prefs.NotifyOff,
		NotifyProblem: a.notify.problem(),
		Server:        a.prefs.Server,
		ServerBusy:    a.srv.busy,
		ServerNeeds:   a.srv.needs,
		ServerProblem: a.srv.problem,
		Local:         a.prefs.Server == "" && a.prefs.ConfigPath != "",
		ConfigPath:    a.prefs.ConfigPath,
	}
	if a.cfg != nil {
		s.ConfigLoaded, s.ConfigName, s.ConfigVersion, s.PollSeconds = true, a.cfg.Name, a.cfg.Version, a.cfg.PollSeconds
		// Settings from the team server go by the version the server gives
		// them; what the file calls itself is kept beside it.
		if a.srv.cfgVer > 0 {
			s.ConfigVersion, s.ConfigFileVersion = fmt.Sprintf("v%d", a.srv.cfgVer), a.cfg.Version
		}
		if s.Site == "" {
			s.Site = a.cfg.Site
		}
	}
	if a.me != nil {
		s.SignedIn, s.Me, s.MeID = true, a.me.DisplayName, a.me.AccountID
	}
	return s
}

// ---- settings -------------------------------------------------------------

// ReloadConfig asks the team server for the settings again, whether or not
// it says they have changed.
func (a *App) ReloadConfig() (*AppState, error) {
	a.mu.Lock()
	if a.prefs.Server == "" {
		path := a.prefs.ConfigPath
		a.mu.Unlock()
		if path == "" {
			return nil, errors.New("먼저 Argus에 로그인하거나 설정 파일을 고르세요")
		}
		return a.UseConfigFile(path) // the picked file, read again
	}
	a.srv.cfgTag = ""
	a.mu.Unlock()
	return a.SyncServer(), nil
}

// ---- sign-in --------------------------------------------------------------

func (a *App) signIn(site, email, token string) error {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	client := jira.New(site, email, token)
	began := time.Now()
	me, err := client.Myself(ctx)
	if err != nil {
		a.note("Jira 로그인 실패 (%s, %s 걸림): %v", site, time.Since(began).Round(time.Millisecond), err)
	} else {
		a.note("Jira 로그인 성공 (%s, %s 걸림)", site, time.Since(began).Round(time.Millisecond))
	}
	if err != nil {
		if errors.Is(err, jira.ErrUnauthorized) {
			a.mu.Lock()
			a.authError = err.Error()
			a.mu.Unlock()
		}
		return err
	}
	a.mu.Lock()
	a.client, a.me, a.authError = client, me, ""
	a.mu.Unlock()
	a.startPolling()
	return nil
}

// Logout signs out of the team server and forgets the Jira key that came
// from it. The server's address is kept for the next sign-in.
func (a *App) Logout() (*AppState, error) {
	a.mu.Lock()
	local := a.prefs.Server == ""
	a.mu.Unlock()
	if local {
		a.logoutLocal() // without Argus: the token typed in goes, the settings file stays
		return a.State(), nil
	}
	a.dropServer(false)
	return a.State(), nil
}

// ---- the centre -----------------------------------------------------------

// Snapshot returns the last snapshot, or nil before the first refresh.
func (a *App) Snapshot() *model.Snapshot {
	a.mu.Lock()
	e := a.engine
	a.mu.Unlock()
	if e == nil {
		return nil
	}
	return e.Last()
}

// TicketDetail reads the description and comments of one ticket, when its
// box is opened. The content is passed to the screen and not kept.
func (a *App) TicketDetail(key string) (*jira.Detail, error) {
	a.mu.Lock()
	client, me := a.client, a.me
	a.mu.Unlock()
	if client == nil {
		return nil, errors.New("먼저 로그인해 주세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	d, err := client.Detail(ctx, key)
	if err != nil {
		return nil, err
	}
	// my own comments can be changed and taken back from the app
	for i := range d.Comments {
		d.Comments[i].Mine = me != nil && d.Comments[i].AuthorID != "" && d.Comments[i].AuthorID == me.AccountID
	}
	d.Fields = []jira.Answer{}
	fields, err := a.madeWith(ctx, client, key)
	if fields != nil {
		d.Fields = fields
	}
	if err != nil {
		d.FieldsError = err.Error()
	}
	return d, nil
}

// madeWith reads the fields the settings list for a ticket's kind (fields:),
// in their order, for its window ("요청 항목"). Nothing when the kind lists
// none. Fields Jira does not know are named in the error, the rest still shown.
func (a *App) madeWith(ctx context.Context, client *jira.Client, key string) ([]jira.Answer, error) {
	a.mu.Lock()
	cfg, engine := a.cfg, a.engine
	a.mu.Unlock()
	if cfg == nil || engine == nil {
		return []jira.Answer{}, nil
	}
	var box *model.Box
	if snap := engine.Last(); snap != nil {
		for i := range snap.Boxes {
			if snap.Boxes[i].Key == key {
				box = &snap.Boxes[i]
			}
		}
	}
	if box == nil {
		return []jira.Answer{}, nil
	}
	sp := cfg.Space(box.Space)
	if sp == nil || len(sp.Types[box.Type].Fields) == 0 {
		return []jira.Answer{}, nil
	}
	var fields []jira.CreateField
	var unknown []string
	for _, f := range sp.Types[box.Type].Fields {
		if id := engine.FieldID(f.Name); id != "" {
			fields = append(fields, jira.CreateField{ID: id, Name: f.Name})
		} else {
			unknown = append(unknown, f.Name)
		}
	}
	got, err := client.FieldAnswers(ctx, key, fields, cfg.Location())
	if err != nil {
		return nil, err
	}
	if len(unknown) > 0 {
		return got, fmt.Errorf("Jira에 없는 필드입니다: %s", strings.Join(unknown, ", "))
	}
	return got, nil
}

// ---- working on a ticket ----------------------------------------------------
//
// Every method below changes the ticket in Jira as the signed-in user, then
// asks for a refresh so the centre shows the result.

func (a *App) jira() (*jira.Client, *jira.User, error) {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.client == nil || a.me == nil {
		return nil, nil, errors.New("먼저 로그인해 주세요")
	}
	return a.client, a.me, nil
}

// SetNotify turns operating system notifications on or off.
func (a *App) SetNotify(on bool) *AppState {
	a.mu.Lock()
	a.prefs.NotifyOff = !on
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	if on {
		a.notify.send([]board.Note{{Title: "ArgusDesk 알림이 켜졌습니다", Body: "새 상자와 내 상자의 이동을 알려 드립니다."}})
	}
	return a.State()
}

// write runs one change against Jira and refreshes the centre when it worked.
// The ticket is remembered so its change does not come back as a notification.
func (a *App) write(key string, fn func(ctx context.Context, c *jira.Client, me *jira.User) error) error {
	c, me, err := a.jira()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if err := fn(ctx, c, me); err != nil {
		return err
	}
	a.notify.touched(key)
	a.Refresh()
	return nil
}

// TicketActions lists what the signed-in user can do with a ticket now: its
// transitions and its pending approvals.
func (a *App) TicketActions(key string) (*jira.Actions, error) {
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	acts, err := c.Actions(ctx, key)
	if err != nil {
		return nil, err
	}
	// Say where each move leads in the centre, so the screen can tell an
	// approving move from a rejecting one.
	a.mu.Lock()
	cfg, engine := a.cfg, a.engine
	a.mu.Unlock()
	if cfg != nil && engine != nil {
		if snap := engine.Last(); snap != nil {
			for _, b := range snap.Boxes {
				if b.Key != key {
					continue
				}
				if sp := cfg.Space(b.Space); sp != nil {
					for i, t := range acts.Transitions {
						if z := sp.Zone(sp.StatusZones[t.ToID]); z != nil {
							acts.Transitions[i].ToKind, acts.Transitions[i].ToZone = z.Kind, z.ID
						}
					}
					// who approves it: the person fields the settings name
					var ids []string
					for _, n := range sp.Approvers(b.Type) {
						if id := engine.FieldID(n); id != "" && !slices.Contains(ids, id) {
							ids = append(ids, id)
						}
					}
					if len(ids) > 0 {
						people, perr := c.EditFields(ctx, key, ids, cfg.Location())
						if perr != nil {
							acts.ApproversError = perr.Error()
						} else {
							// a field this type does not use (not on its screen, nobody in it) is left out
							for _, f := range people {
								if f.Editable || len(f.People) > 0 {
									acts.Approvers = append(acts.Approvers, f)
								}
							}
						}
					}
					// the deployment date and whether it is settled: changed from here as in Jira
					if ids, roles := scheduleFields(sp, b.Type, engine); len(ids) > 0 {
						fields, ferr := c.EditFields(ctx, key, ids, cfg.Location())
						if ferr != nil {
							acts.FieldsError = ferr.Error()
						} else {
							for i := range fields {
								fields[i].Role = roles[fields[i].ID]
							}
							acts.Fields = fields
						}
					}
				}
				break
			}
		}
	}
	return acts, nil
}

// scheduleFields lists the Jira ids, with their roles, of the schedule fields
// of a ticket of this type, which the team changes when a developer asks:
// the deployment date ("deploy"), the date the type is aged from ("date"; not
// the creation date) and the box that says the deployment is settled
// ("confirm").
func scheduleFields(sp *config.Space, typeName string, engine *board.Engine) (ids []string, roles map[string]string) {
	type named struct{ name, role string }
	list := []named{{sp.DeployField, "deploy"}}
	if t, ok := sp.Types[typeName]; ok {
		if t.DeployField != "" {
			list[0].name = t.DeployField
		}
		list = append(list, named{t.StaleField, "date"})
		if t.Unscheduled != nil {
			list = append(list, named{t.Unscheduled.UnlessChecked, "confirm"})
		}
	}
	roles = map[string]string{}
	for _, n := range list {
		if n.name == "" || n.name == "created" {
			continue
		}
		if id := engine.FieldID(n.name); id != "" && roles[id] == "" {
			roles[id] = n.role
			ids = append(ids, id)
		}
	}
	return ids, roles
}

// SetTicketField changes one of the fields TicketActions lists. value is a
// date, a local date-time ("2026-11-27T14:00") or "" to clear; chosen are
// option ids, or account ids for a person field.
func (a *App) SetTicketField(key, id, kind, value string, chosen []string) error {
	a.mu.Lock()
	loc := time.Local
	if a.cfg != nil {
		loc = a.cfg.Location()
	}
	a.mu.Unlock()
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		return c.SetField(ctx, key, id, kind, value, chosen, loc)
	})
}

// MoveTicket makes one of the ticket's transitions.
func (a *App) MoveTicket(key, transitionID string) error {
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		return c.DoTransition(ctx, key, transitionID)
	})
}

// AssignTicket gives the ticket to an account: "me" for the signed-in user,
// "" to leave it unassigned.
func (a *App) AssignTicket(key, accountID string) error {
	if accountID == "me" {
		if err := a.spent(); err != nil {
			return err
		}
	}
	return a.write(key, func(ctx context.Context, c *jira.Client, me *jira.User) error {
		if accountID == "me" {
			accountID = me.AccountID
		}
		return c.Assign(ctx, key, accountID)
	})
}

// spent refuses another ticket to someone whose strength for the week is
// used up. Statistics from before this week began do not count: the week
// starts afresh on Monday.
func (a *App) spent() error {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.cfg == nil || a.gameStats == nil || a.gameStats.MyFatigue > 0 {
		return nil
	}
	if a.gameAt.Before(game.WeekStart(time.Now().In(a.cfg.Location()))) {
		return nil
	}
	return errors.New("이번 주 피로도를 다 써서 상자를 더 가져올 수 없습니다. 월요일에 다시 채워집니다.")
}

// AnswerApproval approves or declines a pending approval.
func (a *App) AnswerApproval(key, approvalID string, approve bool) error {
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		return c.AnswerApproval(ctx, key, approvalID, approve)
	})
}

// AddComment writes a comment. mode is "internal" or "public" for a service
// desk request (public ones are shown to the requester) and "plain" elsewhere.
// mentioned are the people picked with "@" while writing: where the text says
// "@" and one of their names, Jira notifies that person.
func (a *App) AddComment(key, text, mode string, mentioned []jira.Person) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("댓글 내용을 입력해 주세요")
	}
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		return c.AddComment(ctx, key, text, mode, mentioned)
	})
}

// EditComment changes one of the user's own comments: its new text as the
// comment box writes it, and the people mentioned in it. Jira refuses an edit
// of someone else's comment (or of one's own, without the permission).
func (a *App) EditComment(key, id, text string, mentioned []jira.Person) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("댓글 내용을 입력해 주세요. 지우려면 삭제를 누르세요")
	}
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		if err := c.EditComment(ctx, key, id, text, mentioned); err != nil {
			return fmt.Errorf("댓글을 수정하지 못했습니다: %w", err)
		}
		return nil
	})
}

// DeleteComment takes one of the user's own comments away for good.
func (a *App) DeleteComment(key, id string) error {
	return a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		if err := c.DeleteComment(ctx, key, id); err != nil {
			return fmt.Errorf("댓글을 삭제하지 못했습니다: %w", err)
		}
		return nil
	})
}

// maxAttach is the largest file the app sends to Jira. Jira has its own
// limit, usually lower; this one keeps a slip of the hand out of memory.
const maxAttach = 25 << 20

// AttachFile adds a file to a ticket. data is the file in base64. Only
// spaces whose settings say "attach: true" take files.
func (a *App) AttachFile(key, name, data string) error {
	project, _, _ := strings.Cut(key, "-")
	a.mu.Lock()
	allowed := false
	if a.cfg != nil {
		for _, sp := range a.cfg.Spaces {
			allowed = allowed || (sp.Attach && sp.Project == project)
		}
	}
	a.mu.Unlock()
	if !allowed {
		return errors.New("이 층의 티켓에는 앱에서 파일을 붙일 수 없습니다")
	}
	name = strings.TrimSpace(filepath.Base(strings.ReplaceAll(name, "\\", "/")))
	if name == "" || name == "." || name == "/" {
		return errors.New("파일 이름이 없습니다")
	}
	if base64.StdEncoding.DecodedLen(len(data)) > maxAttach+3 {
		return fmt.Errorf("%s: %dMB보다 큰 파일은 앱에서 붙일 수 없습니다", name, maxAttach>>20)
	}
	raw, err := base64.StdEncoding.DecodeString(data)
	if err != nil {
		return fmt.Errorf("%s: 파일을 읽을 수 없습니다", name)
	}
	if len(raw) == 0 {
		return fmt.Errorf("%s: 빈 파일입니다", name)
	}
	c, _, err := a.jira()
	if err != nil {
		return err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	if err := c.Attach(ctx, key, name, raw); err != nil {
		return err
	}
	a.notify.touched(key)
	a.Refresh()
	return nil
}

// maxDownload is the largest attached file the app saves.
const maxDownload = 500 << 20

// SaveAttachment saves a file attached to a ticket in the user's Downloads
// folder and returns where it is. A file of that name already there is kept:
// the new one gets a number.
func (a *App) SaveAttachment(id string) (string, error) {
	c, _, err := a.jira()
	if err != nil {
		return "", err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Minute)
	defer cancel()
	info, err := c.FileInfo(ctx, id)
	if err != nil {
		return "", err
	}
	// The name comes from whoever attached the file: only its last part is used.
	name := strings.TrimSpace(filepath.Base(strings.ReplaceAll(info.Name, "\\", "/")))
	name = strings.Map(func(r rune) rune {
		if r < 32 || strings.ContainsRune(`<>:"/\|?*`, r) {
			return '_'
		}
		return r
	}, name)
	if name == "" || name == "." || name == ".." {
		name = "attachment-" + id
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return "", fmt.Errorf("다운로드 폴더를 찾을 수 없습니다: %w", err)
	}
	dir := filepath.Join(home, "Downloads")
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return "", fmt.Errorf("다운로드 폴더를 쓸 수 없습니다: %w", err)
	}
	ext := filepath.Ext(name)
	stem := strings.TrimSuffix(name, ext)
	var f *os.File
	for n := 0; n < 1000; n++ {
		try := name
		if n > 0 {
			try = fmt.Sprintf("%s (%d)%s", stem, n, ext)
		}
		f, err = os.OpenFile(filepath.Join(dir, try), os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0o644)
		if err == nil || !errors.Is(err, os.ErrExist) {
			break
		}
	}
	if err != nil {
		return "", fmt.Errorf("파일을 만들 수 없습니다: %w", err)
	}
	path := f.Name()
	err = c.Download(ctx, id, f, maxDownload)
	if cerr := f.Close(); err == nil {
		err = cerr
	}
	if err != nil {
		_ = os.Remove(path)
		return "", err
	}
	a.mu.Lock()
	if a.saved == nil {
		a.saved = map[string]bool{}
	}
	a.saved[path] = true
	a.mu.Unlock()
	return path, nil
}

// RevealFile shows a file this app saved in the file manager. Other paths
// are refused.
func (a *App) RevealFile(path string) error {
	a.mu.Lock()
	ok := a.saved[path]
	a.mu.Unlock()
	if !ok {
		return errors.New("이 앱이 저장한 파일이 아닙니다")
	}
	return reveal(path)
}

// Refresh asks for a refresh now instead of waiting for the next tick.
func (a *App) Refresh() {
	select {
	case a.kick <- struct{}{}:
	default: // one is already queued
	}
}

// startPolling (re)starts the loop that reads Jira. It needs both a
// settings file and a sign-in; until then it does nothing.
func (a *App) startPolling() {
	a.mu.Lock()
	if a.stopPolling != nil {
		a.stopPolling()
		a.stopPolling = nil
	}
	if a.cfg == nil || a.client == nil || a.me == nil {
		a.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	a.stopPolling = cancel
	engine := board.NewEngine(a.cfg, a.client, a.me.AccountID)
	a.engine = engine
	// How far the reading is, for the loading screen: in whole percents, so a
	// few hundred tickets send a hundred events, not a few hundred.
	var told atomic.Int64
	told.Store(-1)
	engine.OnProgress(func(f float64) {
		pct := int64(f * 100)
		if old := told.Load(); pct > old && told.CompareAndSwap(old, pct) {
			a.app.Event.Emit(evLoad, f)
		}
		if f >= 1 {
			told.Store(-1)
		}
	})
	a.gameAt = time.Time{} // read the statistics again for this sign-in and these settings
	every := a.cfg.Poll()
	a.mu.Unlock()

	go func() {
		for {
			wait := every
			rctx, done := context.WithTimeout(ctx, 2*time.Minute)
			snap, changes, err := engine.Refresh(rctx)
			done()
			var limited *jira.RateLimitError
			if err != nil && ctx.Err() == nil {
				a.note("Jira 읽기 실패: %v", err)
			}
			switch {
			case ctx.Err() != nil:
				return
			case err == nil:
				a.note("Jira 읽기 성공: 상자 %d개", len(snap.Boxes))
				notes := board.Notes(snap, changes, a.notify.skip())
				if notes == nil {
					notes = []board.Note{}
				}
				a.app.Event.Emit(evSnapshot, BoardEvent{Snapshot: snap, Changes: changes, Notes: notes})
				a.tray.status(snap)
				a.mu.Lock()
				wanted := !a.prefs.NotifyOff
				a.mu.Unlock()
				if wanted {
					a.notify.send(board.Fold(notes))
				} else if len(notes) > 0 {
					a.note("OS 알림 %d건: 알림을 꺼 두어 보내지 않음", len(notes))
				}
				a.refreshGame(ctx, snap, changes)
			case errors.Is(err, jira.ErrUnauthorized):
				a.mu.Lock()
				a.authError, a.me = err.Error(), nil
				a.mu.Unlock()
				a.emitError(err)
				a.jiraRejected()
				return // wait for a new token
			case errors.As(err, &limited):
				a.emitError(err)
				if limited.RetryAfter > wait {
					wait = limited.RetryAfter
				}
			default:
				a.emitError(err)
			}
			select {
			case <-ctx.Done():
				return
			case <-a.kick:
			case <-time.After(wait):
			}
		}
	}()
}

// seasonDones returns every ticket finished this season. The whole season is
// read once an hour; in between only what was finished since yesterday is
// asked for and merged in, which is one small search instead of a page per
// hundred tickets of the year.
func (a *App) seasonDones(ctx context.Context, cfg *config.Config, src board.Source, since, now time.Time) ([]game.Done, error) {
	a.mu.Lock()
	cache, full := a.dones, a.dones == nil || a.donesCfg != cfg || !a.donesSince.Equal(since) || time.Since(a.donesFull) > time.Hour
	a.mu.Unlock()
	from := since
	if !full {
		y := now.AddDate(0, 0, -1)
		if recent := time.Date(y.Year(), y.Month(), y.Day(), 0, 0, 0, 0, now.Location()); recent.After(since) {
			from = recent
		}
	}
	got, err := board.Dones(ctx, cfg, src, from)
	if err != nil {
		return nil, err
	}
	next := map[string]game.Done{}
	if !full {
		// Kept: what was finished before the window. Inside it, Jira's answer
		// is the truth (a ticket opened again is no longer there).
		for key, d := range cache {
			if d.At.Before(from) {
				next[key] = d
			}
		}
	}
	for _, d := range got {
		next[d.Key] = d
	}
	a.mu.Lock()
	a.dones, a.donesCfg, a.donesSince = next, cfg, since
	if full {
		a.donesFull = time.Now()
	}
	a.mu.Unlock()
	out := make([]game.Done, 0, len(next))
	for _, d := range next {
		out = append(out, d)
	}
	sort.Slice(out, func(i, j int) bool {
		if !out[i].At.Equal(out[j].At) {
			return out[i].At.Before(out[j].At)
		}
		return out[i].Key < out[j].Key
	})
	return out, nil
}

// GameStats returns the season's statistics, or nil before they were read.
func (a *App) GameStats() *game.Stats {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.gameStats
}

// refreshGame reads the season's finished tickets again when something was
// finished just now, and otherwise every ten minutes. It runs beside the
// polling loop: the statistics are a heavier read and never hold it up.
func (a *App) refreshGame(ctx context.Context, snap *model.Snapshot, changes []model.Change) {
	a.mu.Lock()
	cfg, client, me, last := a.cfg, a.client, a.me, a.gameAt
	a.mu.Unlock()
	if cfg == nil || client == nil || me == nil {
		return
	}
	finished := false
	// Zone ids are only unique within a space: two floors may both have a "done".
	kinds := map[string]string{}
	for _, sp := range snap.Spaces {
		for _, z := range sp.Zones {
			kinds[sp.ID+"/"+z.ID] = z.Kind
		}
	}
	for _, c := range changes {
		if (c.Kind == "moved" && kinds[c.Space+"/"+c.ToZone] == config.KindDone) || (c.Kind == "removed" && kinds[c.Space+"/"+c.FromZone] == config.KindDone) {
			finished = true
		}
	}
	if a.gameForce.Swap(false) {
		finished = true
	}
	if !finished && time.Since(last) < 10*time.Minute {
		return
	}
	if !a.gameBusy.CompareAndSwap(false, true) {
		if finished {
			a.gameForce.Store(true) // a read is under way: this one is not lost, the next refresh asks again
		}
		return
	}
	go func() {
		defer a.gameBusy.Store(false)
		rctx, cancel := context.WithTimeout(ctx, 3*time.Minute)
		defer cancel()
		now := time.Now().In(cfg.Location())
		since := cfg.Game.Season(now, cfg.Location())
		dones, err := a.seasonDones(rctx, cfg, client, since, now)
		if err != nil {
			return // the next round tries again; the centre itself is unaffected
		}
		stats := game.Compute(dones, me.AccountID, board.TypeNames(cfg), since, now)
		stats.Fatigue = game.Fatigue(dones, now, cfg.Game.Tired, cfg.Game.Exhausted)
		away, avatars := a.teamState(rctx, me)
		stats.Away = game.Holidays(away, me.AccountID, now)
		stats.Avatars = avatars
		stats.MyFatigue = 100
		if cfg.Game.Exhausted > 0 {
			stats.MyFatigue = game.Left(game.FatigueScores(dones, now)[me.AccountID], cfg.Game.Exhausted)
		}
		a.mu.Lock()
		a.gameStats, a.gameAt = stats, time.Now()
		a.mu.Unlock()
		a.app.Event.Emit(evGame, stats)
	}()
}

// ---- holidays ---------------------------------------------------------------

// teamState reads what the team shares through the server: everyone's
// holidays and chosen avatars. Until the server has been reached, nobody is
// known to be away.
func (a *App) teamState(ctx context.Context, me *jira.User) ([]game.Away, map[string]int) {
	away, avatars, ok := a.serverTeam(ctx, me)
	if !ok {
		away, avatars = nil, map[string]int{}
	}
	// my own look as chosen here stands in until the server has one (and without Argus)
	a.mu.Lock()
	look := a.prefs.Avatar
	a.mu.Unlock()
	if me != nil && look > 0 {
		if _, has := avatars[me.AccountID]; !has {
			avatars[me.AccountID] = look - 1
		}
	}
	return away, avatars
}

// SetAvatar records the look the user chose for their avatar on the team
// server, so teammates see it too.
func (a *App) SetAvatar(n int) error {
	if n < 0 || n > 99 {
		return errors.New("알 수 없는 아바타입니다")
	}
	a.mu.Lock()
	server := a.srv.client
	a.mu.Unlock()
	if server != nil { // shared with the team; without Argus it is kept on this computer only
		ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
		defer cancel()
		if err := server.SetMe(ctx, "", &n); err != nil {
			return fmt.Errorf("Argus에 아바타를 저장하지 못했습니다: %w", err)
		}
		a.mu.Lock()
		a.srv.teamTag = ""
		a.mu.Unlock()
	}
	a.mu.Lock()
	a.prefs.Avatar = n + 1
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	a.gameForce.Store(true)
	a.Refresh()
	return nil
}

// shortName keeps the name before a department ("홍길동 인프라" → "홍길동").
func shortName(display string) string {
	name, _, _ := strings.Cut(strings.TrimSpace(display), " ")
	return name
}

func (a *App) emitError(err error) {
	if a.app == nil {
		return
	}
	a.app.Event.Emit(evError, BoardError{Message: err.Error(), Auth: errors.Is(err, jira.ErrUnauthorized)})
}

// ---- updates --------------------------------------------------------------

// UpdateInfo is the result of an update check.
type UpdateInfo struct {
	Current   string          `json:"current"`
	Available bool            `json:"available"`
	Supported bool            `json:"supported"` // this OS / build can update itself
	Release   *update.Release `json:"release"`
}

// CheckUpdate asks GitHub for the latest release and compares it with the
// running version.
func (a *App) CheckUpdate() (*UpdateInfo, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	r, err := update.Latest(ctx)
	if err != nil {
		return nil, err
	}
	a.mu.Lock()
	a.prefs.LastUpdateCheck = time.Now().UnixMilli()
	_ = secret.SavePrefs(a.prefs)
	a.mu.Unlock()
	// A release whose files are not attached yet (CI still building after the
	// tag was pushed) is not offered: it would fail to download. A later check offers it.
	available := update.Newer(r.Version, argusdesk.Version) && (!update.Supported() || r.AssetURL != "")
	return &UpdateInfo{
		Current:   argusdesk.Version,
		Available: available,
		Supported: update.Supported() && r.AssetURL != "",
		Release:   r,
	}, nil
}

// LastUpdateCheck is when CheckUpdate last succeeded (unix ms, 0 = never).
func (a *App) LastUpdateCheck() int64 {
	a.mu.Lock()
	defer a.mu.Unlock()
	return a.prefs.LastUpdateCheck
}

// ReleaseNotes returns the release with the given tag ("v0.1.0").
func (a *App) ReleaseNotes(tag string) (*update.Release, error) {
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return update.ByTag(ctx, tag)
}

// NotesToShow returns the running version once after an update, so the
// screen can show its release notes; "" otherwise.
func (a *App) NotesToShow() string {
	a.mu.Lock()
	defer a.mu.Unlock()
	if a.prefs.NotesShownFor == argusdesk.Version {
		return ""
	}
	first := a.prefs.NotesShownFor == "" // a fresh install has nothing to announce
	a.prefs.NotesShownFor = argusdesk.Version
	_ = secret.SavePrefs(a.prefs)
	if first {
		return ""
	}
	return "v" + argusdesk.Version
}

// InstallUpdate downloads the release with the given tag and puts it in place
// of the running app. Progress is emitted as "update:progress" [done, total].
// The new version starts with RestartApp.
func (a *App) InstallUpdate(tag string) error {
	if a.roofBusy() {
		// installing restarts the app, which would cut the agents off mid-work
		return errors.New("AI 사무실에서 프로젝트가 진행 중이거나 대기 중입니다. 끝난 뒤에 업데이트해 주세요")
	}
	if !a.updating.CompareAndSwap(false, true) {
		return errors.New("이미 업데이트 중입니다")
	}
	defer a.updating.Store(false)
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Minute)
	defer cancel()
	r, err := update.ByTag(ctx, tag)
	if err != nil {
		return err
	}
	dir, err := os.MkdirTemp("", "argusdesk-update-")
	if err != nil {
		return err
	}
	defer os.RemoveAll(dir)
	var last time.Time
	zip, err := update.Download(ctx, r, dir, func(done, total int64) {
		if time.Since(last) > 100*time.Millisecond || done == total {
			last = time.Now()
			a.app.Event.Emit(evProgress, done, total)
		}
	})
	if err != nil {
		return err
	}
	restart, err := update.Install(zip)
	if err != nil {
		return err
	}
	a.restart = restart
	return nil
}

// RestartApp starts the installed update and quits this process. Nothing
// needs saving: ticket state lives only in memory and is read again from Jira.
func (a *App) RestartApp() error {
	if a.restart == nil {
		return errors.New("설치된 업데이트가 없습니다")
	}
	if err := a.restart(); err != nil {
		return fmt.Errorf("새 버전을 시작할 수 없습니다: %w", err)
	}
	if a.tray != nil {
		a.tray.quit() // through the tray, so closing the window is not taken for hiding it
		return nil
	}
	a.app.Quit()
	return nil
}

// Start ties the service to the running app and its window, and puts the
// app in the menu bar (or the notification area). Call it once, before Run.
func (a *App) Start(app *application.App, win *application.WebviewWindow) {
	a.app = app
	a.tray = startTray(app, win, a)
}

// FindTickets looks tickets up in Jira by key or words, finished ones
// included, for the quick search. Each comes back as a box of its floor, to
// open in a ticket window like one on the floor.
func (a *App) FindTickets(query string) ([]model.Box, error) {
	a.mu.Lock()
	e := a.engine
	a.mu.Unlock()
	if e == nil {
		return nil, errors.New("먼저 로그인해 주세요")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return e.Find(ctx, query)
}
