package desk

import (
	"context"
	"errors"
	"os"
	"sync"

	"github.com/sizzlei/argusDesk/internal/board"
	capp "github.com/sizzlei/argusDesk/internal/claude/app"
	"github.com/sizzlei/argusDesk/internal/claude/config"
	"github.com/sizzlei/argusDesk/internal/claude/feed"
	"github.com/sizzlei/argusDesk/internal/claude/human"
	"github.com/sizzlei/argusDesk/internal/claude/keychain"
	"github.com/sizzlei/argusDesk/internal/claude/mcpreg"
	"github.com/sizzlei/argusDesk/internal/claude/notify"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
)

// RoofItemEvent carries one change of the multi-agent projects (a feed item)
// to the screen.
const RoofItemEvent = "roof:item"

// roofCore is the multi-agent part of the roof garden (what was ArgusClaude):
// its encrypted store, its runs and the people they wait for. It is opened
// only when the screen asks, that is once the roof is turned on, so nothing
// of it runs, and no data or key is made, for anyone who does not use it.
type roofCore struct {
	mu   sync.Mutex
	ctrl *capp.Controller
	err  error
}

var errRoofClosed = errors.New("AI 사무실의 멀티 에이전트 저장소가 열려 있지 않습니다")

func (a *App) roofCtrl() (*capp.Controller, error) {
	a.roof.mu.Lock()
	defer a.roof.mu.Unlock()
	if a.roof.ctrl == nil {
		if a.roof.err != nil {
			return nil, a.roof.err
		}
		return nil, errRoofClosed
	}
	return a.roof.ctrl, nil
}

// RoofOpen opens the multi-agent store (made on first use, its key in the
// OS keychain) and reports where it stands. Called when the roof is turned
// on; calling it again does nothing more.
func (a *App) RoofOpen() capp.Status {
	a.roof.mu.Lock()
	defer a.roof.mu.Unlock()
	if a.roof.ctrl == nil {
		a.roof.ctrl, a.roof.err = a.openRoofCore()
	}
	if a.roof.ctrl == nil {
		msg := "알 수 없는 오류"
		if a.roof.err != nil {
			msg = a.roof.err.Error()
		}
		return capp.Status{Error: msg}
	}
	return a.roof.ctrl.Status()
}

func (a *App) openRoofCore() (*capp.Controller, error) {
	cfg, err := config.Load()
	if err != nil {
		return nil, err
	}
	master, source, err := capp.ResolveMasterKey(cfg, keychain.System())
	if err != nil {
		return nil, err
	}
	emit := func(it feed.Item) {
		if a.app != nil {
			a.app.Event.Emit(RoofItemEvent, it)
		}
	}
	c, err := capp.Open(cfg, master, emit)
	if err != nil {
		return nil, err
	}
	c.KeySource = source
	// its notifications go out as the app's own (Mac and Windows); they say
	// what kind of decision waits, never the command or the question
	c.Notifier = notify.Func(func(title, subtitle, body string) error {
		text := body
		if subtitle != "" {
			text = subtitle + " · " + body
		}
		a.notify.send([]board.Note{{Kind: "approval", Title: title, Body: text}})
		return nil
	})
	a.note("AI 사무실: 멀티 에이전트 저장소 열림 (%s)", cfg.DBPath)
	return c, nil
}

// RoofClose stops every running project and closes the store: the roof was
// turned off.
func (a *App) RoofClose() error {
	a.roof.mu.Lock()
	c := a.roof.ctrl
	a.roof.ctrl, a.roof.err = nil, nil
	a.roof.mu.Unlock()
	if c == nil {
		return nil
	}
	return c.Close()
}

// roofBusy tells whether a project is running or waiting to start (an update
// would restart the app and cut its agents off).
func (a *App) roofBusy() bool {
	c, err := a.roofCtrl()
	if err != nil {
		return false
	}
	s := c.Status()
	return s.Running || len(s.Queued) > 0 || len(s.Chatting) > 0
}

// RoofStatus is where the multi-agent part stands: running projects, limits.
func (a *App) RoofStatus() (capp.Status, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return capp.Status{}, err
	}
	return c.Status(), nil
}

// RoofHistory is the last changes across projects, oldest first.
func (a *App) RoofHistory(limit int) ([]feed.Item, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return nil, err
	}
	return c.History(context.Background(), limit)
}

// RoofTemplates lists the team templates a project can start from.
func (a *App) RoofTemplates() ([]roles.Template, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return nil, err
	}
	return c.Templates(context.Background())
}

// RoofStartProject starts a project (or queues it, over the limits): its
// team, goal, folder, model, and optionally the ticket it came from (the
// cargo lift) and a guideline.
func (a *App) RoofStartProject(p capp.ProjectSpec) (string, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return "", err
	}
	return c.StartProject(context.Background(), p)
}

// RoofStop stops a running or queued project.
func (a *App) RoofStop(runID string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.Stop(runID)
}

// RoofPending lists the approvals and questions waiting for me.
func (a *App) RoofPending() ([]human.Request, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return nil, err
	}
	return c.Pending(), nil
}

// RoofDecide approves or refuses a gated tool call; note goes to the agent.
// always lets that role use that tool for the rest of the project or chat.
func (a *App) RoofDecide(gateID string, approve bool, note string, always bool) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.Decide(gateID, approve, note, always)
}

