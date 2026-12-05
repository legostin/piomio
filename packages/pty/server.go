package main

import (
	"bufio"
	"crypto/subtle"
	"encoding/base64"
	"encoding/json"
	"errors"
	"net"
	"os"
	"sort"
	"strings"
	"sync"
	"time"
)

const (
	ringSize      = 2 << 20
	coalesceDelay = 16 * time.Millisecond
	outQueue      = 4096
)

type server struct {
	token string
	idle  time.Duration

	mu         sync.Mutex
	sessions   map[string]*session
	conns      map[*conn]struct{}
	lastActive time.Time

	ln       net.Listener
	sockPath string
	stop     chan struct{}
	stopOnce sync.Once
}

type conn struct {
	c         net.Conn
	out       chan []byte
	closed    chan struct{}
	closeOnce sync.Once
	authed    bool
}

type request struct {
	ID     *int            `json:"id"`
	Method string          `json:"method"`
	Params json.RawMessage `json:"params"`
}

func newServer(token string, idle time.Duration) *server {
	return &server{token: token, idle: idle, sessions: map[string]*session{}, conns: map[*conn]struct{}{}, lastActive: time.Now(), stop: make(chan struct{})}
}

// listen opens the socket (mode 0600), replacing a stale file nobody answers on.
func (s *server) listen(path string) (net.Listener, error) {
	if _, err := os.Stat(path); err == nil {
		if c, err := net.DialTimeout("unix", path, 500*time.Millisecond); err == nil {
			c.Close()
			return nil, errors.New("another piomio-pty is already serving " + path)
		}
		_ = os.Remove(path)
	}
	ln, err := net.Listen("unix", path)
	if err != nil {
		return nil, err
	}
	if err := os.Chmod(path, 0o600); err != nil {
		ln.Close()
		return nil, err
	}
	s.ln, s.sockPath = ln, path
	return ln, nil
}

func (s *server) serve(ln net.Listener) {
	go s.idleWatch()
	for {
		c, err := ln.Accept()
		if err != nil {
			select {
			case <-s.stop:
				return
			default:
			}
			if ne, ok := err.(net.Error); ok && ne.Timeout() {
				continue
			}
			s.shutdown()
			return
		}
		k := &conn{c: c, out: make(chan []byte, outQueue), closed: make(chan struct{})}
		s.mu.Lock()
		s.conns[k] = struct{}{}
		s.mu.Unlock()
		go k.writer()
		go s.reader(k)
	}
}

func (s *server) idleWatch() {
	tick := s.idle / 4
	if tick > 30*time.Second {
		tick = 30 * time.Second
	}
	if tick < 10*time.Millisecond {
		tick = 10 * time.Millisecond
	}
	t := time.NewTicker(tick)
	defer t.Stop()
	for {
		select {
		case <-s.stop:
			return
		case <-t.C:
			s.mu.Lock()
			busy := len(s.conns) > 0
			for _, ss := range s.sessions {
				if ss.running {
					busy = true
				}
			}
			idleFor := time.Since(s.lastActive)
			s.mu.Unlock()
			if !busy && idleFor >= s.idle {
				s.shutdown()
				return
			}
		}
	}
}

// shutdown stops listening, drops connections and kills what still runs.
func (s *server) shutdown() {
	s.stopOnce.Do(func() {
		close(s.stop)
		if s.ln != nil {
			s.ln.Close()
		}
		if s.sockPath != "" {
			_ = os.Remove(s.sockPath)
		}
		s.mu.Lock()
		for k := range s.conns {
			k.close()
		}
		for _, ss := range s.sessions {
			if ss.running {
				_ = signalSession(ss, "KILL")
			}
		}
		s.mu.Unlock()
	})
}

func (k *conn) writer() {
	for {
		select {
		case b := <-k.out:
			if _, err := k.c.Write(b); err != nil {
				k.close()
				return
			}
		case <-k.closed:
			return
		}
	}
}

func (k *conn) close() {
	k.closeOnce.Do(func() {
		close(k.closed)
		k.c.Close()
	})
}

// send queues one JSON line; a reader too slow to keep up is dropped.
func (k *conn) send(v any) {
	b, err := json.Marshal(v)
	if err != nil {
		return
	}
	select {
	case <-k.closed:
	case k.out <- append(b, '\n'):
	default:
		k.close()
	}
}

func (k *conn) reply(id *int, result any, err error) {
	if id == nil {
		return
	}
	if err != nil {
		k.send(map[string]any{"id": *id, "error": err.Error()})
		return
	}
	if result == nil {
		result = map[string]any{}
	}
	k.send(map[string]any{"id": *id, "result": result})
}

