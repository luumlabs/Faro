// Package wake tells a phone's tailnet node that its process runs again, and
// readies the session with the base before anything is dialed through it. Both
// phones use it: the iPhone's node through native/ios/tailscalekit/faro_rebind.go,
// Android's from ../androidclient.
//
// The system suspends the app that embeds the node, and iOS may take its
// sockets while it sleeps. The node never finds out by itself: the check other
// systems make (netmon looking at the clock for a jump) is switched off on
// phones. Until something tells it, everything dialed through it hangs.
//
// After a suspension or a network switch, three traps in magicsock +
// wireguard-go + gvisor otherwise keep the first dial waiting for seconds:
//
//  1. Unconditionally tearing down DERP (`break-derp-conns`) before probing
//     destroys a live DERP relay right when Disco needs DERP to send
//     CallMeMaybe and punch direct UDP, forcing a 300–500 ms TCP+TLS DERP
//     reconnect on every wake. Instead we rebind + restun first, probe
//     PingDisco (240 ms), preserving DERP whenever a live route answers.
//  2. Go's monotonic clock stands still while the phone sleeps, so past
//     ~3–5 min away the base has expired the WireGuard session while the phone
//     still believes `time.Since(keypair.created) < RejectAfterTime`. In
//     wireguard-go, `MarkDevicePeerForHandshake` (`ScheduleHandshakeOnUserSend`)
//     still encrypts the FIRST outbound packet under the dead pre-sleep keypair
//     and only sends HandshakeInitiation in `keepKeyFreshSending()` right
//     behind it. If gvisor's TCP SYN is that first packet, the base drops the
//     SYN and gvisor stalls 1 s / 2 s on TCP SYN RTO — or 5 s on RekeyTimeout
//     if the handshake fired before Disco had a working path.
//     Warming the peer inline with `PingTSMP` (a quick initial ping to trigger
//     the handshake on the verified Disco path, followed immediately by a
//     second `PingTSMP` that rides the new session key) finishes the WireGuard
//     rekey BEFORE the wake is over, so the first TCP SYN dialed after it
//     succeeds on try 1 in milliseconds.
//  3. WireGuard's own timers come due the instant the process runs again,
//     before anything here: a handshake it retries then goes into the sockets
//     iOS closed (30 of 38 returns in an iPhone's journal), and for
//     `RekeyTimeout` (5 s) after it WireGuard sends no other, whatever asks
//     (`SendHandshakeInitiation`; `ScheduleHandshakeOnUserSend` keeps to it
//     too). With keys the base no longer takes, nothing passes until then. So
//     once Disco has shown that the path answers, a peer whose keys are that
//     old begins its handshake anew at once (`restartHandshake`: wireguard-go's
//     own `ExpireCurrentKeypairs`, which also clears that wait), and so does one
//     whose session stays silent over a path that answers.
//
// Whoever wakes the node may do it twice for one sleep, one right behind the
// other. The second has nothing to do when the first left the base answering
// (`WarmedLately`): binding the sockets again throws away the path just found.
// When the first found no path and dialed the relays again, the second would
// find them on their way up and send them back to the start, a second lost on a
// slow link: `mayReset` keeps that to once in `wakeResetEvery`.
package wake

import (
	"context"
	"net/netip"
	"reflect"
	"slices"
	"sync"
	"time"
	"unsafe"

	"github.com/tailscale/wireguard-go/device"
	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tailcfg"
	"tailscale.com/tsd"
	"tailscale.com/types/key"
	"tailscale.com/util/singleflight"
	"tailscale.com/wgengine/wgint"
)

func pingOK(pr *ipnstate.PingResult, err error) bool {
	return err == nil && pr != nil && pr.Err == ""
}

// warmPeerTSMP sends TSMP pings to a peer warmWakePeer has readied: the first
// packet triggers WireGuard's HandshakeInitiation (and already answers when
// the pre-sleep keypair is still valid on the base); if the pre-sleep keypair
// expired there, the follow-up TSMP ping rides the freshly established
// session key as soon as the 1-RTT Noise handshake completes.
func warmPeerTSMP(ctx context.Context, lc *local.Client, ip netip.Addr) bool {
	budgets := []time.Duration{75 * time.Millisecond, 150 * time.Millisecond, 220 * time.Millisecond}
	for i, d := range budgets {
		if i > 0 {
			if !wakeDelay(ctx, 20*time.Millisecond) {
				return false
			}
		}
		pctx, cancel := context.WithTimeout(ctx, d)
		pr, err := lc.Ping(pctx, ip, tailcfg.PingTSMP)
		cancel()
		if pingOK(pr, err) {
			return true
		}
	}
	return false
}

