package app

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"slices"
	"strings"
	"time"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Guide is a project guideline: rules every member of a project (or a 1:1
// chat) follows besides its goal, such as house conventions, the output
// format, or the documents to go by. It goes into each system prompt.
type Guide struct {
	ID        string    `json:"id"`
	Name      string    `json:"name"`
	Body      string    `json:"body"`
	UpdatedAt time.Time `json:"updatedAt"`
}

// Limits of a guideline.
const (
	MaxGuideName = 40
	MaxGuideBody = 8000
	MaxGuides    = 50
)

const guidesKey = "guides"

// prompt is the part added to a system prompt ("" for no guide).
func (g Guide) prompt() string {
	if strings.TrimSpace(g.Body) == "" {
		return ""
	}
	return fmt.Sprintf("\n\n[프로젝트 지침: %s]\n아래 지침을 목표와 함께 지킨다. 지침과 사용자의 지시가 부딪치면 사용자의 지시를 따르고 그 사실을 알린다.\n%s", g.Name, strings.TrimSpace(g.Body))
}

// Guides lists the guidelines by name.
func (c *Controller) Guides(ctx context.Context) ([]Guide, error) {
	raw, ok, err := c.store.GetSetting(ctx, guidesKey)
	if err != nil {
		return nil, err
	}
	out := []Guide{}
	if ok {
		if err := json.Unmarshal([]byte(raw), &out); err != nil {
			return nil, fmt.Errorf("지침을 읽지 못했습니다: %w", err)
		}
	}
	slices.SortFunc(out, func(a, b Guide) int { return strings.Compare(a.Name, b.Name) })
	return out, nil
}

func (c *Controller) putGuides(ctx context.Context, gs []Guide) error {
	b, err := json.Marshal(gs)
	if err != nil {
		return err
	}
	return c.store.PutSetting(ctx, guidesKey, string(b))
}

// SaveGuide adds a guideline (no id) or replaces one.
func (c *Controller) SaveGuide(ctx context.Context, g Guide) (Guide, error) {
	g.Name = strings.Join(strings.Fields(g.Name), " ")
	g.Body = strings.TrimSpace(strings.ReplaceAll(g.Body, "\r\n", "\n"))
	switch {
	case g.Name == "" || utf8.RuneCountInString(g.Name) > MaxGuideName:
		return Guide{}, fmt.Errorf("지침 이름은 1~%d자입니다", MaxGuideName)
	case g.Body == "":
		return Guide{}, errors.New("지침 내용을 적어 주세요")
	case utf8.RuneCountInString(g.Body) > MaxGuideBody:
		return Guide{}, fmt.Errorf("지침 내용은 %d자까지입니다", MaxGuideBody)
	}
	c.guideMu.Lock()
	defer c.guideMu.Unlock()
	gs, err := c.Guides(ctx)
	if err != nil {
		return Guide{}, err
	}
	for _, x := range gs {
		if x.Name == g.Name && x.ID != g.ID {
			return Guide{}, fmt.Errorf("%q 지침이 이미 있습니다", g.Name)
		}
	}
	g.UpdatedAt = time.Now().UTC()
	i := slices.IndexFunc(gs, func(x Guide) bool { return x.ID == g.ID })
	switch {
	case g.ID == "":
		if len(gs) >= MaxGuides {
			return Guide{}, fmt.Errorf("지침은 %d개까지입니다", MaxGuides)
		}
		g.ID = "guide_" + strings.ToLower(domain.NewID())
		gs = append(gs, g)
	case i < 0:
		return Guide{}, errors.New("없는 지침입니다")
	default:
		gs[i] = g
	}
	return g, c.putGuides(ctx, gs)
}

// DeleteGuide removes a guideline. Running projects keep what they started with.
func (c *Controller) DeleteGuide(ctx context.Context, id string) error {
	c.guideMu.Lock()
	defer c.guideMu.Unlock()
	gs, err := c.Guides(ctx)
	if err != nil {
		return err
	}
	i := slices.IndexFunc(gs, func(x Guide) bool { return x.ID == id })
	if i < 0 {
		return errors.New("없는 지침입니다")
	}
	return c.putGuides(ctx, slices.Delete(gs, i, i+1))
}

// guideFor finds a guideline ("" = none).
func (c *Controller) guideFor(ctx context.Context, id string) (Guide, error) {
	if id == "" {
		return Guide{}, nil
	}
	gs, err := c.Guides(ctx)
	if err != nil {
		return Guide{}, err
	}
	for _, g := range gs {
		if g.ID == id {
			return g, nil
		}
	}
	return Guide{}, errors.New("고른 지침이 없습니다. 지워졌는지 확인하세요")
}
