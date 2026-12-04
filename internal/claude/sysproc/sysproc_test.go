package sysproc

import (
	"os"
	"path/filepath"
	"runtime"
	"strings"
	"testing"
)

func TestMerge(t *testing.T) {
	sep := string(os.PathListSeparator)
	got := merge("/a"+sep+"/b", "/b"+sep+"/c"+sep)
	if got != strings.Join([]string{"/a", "/b", "/c"}, sep) {
		t.Errorf("merge = %q", got)
	}
}

func TestFindClaude(t *testing.T) {
	if runtime.GOOS == "windows" {
		t.Skip("unix paths")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	if got := FindClaude("/opt/x/claude"); got != "/opt/x/claude" {
		t.Errorf("absolute = %s", got)
	}
	// installed where the native installer puts it, not on PATH
	bin := filepath.Join(home, ".local", "bin")
	_ = os.MkdirAll(bin, 0o755)
	_ = os.WriteFile(filepath.Join(bin, "claude-test-x"), []byte("#!/bin/sh\n"), 0o755)
	if got := FindClaude("claude-test-nowhere"); got != "claude-test-nowhere" {
		t.Errorf("missing = %s", got)
	}
	env := Env()
	n := 0
	for _, e := range env {
		if strings.HasPrefix(e, "PATH=") {
			n++
		}
	}
	if n != 1 {
		t.Errorf("PATH entries = %d", n)
	}
}
