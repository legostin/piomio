package main

import (
	"bytes"
	"testing"
)

func TestRingKeepsTail(t *testing.T) {
	r := newRing(2 << 20)
	data := make([]byte, 3<<20)
	for i := range data {
		data[i] = byte(i % 251)
	}
	// write in uneven chunks
	for off := 0; off < len(data); {
		n := 70001
		if off+n > len(data) {
			n = len(data) - off
		}
		r.Write(data[off : off+n])
		off += n
	}
	got := r.Bytes()
	if len(got) != 2<<20 {
		t.Fatalf("len = %d", len(got))
	}
	if !bytes.Equal(got, data[len(data)-(2<<20):]) {
		t.Fatal("ring does not hold the last 2 MiB")
	}
}

func TestRingShort(t *testing.T) {
	r := newRing(16)
	r.Write([]byte("abc"))
	r.Write([]byte("def"))
	if string(r.Bytes()) != "abcdef" {
		t.Fatalf("got %q", r.Bytes())
	}
}
