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
	timer    *time.Timer
	attached map[*conn]struct{}
	running  bool
	exitCode int
}