func (s *server) reader(k *conn) {
	defer func() {
		k.close()
		s.mu.Lock()
		delete(s.conns, k)
		for _, ss := range s.sessions {
			delete(ss.attached, k)
		}
		s.lastActive = time.Now()
		s.mu.Unlock()
	}()
	sc := bufio.NewScanner(k.c)
	sc.Buffer(make([]byte, 64<<10), 32<<20)
	for sc.Scan() {
		var req request
		if err := json.Unmarshal(sc.Bytes(), &req); err != nil {
			k.reply(nil, nil, err)
			continue
		}
		if !k.authed {
			if req.Method != "hello" {
				k.reply(req.ID, nil, errors.New("hello first"))
				s.flushThenClose(k)
				return
			}
			var p struct {
				Token string `json:"token"`
			}
			_ = json.Unmarshal(req.Params, &p)
			if subtle.ConstantTimeCompare([]byte(p.Token), []byte(s.token)) != 1 {
				k.reply(req.ID, nil, errors.New("bad token"))
				s.flushThenClose(k)
				return
			}
			k.authed = true
			k.reply(req.ID, map[string]any{"version": version}, nil)
			continue
		}
		s.handle(k, req)
	}
}

// flushThenClose gives the writer a moment to deliver the last answer.
func (s *server) flushThenClose(k *conn) {
	deadline := time.Now().Add(200 * time.Millisecond)
	for len(k.out) > 0 && time.Now().Before(deadline) {
		time.Sleep(5 * time.Millisecond)
	}
	k.close()
}

type openParams struct {
	Sid  string            `json:"sid"`
	Argv []string          `json:"argv"`
	Cwd  string            `json:"cwd"`
	Env  map[string]string `json:"env"`
	Cols int               `json:"cols"`
	Rows int               `json:"rows"`
}

type sidParams struct {
	Sid    string `json:"sid"`
	Data   string `json:"data"`
	Cols   int    `json:"cols"`
	Rows   int    `json:"rows"`
	Signal string `json:"signal"`
}

func (s *server) handle(k *conn, req request) {
	switch req.Method {
	case "hello":
		k.reply(req.ID, map[string]any{"version": version}, nil)
	case "open":
		var p openParams
		if err := json.Unmarshal(req.Params, &p); err != nil {
			k.reply(req.ID, nil, err)
			return
		}
		pid, err := s.open(p)
		k.reply(req.ID, map[string]any{"pid": pid}, err)
	case "write":
		var p sidParams
		_ = json.Unmarshal(req.Params, &p)
		data, err := base64.StdEncoding.DecodeString(p.Data)
		if err != nil {
			k.reply(req.ID, nil, err)
			return
		}
		ss, err := s.running(p.Sid)
		if err == nil {
			_, err = ss.ptmx.Write(data)
		}
		k.reply(req.ID, nil, err)
	case "resize":
		var p sidParams
		_ = json.Unmarshal(req.Params, &p)
		ss, err := s.running(p.Sid)
		if err == nil {
			err = resizeSession(ss, p.Cols, p.Rows)
		}
		k.reply(req.ID, nil, err)
	case "kill":
		var p sidParams
		_ = json.Unmarshal(req.Params, &p)
		if p.Signal == "" {
			p.Signal = "TERM"
		}
		ss, err := s.running(p.Sid)
		if err == nil {
			err = signalSession(ss, p.Signal)
		}
		k.reply(req.ID, nil, err)
	case "list":
		k.reply(req.ID, s.list(), nil)
	case "attach":
		var p sidParams
		_ = json.Unmarshal(req.Params, &p)
		s.mu.Lock()
		ss := s.sessions[p.Sid]
		if ss == nil {
			s.mu.Unlock()
			k.reply(req.ID, nil, errors.New("no such session"))
			return
		}
		// Everything read so far goes to existing viewers and into the ring;
		// the new viewer gets the ring as scrollback and only later output.
		s.flushLocked(ss)
		ss.attached[k] = struct{}{}
		k.reply(req.ID, map[string]any{"scrollback": base64.StdEncoding.EncodeToString(ss.ring.Bytes()), "end": ss.written}, nil)
		if !ss.running {
			k.send(map[string]any{"event": "exit", "sid": ss.sid, "code": ss.exitCode})
		}
		s.mu.Unlock()
	case "detach":
		var p sidParams
		_ = json.Unmarshal(req.Params, &p)
		s.mu.Lock()
		if ss := s.sessions[p.Sid]; ss != nil {
			delete(ss.attached, k)
		}
		s.mu.Unlock()
		k.reply(req.ID, nil, nil)
	default:
		k.reply(req.ID, nil, errors.New("unknown method "+req.Method))
	}
}

