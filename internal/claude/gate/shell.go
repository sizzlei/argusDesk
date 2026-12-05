package gate

import (
	"regexp"
	"strings"
)

// Shell commands that only look: listing, reading and searching files, and
// git commands that change nothing. A command passes ReadOnlyShell only when
// every part of it is one of these, with no redirection into a file, no
// command substitution, no background job and no chaining with ; or &&
// into anything else. Anything in doubt is not read-only: it is asked.
var lookOnly = map[string]bool{
	"ls": true, "pwd": true, "cat": true, "head": true, "tail": true, "wc": true,
	"grep": true, "rg": true, "find": true, "tree": true, "stat": true, "file": true,
	"du": true, "df": true, "echo": true, "which": true, "sort": true, "uniq": true,
	"cut": true, "diff": true, "jq": true, "basename": true, "dirname": true, "realpath": true,
	"date": true, "whoami": true, "env": false, // env could print secrets
}

// git subcommands that change nothing.
var gitLook = map[string]bool{"status": true, "log": true, "diff": true, "show": true, "branch": true, "blame": true, "ls-files": true, "rev-parse": true, "remote": true}

var (
	unsafeShell = regexp.MustCompile("[`]|\\$\\(|>|<\\(|&\\s*$|(^|[^&])&([^&]|$)")
	splitShell  = regexp.MustCompile(`\|\||&&|;|\||\n`)
	findWrites  = regexp.MustCompile(`(^|\s)-(delete|exec|execdir|ok|okdir|fprint|fprintf|fls)\b`)
)

// ReadOnlyShell tells whether a shell command only reads (see lookOnly).
func ReadOnlyShell(cmd string) bool {
	cmd = strings.TrimSpace(cmd)
	if cmd == "" || unsafeShell.MatchString(cmd) {
		return false
	}
	for _, part := range splitShell.Split(cmd, -1) {
		f := strings.Fields(part)
		if len(f) == 0 {
			return false
		}
		name := f[0]
		if i := strings.LastIndex(name, "/"); i >= 0 {
			name = name[i+1:]
		}
		switch {
		case name == "git":
			if len(f) < 2 || !gitLook[f[1]] {
				return false
			}
			// "git branch -d", "git remote add" … change things
			for _, a := range f[2:] {
				if strings.HasPrefix(a, "-d") || strings.HasPrefix(a, "-D") || strings.HasPrefix(a, "-m") || a == "add" || a == "remove" || a == "rm" || a == "rename" || a == "set-url" || a == "--delete" {
					return false
				}
			}
		case name == "find":
			if findWrites.MatchString(part) {
				return false
			}
		case name == "sort":
			for _, a := range f[1:] {
				if a == "-o" || strings.HasPrefix(a, "--output") {
					return false
				}
			}
		case !lookOnly[name]:
			return false
		}
	}
	return true
}
