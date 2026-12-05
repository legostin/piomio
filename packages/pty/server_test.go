package main

import (
	"bufio"
	"encoding/base64"
	"encoding/json"
	"net"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"time"
)

type testClient struct {
	t      *testing.T
	conn   net.Conn
	mu     sync.Mutex
	nextID int
	waits  map[int]chan map[string]any
	events chan map[string]any
	closed chan struct{}
}

func startServer(t *testing.T) (string, *server) {
	t.Helper()
	dir, err := os.MkdirTemp("", "ptytest")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.RemoveAll(dir) })
	sock := filepath.Join(dir, "s.sock")
	s := newServer("secret", time.Hour)
	ln, err := s.listen(sock)
	if err != nil {
		t.Fatal(err)
	}
	go s.serve(ln)
	t.Cleanup(func() { s.shutdown() })
	return sock, s
}

func dial(t *testing.T, sock string) *testClient {
	t.Helper()
	conn, err := net.Dial("unix", sock)
	if err != nil {
		t.Fatal(err)
	}
	c := &testClient{t: t, conn: conn, waits: map[int]chan map[string]any{}, events: make(chan map[string]any, 1024), closed: make(chan struct{})}
	go func() {
		defer close(c.closed)
		sc := bufio.NewScanner(conn)
		sc.Buffer(make([]byte, 64<<10), 16<<20)
		for sc.Scan() {
			var m map[string]any
			if json.Unmarshal(sc.Bytes(), &m) != nil {
				continue
			}
			if id, ok := m["id"].(float64); ok {
				c.mu.Lock()
				ch := c.waits[int(id)]
				c.mu.Unlock()
				if ch != nil {
					ch <- m
				}
				continue
			}
			c.events <- m
		}
	}()
	t.Cleanup(func() { conn.Close() })
	return c
}

func (c *testClient) call(method string, params map[string]any) map[string]any {
	c.t.Helper()
	c.mu.Lock()
	c.nextID++
	id := c.nextID
	ch := make(chan map[string]any, 1)
	c.waits[id] = ch
	c.mu.Unlock()
	b, _ := json.Marshal(map[string]any{"id": id, "method": method, "params": params})
	if _, err := c.conn.Write(append(b, '\n')); err != nil {
		return map[string]any{"error": err.Error()}
	}
	select {
	case m := <-ch:
		return m
	case <-c.closed:
		return map[string]any{"error": "closed"}
	case <-time.After(5 * time.Second):
		c.t.Fatalf("%s timed out", method)
		return nil
	}
}

func (c *testClient) hello() {
	c.t.Helper()
	r := c.call("hello", map[string]any{"token": "secret"})
	if r["error"] != nil {
		c.t.Fatalf("hello: %v", r["error"])
	}
}

// waitOutput collects data events for sid until want appears in the text.
func (c *testClient) waitOutput(sid, want string) {
	c.t.Helper()
	var sb strings.Builder
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-c.events:
			if ev["event"] == "data" && ev["sid"] == sid {
				b, _ := base64.StdEncoding.DecodeString(ev["data"].(string))
				sb.Write(b)
				if strings.Contains(sb.String(), want) {
					return
				}
			}
		case <-deadline:
			c.t.Fatalf("no %q in output %q", want, sb.String())
		}
	}
}

func (c *testClient) waitExit(sid string) float64 {
	c.t.Helper()
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-c.events:
			if ev["event"] == "exit" && ev["sid"] == sid {
				return ev["code"].(float64)
			}
		case <-deadline:
			c.t.Fatalf("no exit for %s", sid)
			return -1
		}
	}
}

func b64(s string) string { return base64.StdEncoding.EncodeToString([]byte(s)) }

func openSh(c *testClient, sid, script string) {
	c.t.Helper()
	r := c.call("open", map[string]any{"sid": sid, "argv": []string{"/bin/sh", "-c", script}, "cwd": os.TempDir(), "env": map[string]string{"FOO": "bar"}, "cols": 80, "rows": 24})
	if r["error"] != nil {
		c.t.Fatalf("open: %v", r["error"])
	}
}

func TestHelloRequired(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	r := c.call("open", map[string]any{"sid": "a", "argv": []string{"/bin/sh"}, "cwd": "/", "cols": 80, "rows": 24})
	if r["error"] == nil {
		t.Fatal("open before hello must fail")
	}
	select {
	case <-c.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("connection not closed")
	}
}

func TestWrongTokenCloses(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	c.call("hello", map[string]any{"token": "nope"})
	select {
	case <-c.closed:
	case <-time.After(2 * time.Second):
		t.Fatal("connection not closed")
	}
}

