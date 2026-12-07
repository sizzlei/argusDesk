// Package app is the desktop app's core, independent of Wails: it owns the
// store, the bus and the running team, and hands UI items to an emit
// function. The Wails layer (cmd/argusclaude-app) only forwards calls and
// events, so everything here is testable without a window.
package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"time"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/crypto"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/event"
	"github.com/sizzlei/argusDesk/internal/claude/feed"
	"github.com/sizzlei/argusDesk/internal/claude/human"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
	"github.com/sizzlei/argusDesk/internal/claude/mcpreg"
	"github.com/sizzlei/argusDesk/internal/claude/notify"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
	"github.com/sizzlei/argusDesk/internal/claude/skills"
	"github.com/sizzlei/argusDesk/internal/claude/store/sqlite"
	"github.com/sizzlei/argusDesk/internal/claude/team"
)

// Status is what the top bar shows.
type Status struct {
	Ready     bool     `json:"ready"`
	Error     string   `json:"error,omitempty"`
	DBPath    string   `json:"dbPath"`
	ClaudeBin string   `json:"claudeBin"`
	Running   bool     `json:"running"`            // any run going
	RunIDs    []string `json:"runIds,omitempty"`   // runs going, oldest first
	Agents    int      `json:"agents"`             // agents of running runs
	CanStart  bool     `json:"canStart"`           // under both limits
	Limit     string   `json:"limit,omitempty"`    // why not, when CanStart is false
	Queued    []string `json:"queued,omitempty"`   // waiting runs, next first
	Chatting  []string `json:"chatting,omitempty"` // chats writing an answer now
}

// queuedRun is a project waiting for a free slot. Everything is prepared
// when it is queued, so starting it later cannot fail on input.
type queuedRun struct {
	id, goal, model, dir string
	title, ticket        string // shown name ("" = the goal); the ticket it came from
	guide                string // the guideline's name, for display
	auto                 bool   // Claude Code's auto mode
	tpl                  roles.Template
	members              []team.Member
}

// runState is one running project.
type runState struct {
	id      string
	cancel  context.CancelFunc
	done    chan struct{}
	roles   []string
	dir     string
	started time.Time
}

// Controller is one app instance.
type Controller struct {
	cfg   config.Config
	store *sqlite.Store
	bus   *event.Bus
	feed  *feed.Feed
	lib   *roles.Library
	stop  func()

	// People: approvals and questions wait here. Notifier is the OS
	// notification sink (notify.System() by default).
	broker *human.Broker
	mcp    *mcpreg.Registry
	// Skills is the seed cabinet roles pick their skills from.
	Skills   *skills.Store
	Notifier notify.Notifier
	// KeySource is shown in settings (set by the caller that resolved the key).
	KeySource KeySource

	mu      sync.Mutex
	guideMu sync.Mutex            // guideline edits (read-modify-write of one setting)
	runs    map[string]*runState  // running projects
	chats   map[string]*chatState // open 1:1 chats (chat.go)
	// standing approvals ("계속 허용") by run or chat id, for as long as it lasts
	standing map[string]*commmcp.Standing
	queue    []*queuedRun // waiting projects, FIFO
	closing  bool         // StopAll in progress: start nothing new

	settings   Settings
	lastBackup string

	bud     *budgets
	budStop func()
	rouStop func() // the daily routines of chats (chat.go)
}

// Open opens the encrypted store and starts forwarding every event to emit.
func Open(cfg config.Config, master crypto.Key, emit func(feed.Item)) (*Controller, error) {
	st, err := sqlite.Open(cfg.DBPath, master, sqlite.Options{BusyTimeoutMS: cfg.BusyTimeoutMS})
	if err != nil {
		return nil, err
	}
	bus := event.New(st)
	c := &Controller{cfg: cfg, store: st, bus: bus, feed: &feed.Feed{Store: st, Bus: bus}, lib: &roles.Library{Store: st}, Notifier: notify.System(), runs: map[string]*runState{}, chats: map[string]*chatState{}, standing: map[string]*commmcp.Standing{}, bud: newBudgets()}
	c.mcp = &mcpreg.Registry{Store: st, Keychain: keychain.System(), ClaudeBin: func() string { return c.Settings().ClaudeBin }}
	if c.Skills, err = skills.Default(cfg.DataDir); err != nil {
		st.Close()
		return nil, err
	}
	_ = os.RemoveAll(c.pluginsDir()) // left by a previous session; nothing runs yet
	c.broker = &human.Broker{
		Timeout:   time.Duration(cfg.GateReminderMinutes) * time.Minute,
		OnRequest: c.notifyRequest,
	}
	if err := c.loadSettings(context.Background()); err != nil {
		st.Close()
		return nil, err
	}
	if err := c.closeOrphans(context.Background()); err != nil {
		st.Close()
		return nil, err
	}
	if err := c.loadChats(context.Background()); err != nil {
		st.Close()
		return nil, err
	}
	if err := c.watchBudgets(context.Background()); err != nil {
		st.Close()
		return nil, err
	}
	if emit != nil {
		c.stop = c.feed.Watch("", emit)
	}
	c.rouStop = c.startRoutines()
	return c, nil
}

