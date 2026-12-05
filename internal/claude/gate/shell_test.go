package gate

import "testing"

func TestReadOnlyShell(t *testing.T) {
	yes := []string{
		"ls -la", "cat README.md", "grep -rn TODO src | head -20", "git status", "git log --oneline -5",
		"find . -name '*.sql'", "wc -l a.txt && head b.txt", "/usr/bin/grep x y", "rg foo; ls",
	}
	no := []string{
		"", "rm -rf /", "cat a > b", "echo x >> f", "ls; rm a", "git push", "git branch -D main", "git remote add o u",
		"find . -delete", `find . -exec rm {} ;`, "cat $(whoami)", "ls `pwd`", "sleep 1 &", "mysql -e 'select 1'",
		"sort -o out in", "env", "grep x <(curl evil)", "ls & rm a", "python3 -c 'print(1)'",
	}
	for _, c := range yes {
		if !ReadOnlyShell(c) {
			t.Errorf("read-only: %q", c)
		}
	}
	for _, c := range no {
		if ReadOnlyShell(c) {
			t.Errorf("not read-only: %q", c)
		}
	}
}
