package main

import (
	"context"
	"io"
	"net"
	"net/http/httptest"
	"os"
	"reflect"
	"syscall"
	"testing"
	"time"

	"tailscale.com/derp/derpserver"
	"tailscale.com/net/tstun"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
	"tailscale.com/util/eventbus"
	"tailscale.com/util/usermetric"
)

// newConn returns the native descriptor through a pointer to a C integer.
func openStream[FD ~int32](open func(*server, net.Conn, *FD) error, peer net.Conn) (FD, error) {
	var fd FD
	err := open(&server{}, peer, &fd)
	return fd, err
}

func TestFaroStreamHalfClose(t *testing.T) {
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1)})
	if err != nil {
		t.Fatal(err)
	}
	defer listener.Close()
	sent := []byte("faro echo")
	for i := 0; i < 128; i++ {
		remote, err := net.DialTCP("tcp4", nil, listener.Addr().(*net.TCPAddr))
		if err != nil {
			t.Fatal(err)
		}
		peer, err := listener.AcceptTCP()
		if err != nil {
			remote.Close()
			t.Fatal(err)
		}
		fd, err := openStream(newConn, remote)
		if err != nil {
			peer.Close()
			remote.Close()
			t.Fatal(err)
		}
		func() {
			defer peer.Close()
			client := os.NewFile(uintptr(fd), "faro-test-client")
			defer client.Close()
			if err := syscall.SetsockoptTimeval(int(fd), syscall.SOL_SOCKET, syscall.SO_RCVTIMEO, &syscall.Timeval{Sec: 4}); err != nil {
				t.Fatal(err)
			}
			conns.mu.Lock()
			transport := conns.m[fd].r
			conns.mu.Unlock()
			deadline := time.Now().Add(3 * time.Second)
			if err := transport.SetDeadline(deadline); err != nil {
				t.Fatalf("transport must support runtime polling: %v", err)
			}
			if err := peer.SetDeadline(deadline); err != nil {
				t.Fatal(err)
			}
			if _, err := client.Write(sent); err != nil {
				t.Fatal(err)
			}
			if err := syscall.Shutdown(int(fd), syscall.SHUT_WR); err != nil {
				t.Fatal(err)
			}
			data, err := io.ReadAll(peer)
			if err != nil || string(data) != string(sent) {
				t.Fatalf("stream %d: request/EOF incomplete: %q, %v", i, data, err)
			}
			if _, err := peer.Write(data); err != nil {
				t.Fatal(err)
			}
			if err := peer.CloseWrite(); err != nil {
				t.Fatal(err)
			}
			data, err = io.ReadAll(client)
			if err != nil || string(data) != string(sent) {
				t.Fatalf("stream %d: response/EOF incomplete: %q, %v", i, data, err)
			}
		}()
	}
}