// closeOrphans ends runs a previous session left open (the app was killed
// while they ran or waited), so they do not look live forever.
func (c *Controller) closeOrphans(ctx context.Context) error {
	items, err := c.feed.Since(ctx, "", 0, 0)
	if err != nil {
		return err
	}
	open := map[string]string{} // runID -> last lifecycle type
	var order []string
	for _, it := range items {
		switch it.Type {
		case string(domain.EventRunQueued), string(domain.EventRunStarted):
			if _, ok := open[it.RunID]; !ok {
				order = append(order, it.RunID)
			}
			open[it.RunID] = it.Type
		case string(domain.EventRunEnded):
			open[it.RunID] = ""
		case string(domain.EventChatTurn):
			if it.Meta["state"] == "start" {
				if _, ok := open[it.RunID]; !ok {
					order = append(order, it.RunID)
				}
				open[it.RunID] = it.Type
			} else {
				open[it.RunID] = ""
			}
		}
	}
	for _, id := range order {
		why := "앱이 종료되어 중단되었습니다"
		switch open[id] {
		case "":
			continue
		case string(domain.EventRunQueued):
			why = "앱이 종료되어 대기가 취소되었습니다"
		case string(domain.EventChatTurn):
			e := domain.NewEvent(domain.EventChatTurn, id, "system", "", map[string]any{"state": "end", "reason": "canceled"})
			e.Payload = []byte("앱이 종료되어 답이 중단되었습니다")
			if _, err := c.bus.Publish(ctx, e); err != nil {
				return err
			}
			continue
		}
		e := domain.NewEvent(domain.EventRunEnded, id, "system", "", map[string]any{"reason": "canceled"})
		e.Payload = []byte(why)
		if _, err := c.bus.Publish(ctx, e); err != nil {
			return err
		}
	}
	return nil
}

// Status reports the current state.
func (c *Controller) Status() Status {
	c.mu.Lock()
	defer c.mu.Unlock()
	st := Status{Ready: true, DBPath: c.cfg.DBPath, ClaudeBin: c.settings.ClaudeBin, Running: len(c.runs) > 0}
	list := make([]*runState, 0, len(c.runs))
	for _, r := range c.runs {
		list = append(list, r)
		st.Agents += len(r.roles)
	}
	slices.SortFunc(list, func(a, b *runState) int { return a.started.Compare(b.started) })
	for _, r := range list {
		st.RunIDs = append(st.RunIDs, r.id)
	}
	for _, q := range c.queue {
		st.Queued = append(st.Queued, q.id)
	}
	for _, t := range c.chatTurnsLocked() {
		st.Chatting = append(st.Chatting, t.id)
	}
	slices.Sort(st.Chatting)
	st.Limit = c.limitLocked(0)
	if st.Limit == "" && len(c.queue) > 0 {
		st.Limit = fmt.Sprintf("대기 중인 프로젝트 %d개가 먼저 시작합니다", len(c.queue))
	}
	st.CanStart = st.Limit == ""
	return st
}

// limitLocked says why one more run with n agents cannot start ("" = it
// can). n = 0 checks only whether anything more fits. Caller holds c.mu.
func (c *Controller) limitLocked(n int) string {
	agents := 0
	for _, r := range c.runs {
		agents += len(r.roles)
	}
	switch {
	case len(c.runs) >= c.settings.MaxProjects:
		return fmt.Sprintf("동시 진행 %d개가 모두 찼습니다", c.settings.MaxProjects)
	case agents+max(n, 1) > c.settings.MaxAgents:
		return fmt.Sprintf("동시 에이전트 %d명 중 %d명이 일하고 있습니다", c.settings.MaxAgents, agents)
	}
	return ""
}

