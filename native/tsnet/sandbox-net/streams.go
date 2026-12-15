package main

import (
	"io"
	"net"
	"sync/atomic"
	"time"

	"golang.org/x/sys/unix"
)

type flowSlots chan struct{}

func (s flowSlots) acquire() bool {
	select {
	case s <- struct{}{}:
		return true
	default:
		return false
	}
}

func (s flowSlots) release() { <-s }

type tcpStream interface {
	net.Conn
	CloseWrite() error
}

type progressWriter struct {
	io.Writer
	progress func()
}

func (w progressWriter) Write(p []byte) (int, error) {
	n, err := w.Writer.Write(p)
	if n > 0 {
		w.progress()
	}
	return n, err
}

// Start the idle timeout on the first FIN. Each response chunk buys another
// interval, including when a long download follows a half-closed request.
func bridgeTCP(a, b tcpStream, idle time.Duration) {
	defer a.Close()
	defer b.Close()
	var draining atomic.Bool
	refresh := func() {
		if draining.Load() {
			deadline := time.Now().Add(idle)
			a.SetDeadline(deadline)
			b.SetDeadline(deadline)
		}
	}
	done := make(chan struct{}, 2)
	copyTo := func(to, from tcpStream) {
		io.Copy(progressWriter{to, refresh}, from)
		to.CloseWrite()
		draining.Store(true)
		refresh()
		done <- struct{}{}
	}
	go copyTo(a, b)
	go copyTo(b, a)
	<-done
	<-done
}

func copyPackets(to, from net.Conn, allowed func() bool, idle time.Duration) {
	defer to.Close()
	defer from.Close()
	// A normal packet touches only one page in this demand-paged mapping.
	// Keep that page between reads, while accepting a full legal UDP datagram.
	const maxDatagram = 65536
	buf, err := unix.Mmap(-1, 0, maxDatagram, unix.PROT_READ|unix.PROT_WRITE, unix.MAP_PRIVATE|unix.MAP_ANON)
	if err != nil {
		return
	}
	defer unix.Munmap(buf)
	page := unix.Getpagesize()
	for {
		deadline := time.Now().Add(idle)
		from.SetDeadline(deadline)
		to.SetDeadline(deadline)
		n, err := from.Read(buf)
		if err != nil {
			return
		}
		if allowed != nil && !allowed() {
			return
		}
		if _, err = to.Write(buf[:n]); err != nil {
			return
		}
		if n > page {
			unix.Madvise(buf[page:], unix.MADV_DONTNEED)
		}
	}
}
