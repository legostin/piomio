package main

// ring keeps the last cap bytes written to it (the terminal's scrollback).
type ring struct {
	buf  []byte
	cap  int
	head int // next write position once full
	full bool
}

func newRing(capacity int) *ring { return &ring{cap: capacity} }

func (r *ring) Write(p []byte) {
	if len(p) >= r.cap {
		r.buf = append(r.buf[:0], p[len(p)-r.cap:]...)
		r.head, r.full = 0, true
		return
	}
	if !r.full {
		if len(r.buf)+len(p) <= r.cap {
			r.buf = append(r.buf, p...)
			if len(r.buf) == r.cap {
				r.full, r.head = true, 0
			}
			return
		}
		// becomes full now: grow to cap, wrap the rest
		n := r.cap - len(r.buf)
		r.buf = append(r.buf, p[:n]...)
		r.full, r.head = true, 0
		p = p[n:]
	}
	for len(p) > 0 {
		n := copy(r.buf[r.head:], p)
		r.head = (r.head + n) % r.cap
		p = p[n:]
	}
}

// Bytes returns a copy of what the ring holds, oldest first.
func (r *ring) Bytes() []byte {
	if !r.full {
		return append([]byte(nil), r.buf...)
	}
	out := make([]byte, 0, r.cap)
	out = append(out, r.buf[r.head:]...)
	return append(out, r.buf[:r.head]...)
}
