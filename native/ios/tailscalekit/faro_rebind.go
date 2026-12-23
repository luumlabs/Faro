// Added to libtailscale (package main of the c-archive) by
// native/ios/build-tailscalekit.sh before it builds TailscaleKit.framework:
// what the app says to its node, by handle.
//
// FaroTsnetWoke lets the app say «I am back» after iOS suspended it. What the
// node does then, and why, is in faro/tsnet/wake, which Android's node uses too.

package main

// #include <errno.h>
import "C"

import (
	"context"
	"net"
	"net/netip"
	"time"

	"faro/tsnet/wake"
	"tailscale.com/ipn"
)

// Release the virtual interface reader before tsnet.Close waits for gVisor's
// packet injection workers. Those workers can be parked on a full tunnel queue
// after iOS suspension. The owner calls this only once a node is being retired.
//
//export FaroTsnetPrepareForClose
func FaroTsnetPrepareForClose(sd C.int) {
	s := getServer(sd)
	if s == nil {
		return
	}
	sys := s.s.Sys()
	if sys == nil {
		return
	}
	if tun, ok := sys.Tun.GetOK(); ok {
		_ = tun.Close()
	}
}

// Only the local engine's terminal state is conclusive. Missing handles, a
// starting node and a silent peer all need the ordinary recovery checks.
//
//export FaroTsnetEngineClosed
func FaroTsnetEngineClosed(sd C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return 0
	}
	sys := s.s.Sys()
	if sys == nil {
		return 0
	}
	if engine, ok := sys.Engine.GetOK(); ok {
		select {
		case <-engine.Done():
			return 1
		default:
		}
	}
	return 0
}

// Refresh the control session on the existing node after a verified application-level
// outage. Empty Start options reuse the current profile, node key, control URL and
// preferences. A local API request is bounded and cannot initiate interactive login.
// The old engine, its sockets and its state directory never change ownership.
//
//export FaroTsnetRefreshControl
func FaroTsnetRefreshControl(sd C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return C.EBADF
	}
	lc, err := s.s.LocalClient()
	if err != nil {
		return C.EIO
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2500*time.Millisecond)
	defer cancel()
	st, err := lc.StatusWithoutPeers(ctx)
	if err != nil || st.BackendState != ipn.Running.String() {
		return C.EAGAIN
	}
	if err := lc.Start(ctx, ipn.Options{}); err != nil {
		return C.EIO
	}
	return 0
}

// FaroTsnetWoke tells the node that the process runs again. `slept`: 0, it only
// looks at its sockets; 1, it slept, or the network path changed: it also finds
// its paths anew and readies the sessions it had; 2, as 1 for a sleep it may
// have been told of a moment ago: the app's beat sees the gap as the process runs
// again, and then the scene comes to the front.
//
//export FaroTsnetWoke
func FaroTsnetWoke(sd C.int, slept C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return C.EBADF
	}
	state, base := wakeState(sd, s)
	if state == nil {
		return C.EBADF
	}
	if slept == 2 && state.WarmedLately() {
		return 0
	}
	lc, err := s.s.LocalClient()
	if err != nil {
		return s.recErr(err)
	}
	if err := state.Wake(context.Background(), lc, s.s.Sys(), base, slept != 0); err != nil {
		return s.recErr(err)
	}
	return 0
}

// Each native handle has its own last successful application dial. A late dial from a
// stopped node cannot record a destination on its replacement. Never store it on disk.
var wakeNodes = map[C.int]*wakeNode{}

type wakeNode struct {
	wake.Node
	base netip.Addr // protected by libtailscale's servers.mu
}

func wakeState(sd C.int, s *server) (*wakeNode, netip.Addr) {
	servers.mu.Lock()
	defer servers.mu.Unlock()
	if servers.m[sd] != s {
		return nil, netip.Addr{}
	}
	for handle := range wakeNodes {
		if servers.m[handle] == nil {
			delete(wakeNodes, handle)
		}
	}
	n := wakeNodes[sd]
	if n == nil {
		n = &wakeNode{}
		wakeNodes[sd] = n
	}
	return n, n.base
}

func rememberWakePeer(sd C.int, s *server, addr net.Addr) {
	if addr == nil {
		return
	}
	ip, err := netip.ParseAddrPort(addr.String())
	if err != nil {
		return
	}
	state, _ := wakeState(sd, s)
	if state == nil {
		return
	}
	servers.mu.Lock()
	defer servers.mu.Unlock()
	if servers.m[sd] == s {
		state.base = ip.Addr().Unmap()
	}
}

// FaroTsnetDialTimeout is tailscale_dial with a limit. That one dials without
// any: what stalls stays alive across the app's retries until it connects late,
// a socket nobody waits for.
//
//export FaroTsnetDialTimeout
func FaroTsnetDialTimeout(sd C.int, network, addr *C.char, timeoutMs C.int, connOut *C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return C.EBADF
	}
	ms := time.Duration(timeoutMs) * time.Millisecond
	if ms <= 0 {
		ms = 4000 * time.Millisecond
	}
	ctx, cancel := context.WithTimeout(context.Background(), ms)
	defer cancel()
	netConn, err := s.s.Dial(ctx, C.GoString(network), C.GoString(addr))
	if err != nil {
		return s.recErr(err)
	}
	s.started = true
	if err := newConn(s, netConn, connOut); err != nil {
		_ = netConn.Close()
		return s.recErr(err)
	}
	rememberWakePeer(sd, s, netConn.RemoteAddr())
	return 0
}

//export FaroTsnetPoll
func FaroTsnetPoll(sd C.int) C.int {
	s := getServer(sd)
	if s == nil {
		return C.EBADF
	}
	sys := s.s.Sys()
	if sys == nil {
		return 0
	}
	if mon, ok := sys.NetMon.GetOK(); ok {
		mon.Poll()
	}
	return 0
}