// RoofAnswer answers a lead's question.
func (a *App) RoofAnswer(askID, text string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.Answer(askID, text)
}

// RoofSend sends my message to one agent (or "all") of a running project.
func (a *App) RoofSend(runID, to, text string) (string, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return "", err
	}
	return c.SendToAgent(context.Background(), runID, to, text)
}

// RoofSettings are the multi-agent settings (claude path, budgets, limits).
func (a *App) RoofSettings() (capp.Settings, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return capp.Settings{}, err
	}
	return c.Settings(), nil
}

// RoofSaveSettings saves them.
func (a *App) RoofSaveSettings(s capp.Settings) (capp.Settings, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return capp.Settings{}, err
	}
	return c.SaveSettings(context.Background(), s)
}

// RoofClaudeVersion runs claude --version (bin "" = the saved path).
func (a *App) RoofClaudeVersion(bin string) (string, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return "", err
	}
	return c.ClaudeVersion(context.Background(), bin)
}

// RoofSaveTemplate saves a team template (a new one, a copy, or a changed
// builtin). Its version goes up by one.
func (a *App) RoofSaveTemplate(t roles.Template) (roles.Template, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return roles.Template{}, err
	}
	return c.SaveTemplate(context.Background(), t)
}

// RoofDeleteTemplate removes a template I made, or puts a builtin back as shipped.
func (a *App) RoofDeleteTemplate(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.DeleteTemplate(context.Background(), id)
}

// RoofToolGroups is the permission table of a role: which tools, and whether "allow" may be chosen.
func (a *App) RoofToolGroups() []roles.ToolGroup { return roles.ToolGroups }

// RoofChatOpen opens a 1:1 chat: a folder ("" = its own empty one), skills,
// a guideline, MCP servers from the antenna and, optionally, a message it
// sends itself every day (the morning Slack summary).
func (a *App) RoofChatOpen(spec capp.ChatSpec) (string, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return "", err
	}
	return c.ChatOpen(context.Background(), spec)
}

// RoofChatOpenSaved opens the folder a chat's routine saves its Markdown files in.
func (a *App) RoofChatOpenSaved(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	dir := c.ChatSaveDir(id)
	if dir == "" {
		return errors.New("이 대화는 요약을 파일로 저장하지 않습니다")
	}
	if err := os.MkdirAll(dir, 0o755); err != nil {
		return err
	}
	return openFolder(dir)
}

// RoofChatSetRoutine changes (or, with nil, removes) a chat's daily message.
func (a *App) RoofChatSetRoutine(id string, r *capp.Routine) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.ChatSetRoutine(context.Background(), id, r)
}

// RoofChatRunRoutine sends a chat's daily message now.
func (a *App) RoofChatRunRoutine(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.ChatRunRoutine(context.Background(), id)
}

// RoofChatSend sends my message; the answer arrives as roof:item events.
func (a *App) RoofChatSend(id, text string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.ChatSend(context.Background(), id, text)
}

// RoofChatStop stops the answer being written.
func (a *App) RoofChatStop(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.ChatStop(id)
}

// RoofChatEnd closes a chat for good.
func (a *App) RoofChatEnd(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.ChatEnd(context.Background(), id)
}

// RoofMCPServers lists the MCP servers I registered (the antenna).
func (a *App) RoofMCPServers() ([]mcpreg.Server, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return nil, err
	}
	return c.MCPServers(context.Background())
}

// RoofSaveMCPServer saves one; secrets are new values by name ("" keeps the old one).
func (a *App) RoofSaveMCPServer(s mcpreg.Server, secrets map[string]string) (mcpreg.Server, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return mcpreg.Server{}, err
	}
	return c.SaveMCPServer(context.Background(), s, secrets)
}

// RoofDeleteMCPServer removes one.
func (a *App) RoofDeleteMCPServer(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.DeleteMCPServer(context.Background(), id)
}

// RoofTestMCPServer connects and reads its tools.
func (a *App) RoofTestMCPServer(id string) (mcpreg.Server, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return mcpreg.Server{}, err
	}
	return c.TestMCPServer(context.Background(), id)
}

// RoofMarkHandoff records that a ticket project's result went onto the ticket.
func (a *App) RoofMarkHandoff(runID, ticket string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.MarkHandoff(context.Background(), runID, ticket)
}

// RoofGuides lists the project guidelines.
func (a *App) RoofGuides() ([]capp.Guide, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return nil, err
	}
	return c.Guides(context.Background())
}

// RoofSaveGuide adds (no id) or changes a guideline.
func (a *App) RoofSaveGuide(g capp.Guide) (capp.Guide, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return capp.Guide{}, err
	}
	return c.SaveGuide(context.Background(), g)
}

// RoofDeleteGuide removes a guideline.
func (a *App) RoofDeleteGuide(id string) error {
	c, err := a.roofCtrl()
	if err != nil {
		return err
	}
	return c.DeleteGuide(context.Background(), id)
}

// RoofLoginMCPServer opens the browser sign-in of an OAuth MCP server and
// waits for it (up to five minutes). Claude Code keeps the login.
func (a *App) RoofLoginMCPServer(id string) (mcpreg.Server, error) {
	c, err := a.roofCtrl()
	if err != nil {
		return mcpreg.Server{}, err
	}
	return c.LoginMCPServer(context.Background(), id)
}
