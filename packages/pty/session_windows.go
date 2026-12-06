//go:build windows

package main

import "errors"

var errWindows = errors.New("terminals are not supported on Windows yet")

func startSession(ss *session, argv []string, cwd string, env []string, cols, rows int) error {
	return errWindows
}

func resizeSession(ss *session, cols, rows int) error { return errWindows }

func signalSession(ss *session, name string) error { return errWindows }

func waitSession(ss *session) int { return -1 }
