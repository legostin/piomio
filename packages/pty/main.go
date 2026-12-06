// piomio-pty owns the terminals of one computer so they outlive the hub and
// node processes. It speaks JSON lines over a Unix socket; see README.md.
package main

import (
	"flag"
	"fmt"
	"os"
	"strings"
	"time"
)

var version = "dev"

func main() {
	if len(os.Args) > 1 && (os.Args[1] == "--version" || os.Args[1] == "version") {
		fmt.Println(version)
		return
	}
	if len(os.Args) < 2 || os.Args[1] != "serve" {
		fmt.Fprintln(os.Stderr, "usage: piomio-pty serve --socket <path> --token-file <path> | --version")
		os.Exit(2)
	}
	fs := flag.NewFlagSet("serve", flag.ExitOnError)
	socket := fs.String("socket", "", "unix socket path")
	tokenFile := fs.String("token-file", "", "file holding the shared token")
	idle := fs.Duration("idle", 10*time.Minute, "exit after this long with no sessions and no connections")
	_ = fs.Parse(os.Args[2:])
	if *socket == "" || *tokenFile == "" {
		fmt.Fprintln(os.Stderr, "--socket and --token-file are required")
		os.Exit(2)
	}
	tok, err := os.ReadFile(*tokenFile)
	if err != nil {
		fmt.Fprintln(os.Stderr, "token:", err)
		os.Exit(1)
	}
	token := strings.TrimSpace(string(tok))
	if token == "" {
		fmt.Fprintln(os.Stderr, "token file is empty")
		os.Exit(1)
	}
	s := newServer(token, *idle)
	ln, err := s.listen(*socket)
	if err != nil {
		fmt.Fprintln(os.Stderr, "listen:", err)
		os.Exit(1)
	}
	s.serve(ln)
}
