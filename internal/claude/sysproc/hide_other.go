//go:build !windows

package sysproc

import "os/exec"

func hide(*exec.Cmd) {}
