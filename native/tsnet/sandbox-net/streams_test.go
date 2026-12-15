package main

import (
	"bytes"
	"io"
	"net"
	"strings"
	"testing"
	"time"
)

// Read one request and EOF while keeping the response direction open.
type halfPipe struct {
	net.Conn
	request io.Reader
	fin     chan struct{}
}

func (c *halfPipe) Read(b []byte) (int, error) {
	if c.request != nil {
		return c.request.Read(b)
	}
	return c.Conn.Read(b)
}
func (c *halfPipe) CloseWrite() error { close(c.fin); return nil }

func TestHalfClosedStreamDrainsAndReleasesItsSlot(t *testing.T) {
	slots := make(flowSlots, 1)
	if !slots.acquire() {
		t.Fatal("first connection refused")
	}
	a, client := net.Pipe()
	b, server := net.Pipe()
	defer client.Close()
	defer server.Close()
	client.SetDeadline(time.Now().Add(3 * time.Second))
	server.SetDeadline(time.Now().Add(3 * time.Second))
	guest := &halfPipe{a, strings.NewReader("Q"), make(chan struct{})}
	host := &halfPipe{b, nil, make(chan struct{})}
	done := make(chan struct{})
	go func() {
		bridgeTCP(guest, host, 250*time.Millisecond)
		slots.release()
		close(done)
	}()
	buf := make([]byte, 1)
	if _, err := io.ReadFull(server, buf); err != nil || string(buf) != "Q" {
		t.Fatal("missing request", err)
	}
	<-host.fin
	if slots.acquire() {
		t.Fatal("half-closed stream lost its slot")
	}
	go func() {
		for range 5 {
			time.Sleep(70 * time.Millisecond)
			server.Write([]byte("R"))
		}
	}()
	response := make([]byte, 5)
	if _, err := io.ReadFull(client, response); err != nil || string(response) != "RRRRR" {
		t.Fatal("missing response", err)
	}
	select {
	case <-done:
	case <-time.After(3 * time.Second):
		t.Fatal("half-closed stream waited for a second FIN")
	}
	if !slots.acquire() {
		t.Fatal("connection slot was not returned")
	}
}

func TestDatagramFlowBoundsMemoryAndReleasesIdleSlots(t *testing.T) {
	slots := make(flowSlots, 1)
	if !slots.acquire() || slots.acquire() {
		t.Fatal("flow limit not enforced")
	}
	a, sender := net.Pipe()
	b, receiver := net.Pipe()
	defer sender.Close()
	defer receiver.Close()
	done := make(chan struct{})
	go func() {
		copyPackets(b, a, nil, 200*time.Millisecond)
		slots.release()
		close(done)
	}()
	receiver.SetDeadline(time.Now().Add(2 * time.Second))
	large := bytes.Repeat([]byte("d"), 60*1024)
	go func() {
		sender.Write(large)
		sender.Write([]byte("dns"))
	}()
	buf := make([]byte, len(large))
	if n, err := receiver.Read(buf); err != nil || n != len(large) || !bytes.Equal(buf, large) {
		t.Fatal("large datagram changed", err)
	}
	n, err := receiver.Read(buf)
	if err != nil || string(buf[:n]) != "dns" {
		t.Fatal("unexpected datagram", n, err)
	}
	select {
	case <-done:
	case <-time.After(2 * time.Second):
		t.Fatal("idle UDP flow did not expire")
	}
	if !slots.acquire() {
		t.Fatal("UDP slot remained occupied")
	}
}
