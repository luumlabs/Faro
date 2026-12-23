package androidclient

import (
	"context"
	"errors"
	"net"
	"net/netip"
	"strconv"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"faro/tsnet/wake"
	"tailscale.com/client/local"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/tsd"
	"tailscale.com/tsnet"
)

type Status struct {
	State    string       `json:"state"`
	AuthURL  string       `json:"authURL,omitempty"`
	DNSName  string       `json:"dnsName,omitempty"`
	IPs      []netip.Addr `json:"ips,omitempty"`
	Hostname string       `json:"hostname,omitempty"`
}

type Node struct {
	mu        sync.Mutex
	revision  atomic.Int64
	change    *serverChange
	failed    bool
	owner     int64
	stops     uint64
	early     *wakeProbe
	server    *tsnet.Server
	local     *local.Client
	forwards  map[string]*forward
	base      netip.Addr // what the last forward leads to: whom a wake readies first
	wakes     *wake.Node // one for each server
	directory string
	lastLogin time.Time

	// A newer Activity can inherit this pending open if only destroys have queued behind it.
	openForNextOwner *serverChange
}

func (node *Node) Status() (Status, error) {
	node.mu.Lock()
	defer node.mu.Unlock()
	if node.change != nil && !node.change.opening {
		return Status{State: "stopped"}, nil
	}
	if node.failed {
		return Status{State: "error"}, nil
	}
	if node.change != nil {
		return Status{State: "starting"}, nil
	}
	if node.local == nil {
		return Status{State: "stopped"}, nil
	}
	ctx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
	defer cancel()
	info, err := node.local.StatusWithoutPeers(ctx)
	if err != nil {
		return Status{}, err
	}
	switch info.BackendState {
	case ipn.Running.String():
		s := Status{State: "running", IPs: info.TailscaleIPs}
		if info.Self != nil {
			s.Hostname = info.Self.HostName
			s.DNSName = strings.TrimSuffix(info.Self.DNSName, ".")
		}
		return s, nil
	case ipn.Stopped.String():
		node.failed = true
		return Status{State: "error"}, nil
	case ipn.NeedsMachineAuth.String():
		return Status{State: "needsMachineAuth"}, nil
	case ipn.NeedsLogin.String():
		if info.AuthURL != "" {
			return Status{State: "needsLogin", AuthURL: info.AuthURL}, nil
		}
		if time.Since(node.lastLogin) > 10*time.Second {
			node.lastLogin = time.Now()
			_ = node.local.StartLoginInteractive(ctx)
		}
	}
	return Status{State: "starting"}, nil
}

func peerAddress(s *ipnstate.Status, host string) (netip.Addr, error) {
	if s.Self == nil || s.Self.UserID == 0 {
		return netip.Addr{}, errPeer
	}
	name := strings.TrimSuffix(strings.ToLower(host), ".")
	ip, _ := netip.ParseAddr(name)
	var found netip.Addr
	for _, peer := range s.Peer {
		if peer == nil || peer.UserID != s.Self.UserID || (peer.Tags != nil && peer.Tags.Len() != 0) || len(peer.TailscaleIPs) == 0 {
			continue
		}
		matches := name != "" && (strings.EqualFold(name, strings.TrimSuffix(peer.DNSName, ".")) || strings.EqualFold(name, peer.HostName))
		for _, addr := range peer.TailscaleIPs {
			if addr == ip {
				matches = true
			}
		}
		if !matches {
			continue
		}
		if found.IsValid() {
			return netip.Addr{}, errPeer
		}
		found = peer.TailscaleIPs[0]
	}
	if !found.IsValid() {
		return found, errPeer
	}
	return found, nil
}

type ConnectOptions struct {
	Host        string `json:"host"`
	Port        int    `json:"port"`
	Reset       bool   `json:"reset"`
	CheckTunnel bool   `json:"checkTunnel"`
	ReplacePort int    `json:"replacePort"`
	Revision    int64  `json:"revision"`
	LongWake    bool   `json:"longWake"`
	QueuedMs    int64  `json:"queuedMs"`
}

// Android can leave the foreground or change networks while the worker is waiting for a probe.
func (node *Node) SetRevision(revision int64) { node.revision.Store(revision) }