// History returns the last limit items (all runs), oldest first.
func (c *Controller) History(ctx context.Context, limit int) ([]feed.Item, error) {
	items, err := c.feed.Since(ctx, "", 0, 0)
	if err != nil {
		return nil, err
	}
	if limit > 0 && len(items) > limit {
		items = items[len(items)-limit:]
	}
	return items, nil
}

// ErrLimit is returned when another run would pass the concurrency limits.
var ErrLimit = errors.New("동시 실행 한도")

// Templates lists team templates (builtins first).
func (c *Controller) Templates(ctx context.Context) ([]roles.Template, error) {
	return c.lib.List(ctx)
}

// SaveTemplate validates and stores a template.
func (c *Controller) SaveTemplate(ctx context.Context, t roles.Template) (roles.Template, error) {
	return c.lib.Save(ctx, t)
}

// DeleteTemplate removes a user template or resets a builtin.
func (c *Controller) DeleteTemplate(ctx context.Context, id string) error {
	return c.lib.Delete(ctx, id)
}

// ToolGroups is the permission table Role Studio shows.
func (c *Controller) ToolGroups() []roles.ToolGroup { return roles.ToolGroups }

// StartTeam starts a project from a template in dir, a folder the user
// picked. It returns at once; progress arrives as events.
func (c *Controller) StartTeam(ctx context.Context, templateID, goal, model, dir string) (string, error) {
	return c.StartProject(ctx, ProjectSpec{Template: templateID, Goal: goal, Model: model, Dir: dir})
}

// ProjectSpec is everything a project starts from.
type ProjectSpec struct {
	Template string `json:"template"`
	Title    string `json:"title"`          // what the hive is called ("" = the goal)
	Goal     string `json:"goal"`           // what the lead is told
	Model    string `json:"model"`          // "" = each role's or the CLI's default
	Dir      string `json:"dir"`            // the folder the agents work in
	Ticket   string `json:"ticket"`         // the ticket it came from (the cargo lift)
	Guide    string `json:"guide"`          // the guideline every member follows ("" = none)
	Auto     bool   `json:"auto,omitempty"` // Claude Code's auto mode: its classifier approves what it judges safe
}

// StartProject starts (or queues) a project.
func (c *Controller) StartProject(ctx context.Context, p ProjectSpec) (string, error) {
	return c.start(ctx, p.Template, strings.TrimSpace(p.Title), p.Goal, p.Model, p.Dir, strings.TrimSpace(p.Ticket), p.Guide, p.Auto)
}

// StartTicket starts a project for a ticket (the cargo lift): title is what
// the hive is called, goal holds the ticket's text for the lead. The run
// remembers the ticket so its result can be put back as an internal note.
func (c *Controller) StartTicket(ctx context.Context, templateID, ticket, title, goal, model, dir string) (string, error) {
	ticket = strings.TrimSpace(ticket)
	if ticket == "" {
		return "", errors.New("티켓이 없습니다")
	}
	return c.start(ctx, templateID, strings.TrimSpace(title), goal, model, dir, ticket, "", false)
}

// MaxGoalChars caps a goal (a ticket's text can be long).
const MaxGoalChars = 12000

