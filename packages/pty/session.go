package main

import (
	"os"
	"os/exec"
	"time"
)

type session struct {
	sid      string
	pid      int
	cmd      *exec.Cmd
	ptmx     *os.File
	ring     *ring
	pending  []byte
	written  int64 // bytes read from the terminal so far; data events carry their first byte's offset
	timer    *time.Timer
	attached map[*conn]struct{}
	running  bool
	exitCode int
}
