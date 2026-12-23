package androidclient

import (
	"context"
	"net"
	"net/http"
	"time"
)

// Dial the same peer as the forwarder. Its local proxy can produce a 502 all by itself.
func (f *forward) probe(parent context.Context, timeout time.Duration) bool {
	ctx, cancel := context.WithTimeout(parent, timeout)
	defer cancel()
	return f.probeContext(ctx)
}

func (f *forward) probeContext(ctx context.Context) bool {
	url := *f.target
	url.Path = "/api/health"
	req, err := http.NewRequestWithContext(ctx, http.MethodHead, url.String(), nil)
	if err != nil {
		return false
	}
	dial := func(ctx context.Context, _, _ string) (net.Conn, error) { return f.dial(ctx) }
	transport := &http.Transport{DialContext: dial, DisableKeepAlives: true}
	defer transport.CloseIdleConnections()
	resp, err := transport.RoundTrip(req)
	if err != nil {
		return false
	}
	resp.Body.Close()
	return true
}

const firstRead = 1250 * time.Millisecond

// Reopening the paired node is the last resort after two independent reads on the same path.
func needsReopen(firstSilent bool, probe func(time.Duration) bool, busy func() bool, refresh func(), current func() bool) bool {
	if !current() || (!firstSilent && probe(firstRead)) {
		return false
	}
	if !current() || busy() {
		return false
	}
	refresh()
	return current() && !probe(3*time.Second) && current() && !busy()
}

type wakeProbe struct {
	target   *forward
	revision int64
	started  time.Time
	cancel   context.CancelFunc
	done     chan struct{}
	answered bool
}

// After five minutes away, overlap one read with the WebView's first connection. Only checkTunnel can act on it.
func prepareProbe(f *forward, revision int64) *wakeProbe {
	ctx, cancel := context.WithTimeout(context.Background(), firstRead)
	p := &wakeProbe{target: f, revision: revision, started: time.Now(), cancel: cancel, done: make(chan struct{})}
	go func() {
		defer cancel()
		p.answered = f.probeContext(ctx)
		close(p.done)
	}()
	return p
}

func (p *wakeProbe) silent(ctx context.Context, f *forward, revision int64) bool {
	if p == nil || p.target != f || p.revision != revision || time.Since(p.started) >= 5*time.Second {
		return false
	}
	select {
	case <-ctx.Done():
		return false
	case <-p.done:
	}
	// An earlier success predates the WebView's failure and needs a fresh read.
	return !p.answered && time.Since(p.started) < 5*time.Second
}

func (node *Node) cancelProbe() {
	if node.early != nil {
		node.early.cancel()
		node.early = nil
	}
}
