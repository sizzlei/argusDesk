package desk

import (
	"time"

	"github.com/sizzlei/argusDesk/internal/roof"
)

// RoofSessions lists the Claude Code sessions on this computer that worked
// within the last day, for the roof garden. Only their folders' names and
// states come back, never what was said in them. The screen asks only while
// the roof is turned on.
func (a *App) RoofSessions() ([]roof.Session, error) {
	return roof.Scan(roof.Dir(), time.Now())
}