const (
	// Keys this old are asked for again by WireGuard itself, and a minute later
	// the other end takes nothing under them (device.RejectAfterTime).
	wakeKeysOld = device.RekeyAfterTime
	// A handshake begun anew is left this long to finish before another may
	// begin: over a slow path its answer is still on the way.
	wakeRestartEvery = 2 * time.Second
	// Relays dialed again are left this long to come up.
	wakeResetEvery = 4 * time.Second
	// How long ago a wake may have left the base answering for another of the
	// same sleep to have nothing to do. The iPhone's app takes a longer gap for
	// a new sleep (TailnetController.suspendGap).
	wakeSameSleep = 2 * time.Second
)

// wgint.Peer is Tailscale's own wrapper around the device's peer: that pointer
// and nothing else. Looked at once, here; TestWakeRestartsHandshake fails if
// the pinned core ever keeps it another way, and a node built anyway restarts
// nothing instead of reading the wrong memory.
var wgintPeerIsPointer = func() bool {
	t := reflect.TypeFor[wgint.Peer]()
	return t.Kind() == reflect.Struct && t.NumField() == 1 && t.Field(0).Type == reflect.TypeFor[*device.Peer]()
}()

func devicePeer(p wgint.Peer) *device.Peer {
	if !wgintPeerIsPointer || !p.IsValid() {
		return nil
	}
	return *(**device.Peer)(unsafe.Pointer(&p))
}

// The engine, for what a wake needs of it.
type wakeEngine interface {
	PeerByKey(key.NodePublic) (wgint.Peer, bool)
	MarkDevicePeerForHandshake(key.NodePublic)
}

// restartHandshake lets the handshake with a peer begin anew behind its next
// packet, without the wait WireGuard keeps after one it sent (RekeyTimeout):
// the one it retried by itself as the process ran again went into sockets iOS
// had closed. Only for a peer whose last handshake is `olderThan` old or
// older (0: whatever its age), and once in wakeRestartEvery. Reports whether
// it did.
//
// The caller has seen the path answer (Disco): the handshake that follows is
// not spent on a path that is not there.
func restartHandshake(n *Node, eng wakeEngine, k key.NodePublic, olderThan time.Duration) bool {
	p, ok := eng.PeerByKey(k)
	if !ok {
		// The device holds no such peer: the first packet makes one, and a new
		// peer may shake hands at once.
		return false
	}
	now := n.wall()
	if last := p.LastHandshake(); olderThan > 0 && !last.IsZero() {
		// A clock set back says nothing of their age: they count as old.
		if age := now.Sub(last); age >= 0 && age < olderThan {
			return false
		}
	}
	peer := devicePeer(p)
	if peer == nil || !n.mayRestart(k, now) {
		return false
	}
	peer.ExpireCurrentKeypairs()
	return true
}

// warmWakePeer gets the session with a peer whose path just answered to carry
// a packet both ways (`ping`) before the wake is over, so that what is dialed
// next is not the packet that finds the keys dead. `eng` is nil on a node with
// no engine to ask.
func warmWakePeer(ctx context.Context, n *Node, eng wakeEngine, t wakeTarget, ping func(context.Context) bool) bool {
	if eng == nil {
		return ping(ctx)
	}
	// Keys the base no longer takes: a ping under them is dropped, and the
	// handshake behind it may be one WireGuard does not send yet.
	began := restartHandshake(n, eng, t.nodeKey, wakeKeysOld)
	if !began {
		eng.MarkDevicePeerForHandshake(t.nodeKey)
	}
	heard := heardFrom(eng, t.nodeKey)
	if ping(ctx) {
		return true
	}
	if began || heardFrom(eng, t.nodeKey) != heard {
		// Begun anew already; or the base does answer under these keys, later
		// than a ping waits (a slow link): they are good, and stay.
		return false
	}
	// The path answers and nothing came back over the session, under keys that
	// looked good: the base let go of them (it restarted), or the handshake
	// asked for above waits out RekeyTimeout.
	return restartHandshake(n, eng, t.nodeKey, 0) && ping(ctx)
}

// heardFrom is how much has come from a peer over its session, handshakes
// included; 0 for one the device does not hold.
func heardFrom(eng wakeEngine, k key.NodePublic) uint64 {
	p, ok := eng.PeerByKey(k)
	if !ok {
		return 0
	}
	return p.RxBytes()
}