func (s *server) running(sid string) (*session, error) {
	s.mu.Lock()
	defer s.mu.Unlock()
	ss := s.sessions[sid]
	if ss == nil {
		return nil, errors.New("no such session")
	}
	if !ss.running {
		return nil, errors.New("session has exited")
	}
	return ss, nil
}

type listItem struct {
	Sid      string `json:"sid"`
	Pid      int    `json:"pid"`
	Running  bool   `json:"running"`
	ExitCode *int   `json:"exitCode,omitempty"`
}

func (s *server) list() []listItem {
	s.mu.Lock()
	defer s.mu.Unlock()
	out := []listItem{}
	for _, ss := range s.sessions {
		it := listItem{Sid: ss.sid, Pid: ss.pid, Running: ss.running}
		if !ss.running {
			c := ss.exitCode
			it.ExitCode = &c
		}
		out = append(out, it)
	}
	sort.Slice(out, func(i, j int) bool { return out[i].Sid < out[j].Sid })
	return out
}

func mergeEnv(over map[string]string) []string {
	m := map[string]string{}
	for _, kv := range os.Environ() {
		// The hub's settings and secrets never reach a session unless the hub passes them (over).
		if strings.HasPrefix(kv, "PIOMIO_") {
			continue
		}
		if i := strings.IndexByte(kv, '='); i > 0 {
			m[kv[:i]] = kv[i+1:]
		}
	}
	for k, v := range over {
		m[k] = v
	}
	if m["TERM"] == "" || m["TERM"] == "dumb" {
		m["TERM"] = "xterm-256color"
	}
	out := make([]string, 0, len(m))
	for k, v := range m {
		out = append(out, k+"="+v)
	}
	sort.Strings(out)
	return out
}

func (s *server) open(p openParams) (int, error) {
	if p.Sid == "" || len(p.Argv) == 0 {
		return 0, errors.New("sid and argv are required")
	}
	if p.Cols <= 0 {
		p.Cols = 80
	}
	if p.Rows <= 0 {
		p.Rows = 24
	}
	s.mu.Lock()
	if old := s.sessions[p.Sid]; old != nil && old.running {
		s.mu.Unlock()
		return 0, errors.New("session already running")
	}
	s.mu.Unlock()
	ss := &session{sid: p.Sid, ring: newRing(ringSize), attached: map[*conn]struct{}{}}
	if err := startSession(ss, p.Argv, p.Cwd, mergeEnv(p.Env), p.Cols, p.Rows); err != nil {
		return 0, err
	}
	ss.running = true
	s.mu.Lock()
	s.sessions[p.Sid] = ss
	s.mu.Unlock()
	go s.pump(ss)
	return ss.pid, nil
}

// pump copies the terminal's output into the ring and to viewers, then
// reports the exit to every connection.
func (s *server) pump(ss *session) {
	buf := make([]byte, 32<<10)
	for {
		n, err := ss.ptmx.Read(buf)
		if n > 0 {
			s.mu.Lock()
			ss.ring.Write(buf[:n])
			ss.written += int64(n)
			ss.pending = append(ss.pending, buf[:n]...)
			if ss.timer == nil {
				ss.timer = time.AfterFunc(coalesceDelay, func() {
					s.mu.Lock()
					s.flushLocked(ss)
					s.mu.Unlock()
				})
			}
			s.mu.Unlock()
		}
		if err != nil {
			break
		}
	}
	code := waitSession(ss)
	_ = ss.ptmx.Close()
	s.mu.Lock()
	s.flushLocked(ss)
	ss.running = false
	ss.exitCode = code
	s.lastActive = time.Now()
	for k := range s.conns {
		k.send(map[string]any{"event": "exit", "sid": ss.sid, "code": code})
	}
	s.mu.Unlock()
}

func (s *server) flushLocked(ss *session) {
	if ss.timer != nil {
		ss.timer.Stop()
		ss.timer = nil
	}
	if len(ss.pending) == 0 {
		return
	}
	ev := map[string]any{"event": "data", "sid": ss.sid, "at": ss.written - int64(len(ss.pending)), "data": base64.StdEncoding.EncodeToString(ss.pending)}
	ss.pending = nil
	for k := range ss.attached {
		k.send(ev)
	}
}
