// Package androidclient runs Faro Mobile's tailnet node inside the Android app.
package androidclient

import (
	"context"
	"crypto/rand"
	"crypto/subtle"
	"encoding/hex"
	"errors"
	"net"
	"net/http"
	"net/http/httptrace"
	"net/http/httputil"
	"net/url"
	"sync"
	"sync/atomic"
	"time"
)

type dialer func(context.Context, string, string) (net.Conn, error)

// The origin of the app's own page (mobile/scripts/android-origin.mjs).
const page = "https://faro-mobile.invalid"

type forward struct {
	dial        func(context.Context) (net.Conn, error)
	ahead       *spares
	listen      func(string, string) (net.Listener, error)
	listener    net.Listener
	http        *http.Server
	transport   *http.Transport
	secret      string
	mu          sync.Mutex
	connections map[*trackedConn]bool
	closed      bool
	stale       atomic.Bool
	target      *url.URL
	activityNow func() int64
}

func openForward(address string, dial dialer, listen func(string, string) (net.Listener, error)) (*forward, error) {
	f := &forward{listen: listen, connections: make(map[*trackedConn]bool), activityNow: activityNanos}
	f.dial = func(ctx context.Context) (net.Conn, error) { return dial(ctx, "tcp", address) }
	f.transport = &http.Transport{
		DialContext:         func(ctx context.Context, _, _ string) (net.Conn, error) { return f.connect(ctx) },
		MaxIdleConnsPerHost: 8, IdleConnTimeout: 70 * time.Second,
	}
	target := &url.URL{Scheme: "http", Host: address}
	proxy := &httputil.ReverseProxy{
		Rewrite: func(p *httputil.ProxyRequest) {
			p.SetURL(target)
			query := p.Out.URL.Query()
			query.Del("_ft")
			p.Out.URL.RawQuery = query.Encode()
		}, Transport: f.transport, FlushInterval: -1,
		ErrorHandler: func(w http.ResponseWriter, _ *http.Request, _ error) {
			http.Error(w, "Base unavailable", http.StatusBadGateway)
		},
	}
	f.target = target
	f.http = &http.Server{
		ReadHeaderTimeout: 5 * time.Second, MaxHeaderBytes: 32 << 10,
		ConnContext: func(ctx context.Context, c net.Conn) context.Context {
			return context.WithValue(ctx, connectionKey{}, c.(*trackedConn))
		},
		ConnState: func(c net.Conn, state http.ConnState) {
			if state == http.StateHijacked {
				c.(*trackedConn).upgraded.Store(true)
			}
		},
		Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
			c := r.Context().Value(connectionKey{}).(*trackedConn)
			values := r.URL.Query()["_ft"]
			if len(values) != 1 || subtle.ConstantTimeCompare([]byte(values[0]), []byte(c.secret)) != 1 {
				http.Error(w, "Forbidden", http.StatusForbidden)
				return
			}
			// Wake can leave a transfer running. New requests wait for connect to revalidate its peer.
			if f.stale.Load() {
				http.Error(w, "Base unavailable", http.StatusServiceUnavailable)
				return
			}
			// The WebView asks for permission before the first request to each address, and after a return every
			// address is new. The app's own page is told yes here: the base judges the request that follows.
			if asked := r.Header.Get("Access-Control-Request-Method"); r.Method == http.MethodOptions && asked != "" && r.Header.Get("Origin") == page {
				w.Header().Set("Access-Control-Allow-Origin", page)
				w.Header().Set("Access-Control-Allow-Methods", asked)
				w.Header().Set("Access-Control-Allow-Headers", r.Header.Get("Access-Control-Request-Headers"))
				w.Header().Set("Access-Control-Max-Age", "600")
				w.WriteHeader(http.StatusNoContent)
				return
			}
			// Reading WebView headers proves nothing about the path to the base, even on a keep-alive.
			trace := &httptrace.ClientTrace{
				GotConn: func(httptrace.GotConnInfo) {
					c.noteIO()
					c.upstream.Store(true)
				},
				GetConn: func(string) { c.upstream.Store(false) },
			}
			defer c.upstream.Store(false)
			proxy.ServeHTTP(w, r.WithContext(httptrace.WithClientTrace(r.Context(), trace)))
		}),
	}
	if err := f.rotate(); err != nil {
		return nil, err
	}
	return f, nil
}

// Bind first so a report about the old port cannot also match its replacement.
// Each accepted connection keeps the secret that belonged to its listener.
func (f *forward) rotate() error {
	secret := make([]byte, 32)
	if _, err := rand.Read(secret); err != nil {
		return err
	}
	listener, err := f.listen("tcp4", "127.0.0.1:0")
	if err != nil {
		return err
	}
	old := f.listener
	f.listener, f.secret = listener, hex.EncodeToString(secret)
	f.mu.Lock()
	f.ahead.close()
	f.ahead = &spares{}
	f.mu.Unlock()
	f.stale.Store(false)
	slot := &trackedListener{Listener: listener, owner: f, secret: f.secret}
	go func() { _ = f.http.Serve(slot) }()
	if old != nil {
		// A caller may already have the previous endpoint in hand. Give it the same grace as iOS.
		time.AfterFunc(3*time.Second, func() { _ = old.Close() })
	}
	return nil
}

