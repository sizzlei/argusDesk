package desk

import (
	"context"
	"errors"
	"fmt"
	"sort"
	"time"

	"github.com/sizzlei/argusDesk/internal/board"
)

// Finished is one ticket the centre finished, for the weekly report.
type Finished struct {
	Key     string    `json:"key"`
	Space   string    `json:"space"`
	Type    string    `json:"type"`
	Created time.Time `json:"created"`
	At      time.Time `json:"at"` // when it was finished
}

// WeekFacts is what Jira says of one week of the centre: what came in and
// what was finished. The rest of the report (what is open, what goes out
// next) is read from the centre as it stands.
type WeekFacts struct {
	From     string     `json:"from"` // first day, "2026-11-30"
	To       string     `json:"to"`   // the day after the last
	Arrived  int        `json:"arrived"`
	Finished []Finished `json:"finished"` // oldest finish first
}

// WeekFacts asks Jira about the days [from, to) ("2026-11-30", in the team's
// time zone): the requests created in them and the ones finished in them.
// One search per floor for each; nothing is kept.
func (a *App) WeekFacts(from, to string) (*WeekFacts, error) {
	a.mu.Lock()
	cfg, client := a.cfg, a.client
	a.mu.Unlock()
	if cfg == nil || client == nil {
		return nil, errors.New("Jira에 먼저 연결해 주세요")
	}
	loc := cfg.Location()
	start, err1 := time.ParseInLocation("2006-01-02", from, loc)
	end, err2 := time.ParseInLocation("2006-01-02", to, loc)
	if err1 != nil || err2 != nil || !end.After(start) {
		return nil, errors.New("기간이 올바르지 않습니다")
	}
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	out := &WeekFacts{From: from, To: to, Finished: []Finished{}}
	dones, err := board.Dones(ctx, cfg, client, start)
	if err != nil {
		return nil, fmt.Errorf("끝난 티켓을 읽지 못했습니다: %w", err)
	}
	for _, d := range dones {
		if d.At.Before(start) || !d.At.Before(end) {
			continue
		}
		out.Finished = append(out.Finished, Finished{Key: d.Key, Space: d.Space, Type: d.Type, Created: d.Created, At: d.At})
	}
	sort.Slice(out.Finished, func(i, j int) bool { return out.Finished[i].At.Before(out.Finished[j].At) })
	for i := range cfg.Spaces {
		jql := board.ArrivedJQL(&cfg.Spaces[i], start, end)
		if jql == "" {
			continue
		}
		got, err := client.Search(ctx, jql, []string{"created"})
		if err != nil {
			return nil, fmt.Errorf("들어온 요청을 세지 못했습니다: %w", err)
		}
		out.Arrived += len(got)
	}
	return out, nil
}
