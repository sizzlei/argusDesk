//go:build windows

package claudecode

import (
	"os/exec"
	"strconv"
	"syscall"
)

// createNoWindow keeps a console program started from the desktop app from
// opening a console window of its own.
const createNoWindow = 0x08000000

// setProcGroup starts the agent in a new process group, with no console
// window. Windows has no POSIX process groups, so stopping it takes the whole
// tree with taskkill (the MCP servers and shells it started go too).
func setProcGroup(cmd *exec.Cmd) {
	cmd.SysProcAttr = &syscall.SysProcAttr{
		HideWindow:    true,
		CreationFlags: syscall.CREATE_NEW_PROCESS_GROUP | createNoWindow,
	}
}

func taskkill(cmd *exec.Cmd, force bool) {
	if cmd.Process == nil {
		return
	}
	args := []string{"/T", "/PID", strconv.Itoa(cmd.Process.Pid)}
	if force {
		args = append([]string{"/F"}, args...)
	}
	k := exec.Command("taskkill", args...)
	k.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: createNoWindow}
	if k.Run() != nil && force {
		_ = cmd.Process.Kill() // taskkill missing or refused: at least the agent itself stops
	}
}

// interruptGroup asks the tree to close; killGroup ends it.
func interruptGroup(cmd *exec.Cmd) { taskkill(cmd, false) }

func killGroup(cmd *exec.Cmd) { taskkill(cmd, true) }
