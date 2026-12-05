package app

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/commmcp"
	"github.com/sizzlei/argusDesk/internal/claude/domain"
	"github.com/sizzlei/argusDesk/internal/claude/roles"
	"github.com/sizzlei/argusDesk/internal/claude/skills"
	"github.com/sizzlei/argusDesk/internal/claude/team"
)

// A 1:1 chat is one Claude Code session continued turn by turn: every
// message the user sends starts `claude -p <message> --resume <session>`
// in the chat's folder and ends when the answer is written. Nothing runs
// between turns, so a chat costs nothing while it waits for the user.
// Tool calls go through the same approval path as projects (Comm MCP
// approval_prompt → gate policy → the robot dog).

// ChatPrefix starts every chat id; the UI keeps chats apart from projects
// by it.
const ChatPrefix = "chat_"

// ChatRole is the role id of the one agent of a chat.
const ChatRole = "gardener"

// chatTools: reading and web lookups pass, writing and the shell ask the
// user, sub-agents are off (cost).
var chatTools = map[string]roles.Mode{
	"read": roles.ModeAllow, "write": roles.ModeGate, "shell": roles.ModeGate,
	"websearch": roles.ModeAllow, "webfetch": roles.ModeAllow, "subagent": roles.ModeDeny,
}

const chatPrompt = `너는 사용자와 1:1로 대화하는 도우미 "정원사"다.
- 한국어로, 핵심부터 간결하게 답한다.
- 파일은 작업 폴더 안에서만 다룬다. 파일 쓰기와 셸 명령은 사용자가 승인해야 실행된다. 거부되면 다시 시도하지 말고 이유를 묻거나 다른 방법을 제안한다.
- 추측으로 사실을 만들지 않는다. 모르면 모른다고 쓴다.`

// chatState is one open chat.
type chatState struct {
	id, dir, model, session string
	scratch                 bool
	onlySkills              bool // no personal skills, only these
	skills                  []string
	guide                   string    // guideline id ("" = none), read afresh each turn
	turn                    *runState // the turn running now, nil between turns
}

// loadChats rebuilds open chats from history (sessions survive restarts).
func (c *Controller) loadChats(ctx context.Context) error {
	items, err := c.feed.Since(ctx, "", 0, 0)
	if err != nil {
		return err
	}
	chats := map[string]*chatState{}
	for _, it := range items {
		switch it.Type {
		case string(domain.EventChatStarted):
			dir, _ := it.Meta["dir"].(string)
			model, _ := it.Meta["model"].(string)
			scratch, _ := it.Meta["scratch"].(bool)
			only, _ := it.Meta["onlySkills"].(bool)
			var names []string
			if l, ok := it.Meta["skills"].([]any); ok {
				for _, n := range l {
					if s, ok := n.(string); ok {
						names = append(names, s)
					}
				}
			}
			guide, _ := it.Meta["guideId"].(string)
			chats[it.RunID] = &chatState{id: it.RunID, dir: dir, model: model, scratch: scratch, onlySkills: only, skills: names, guide: guide}
		case string(domain.EventChatTurn):
			if s, ok := it.Meta["session"].(string); ok && s != "" && chats[it.RunID] != nil {
				chats[it.RunID].session = s
			}
		case string(domain.EventChatEnded):
			delete(chats, it.RunID)
		}
	}
	c.chats = chats
	return nil
}

// ChatStart opens a chat. dir is optional: without one the chat works in
// its own empty folder under the data directory. onlySkills gives it just
// the named skills instead of every personal one.
func (c *Controller) ChatStart(ctx context.Context, title, dir, model string, onlySkills bool, names []string, guideID string) (string, error) {
	guide, err := c.guideFor(ctx, guideID)
	if err != nil {
		return "", err
	}
	id := ChatPrefix + strings.ToLower(domain.NewID())
	if !onlySkills {
		names = nil
	}
	if len(names) > roles.MaxSkills {
		return "", fmt.Errorf("스킬은 %d개까지 고를 수 있습니다", roles.MaxSkills)
	}
	for _, n := range names {
		if err := skills.CheckName(n); err != nil {
			return "", err
		}
	}
	dir = strings.TrimSpace(dir)
	scratch := dir == ""
	if scratch {
		dir = filepath.Join(c.cfg.DataDir, "chats", id)
		if err := os.MkdirAll(dir, 0o700); err != nil {
			return "", err
		}
	} else if fi, err := os.Stat(dir); err != nil || !fi.IsDir() {
		return "", errors.New("폴더를 찾을 수 없습니다: " + dir)
	}
	dir = filepath.Clean(dir)
	title = strings.TrimSpace(title)
	if title == "" {
		title = "새 대화"
	}
	if utf8.RuneCountInString(title) > 60 {
		title = string([]rune(title)[:60])
	}
	model = strings.TrimSpace(model)
	if model == "" {
		model = c.Settings().DefaultModel
	}
	meta := map[string]any{"dir": dir, "model": model, "scratch": scratch}
	if onlySkills {
		meta["onlySkills"], meta["skills"] = true, append([]string{}, names...)
	}
	if guide.ID != "" {
		meta["guideId"], meta["guide"] = guide.ID, guide.Name
	}
	e := domain.NewEvent(domain.EventChatStarted, id, "user", "", meta)
	e.Payload = []byte(title)
	if _, err := c.bus.Publish(ctx, e); err != nil {
		return "", err
	}
	c.mu.Lock()
	c.chats[id] = &chatState{id: id, dir: dir, model: model, scratch: scratch, onlySkills: onlySkills, skills: names, guide: guide.ID}
	c.mu.Unlock()
	return id, nil
}

