package main

import (
	"bytes"
	"context"
	"fmt"
	"io"
	"net"
	"net/http/httptest"
	"net/netip"
	"reflect"
	"sync"
	"sync/atomic"

	wgconn "github.com/tailscale/wireguard-go/conn"
	"github.com/tailscale/wireguard-go/conn/bindtest"
	"github.com/tailscale/wireguard-go/device"
	"github.com/tailscale/wireguard-go/tun/tuntest"
	"os"
	"syscall"
	"tailscale.com/derp/derpserver"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/tstun"
	"tailscale.com/tailcfg"
	"tailscale.com/tstest/integration/testcontrol"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
	"tailscale.com/util/eventbus"
	"tailscale.com/util/usermetric"
	"tailscale.com/wgengine/wgint"
	"testing"
	"time"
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

// Run against Faro's real wake coordinator. Only peer probes, the WireGuard
// handshake and relay control are simulated here; the iOS framework is not opened.
func TestFaroWakePeerPaths(t *testing.T) {
	base := netip.MustParseAddr("100.64.0.1")
	other := netip.MustParseAddr("100.64.0.2")
	peers := []wakeTarget{{ip: base}, {ip: other}}

	for _, tc := range []struct {
		name      string
		preferred netip.Addr
	}{
		{"known base", base}, {"cold process without known base", netip.Addr{}},
	} {
		t.Run(tc.name, func(t *testing.T) {
			var resets, warmed atomic.Int32
			otherStarted := make(chan struct{})
			otherStopped := make(chan error, 1)
			ops := wakeOps{
				disco: func(ctx context.Context, peer wakeTarget) bool {
					if peer.ip == other {
						close(otherStarted)
						<-ctx.Done()
						otherStopped <- ctx.Err()
						return false
					}
					<-otherStarted // the unrelated probe is already outstanding
					return true
				},
				reset: func(context.Context) { resets.Add(1) },
				warm: func(ctx context.Context, peer wakeTarget) bool {
					if peer.ip != base {
						t.Errorf("warmed unverified peer %s", peer.ip)
					}
					warmed.Add(1)
					return true
				},
			}
			ctx, cancel := context.WithTimeout(context.Background(), time.Second)
			defer cancel()
			recoverWakePaths(ctx, ctx, peers, tc.preferred, true, ops)
			if err := <-otherStopped; tc.preferred.IsValid() && err != context.Canceled {
				t.Fatal("the preferred peer waited for the offline peer's timeout")
			}
			if resets.Load() != 0 || warmed.Load() != 1 {
				t.Fatalf("resets=%d warmed=%d", resets.Load(), warmed.Load())
			}
		})
	}

	t.Run("preferred peer lost but another path answered", func(t *testing.T) {
		var resets, baseAttempts, baseWarms atomic.Int32
		ops := wakeOps{
			disco: func(_ context.Context, peer wakeTarget) bool {
				return peer.ip == other || baseAttempts.Add(1) > 1
			},
			reset: func(context.Context) { resets.Add(1) },
			warm: func(_ context.Context, peer wakeTarget) bool {
				if peer.ip == base {
					baseWarms.Add(1)
				}
				return true
			},
		}
		ctx := context.Background()
		recoverWakePaths(ctx, ctx, peers, base, true, ops)
		if resets.Load() != 0 || baseWarms.Load() != 1 {
			t.Fatalf("reset=%d, warmed base=%d", resets.Load(), baseWarms.Load())
		}
	})

	t.Run("all failed then one global recovery warms base", func(t *testing.T) {
		var resets, warms atomic.Int32
		var probes sync.Map
		ops := wakeOps{
			disco: func(_ context.Context, peer wakeTarget) bool {
				probes.Store(peer.ip, true)
				return resets.Load() == 1 && peer.ip == base
			},
			reset: func(context.Context) {
				if _, ok := probes.Load(base); !ok {
					t.Error("reset before base probe")
				}
				if _, ok := probes.Load(other); !ok {
					t.Error("reset before second probe")
				}
				resets.Add(1)
			},
			warm: func(_ context.Context, peer wakeTarget) bool {
				if peer.ip == base {
					warms.Add(1)
				}
				return true
			},
		}
		ctx := context.Background()
		recoverWakePaths(ctx, ctx, peers, base, true, ops)
		if resets.Load() != 1 || warms.Load() != 1 {
			t.Fatalf("resets=%d warms=%d", resets.Load(), warms.Load())
		}
	})

	t.Run("two simultaneous wakes share one check", func(t *testing.T) {
		node := new(wakeNode)
		var starts, resets atomic.Int32
		started := make(chan struct{})
		release := make(chan struct{})
		ops := wakeOps{
			disco: func(_ context.Context, _ wakeTarget) bool {
				if starts.Add(1) == 1 {
					close(started)
					<-release
					return false
				}
				return true
			},
			reset: func(context.Context) { resets.Add(1) },
			warm:  func(context.Context, wakeTarget) bool { return true },
		}
		done := make(chan struct{})
		go func() { node.recover(context.Background(), peers[:1], base, true, ops); close(done) }()
		<-started
		// A second waiter registers for the still-live first wave and exhausts its own budget. It must neither abort that wave nor start another one.
		waiter, stop := context.WithTimeout(context.Background(), 30*time.Millisecond)
		defer stop()
		node.recover(waiter, peers[:1], base, true, ops)
		if waiter.Err() != context.DeadlineExceeded {
			t.Fatal("overlapping wake should wait for the node-wide decision")
		}
		close(release)
		<-done
		node.cancelBackground()
		if resets.Load() != 1 || starts.Load() != 2 {
			t.Fatalf("resets=%d attempts=%d", resets.Load(), starts.Load())
		}
	})

	// The beat and the return to the front each tell the node of the same sleep, one after the other. The second
	// found the relays the first had dialed again a second into connecting, and sent them back to the start.
	t.Run("wakes one after the other dial the relays again once", func(t *testing.T) {
		node := new(wakeNode)
		var ahead atomic.Int64
		began := time.Now()
		node.clock = func() time.Time { return began.Add(time.Duration(ahead.Load())) }
		var resets atomic.Int32
		ops := wakeOps{
			disco: func(context.Context, wakeTarget) bool { return false },
			reset: func(context.Context) { resets.Add(1) },
			warm:  func(context.Context, wakeTarget) bool { return false },
		}
		wake := func(later time.Duration, want int32) {
			t.Helper()
			ahead.Store(int64(later))
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
			defer cancel()
			node.recover(ctx, peers[:1], base, true, ops)
			<-node.wave.DoChan("wake", func() (any, error) { return nil, nil }) // that wave is over
			node.cancelBackground()
			if got := resets.Load(); got != want {
				t.Fatalf("%s after the first wake: relays dialed again %d times, want %d", later, got, want)
			}
		}
		wake(0, 1)
		wake(time.Second, 1)
		wake(wakeResetEvery-time.Millisecond, 1)
		wake(wakeResetEvery+time.Second, 2)
		// A clock set back is no reason to leave a node without its relays.
		wake(-time.Hour, 3)
	})

	// …and when the first left the base answering, the second has nothing to do (FaroTsnetWoke, `slept` 2).
	t.Run("a wake that left the base answering is the wake of that sleep", func(t *testing.T) {
		for _, tc := range []struct {
			name      string
			preferred netip.Addr
			answers   bool
			want      bool
		}{
			{"the base answers", base, true, true},
			{"the base is silent", base, false, false},
			{"another machine answers and no base is known", netip.Addr{}, true, false},
		} {
			node := new(wakeNode)
			var ahead atomic.Int64
			began := time.Now()
			node.clock = func() time.Time { return began.Add(time.Duration(ahead.Load())) }
			ops := wakeOps{
				disco: func(context.Context, wakeTarget) bool { return true },
				reset: func(context.Context) {},
				warm:  func(context.Context, wakeTarget) bool { return tc.answers },
			}
			if node.warmedLately() {
				t.Fatal(tc.name, ": a node that was never woken counts as woken")
			}
			ctx, cancel := context.WithTimeout(context.Background(), 40*time.Millisecond)
			node.recover(ctx, peers, tc.preferred, true, ops)
			<-node.wave.DoChan("wake", func() (any, error) { return nil, nil }) // that wave is over
			cancel()
			node.cancelBackground()
			if got := node.warmedLately(); got != tc.want {
				t.Fatalf("%s: the same sleep needs no other wake = %v, want %v", tc.name, got, tc.want)
			}
			ahead.Store(int64(wakeSameSleep))
			if node.warmedLately() {
				t.Fatal(tc.name, ": a wake of two seconds ago was taken for this sleep's")
			}
			ahead.Store(-int64(time.Hour))
			if node.warmedLately() {
				t.Fatal(tc.name, ": with the clock set back, an earlier wake was taken for this sleep's")
			}
		}
	})

	t.Run("IPv6 destination and bounded historical fanout", func(t *testing.T) {
		pref6 := netip.MustParseAddr("fd7a:115c:a1e0::1")
		status := &ipnstate.Status{Peer: map[key.NodePublic]*ipnstate.PeerStatus{}}
		for i := 1; i <= 20; i++ {
			peer := &ipnstate.PeerStatus{TailscaleIPs: []netip.Addr{netip.AddrFrom4([4]byte{100, 64, 0, byte(i)})}, LastHandshake: time.Unix(int64(i), 0), Online: true}
			if i == 1 {
				peer.TailscaleIPs = append(peer.TailscaleIPs, pref6)
				peer.LastHandshake = time.Time{}
				peer.Online = false
			}
			status.Peer[key.NewNode().Public()] = peer
		}
		targets, complete := wakeCandidates(status, pref6)
		if complete || len(targets) != wakePeerLimit || targets[0].ip != pref6 {
			t.Fatalf("complete=%v count=%d first=%s", complete, len(targets), targets[0].ip)
		}
		if targets[1].handshake != time.Unix(20, 0) {
			t.Error("recent handshakes should be tried before stale peers")
		}
	})

	t.Run("a truncated sample cannot condemn all relays, even with a known base", func(t *testing.T) {
		for _, hint := range []netip.Addr{netip.Addr{}, base} {
			ctx, cancel := context.WithTimeout(context.Background(), 25*time.Millisecond)
			var resets atomic.Int32
			ops := wakeOps{disco: func(context.Context, wakeTarget) bool { return false }, warm: func(context.Context, wakeTarget) bool { return false }, reset: func(context.Context) { resets.Add(1) }}
			recoverWakePaths(ctx, ctx, peers, hint, false, ops)
			cancel()
			if resets.Load() != 0 {
				t.Fatal("reset from an incomplete sample", hint)
			}
		}
	})
}

// A socket iOS took while the app slept: what is sent on it is lost.
type lossyBind struct {
	wgconn.Bind
	lost atomic.Bool
}

func (b *lossyBind) Send(bufs [][]byte, ep wgconn.Endpoint, offset int) error {
	if b.lost.Load() {
		return syscall.ENOTCONN
	}
	return b.Bind.Send(bufs, ep, offset)
}

// What the wake asks of Tailscale's engine, asked of a WireGuard device the way that engine asks it.
type wakeDevice struct {
	dev   *device.Device
	marks atomic.Int32
}

func (e *wakeDevice) PeerByKey(k key.NodePublic) (wgint.Peer, bool) {
	p, ok := e.dev.LookupActivePeer(k.Raw32())
	if !ok {
		return wgint.Peer{}, false
	}
	return wgint.PeerOf(p), true
}

func (e *wakeDevice) MarkDevicePeerForHandshake(k key.NodePublic) {
	e.marks.Add(1)
	e.dev.ScheduleHandshakeOnUserSend(k.Raw32())
}

// The returns the iPhone's journal showed on 11 Dec 2026, with the pinned WireGuard itself and nothing simulated in
// it: a phone and a base over a network in memory. WireGuard sends one handshake and no other for RekeyTimeout
// (5 s); when that one is lost, or the base no longer holds the keys it made, nothing passes until then. The whole
// test runs inside one such wait: whatever passes in it, passes because the handshake began anew.
func TestFaroWakeRestartsHandshake(t *testing.T) {
	if !wgintPeerIsPointer {
		t.Fatal("wgint.Peer is no longer a *device.Peer and nothing else: a wake would restart no handshake")
	}
	phoneKey, baseKey := key.NewNode(), key.NewNode()
	phoneIP, baseIP := netip.MustParseAddr("1.0.0.1"), netip.MustParseAddr("1.0.0.2")
	binds := bindtest.NewChannelBinds()
	air := &lossyBind{Bind: binds[0]}
	// bindtest's two ends answer to the endpoints 1 and 2.
	only := func(peer key.NodePublic, ip netip.Addr, endpoint int) string {
		return fmt.Sprintf("replace_peers=true\npublic_key=%s\nprotocol_version=1\nreplace_allowed_ips=true\nallowed_ip=%s/32\nendpoint=127.0.0.1:%d\n",
			peer.UntypedHexString(), ip, endpoint)
	}
	config := func(own key.NodePrivate, peer string) string {
		return fmt.Sprintf("private_key=%s\nlisten_port=0\n%s", own.UntypedHexString(), peer)
	}
	phoneTun, baseTun := tuntest.NewChannelTUN(), tuntest.NewChannelTUN()
	phone := device.NewDevice(phoneTun.TUN(), air, device.NewLogger(device.LogLevelSilent, ""))
	defer phone.Close()
	base := device.NewDevice(baseTun.TUN(), binds[1], device.NewLogger(device.LogLevelSilent, ""))
	defer base.Close()
	onlyPhone := only(phoneKey.Public(), phoneIP, 2)
	for _, d := range []struct {
		dev    *device.Device
		config string
	}{{phone, config(phoneKey, only(baseKey.Public(), baseIP, 1))}, {base, config(baseKey, onlyPhone)}} {
		if err := d.dev.IpcSet(d.config); err != nil {
			t.Fatal(err)
		}
		if err := d.dev.Up(); err != nil {
			t.Fatal(err)
		}
	}

	// One packet from the phone's side of the tunnel, and whether it came out of the base's.
	packet := tuntest.Ping(baseIP, phoneIP)
	passes := func(within time.Duration) bool {
		t.Helper()
		select {
		case phoneTun.Outbound <- packet:
		case <-time.After(time.Second):
			t.Fatal("the phone's tunnel takes no packet")
		}
		select {
		case got := <-baseTun.Inbound:
			if !bytes.Equal(got, packet) {
				t.Fatal("another packet came out of the tunnel")
			}
			return true
		case <-time.After(within):
			return false
		}
	}
	// Packets that waited for a handshake come out behind it: none is left to pass for a later one.
	settle := func() {
		for {
			select {
			case <-baseTun.Inbound:
			case <-time.After(60 * time.Millisecond):
				return
			}
		}
	}
	ping := func(pings *int) func(context.Context) bool {
		return func(context.Context) bool { *pings++; return passes(400 * time.Millisecond) }
	}
	eng := &wakeDevice{dev: phone}
	target := wakeTarget{nodeKey: baseKey.Public(), ip: baseIP}
	node := new(wakeNode)
	var ahead atomic.Int64
	node.clock = func() time.Time { return time.Now().Round(0).Add(time.Duration(ahead.Load())) }
	peer, ok := eng.PeerByKey(target.nodeKey)
	if !ok || devicePeer(peer) == nil {
		t.Fatal("the phone's device does not hold the base")
	}
	if got, _ := phone.LookupActivePeer(target.nodeKey.Raw32()); devicePeer(peer) != got {
		t.Fatal("devicePeer read something else than the device's peer")
	}
	if restartHandshake(node, eng, key.NewNode().Public(), 0) {
		t.Fatal("restarted the handshake of a peer the device does not hold")
	}

	// The process runs again: WireGuard retries its handshake at once, into the sockets iOS took.
	air.lost.Store(true)
	lost := time.Now()
	if passes(150 * time.Millisecond) {
		t.Fatal("a packet passed through a socket that was gone")
	}
	air.lost.Store(false)
	// The sockets are bound again and the path answers. As before this fix: the engine is asked for a handshake
	// behind the next packet, and WireGuard, which sent one a moment ago, sends none.
	eng.MarkDevicePeerForHandshake(target.nodeKey)
	if passes(400 * time.Millisecond) {
		t.Fatal("WireGuard sent a second handshake inside RekeyTimeout by itself: this fix is no longer needed")
	}
	marks, pings := eng.marks.Load(), 0
	if !warmWakePeer(context.Background(), node, eng, target, ping(&pings)) {
		t.Fatal("no session with the base after a first handshake that was lost")
	}
	if pings != 1 || eng.marks.Load() != marks {
		t.Fatalf("keys that never were: pings=%d marks=%d, want the handshake begun anew before the first ping", pings, eng.marks.Load()-marks)
	}
	settle()
	if !passes(time.Second) || peer.LastHandshake().IsZero() {
		t.Fatal("the session does not carry the next packet")
	}

	// The base was restarted while the phone slept a moment: it holds none of the keys the phone has, which the
	// phone takes for good ones (they are seconds old).
	forget := func() {
		t.Helper()
		if err := base.IpcSet(onlyPhone); err != nil {
			t.Fatal(err)
		}
	}
	forget()
	ahead.Store(int64(10 * time.Second))
	if passes(300 * time.Millisecond) {
		t.Fatal("the base took a packet under keys it no longer holds")
	}
	marks, pings = eng.marks.Load(), 0
	if !warmWakePeer(context.Background(), node, eng, target, ping(&pings)) {
		t.Fatal("no session with a base that let go of its keys")
	}
	if pings != 2 || eng.marks.Load() != marks+1 {
		t.Fatalf("keys that look good: pings=%d marks=%d, want one try under them and the handshake begun anew behind it", pings, eng.marks.Load()-marks)
	}
	settle()

	// A slow link: the base answers under the keys the phone has, later than a ping waits. Those keys are good, and
	// beginning anew would only put one more round trip before the next packet.
	ahead.Add(int64(wakeRestartEvery))
	shaken := peer.LastHandshake()
	late := func(context.Context) bool {
		back := tuntest.Ping(phoneIP, baseIP)
		baseTun.Outbound <- back
		select {
		case <-phoneTun.Inbound:
		case <-time.After(time.Second):
			t.Fatal("nothing came back from the base over a session that is up")
		}
		return false
	}
	if warmWakePeer(context.Background(), node, eng, target, late) {
		t.Fatal("a ping that got no answer in its time counted as answered")
	}
	if !passes(time.Second) || peer.LastHandshake() != shaken {
		t.Fatal("the handshake began anew under keys the base does answer to")
	}

	// Three minutes away by the wall clock. WireGuard's own clock stood still with the process, and it would send
	// under the keys from before, which the base (here, as after RejectAfterTime) does not take.
	forget()
	ahead.Store(int64(3 * time.Minute))
	marks, pings = eng.marks.Load(), 0
	if !warmWakePeer(context.Background(), node, eng, target, ping(&pings)) {
		t.Fatal("no session with the base after three minutes away")
	}
	if pings != 1 || eng.marks.Load() != marks {
		t.Fatalf("keys three minutes old: pings=%d marks=%d, want the handshake begun anew before the first ping", pings, eng.marks.Load()-marks)
	}
	settle()

	// A handshake begun anew is given its time: over a slow path its answer is still on the way.
	if restartHandshake(node, eng, target.nodeKey, 0) {
		t.Fatal("began the handshake anew twice in a row")
	}
	ahead.Add(int64(wakeRestartEvery))
	if !restartHandshake(node, eng, target.nodeKey, 0) || !passes(time.Second) {
		t.Fatal("the handshake does not begin anew once the last one had its time")
	}
	if since := time.Since(lost); since >= device.RekeyTimeout {
		t.Fatalf("the test took %s: past RekeyTimeout WireGuard retries by itself, and this proved nothing", since)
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
