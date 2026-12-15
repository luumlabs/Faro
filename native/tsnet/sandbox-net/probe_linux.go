package main

import (
	"errors"
	"io"
	"net"
	"time"
)

// Only ephemeral loopback listeners owned by the probe. The protected port
// also accepts, so a successful refusal actually exercises the relay filter.
func probeListeners() (net.Listener, net.Listener, error) {
	listen := func() (net.Listener, error) {
		listener, err := net.Listen("tcp4", "127.0.0.1:0")
		if err == nil {
			go func() {
				conn, err := listener.Accept()
				if err == nil {
					conn.Write([]byte("faro-sandbox-probe"))
					conn.Close()
				}
			}()
		}
		return listener, err
	}
	allowed, err := listen()
	if err != nil {
		return nil, nil, err
	}
	denied, err := listen()
	return allowed, denied, err
}

func probePeer(peers []string) error {
	if len(peers) != 2 {
		return errors.New("invalid sandbox probe")
	}
	allowed, err := net.DialTimeout("tcp4", peers[0], time.Second)
	if err != nil {
		return err
	}
	defer allowed.Close()
	allowed.SetReadDeadline(time.Now().Add(time.Second))
	greeting, err := io.ReadAll(io.LimitReader(allowed, 32))
	if err != nil || string(greeting) != "faro-sandbox-probe" {
		return errors.New("private network did not reach the probe")
	}
	if denied, err := net.DialTimeout("tcp4", peers[1], time.Second); err == nil {
		denied.Close()
		return errors.New("private network reached a protected port")
	}
	return nil
}