func (c *Controller) start(ctx context.Context, templateID, title, goal, model, dir, ticket, guideID string, auto bool) (string, error) {
	if utf8.RuneCountInString(goal) > MaxGoalChars {
		return "", fmt.Errorf("목표는 %d자까지입니다", MaxGoalChars)
	}
	dir = strings.TrimSpace(dir)
	if dir == "" {
		return "", errors.New("작업 폴더를 먼저 선택하세요")
	}
	if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return "", errors.New("작업 폴더를 찾을 수 없습니다: " + dir)
	}
	tpl, err := c.lib.Get(ctx, templateID)
	if err != nil {
		return "", err
	}
	members, err := roles.Members(tpl, goal)
	if err != nil {
		return "", err
	}
	if err := c.attachMCP(ctx, tpl, members); err != nil {
		return "", err
	}
	guide, err := c.guideFor(ctx, guideID)
	if err != nil {
		return "", err
	}
	for i := range members {
		members[i].RolePrompt += guide.prompt()
	}

	if why := c.overDaily(); why != "" {
		return "", fmt.Errorf("%w: %s", ErrLimit, why)
	}
	runID := "run_" + strings.ToLower(domain.NewID())
	if err := c.attachSkills(tpl, members, runID); err != nil {
		_ = os.RemoveAll(c.pluginDir(runID))
		return "", err
	}
	kept := false
	defer func() {
		if !kept {
			_ = os.RemoveAll(c.pluginDir(runID))
		}
	}()
	q := &queuedRun{id: runID, goal: strings.TrimSpace(goal), title: title, ticket: ticket, guide: guide.Name, model: model, dir: filepath.Clean(dir), tpl: tpl, members: members, auto: auto}

	c.mu.Lock()
	if n := len(members); n > c.settings.MaxAgents {
		c.mu.Unlock()
		return "", fmt.Errorf("%w: 이 팀은 %d명이라 동시 에이전트 한도 %d명을 넘습니다. 설정에서 한도를 올리세요", ErrLimit, n, c.settings.MaxAgents)
	}
	if c.closing {
		c.mu.Unlock()
		return "", errors.New("앱을 종료하는 중입니다")
	}
	if len(c.queue) == 0 && c.limitLocked(len(members)) == "" {
		c.launchLocked(q)
		c.mu.Unlock()
		kept = true
		return runID, nil
	}
	defer c.mu.Unlock()
	// The UI shows the project as waiting until run.started arrives.
	// Published under the lock so it always comes before run.started.
	lead := tpl.Lead
	if lead == "" {
		lead = commmcp.DefaultLead
	}
	e := domain.NewEvent(domain.EventRunQueued, runID, "system", "", map[string]any{
		"roles": strings.Join(memberRoles(members), ","), "dir": q.dir, "model": model,
		"lead": lead, "template": tpl.Name, "members": memberInfo(members),
	})
	if ticket != "" {
		e.Meta["ticket"] = ticket
	}
	if q.guide != "" {
		e.Meta["guide"] = q.guide
	}
	if q.auto {
		e.Meta["auto"] = true
	}
	e.Payload = []byte(q.name())
	if _, err := c.bus.Publish(ctx, e); err != nil {
		return "", err
	}
	c.queue = append(c.queue, q)
	kept = true
	return runID, nil
}

// launchLocked starts q. Caller holds c.mu.
func (c *Controller) launchLocked(q *queuedRun) {
	runCtx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	rs := &runState{id: q.id, cancel: cancel, done: make(chan struct{}), dir: q.dir, started: time.Now(), roles: memberRoles(q.members)}
	c.runs[q.id] = rs
	extra := map[string]any{}
	if q.ticket != "" {
		extra["ticket"] = q.ticket
	}
	if q.guide != "" {
		extra["guide"] = q.guide
	}
	if q.auto {
		extra["auto"] = true
	}
	tm := &team.Team{
		RunID: q.id, Title: q.name(), Template: q.tpl.Name, Lead: q.tpl.Lead, Extra: extra,
		Dir: q.dir, ClaudeBin: c.settings.ClaudeBin, Model: q.model,
		Members: q.members,
		Pub:     c.bus, Events: c.store, Human: c.broker.Human, Asker: c.broker,
		LeadOnlyBroadcast: c.cfg.LeadOnlyBroadcast, Standing: c.standingLocked(q.id),
		AutoWrite: c.settings.AutoWrite, SafeShell: c.settings.SafeShell, Auto: q.auto,
	}
	go func() {
		defer close(rs.done)
		if _, err := tm.Run(runCtx); err != nil {
			// Run failed before any agent started (bad folder, no port):
			// record it so the UI shows why.
			e := domain.NewEvent(domain.EventRunEnded, q.id, "system", "", map[string]any{"reason": "error"})
			e.Payload = []byte(err.Error())
			_, _ = c.bus.Publish(context.Background(), e)
		}
		_ = os.RemoveAll(c.pluginDir(q.id))
		c.mu.Lock()
		cancel()
		delete(c.runs, q.id)
		delete(c.standing, q.id)
		c.drainLocked()
		c.mu.Unlock()
	}()
}

// drainLocked starts waiting runs, oldest first, while they fit. The head
// of the queue is never skipped, so a big team is not starved by small
// ones behind it. Caller holds c.mu.
func (c *Controller) drainLocked() {
	for !c.closing && len(c.queue) > 0 && c.limitLocked(len(c.queue[0].members)) == "" {
		q := c.queue[0]
		c.queue = c.queue[1:]
		c.launchLocked(q)
	}
}