func (node *Node) Connect(opts ConnectOptions) (map[string]any, error) {
	ctx := context.Background()
	if opts.CheckTunnel {
		const budgetMs int64 = 25_000
		var cancel context.CancelFunc
		remaining := budgetMs - min(max(opts.QueuedMs, 0), budgetMs)
		ctx, cancel = context.WithTimeout(ctx, time.Duration(remaining)*time.Millisecond)
		defer cancel()
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if err := ctx.Err(); err != nil {
		return nil, err
	}
	if node.change != nil || node.failed || node.local == nil || opts.Port < 1 || opts.Port > 65535 || len(opts.Host) > 253 || opts.Host == "" {
		return nil, errPeer
	}
	f, err := node.forwardFor(ctx, opts.Host, opts.Port, opts.CheckTunnel || opts.Reset)
	if err != nil {
		return nil, err
	}
	if opts.CheckTunnel {
		stops := node.stops
		current := func() bool { return ctx.Err() == nil && stops == node.stops && opts.Revision == node.revision.Load() }
		firstSilent := node.early.silent(ctx, f, opts.Revision)
		probe := func(limit time.Duration) bool { return f.probe(ctx, limit) }
		if needsReopen(firstSilent, probe, node.busy, func() { node.refreshControl(ctx) }, current) {
			if err := node.reopen(ctx); err != nil {
				return nil, err
			}
			f, err = node.forwardFor(ctx, opts.Host, opts.Port, true)
			if err != nil {
				return nil, err
			}
		} else {
			f.stale.Store(true)
		}
		if !current() {
			if err := ctx.Err(); err != nil {
				return nil, err
			}
			return nil, errors.New("mobile network changed during check")
		}
	} else if opts.Reset {
		f.reset()
		// Binding again right behind a wake that left the base answering would throw away the path it found.
		if !node.wakes.WarmedLately() {
			node.ready(ctx)
		}
	}
	endpoint, err := f.endpoint(opts.ReplacePort)
	if err == nil && opts.LongWake && !opts.CheckTunnel && opts.ReplacePort == 0 && node.early == nil {
		node.early = prepareProbe(f, opts.Revision)
	}
	return endpoint, err
}

func (node *Node) forwardFor(parent context.Context, host string, port int, checkPeer bool) (*forward, error) {
	key := net.JoinHostPort(strings.ToLower(host), strconv.Itoa(port))
	existing := node.forwards[key]
	if existing != nil && !existing.stale.Load() && !checkPeer {
		return existing, nil
	}
	ctx, cancel := context.WithTimeout(parent, 4*time.Second)
	defer cancel()
	status, err := node.local.Status(ctx)
	if err != nil {
		return nil, err
	}
	if status.BackendState != ipn.Running.String() {
		return nil, errPeer
	}
	addr, err := peerAddress(status, host)
	address := net.JoinHostPort(addr.String(), strconv.Itoa(port))
	if existing != nil {
		if err == nil && existing.target.Host == address {
			return existing, nil
		}
		existing.close()
		delete(node.forwards, key)
	}
	if err != nil {
		return nil, err
	}
	if len(node.forwards) >= 8 {
		return nil, errors.New("too many mobile forwarders")
	}
	f, err := openForward(address, node.server.Dial, net.Listen)
	if err != nil {
		return nil, err
	}
	node.forwards[key], node.base = f, addr
	return f, nil
}

func (node *Node) busy() bool {
	for _, f := range node.forwards {
		if f.busy() {
			return true
		}
	}
	return false
}

func (node *Node) refreshControl(parent context.Context) {
	ctx, cancel := context.WithTimeout(parent, 2500*time.Millisecond)
	defer cancel()
	status, err := node.local.StatusWithoutPeers(ctx)
	if err == nil && status.BackendState == ipn.Running.String() && node.local.Start(ctx, ipn.Options{}) == nil {
		node.ready(parent)
	}
}

func (node *Node) reopen(parent context.Context) error {
	// Reuse the paired identity exactly as on an ordinary start. Only logout removes its directory.
	dir, hostname, control := node.directory, node.server.Hostname, node.server.ControlURL
	stops := node.stops
	change := node.open(dir, hostname, control)
	if err := node.waitForOpen(parent, change, false); err != nil {
		return err
	}
	if node.local == nil || stops != node.stops {
		return errPeer
	}
	ctx, cancel := context.WithTimeout(parent, 5*time.Second)
	defer cancel()
	watcher, err := node.local.WatchIPNBus(ctx, ipn.NotifyInitialState)
	if err != nil {
		return err
	}
	defer watcher.Close()
	for {
		n, err := watcher.Next()
		if err != nil {
			return err
		}
		if n.ErrMessage != nil {
			node.failed = true
			return errPeer
		}
		if n.State != nil && *n.State == ipn.Running {
			return nil
		}
	}
}

func (node *Node) Wake() {
	node.mu.Lock()
	defer node.mu.Unlock()
	if node.change != nil {
		return
	}
	node.cancelProbe()
	for key, f := range node.forwards {
		if !f.busy() {
			f.close()
			delete(node.forwards, key)
			continue
		}
		f.reset()
	}
	node.ready(context.Background())
}

// ready has the node find its way to the base anew (package wake).
func (node *Node) ready(ctx context.Context) {
	if node.local == nil {
		return
	}
	var sys *tsd.System
	if node.server != nil {
		sys = node.server.Sys()
	}
	_ = node.wakes.Wake(ctx, node.local, sys, node.base, true)
}
