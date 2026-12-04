package commmcp

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"strings"
	"unicode/utf8"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

// Asker puts a question in front of the user and waits for the answer.
type Asker interface {
	Ask(ctx context.Context, id Identity, askID, question string, options []string) (answer string, answered bool, err error)
}

// Question limits.
const (
	MaxQuestion = 1000
	MaxOptions  = 6
)

// NoAnswer is what the agent gets when nobody answered in time.
const NoAnswer = "사용자가 제때 답하지 않았습니다. 가장 안전한 쪽으로 가정하고 진행하되, 그 가정을 최종 결과에 적으세요."

type askBody struct {
	Question string   `json:"question"`
	Options  []string `json:"options,omitempty"`
}

// AskUser asks the user a question on the lead's behalf. Members ask the
// lead instead, so the user hears from one voice per project.
func (s *Service) AskUser(ctx context.Context, id Identity, question string, options []string) (string, error) {
	lead := s.LeadRole
	if lead == "" {
		lead = DefaultLead
	}
	if id.Role != lead {
		return "", fmt.Errorf("사용자에게는 리드(%s)만 물을 수 있습니다. 리드에게 send_message로 물어보세요", lead)
	}
	question = strings.TrimSpace(question)
	if question == "" || utf8.RuneCountInString(question) > MaxQuestion {
		return "", fmt.Errorf("question은 1~%d자여야 합니다", MaxQuestion)
	}
	if len(options) > MaxOptions {
		return "", fmt.Errorf("options는 %d개까지입니다", MaxOptions)
	}
	if s.Asker == nil {
		return NoAnswer, nil
	}
	askID := domain.NewID()
	body, _ := json.Marshal(askBody{Question: question, Options: options})
	e := domain.NewEvent(domain.EventUserAsked, id.RunID, id.AgentID, askID, map[string]any{"role": id.Role, "options": len(options)})
	e.Payload = body
	if _, err := s.Pub.Publish(ctx, e); err != nil {
		return "", err
	}

	answer, answered, err := s.Asker.Ask(ctx, id, askID, question, options)
	by := "user"
	switch {
	case err != nil && errors.Is(err, context.Canceled):
		by = "canceled"
	case err != nil:
		return "", err
	case !answered:
		by, answer = "timeout", NoAnswer
	}
	r := domain.NewEvent(domain.EventUserAnswered, id.RunID, "user", askID, map[string]any{"role": id.Role, "by": by})
	if by == "user" {
		r.Payload = []byte(answer)
	}
	if _, perr := s.Pub.Publish(context.WithoutCancel(ctx), r); perr != nil {
		return "", perr
	}
	if by == "canceled" {
		return "", err
	}
	return answer, nil
}