func TestOpenAttachEcho(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	c.hello()
	openSh(c, "s1", "read x; echo got:$x:$FOO")
	if r := c.call("attach", map[string]any{"sid": "s1"}); r["error"] != nil {
		t.Fatal(r["error"])
	}
	c.call("write", map[string]any{"sid": "s1", "data": b64("hi\n")})
	c.waitOutput("s1", "got:hi:bar")
	if code := c.waitExit("s1"); code != 0 {
		t.Fatalf("exit code %v", code)
	}
}

func TestScrollbackOnReattach(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	c.hello()
	openSh(c, "s2", "echo before-attach; sleep 5")
	time.Sleep(300 * time.Millisecond)
	r := c.call("attach", map[string]any{"sid": "s2"})
	res := r["result"].(map[string]any)
	sb, _ := base64.StdEncoding.DecodeString(res["scrollback"].(string))
	if !strings.Contains(string(sb), "before-attach") {
		t.Fatalf("scrollback %q", sb)
	}
	if int(res["end"].(float64)) != len(sb) {
		t.Fatalf("end %v for %d bytes of scrollback", res["end"], len(sb))
	}
	c.call("kill", map[string]any{"sid": "s2", "signal": "KILL"})
}

// Data events carry the offset of their first byte, so a viewer can join the scrollback without a gap or a repeat.
func TestDataOffsetsJoinScrollback(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	c.hello()
	openSh(c, "s5", "echo one; read x; echo two-$x")
	time.Sleep(300 * time.Millisecond)
	r := c.call("attach", map[string]any{"sid": "s5"})
	end := int(r["result"].(map[string]any)["end"].(float64))
	c.call("write", map[string]any{"sid": "s5", "data": b64("z\n")})
	deadline := time.After(5 * time.Second)
	for {
		select {
		case ev := <-c.events:
			if ev["event"] != "data" {
				continue
			}
			at := int(ev["at"].(float64))
			if at < end {
				t.Fatalf("live data at %d starts before the scrollback's end %d", at, end)
			}
			b, _ := base64.StdEncoding.DecodeString(ev["data"].(string))
			end = at + len(b)
			if strings.Contains(string(b), "two-z") {
				return
			}
		case <-deadline:
			t.Fatal("no output after attach")
		}
	}
}

func TestSurvivesClientClose(t *testing.T) {
	sock, _ := startServer(t)
	c := dial(t, sock)
	c.hello()
	openSh(c, "s3", "sleep 5")
	c.call("attach", map[string]any{"sid": "s3"})
	c.conn.Close()
	<-c.closed
	c2 := dial(t, sock)
	c2.hello()
	r := c2.call("list", map[string]any{})
	list := r["result"].([]any)
	found := false
	for _, it := range list {
		m := it.(map[string]any)
		if m["sid"] == "s3" && m["running"] == true {
			found = true
		}
	}
	if !found {
		t.Fatalf("s3 not running after client close: %v", list)
	}
	c2.call("kill", map[string]any{"sid": "s3", "signal": "KILL"})
	if code := c2.waitExit("s3"); code == 0 {
		t.Fatal("killed session should not exit 0")
	}
}

func TestResizeAndExitToAll(t *testing.T) {
	sock, _ := startServer(t)
	a := dial(t, sock)
	a.hello()
	b := dial(t, sock)
	b.hello()
	openSh(a, "s4", "read x; stty size")
	a.call("attach", map[string]any{"sid": "s4"})
	if r := a.call("resize", map[string]any{"sid": "s4", "cols": 100, "rows": 30}); r["error"] != nil {
		t.Fatal(r["error"])
	}
	a.call("write", map[string]any{"sid": "s4", "data": b64("\n")})
	a.waitOutput("s4", "30 100")
	b.waitExit("s4") // not attached, still told
}

func TestIdleExit(t *testing.T) {
	dir, _ := os.MkdirTemp("", "ptytest")
	defer os.RemoveAll(dir)
	s := newServer("secret", 200*time.Millisecond)
	ln, err := s.listen(filepath.Join(dir, "s.sock"))
	if err != nil {
		t.Fatal(err)
	}
	done := make(chan struct{})
	go func() { s.serve(ln); close(done) }()
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("helper did not exit while idle")
	}
}

func TestSocketMode(t *testing.T) {
	sock, _ := startServer(t)
	st, err := os.Stat(sock)
	if err != nil {
		t.Fatal(err)
	}
	if st.Mode().Perm() != 0o600 {
		t.Fatalf("mode %v", st.Mode().Perm())
	}
}

func TestMergeEnvDropsHubSecrets(t *testing.T) {
	t.Setenv("PIOMIO_TEST_SECRET", "leaked")
	env := strings.Join(mergeEnv(map[string]string{"PIOMIO_URL": "given"}), "\n")
	if strings.Contains(env, "PIOMIO_TEST_SECRET") {
		t.Fatal("a hub secret reached the session")
	}
	if !strings.Contains(env, "PIOMIO_URL=given") {
		t.Fatal("what the hub passed is missing")
	}
}