// ChatSend starts one turn with the user's message. One turn at a time.
func (c *Controller) ChatSend(ctx context.Context, id, text string) error {
	text = strings.TrimSpace(text)
	if text == "" {
		return errors.New("보낼 내용을 적어 주세요")
	}
	if utf8.RuneCountInString(text) > commmcp.MaxTextChars {
		return fmt.Errorf("메시지는 %d자까지입니다", commmcp.MaxTextChars)
	}
	if why := c.overDaily(); why != "" {
		return fmt.Errorf("%w: %s", ErrLimit, why)
	}
	c.mu.Lock()
	defer c.mu.Unlock()
	ch := c.chats[id]
	switch {
	case ch == nil:
		return errors.New("닫힌 대화입니다")
	case ch.turn != nil:
		return errors.New("답을 쓰는 중입니다. 끝난 뒤에 보내세요")
	case c.closing:
		return errors.New("앱을 종료하는 중입니다")
	}
	if fi, err := os.Stat(ch.dir); err != nil || !fi.IsDir() {
		return errors.New("대화 폴더를 찾을 수 없습니다: " + ch.dir)
	}
	// the picked skills, copied afresh each turn so an edit in the cabinet counts
	plugin := ""
	if ch.onlySkills && len(ch.skills) > 0 {
		plugin = c.pluginDir(id)
		if err := c.Skills.BuildPlugin(plugin, ch.skills); err != nil {
			return err
		}
	}
	guide, _ := c.guideFor(ctx, ch.guide) // a guideline removed since: the chat goes on without it
	disallowed, policy := roles.Role{Tools: chatTools}.Permissions()
	runCtx, cancel := context.WithTimeout(context.Background(), 30*time.Minute)
	rs := &runState{id: id, cancel: cancel, done: make(chan struct{}), dir: ch.dir, started: time.Now(), roles: []string{ChatRole}}
	ch.turn = rs
	tm := &team.Team{
		RunID: id, Title: text, Chat: true, Dir: ch.dir,
		ClaudeBin: c.settings.ClaudeBin, Model: ch.model,
		Members: []team.Member{{
			Role: ChatRole, Name: "정원사", Abbr: "정원", Prompt: text, RolePrompt: chatPrompt + guide.prompt(),
			DisallowedTools: disallowed, Policy: &policy, Resume: ch.session,
			OnlySkills: ch.onlySkills, PluginDir: plugin,
		}},
		Pub: c.bus, Events: c.store, Human: c.broker.Human, Asker: c.broker,
		Standing:  c.standingLocked(id), // kept across turns until the chat is closed
		AutoWrite: c.settings.AutoWrite, SafeShell: c.settings.SafeShell,
	}
	go func() {
		defer close(rs.done)
		res, err := tm.Run(runCtx)
		if err != nil {
			e := domain.NewEvent(domain.EventChatTurn, id, "system", "", map[string]any{"state": "end", "reason": "error"})
			e.Payload = []byte(err.Error())
			_, _ = c.bus.Publish(context.Background(), e)
		}
		c.mu.Lock()
		cancel()
		ch.turn = nil
		if r, ok := res.Agents[ChatRole]; ok && r.SessionID != "" {
			ch.session = r.SessionID
		}
		c.mu.Unlock()
	}()
	return nil
}

// ChatStop cancels the turn in progress and waits for it.
func (c *Controller) ChatStop(id string) error {
	c.mu.Lock()
	ch := c.chats[id]
	var rs *runState
	if ch != nil {
		rs = ch.turn
	}
	c.mu.Unlock()
	if rs == nil {
		return errors.New("답을 쓰는 중이 아닙니다")
	}
	rs.cancel()
	<-rs.done
	return nil
}

// ChatEnd closes a chat for good. A chat's own empty folder is removed;
// a folder the user picked is left as it is.
func (c *Controller) ChatEnd(ctx context.Context, id string) error {
	_ = c.ChatStop(id)
	c.mu.Lock()
	ch := c.chats[id]
	delete(c.chats, id)
	delete(c.standing, id)
	c.mu.Unlock()
	if ch == nil {
		return errors.New("이미 닫힌 대화입니다")
	}
	_ = os.RemoveAll(c.pluginDir(id))
	if ch.scratch && strings.HasPrefix(filepath.Base(ch.dir), ChatPrefix) {
		_ = os.RemoveAll(ch.dir)
	}
	_, err := c.bus.Publish(ctx, domain.NewEvent(domain.EventChatEnded, id, "user", "", nil))
	return err
}

// chatTurns lists running turns. Caller holds c.mu.
func (c *Controller) chatTurnsLocked() []*runState {
	var out []*runState
	for _, ch := range c.chats {
		if ch.turn != nil {
			out = append(out, ch.turn)
		}
	}
	return out
}