// Wake tells the node behind `lc` and `sys` that the process runs again. Without
// `slept` it only looks at its sockets. After a sleep, or a change of network
// path, it also finds its paths anew and readies the sessions it had, the one
// with `base` (the address the app last dialed, if it is known) before any other.
func (n *Node) Wake(ctx context.Context, lc *local.Client, sys *tsd.System, base netip.Addr, slept bool) error {
	ctx, cancel := context.WithTimeout(ctx, 2*time.Second)
	defer cancel()
	if slept && sys != nil {
		if mon, ok := sys.NetMon.GetOK(); ok {
			mon.Poll()
		}
	}
	for _, action := range []string{"rebind", "restun"} {
		if err := lc.DebugAction(ctx, action); err != nil {
			return err
		}
	}
	if !slept {
		return nil
	}
	st, err := lc.Status(ctx)
	if err != nil {
		return err
	}
	peers, complete := wakeCandidates(st, base)
	if len(peers) == 0 {
		return nil
	}
	var engine wakeEngine
	if sys != nil {
		if eng, ok := sys.Engine.GetOK(); ok {
			engine = eng
		}
	}
	ops := wakeOps{
		disco: func(dctx context.Context, t wakeTarget) bool {
			pr, err := lc.Ping(dctx, t.ip, tailcfg.PingDisco)
			return pingOK(pr, err)
		},
		warm: func(ctx context.Context, t wakeTarget) bool {
			return warmWakePeer(ctx, n, engine, t, func(ctx context.Context) bool { return warmPeerTSMP(ctx, lc, t.ip) })
		},
		reset: func(bctx context.Context) {
			_ = lc.DebugAction(bctx, "break-derp-conns")
			_ = lc.DebugAction(bctx, "restun")
		},
	}
	n.recover(ctx, peers, base, complete, ops)
	return nil
}

const wakePeerLimit = 8

type wakeTarget struct {
	nodeKey   key.NodePublic
	ip        netip.Addr
	online    bool
	handshake time.Time
}

type wakeOps struct {
	disco func(context.Context, wakeTarget) bool
	warm  func(context.Context, wakeTarget) bool
	reset func(context.Context)
}

// Node is what one tailnet node remembers from a wake to the next. The zero
// value belongs to a node that was never woken.
type Node struct {
	wave             singleflight.Group[string, any]
	cancelBackground context.CancelFunc // owned by the active wave

	mu        sync.Mutex
	restarted map[key.NodePublic]time.Time // by the wall clock: when each peer's handshake last began anew
	reset     time.Time                    // by the wall clock: when the relays were last dialed again
	warmed    time.Time                    // by the wall clock: when a wake last left the base answering
	clock     func() time.Time             // nil but in a test
}

// wall is the time by the wall clock alone. Go's other clock stands still while
// the phone sleeps: two readings of it across a sleep can be a second apart when
// minutes went by.
func (n *Node) wall() time.Time {
	if n.clock != nil {
		return n.clock()
	}
	return time.Now().Round(0)
}

// between reports whether `now` is less than `every` after `last`, by the wall
// clock. A clock set back is no reason to wait.
func between(last, now time.Time, every time.Duration) bool {
	since := now.Sub(last)
	return !last.IsZero() && since >= 0 && since < every
}

// mayRestart reports whether the handshake with k may begin anew now, and
// notes that it does.
func (n *Node) mayRestart(k key.NodePublic, now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if between(n.restarted[k], now, wakeRestartEvery) {
		return false
	}
	for other, at := range n.restarted {
		if !between(at, now, time.Minute) {
			delete(n.restarted, other)
		}
	}
	if n.restarted == nil {
		n.restarted = map[key.NodePublic]time.Time{}
	}
	n.restarted[k] = now
	return true
}

// mayReset reports whether the relays may be dialed again now, and notes that
// they are.
func (n *Node) mayReset(now time.Time) bool {
	n.mu.Lock()
	defer n.mu.Unlock()
	if between(n.reset, now, wakeResetEvery) {
		return false
	}
	n.reset = now
	return true
}

// WarmedLately reports whether a wake left the base answering a moment ago.
func (n *Node) WarmedLately() bool {
	now := n.wall()
	n.mu.Lock()
	defer n.mu.Unlock()
	return between(n.warmed, now, wakeSameSleep)
}

// The actual destination can use IPv6 even when status lists IPv4 first. The last
// successful TCP destination is a hint, never evidence that some other peer is down.
func wakeCandidates(st *ipnstate.Status, preferred netip.Addr) ([]wakeTarget, bool) {
	var peers []wakeTarget
	for k, p := range st.Peer {
		if p == nil || len(p.TailscaleIPs) == 0 {
			continue
		}
		t := wakeTarget{nodeKey: k, ip: p.TailscaleIPs[0], online: p.Online, handshake: p.LastHandshake}
		if preferred.IsValid() && slices.Contains(p.TailscaleIPs, preferred) {
			t.ip = preferred
			peers = append(peers, t)
			continue
		}
		if p.LastHandshake.IsZero() {
			continue
		}
		peers = append(peers, t)
	}
	slices.SortFunc(peers, func(a, b wakeTarget) int {
		if (a.ip == preferred) != (b.ip == preferred) {
			if a.ip == preferred {
				return -1
			}
			return 1
		}
		if a.online != b.online {
			if a.online {
				return -1
			}
			return 1
		}
		if d := b.handshake.Compare(a.handshake); d != 0 {
			return d
		}
		return a.ip.Compare(b.ip)
	})
	return peers[:min(len(peers), wakePeerLimit)], len(peers) <= wakePeerLimit
}

