// Package workspace enforces the folder rule: agents may only touch folders
// the user explicitly added and assigned to the project. There is no default
// output path. Every file access an agent makes goes through Guard.Check.
package workspace

import (
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

var (
	ErrOutside  = errors.New("workspace: path is outside the folders assigned to this project")
	ErrReadOnly = errors.New("workspace: folder is assigned read-only")
	ErrNoOutput = errors.New("workspace: project has no output folder")
)

type root struct {
	path   string // cleaned, symlinks resolved
	access domain.FolderAccess
	output bool
}

// Guard checks paths against a project's assigned folders.
type Guard struct {
	roots []root
}

// NewGuard resolves each assigned folder. Folders must exist.
func NewGuard(folders []domain.Folder) (*Guard, error) {
	g := &Guard{}
	for _, f := range folders {
		abs, err := filepath.Abs(f.Path)
		if err != nil {
			return nil, err
		}
		real, err := filepath.EvalSymlinks(abs)
		if err != nil {
			return nil, fmt.Errorf("workspace: assigned folder %q: %w", f.Path, err)
		}
		g.roots = append(g.roots, root{path: real, access: f.Access, output: f.IsOutput})
	}
	return g, nil
}

// Check resolves p (following symlinks, also for not-yet-existing files
// through their nearest existing parent) and reports whether the access is
// allowed. It returns the resolved path to use for the actual operation.
func (g *Guard) Check(p string, write bool) (string, error) {
	real, err := resolve(p)
	if err != nil {
		return "", err
	}
	var best *root
	for i := range g.roots {
		r := &g.roots[i]
		if within(r.path, real) && (best == nil || len(r.path) > len(best.path)) {
			best = r // most specific folder wins
		}
	}
	if best == nil {
		return "", fmt.Errorf("%w: %s", ErrOutside, p)
	}
	if write && best.access != domain.AccessReadWrite {
		return "", fmt.Errorf("%w: %s", ErrReadOnly, p)
	}
	return real, nil
}

// OutputDir returns ".argusdesk/{run}/{agent}" inside the output folder.
func (g *Guard) OutputDir(runID, agentID string) (string, error) {
	for _, r := range g.roots {
		if r.output {
			if r.access != domain.AccessReadWrite {
				return "", ErrReadOnly
			}
			for _, part := range []string{runID, agentID} {
				if part == "" || part == "." || part == ".." || strings.ContainsAny(part, `/\`) {
					return "", fmt.Errorf("workspace: invalid id %q", part)
				}
			}
			return filepath.Join(r.path, ".argusdesk", runID, agentID), nil
		}
	}
	return "", ErrNoOutput
}

func resolve(p string) (string, error) {
	abs, err := filepath.Abs(p)
	if err != nil {
		return "", err
	}
	// Walk up to the nearest existing ancestor, resolve its symlinks, then
	// re-append the missing tail. This catches a symlinked parent that
	// points outside an assigned folder even when the file is new.
	tail := ""
	cur := abs
	for {
		real, err := filepath.EvalSymlinks(cur)
		if err == nil {
			return filepath.Join(real, tail), nil
		}
		if !errors.Is(err, os.ErrNotExist) {
			return "", err
		}
		parent := filepath.Dir(cur)
		if parent == cur {
			return "", err
		}
		tail = filepath.Join(filepath.Base(cur), tail)
		cur = parent
	}
}

func within(rootPath, p string) bool {
	rel, err := filepath.Rel(rootPath, p)
	if err != nil {
		return false
	}
	return rel == "." || (rel != ".." && !strings.HasPrefix(rel, ".."+string(filepath.Separator)))
}
