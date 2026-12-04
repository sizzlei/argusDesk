package workspace

import (
	"errors"
	"os"
	"path/filepath"
	"testing"

	"github.com/sizzlei/argusDesk/internal/claude/domain"
)

func setup(t *testing.T) (rw, ro, outside string, g *Guard) {
	t.Helper()
	base := t.TempDir()
	rw = filepath.Join(base, "payment-api")
	ro = filepath.Join(base, "shop-schema")
	outside = filepath.Join(base, "secrets")
	for _, d := range []string{rw, ro, outside} {
		if err := os.MkdirAll(d, 0o755); err != nil {
			t.Fatal(err)
		}
	}
	g, err := NewGuard([]domain.Folder{
		{Path: rw, Access: domain.AccessReadWrite, IsOutput: true},
		{Path: ro, Access: domain.AccessRead},
	})
	if err != nil {
		t.Fatal(err)
	}
	return
}

func TestAllowsInsideAssigned(t *testing.T) {
	rw, ro, _, g := setup(t)
	if _, err := g.Check(filepath.Join(rw, "new", "report.md"), true); err != nil {
		t.Fatalf("write in rw: %v", err)
	}
	if _, err := g.Check(filepath.Join(ro, "schema.sql"), false); err != nil {
		t.Fatalf("read in ro: %v", err)
	}
}

func TestRejectsWriteToReadOnly(t *testing.T) {
	_, ro, _, g := setup(t)
	if _, err := g.Check(filepath.Join(ro, "x.sql"), true); !errors.Is(err, ErrReadOnly) {
		t.Fatalf("err = %v, want ErrReadOnly", err)
	}
}

func TestRejectsOutsideAndDotDot(t *testing.T) {
	rw, _, outside, g := setup(t)
	if _, err := g.Check(filepath.Join(outside, "key.pem"), false); !errors.Is(err, ErrOutside) {
		t.Fatalf("outside: err = %v", err)
	}
	if _, err := g.Check(filepath.Join(rw, "..", "secrets", "key.pem"), false); !errors.Is(err, ErrOutside) {
		t.Fatalf("dotdot: err = %v", err)
	}
	if _, err := g.Check(rw+"-evil/file", true); !errors.Is(err, ErrOutside) {
		t.Fatalf("prefix sibling: err = %v", err)
	}
}

func TestRejectsSymlinkEscape(t *testing.T) {
	rw, _, outside, g := setup(t)
	link := filepath.Join(rw, "link")
	if err := os.Symlink(outside, link); err != nil {
		t.Skip("symlinks unsupported:", err)
	}
	if _, err := g.Check(filepath.Join(link, "stolen.txt"), true); !errors.Is(err, ErrOutside) {
		t.Fatalf("symlink escape: err = %v", err)
	}
}

func TestOutputDir(t *testing.T) {
	rw, _, _, g := setup(t)
	dir, err := g.OutputDir("run-001", "researcher")
	if err != nil {
		t.Fatal(err)
	}
	realRW, _ := filepath.EvalSymlinks(rw)
	if want := filepath.Join(realRW, ".argusdesk", "run-001", "researcher"); dir != want {
		t.Fatalf("dir = %s, want %s", dir, want)
	}
	if _, err := g.OutputDir("../x", "a"); err == nil {
		t.Fatal("expected invalid id error")
	}
	empty, _ := NewGuard(nil)
	if _, err := empty.OutputDir("r", "a"); !errors.Is(err, ErrNoOutput) {
		t.Fatalf("err = %v, want ErrNoOutput", err)
	}
}
