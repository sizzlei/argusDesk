package desk

import (
	"context"
	"errors"
	"fmt"
	"strings"
	"time"

	"github.com/sizzlei/argusDesk/internal/board"
	"github.com/sizzlei/argusDesk/internal/jira"
	"github.com/sizzlei/argusDesk/internal/model"
)

// LinkKinds lists the kinds of link the Jira site has, for the ticket
// window's "연결" form.
func (a *App) LinkKinds() ([]jira.LinkType, error) {
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return c.LinkKinds(ctx)
}

// PickTickets offers tickets of any project the user may see, by key or
// title, to link the ticket key to.
func (a *App) PickTickets(key, query string) ([]jira.Picked, error) {
	if strings.TrimSpace(query) == "" {
		return []jira.Picked{}, nil
	}
	c, _, err := a.jira()
	if err != nil {
		return nil, err
	}
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	return c.PickIssues(ctx, strings.TrimSpace(query), key, 12)
}

// LinkTicket links ticket key to another. outward says which wording of the
// kind is key's: true for "key blocks other", false for "key is blocked by
// other". It returns key's links as they are now.
func (a *App) LinkTicket(key, typeID string, outward bool, other string) ([]model.Link, error) {
	other = strings.ToUpper(strings.TrimSpace(other))
	if other == "" || typeID == "" {
		return nil, errors.New("연결할 티켓과 관계를 골라 주세요")
	}
	if other == key {
		return nil, errors.New("같은 티켓끼리는 연결할 수 없습니다")
	}
	in, out := linkEnds(key, other, outward)
	var links []model.Link
	err := a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		if err := c.Link(ctx, typeID, in, out); err != nil {
			return fmt.Errorf("티켓을 연결하지 못했습니다: %w", err)
		}
		links = a.linksNow(ctx, c, key)
		return nil
	})
	return links, err
}

// UnlinkTicket takes one of ticket key's links away and returns its links as
// they are now.
func (a *App) UnlinkTicket(key, linkID string) ([]model.Link, error) {
	if linkID == "" {
		return nil, errors.New("이 연결은 앱에서 끊을 수 없습니다. Jira에서 끊어 주세요")
	}
	var links []model.Link
	err := a.write(key, func(ctx context.Context, c *jira.Client, _ *jira.User) error {
		if err := c.Unlink(ctx, linkID); err != nil {
			return fmt.Errorf("연결을 끊지 못했습니다: %w", err)
		}
		links = a.linksNow(ctx, c, key)
		return nil
	})
	return links, err
}

// linkEnds puts the two tickets at the ends Jira wants: the inward end reads
// the outward wording (see jira.LinkBody).
func linkEnds(key, other string, outward bool) (inward, outwardEnd string) {
	if outward {
		return key, other
	}
	return other, key
}

// linksNow reads a ticket's links again; nil when that fails (the next
// refresh brings them).
func (a *App) linksNow(ctx context.Context, c *jira.Client, key string) []model.Link {
	raw, err := c.IssueLinks(ctx, key)
	if err != nil {
		return nil
	}
	return board.LinksOf(raw)
}
