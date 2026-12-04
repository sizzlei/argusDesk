// Package sysproc prepares programs the roof garden starts from the desktop
// app: no console window on Windows, and on a Mac the PATH of the person's
// login shell (an app opened from the Finder gets only /usr/bin:/bin), so
// claude and the tools it calls are found as in a terminal.
package sysproc

import (
	"context"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
	"sync"
	"time"
)

// Hide keeps a console program from opening a window (Windows only).
func Hide(cmd *exec.Cmd) { hide(cmd) }

var (
	pathOnce sync.Once
	pathVal  string
)

// Path is the PATH programs should get: on a Mac or Linux, the login
// shell's, learned once; elsewhere, or when that fails, this process's own.
func Path() string {
	pathOnce.Do(func() {
		pathVal = os.Getenv("PATH")
		if runtime.GOOS == "windows" {
			return
		}
		shell := os.Getenv("SHELL")
		if shell == "" {
			shell = "/bin/zsh"
		}
		ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
		defer cancel()
		out, err := exec.CommandContext(ctx, shell, "-lc", "printf %s \"$PATH\"").Output()
		if p := strings.TrimSpace(string(out)); err == nil && p != "" {
			pathVal = merge(p, pathVal)
		}
	})
	return pathVal
}

// merge joins two PATHs, the first first, without repeats.
func merge(a, b string) string {
	seen := map[string]bool{}
	var out []string
	for _, p := range filepath.SplitList(a + string(os.PathListSeparator) + b) {
		if p != "" && !seen[p] {
			seen[p] = true
			out = append(out, p)
		}
	}
	return strings.Join(out, string(os.PathListSeparator))
}

// Env is this process's environment with PATH replaced by Path().
func Env() []string {
	env := os.Environ()
	out := make([]string, 0, len(env)+1)
	for _, e := range env {
		if !strings.HasPrefix(strings.ToUpper(e), "PATH=") {
			out = append(out, e)
		}
	}
	return append(out, "PATH="+Path())
}

// FindClaude finds the claude program: the given name or path if it can be
// found on Path(), else the places its installers put it.
func FindClaude(name string) string {
	if name == "" {
		name = "claude"
	}
	if filepath.IsAbs(name) {
		return name
	}
	if p, err := lookIn(name, Path()); err == nil {
		return p
	}
	home, _ := os.UserHomeDir()
	var places []string
	if runtime.GOOS == "windows" {
		appdata := os.Getenv("APPDATA")
		places = []string{
			filepath.Join(home, ".local", "bin", "claude.exe"),
			filepath.Join(appdata, "npm", "claude.cmd"),
		}
	} else {
		places = []string{
			filepath.Join(home, ".local", "bin", "claude"),
			filepath.Join(home, ".claude", "local", "claude"),
			"/opt/homebrew/bin/claude",
			"/usr/local/bin/claude",
			filepath.Join(home, ".npm-global", "bin", "claude"),
		}
	}
	for _, p := range places {
		if st, err := os.Stat(p); err == nil && !st.IsDir() {
			return p
		}
	}
	return name // not found: the start fails with a clear "not found"
}

// lookIn finds name in the given PATH, as exec.LookPath does with the
// process's own (without changing the process's environment).
func lookIn(name, path string) (string, error) {
	exts := []string{""}
	if runtime.GOOS == "windows" {
		exts = []string{".exe", ".cmd", ".bat", ""}
	}
	for _, dir := range filepath.SplitList(path) {
		for _, ext := range exts {
			p := filepath.Join(dir, name+ext)
			if st, err := os.Stat(p); err == nil && !st.IsDir() && (runtime.GOOS == "windows" || st.Mode()&0o111 != 0) {
				return p, nil
			}
		}
	}
	return "", exec.ErrNotFound
}