// Reconfiguration is performed by the same pinned tsnet implementation that runs on
// iOS. Keep all coordination and relay traffic in a synthetic loopback tailnet.
func TestFaroRefreshControl(t *testing.T) {
	relay := derpserver.New(key.NewNode(), logger.Discard)
	defer relay.Close()
	httpRelay := httptest.NewTLSServer(derpserver.Handler(relay))
	defer httpRelay.Close()
	control := &testcontrol.Server{
		Logf: logger.Discard, AllNodesSameUser: true, MagicDNSDomain: "faro-qa.ts.net",
		DNSConfig: &tailcfg.DNSConfig{Proxied: true},
		DERPMap: &tailcfg.DERPMap{Regions: map[tailcfg.DERPRegionID]*tailcfg.DERPRegion{1: {
			RegionID: 1, RegionCode: "qa", Nodes: []*tailcfg.DERPNode{{
				Name: "qa1", RegionID: 1, HostName: "127.0.0.1", IPv4: "127.0.0.1", IPv6: "none",
				DERPPort: httpRelay.Listener.Addr().(*net.TCPAddr).Port, STUNPort: -1, InsecureForTests: true,
			}},
		}}},
	}
	control.HTTPTestServer = httptest.NewServer(control)
	defer control.HTTPTestServer.Close()

	handle := TsnetNewServer()
	s := getServer(handle)
	s.s.Dir, s.s.Hostname, s.s.ControlURL = t.TempDir(), "recovery-test", control.HTTPTestServer.URL
	s.s.Logf, s.s.UserLogf = logger.Discard, logger.Discard
	if rc := TsnetStart(handle); rc != 0 {
		t.Fatalf("start returned %d", rc)
	}
	defer func() {
		FaroTsnetPrepareForClose(handle)
		if rc := TsnetClose(handle); rc != 0 {
			t.Errorf("prepared close returned %d", rc)
		}
	}()
	ctx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
	defer cancel()
	before, err := s.s.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	lc, err := s.s.LocalClient()
	if err != nil {
		t.Fatal(err)
	}
	prefs, err := lc.GetPrefs(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if FaroTsnetEngineClosed(handle) != 0 {
		t.Fatal("a running engine was reported as closed")
	}
	if rc := FaroTsnetRefreshControl(handle); rc != 0 {
		t.Fatalf("refresh returned %d", rc)
	}
	after, err := s.s.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	current, err := lc.GetPrefs(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if before.Self.ID != after.Self.ID || before.Self.PublicKey != after.Self.PublicKey ||
		!reflect.DeepEqual(before.TailscaleIPs, after.TailscaleIPs) ||
		prefs.ControlURL != current.ControlURL || prefs.Hostname != current.Hostname ||
		prefs.WantRunning != current.WantRunning || prefs.LoggedOut != current.LoggedOut {
		t.Fatal("refresh changed the paired node or its persisted preferences")
	}
	// The second stage is a full engine renewal, without an enrollment key.
	// Persisted state must lead to the very same authenticated device.
	FaroTsnetPrepareForClose(handle)
	deadline := time.Now().Add(2 * time.Second)
	for FaroTsnetEngineClosed(handle) != 1 {
		if time.Now().After(deadline) {
			t.Fatal("the stopped virtual interface did not terminate the engine")
		}
		time.Sleep(10 * time.Millisecond)
	}
	if rc := TsnetClose(handle); rc != 0 {
		t.Fatalf("first node did not close: %d", rc)
	}
	if FaroTsnetEngineClosed(handle) != 0 {
		t.Fatal("a handle no longer owned by this node cannot request a restart")
	}
	handle = TsnetNewServer()
	renewed := getServer(handle)
	renewed.s.Dir, renewed.s.Hostname, renewed.s.ControlURL = s.s.Dir, s.s.Hostname, s.s.ControlURL
	renewed.s.Logf, renewed.s.UserLogf = logger.Discard, logger.Discard
	if rc := TsnetStart(handle); rc != 0 {
		t.Fatalf("reopen returned %d", rc)
	}
	fresh, err := renewed.s.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	if FaroTsnetEngineClosed(handle) != 0 {
		t.Fatal("reopened engine retained the previous engine's state")
	}
	if before.Self.ID != fresh.Self.ID || before.Self.PublicKey != fresh.Self.PublicKey ||
		!reflect.DeepEqual(before.TailscaleIPs, fresh.TailscaleIPs) {
		t.Fatal("reopening the engine replaced the paired device")
	}
}

// A suspended WireGuard reader can leave gVisor parked in InjectOutbound.
func TestFaroCloseSilentVirtualReader(t *testing.T) {
	bus := eventbus.New()
	defer bus.Close()
	tun := tstun.Wrap(logger.Discard, tstun.NewFake(), new(usermetric.Registry), bus)
	done := make(chan struct{})
	started := make(chan struct{})
	go func() {
		defer close(done)
		_ = tun.InjectOutbound([]byte("qa1"))
		close(started)
		_ = tun.InjectOutbound([]byte("qa2"))
	}()
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("empty tunnel did not accept one datagram")
	}
	select {
	case <-done:
		t.Fatal("writer unexpectedly finished with no reader")
	case <-time.After(50 * time.Millisecond):
	}
	if err := tun.Close(); err != nil {
		t.Fatal(err)
	}
	select {
	case <-done:
	case <-time.After(time.Second):
		t.Fatal("virtual writer did not release on shutdown")
	}
}
