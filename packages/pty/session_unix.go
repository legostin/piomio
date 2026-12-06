//go:build !windows

package main

import (
	"errors"
	"os/exec"
	"syscall"

	"github.com/creack/pty"
)

func startSession(ss *session, argv []string, cwd string, env []string, cols, rows int) error {
	cmd := exec.Command(argv[0], argv[1:]...)
	cmd.Dir = cwd
	cmd.Env = env
	f, err := pty.StartWithSize(cmd, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
	if err != nil {
		return err
	}
	ss.cmd, ss.ptmx, ss.pid = cmd, f, cmd.Process.Pid
	return nil
}

func resizeSession(ss *session, cols, rows int) error {
	if cols <= 0 || rows <= 0 {
		return errors.New("bad size")
	}
	return pty.Setsize(ss.ptmx, &pty.Winsize{Cols: uint16(cols), Rows: uint16(rows)})
}

var signals = map[string]syscall.Signal{"INT": syscall.SIGINT, "TERM": syscall.SIGTERM, "KILL": syscall.SIGKILL}

// signalSession signals the terminal's whole process group (the child is a
// session leader, so its group id is its pid).
func signalSession(ss *session, name string) error {
	sig, ok := signals[name]
	if !ok {
		return errors.New("unknown signal " + name)
	}
	if err := syscall.Kill(-ss.pid, sig); err != nil {
		return syscall.Kill(ss.pid, sig)
	}
	return nil
}

func waitSession(ss *session) int {
	err := ss.cmd.Wait()
	if err == nil {
		return 0
	}
	if ee, ok := err.(*exec.ExitError); ok {
		if ws, ok := ee.Sys().(syscall.WaitStatus); ok && ws.Signaled() {
			return 128 + int(ws.Signal())
		}
		return ee.ExitCode()
	}
	return -1
}