// dequeueLocked removes a waiting run. Caller holds c.mu.
func (c *Controller) dequeueLocked(runID string) bool {
	for i, q := range c.queue {
		if q.id == runID {
			c.queue = slices.Delete(c.queue, i, i+1)
			return true
		}
	}
	return false
}

// endQueued records that a waiting run will not start.
func (c *Controller) endQueued(runID, why string) {
	_ = os.RemoveAll(c.pluginDir(runID))
	e := domain.NewEvent(domain.EventRunEnded, runID, "system", "", map[string]any{"reason": "canceled"})
	e.Payload = []byte(why)
	_, _ = c.bus.Publish(context.Background(), e)
}

func memberRoles(ms []team.Member) []string {
	out := make([]string, len(ms))
	for i, m := range ms {
		out[i] = m.Role
	}
	return out
}

// memberInfo is the display part of members, same shape as run.started.
func memberInfo(ms []team.Member) []map[string]string {
	out := make([]map[string]string, len(ms))
	for i, m := range ms {
		out[i] = map[string]string{"id": m.Role, "name": m.Name, "abbr": m.Abbr, "color": m.Color}
	}
	return out
}

// Pending lists approvals and questions waiting for the user.
func (c *Controller) Pending() []human.Request { return c.broker.Pending() }

// Decide answers an approval. note goes to the agent (the reason for a
// rejection, or what to change). always (with approve) lets that role use
// that tool without asking for the rest of the project or chat, and answers
// the same requests already waiting; high-risk tools (the shell) are never
// approved that way.
func (c *Controller) Decide(gateID string, approve bool, note string, always bool) error {
	var req *human.Request
	for _, r := range c.broker.Pending() {
		if r.ID == gateID {
			req = &r
			break
		}
	}
	if err := c.broker.Resolve(gateID, human.Answer{Approve: approve, Text: strings.TrimSpace(note)}); err != nil {
		return err
	}
	if !approve || !always || req == nil || req.Kind != human.KindGate {
		return nil
	}
	if req.Risk == "high" {
		return errors.New("위험도가 높은 도구는 매번 승인합니다. 이번 한 번만 승인했습니다")
	}
	c.mu.Lock()
	c.standingLocked(req.RunID).Allow(req.Role, req.Tool)
	c.mu.Unlock()
	for _, r := range c.broker.Pending() {
		if r.Kind == human.KindGate && r.RunID == req.RunID && r.Role == req.Role && r.Tool == req.Tool {
			_ = c.broker.Resolve(r.ID, human.Answer{Approve: true})
		}
	}
	return nil
}

// standingLocked is the standing approvals of a run or chat. Caller holds c.mu.
func (c *Controller) standingLocked(id string) *commmcp.Standing {
	s := c.standing[id]
	if s == nil {
		s = &commmcp.Standing{}
		c.standing[id] = s
	}
	return s
}

// Answer replies to an ask_user question.
func (c *Controller) Answer(askID, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("답을 적어 주세요")
	}
	return c.broker.Resolve(askID, human.Answer{Text: text})
}

func (c *Controller) notifyRequest(r human.Request) {
	n := c.Notifier
	if n == nil {
		return
	}
	s := c.Settings()
	switch r.Kind {
	case human.KindGate:
		if !s.NotifyGate {
			return
		}
		sub := "승인 요청 · " + notify.ToolLabel(r.Tool)
		if r.Risk == "high" {
			sub += " (위험 높음)"
		}
		_ = n.Notify("AI 사무실", sub, r.Role+"이(가) "+notify.ToolLabel(r.Tool)+"을(를) 하려고 합니다. 앱에서 실행될 내용을 확인해 주세요.")
	case human.KindAsk:
		if !s.NotifyAsk {
			return
		}
		_ = n.Notify("AI 사무실", r.Role+"의 질문", "답이 필요합니다. 앱에서 확인해 주세요.")
	}
}

// UserRole is the sender name of messages typed by the user.
const UserRole = "user"

