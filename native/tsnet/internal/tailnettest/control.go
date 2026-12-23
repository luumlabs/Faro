// Package tailnettest is a private network for tests, all of it on this machine.
package tailnettest

import (
	"net"
	"net/http/httptest"
	"testing"
	"time"

	"tailscale.com/net/netns"
	"tailscale.com/net/stun/stuntest"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/logger"
)

// Control runs tailscale's in-process control server, which asks
// every new node key for an interactive login like the real one does without
// an auth key. Nothing leaves this machine: STUN is local and the only relay
// is a closed local port (a node counts as running once it has picked its
// relay; tailscale's test relay needs modules that are not vendored here).
func Control(t testing.TB) *testcontrol.Server {
	t.Helper()
	netns.SetEnabled(false) // loopback only: do not bind sockets to the default interface
	t.Cleanup(func() { netns.SetEnabled(true) })
	stunAddr, stunCleanup := stuntest.Serve(t)
	t.Cleanup(stunCleanup)
	derpLn, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	derpPort := derpLn.Addr().(*net.TCPAddr).Port
	derpLn.Close()
	control := &testcontrol.Server{
		DERPMap: &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {
			RegionID:   1,
			RegionCode: "test",
			Nodes: []*tailcfg.DERPNode{{
				Name: "t1", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none",
				STUNPort: stunAddr.Port, DERPPort: derpPort, InsecureForTests: true, STUNTestIP: "127.0.0.1",
			}},
		}}},
		DNSConfig:      &tailcfg.DNSConfig{Proxied: true},
		MagicDNSDomain: "tail-scale.ts.net",
		RequireAuth:    true,
		Logf:           logger.Discard,
	}
	control.HTTPTestServer = httptest.NewUnstartedServer(control)
	control.HTTPTestServer.Start()
	t.Cleanup(control.HTTPTestServer.Close)
	return control
}

// SlowLink relays TCP to target and delivers every chunk lag later in each
// direction: a control server that is somewhere on the internet, not on this
// Mac. It returns the relay's address.
func SlowLink(t testing.TB, target string, lag time.Duration) string {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { ln.Close() })
	type chunk struct {
		due time.Time
		b   []byte
	}
	relay := func(dst, src net.Conn) {
		q := make(chan chunk, 1024)
		go func() {
			defer close(q)
			for {
				buf := make([]byte, 32<<10)
				n, err := src.Read(buf)
				if n > 0 {
					q <- chunk{time.Now().Add(lag), buf[:n]}
				}
				if err != nil {
					return
				}
			}
		}()
		for c := range q {
			time.Sleep(time.Until(c.due))
			if _, err := dst.Write(c.b); err != nil {
				break
			}
		}
		dst.Close()
		src.Close()
	}
	go func() {
		for {
			c, err := ln.Accept()
			if err != nil {
				return
			}
			up, err := net.Dial("tcp", target)
			if err != nil {
				c.Close()
				continue
			}
			go relay(up, c)
			go relay(c, up)
		}
	}()
	return ln.Addr().String()
}