// connect is how the proxy gets a connection to the base: one dialed ahead when there is one.
func (f *forward) connect(ctx context.Context) (net.Conn, error) {
	f.mu.Lock()
	ahead := f.ahead
	f.mu.Unlock()
	if c := ahead.take(); c != nil {
		return c, nil
	}
	c, err := f.dial(ctx)
	if err == nil {
		ahead.fill(f.dial)
	}
	return c, err
}

const (
	spareConns = 4
	spareTime  = 10 * time.Second // faro-tsnet closes a connection that says nothing after 30
)

// spares are connections to the base that nobody has asked for yet. The page asks for several things at once as soon
// as its socket is ready, and each would wait one more trip for its own connection: the first one of a port that gets
// through says the way is good, and brings these along.
type spares struct {
	mu            sync.Mutex
	began, closed bool
	conns         []net.Conn
}

func (s *spares) take() net.Conn {
	s.mu.Lock()
	defer s.mu.Unlock()
	if len(s.conns) == 0 {
		return nil
	}
	c := s.conns[0]
	s.conns = s.conns[1:]
	return c
}

func (s *spares) fill(dial func(context.Context) (net.Conn, error)) {
	s.mu.Lock()
	defer s.mu.Unlock()
	if s.began || s.closed {
		return
	}
	s.began = true
	ctx, cancel := context.WithTimeout(context.Background(), spareTime)
	time.AfterFunc(spareTime, func() { cancel(); s.close() })
	for range spareConns {
		go func() {
			c, err := dial(ctx)
			if err != nil {
				return
			}
			s.mu.Lock()
			defer s.mu.Unlock()
			if s.closed {
				_ = c.Close()
				return
			}
			s.conns = append(s.conns, c)
		}()
	}
}

func (s *spares) close() {
	if s == nil {
		return
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	s.closed = true
	for _, c := range s.conns {
		_ = c.Close()
	}
	s.conns = nil
}

type connectionKey struct{}

// net/http relinquishes upgraded WebSockets. Keep them until the stream ends or the node stops.
type trackedListener struct {
	net.Listener
	owner  *forward
	secret string
}
type trackedConn struct {
	net.Conn
	owner    *forward
	secret   string
	lastIO   atomic.Int64
	upstream atomic.Bool
	upgraded atomic.Bool
}

func (l *trackedListener) Accept() (net.Conn, error) {
	c, err := l.Listener.Accept()
	if err != nil {
		return nil, err
	}
	f := l.owner
	f.mu.Lock()
	defer f.mu.Unlock()
	if f.closed {
		c.Close()
		return nil, net.ErrClosed
	}
	conn := &trackedConn{Conn: c, secret: l.secret, owner: f}
	f.connections[conn] = true
	return conn, nil
}
func (c *trackedConn) Close() error {
	err := c.Conn.Close()
	c.owner.mu.Lock()
	delete(c.owner.connections, c)
	c.owner.mu.Unlock()
	return err
}

func (c *trackedConn) Read(b []byte) (int, error) {
	n, err := c.Conn.Read(b)
	if n > 0 && c.upstream.Load() && !c.upgraded.Load() {
		c.noteIO()
	}
	return n, err
}

func (c *trackedConn) Write(b []byte) (int, error) {
	if c.upgraded.Load() {
		// The proxy just read these bytes from the base. Delivery to a sleeping WebView may take longer.
		if len(b) > 0 {
			c.noteIO()
		}
		return c.Conn.Write(b)
	}
	n, err := c.Conn.Write(b)
	if n > 0 && c.upstream.Load() {
		c.noteIO()
	}
	return n, err
}

func (c *trackedConn) noteIO() { c.lastIO.Store(c.owner.activityNow()) }

func (c *trackedConn) busy() bool {
	last := c.lastIO.Load()
	if !c.upstream.Load() || last == 0 {
		return false
	}
	age := time.Duration(c.owner.activityNow() - last)
	return age >= 0 && age < 2*time.Second
}

func (f *forward) busy() bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	for c := range f.connections {
		if c.busy() {
			return true
		}
	}
	return false
}

func (f *forward) reset() {
	f.stale.Store(true)
	f.mu.Lock()
	var quiet []*trackedConn
	for c := range f.connections {
		if !c.busy() {
			quiet = append(quiet, c)
		}
	}
	f.ahead.close()
	f.mu.Unlock()
	for _, c := range quiet {
		_ = c.Close()
	}
	f.transport.CloseIdleConnections()
}

func (f *forward) close() {
	f.mu.Lock()
	f.closed = true
	conns := make([]net.Conn, 0, len(f.connections))
	for c := range f.connections {
		conns = append(conns, c)
	}
	f.ahead.close()
	f.mu.Unlock()
	_ = f.listener.Close()
	for _, c := range conns {
		_ = c.Close()
	}
	_ = f.http.Close()
	f.transport.CloseIdleConnections()
}
func (f *forward) endpoint(replacePort int) (map[string]any, error) {
	if f.stale.Load() || f.port() == replacePort {
		if err := f.rotate(); err != nil {
			return nil, err
		}
	}
	return map[string]any{"localPort": f.port(), "url": "http://" + f.listener.Addr().String(), "secret": f.secret}, nil
}

func (f *forward) port() int { return f.listener.Addr().(*net.TCPAddr).Port }

var errPeer = errors.New("the paired base is not available in this private network")