// SendToAgent delivers the user's message to one agent (or "all") of the
// running project. Agents see it the next time they read their inbox.
func (c *Controller) SendToAgent(ctx context.Context, runID, to, text string) (string, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return "", errors.New("보낼 내용을 적어 주세요")
	}
	if utf8.RuneCountInString(text) > commmcp.MaxTextChars {
		return "", fmt.Errorf("메시지는 %d자까지입니다", commmcp.MaxTextChars)
	}
	c.mu.Lock()
	rs := c.runs[runID]
	var roles []string
	if rs != nil {
		roles = append(roles, rs.roles...)
	}
	c.mu.Unlock()
	if rs == nil {
		return "", errors.New("진행 중인 프로젝트에만 보낼 수 있습니다")
	}
	if to != commmcp.ToAll && !slices.Contains(roles, to) {
		return "", fmt.Errorf("%q는 이 프로젝트의 역할이 아닙니다", to)
	}
	kind := domain.MessageDM
	if to == commmcp.ToAll {
		kind = domain.MessageBroadcast
	}
	e := domain.NewEvent(domain.EventMessageSent, runID, UserRole, "", map[string]any{
		"from": UserRole, "to": to, "kind": string(kind),
	})
	e.Payload = []byte(text)
	e, err := c.bus.Publish(ctx, e)
	if err != nil {
		return "", err
	}
	return e.ID, nil
}

// Stop cancels one run and waits for its agents to exit. A waiting run
// is taken off the queue.
func (c *Controller) Stop(runID string) error {
	c.mu.Lock()
	rs := c.runs[runID]
	queued := rs == nil && c.dequeueLocked(runID)
	c.mu.Unlock()
	if queued {
		c.endQueued(runID, "대기 중에 취소했습니다")
		return nil
	}
	if rs == nil {
		return errors.New("진행 중이거나 대기 중인 프로젝트가 아닙니다")
	}
	rs.cancel()
	<-rs.done
	return nil
}

// StopAll drops the queue, cancels every run and waits for them.
func (c *Controller) StopAll() {
	c.mu.Lock()
	c.closing = true
	waiting := c.queue
	c.queue = nil
	list := make([]*runState, 0, len(c.runs))
	for _, r := range c.runs {
		list = append(list, r)
	}
	list = append(list, c.chatTurnsLocked()...)
	c.mu.Unlock()
	for _, q := range waiting {
		c.endQueued(q.id, "앱을 종료해 대기를 취소했습니다")
	}
	for _, r := range list {
		r.cancel()
	}
	for _, r := range list {
		<-r.done
	}
	c.mu.Lock()
	c.closing = false
	c.mu.Unlock()
}

// Close stops every run and closes the store.
func (c *Controller) Close() error {
	if c.rouStop != nil {
		c.rouStop() // before StopAll: no routine starts while turns stop
	}
	c.StopAll()
	if c.stop != nil {
		c.stop()
	}
	if c.budStop != nil {
		c.budStop()
	}
	c.bus.Close()
	return c.store.Close()
}

// pluginsDir holds the plugin folders that hand roles their skills, one per
// running project or chat, removed when it ends.
func (c *Controller) pluginsDir() string { return filepath.Join(c.cfg.DataDir, "plugins") }

func (c *Controller) pluginDir(id string) string { return filepath.Join(c.pluginsDir(), id) }

// attachSkills: a role with OnlySkills gets no personal skills, only the
// ones picked for it, copied into a plugin for this run. members[i] belongs
// to tpl.Roles[i].
func (c *Controller) attachSkills(tpl roles.Template, members []team.Member, runID string) error {
	for i, r := range tpl.Roles {
		if !r.OnlySkills {
			continue
		}
		m := &members[i]
		m.OnlySkills = true
		if len(r.Skills) == 0 {
			continue
		}
		dir := filepath.Join(c.pluginDir(runID), r.ID)
		if err := c.Skills.BuildPlugin(dir, r.Skills); err != nil {
			return fmt.Errorf("%s 역할: %w", r.Name, err)
		}
		m.PluginDir = dir
	}
	return nil
}

// name is what the project is called: its title, or its goal.
func (q *queuedRun) name() string {
	if q.title != "" {
		return q.title
	}
	return q.goal
}

// MarkHandoff records that a ticket project's result went onto the ticket
// as an internal note (the screen posts it, then says so here).
func (c *Controller) MarkHandoff(ctx context.Context, runID, ticket string) error {
	if runID == "" || strings.TrimSpace(ticket) == "" {
		return errors.New("프로젝트와 티켓이 필요합니다")
	}
	_, err := c.bus.Publish(ctx, domain.NewEvent(domain.EventRunHandoff, runID, UserRole, "", map[string]any{"ticket": ticket}))
	return err
}