func wakeDelay(ctx context.Context, delay time.Duration) bool {
	select {
	case <-ctx.Done():
		return false
	case <-time.After(delay):
		return true
	}
}

// Probe the same relay generation concurrently. A confirmed preferred destination
// can proceed immediately, without waiting for an unrelated offline machine.
func probeWakePeers(ctx context.Context, peers []wakeTarget, preferred netip.Addr, budget time.Duration, ping func(context.Context, wakeTarget) bool) []wakeTarget {
	round, stop := context.WithTimeout(ctx, budget)
	defer stop()
	type result struct {
		peer wakeTarget
		ok   bool
	}
	ch := make(chan result, len(peers))
	for _, peer := range peers {
		go func() { ch <- result{peer, ping(round, peer)} }()
	}
	var up []wakeTarget
	for range peers {
		var r result
		select {
		case r = <-ch:
		case <-round.Done():
			// If the timer and a buffered answer are ready together Go can select either.
			// Drain completed probes before drawing any node-wide conclusion.
			select {
			case r = <-ch:
			default:
				return up
			}
		}
		if r.ok {
			if r.peer.ip == preferred {
				return []wakeTarget{r.peer}
			}
			up = append(up, r.peer)
		}
	}
	return up
}

func forWakePeers(peers []wakeTarget, f func(wakeTarget)) {
	var wg sync.WaitGroup
	for _, peer := range peers {
		wg.Go(func() { f(peer) })
	}
	wg.Wait()
}

func (n *Node) recover(ctx context.Context, peers []wakeTarget, preferred netip.Addr, complete bool, ops wakeOps) {
	// Wakes can overlap at the C boundary when Swift stopped waiting for an old one.
	// Share the decision about the global relay. Later waves replace old background probes.
	done := n.wave.DoChan("wake", func() (any, error) {
		if n.cancelBackground != nil {
			n.cancelBackground()
		}
		bg, cancelBackground := context.WithTimeout(context.Background(), 950*time.Millisecond+2500*time.Millisecond)
		n.cancelBackground = cancelBackground
		// The relays the wake before this one dialed again are still coming up.
		reset := ops.reset
		ops.reset = func(ctx context.Context) {
			if n.mayReset(n.wall()) {
				reset(ctx)
			}
		}
		// The base is the one the app dials: with it answering, this sleep is over.
		warm := ops.warm
		ops.warm = func(ctx context.Context, t wakeTarget) bool {
			ok := warm(ctx, t)
			if ok && t.ip == preferred {
				now := n.wall()
				n.mu.Lock()
				n.warmed = now
				n.mu.Unlock()
			}
			return ok
		}
		recoverWakePaths(ctx, bg, peers, preferred, complete, ops)
		return nil, nil
	})
	select {
	case <-done:
	case <-ctx.Done():
	}
}

func recoverWakePaths(ctx, bg context.Context, peers []wakeTarget, preferred netip.Addr, complete bool, ops wakeOps) {
	inline, cancel := context.WithTimeout(ctx, 950*time.Millisecond)
	defer cancel()
	up := probeWakePeers(inline, peers, preferred, 240*time.Millisecond, ops.disco)
	if inline.Err() != nil {
		return
	}
	if len(up) == 0 && complete {
		bctx, bcancel := context.WithTimeout(inline, 500*time.Millisecond)
		ops.reset(bctx)
		bcancel()
	}
	targets := up
	if len(up) == 0 {
		targets = peers
	}
	primaryMissing := preferred.IsValid() && peers[0].ip == preferred && !slices.ContainsFunc(up, func(t wakeTarget) bool { return t.ip == preferred })
	if primaryMissing {
		targets = []wakeTarget{peers[0]}
	}
	forWakePeers(targets, func(t wakeTarget) {
		verified := slices.ContainsFunc(up, func(p wakeTarget) bool { return p.ip == t.ip })
		try := func(budget context.Context, delay time.Duration) bool {
			for !verified && budget.Err() == nil {
				pctx, pcancel := context.WithTimeout(budget, 200*time.Millisecond)
				verified = ops.disco(pctx, t)
				pcancel()
				if !verified && !wakeDelay(budget, delay) {
					return false
				}
			}
			return verified && budget.Err() == nil && ops.warm(budget, t)
		}
		if !try(inline, 35*time.Millisecond) && bg.Err() == nil {
			go func() {
				budget, stop := context.WithTimeout(bg, 2500*time.Millisecond)
				defer stop()
				try(budget, 50*time.Millisecond)
			}()
		}
	})
}
