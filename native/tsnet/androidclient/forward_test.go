package androidclient

import (
	"bufio"
	"context"
	"encoding/json"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"net/netip"
	"strings"
	"sync"
	"sync/atomic"
	"testing"
	"testing/synctest"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/ipn/ipnstate"
	"tailscale.com/net/memnet"
	"tailscale.com/tailcfg"
	"tailscale.com/types/key"
	"tailscale.com/types/views"
)

func TestOnlyAnUnambiguousPeerOfTheOwnerCanBeSelected(t *testing.T) {
	ip := netip.MustParseAddr("100.64.0.2")
	base := &ipnstate.PeerStatus{UserID: 7, HostName: "Faro", DNSName: "faro.home.test.", TailscaleIPs: []netip.Addr{ip}}
	s := &ipnstate.Status{Self: &ipnstate.PeerStatus{UserID: 7}, Peer: map[key.NodePublic]*ipnstate.PeerStatus{key.NewNode().Public(): base}}
	for _, name := range []string{"Faro", "faro.home.test.", ip.String()} {
		if actual, err := peerAddress(s, name); err != nil || actual != ip {
			t.Fatal("did not find paired peer")
		}
	}
	for _, name := range []string{"127.0.0.1", "example.com", "faro.home.test.example.com"} {
		if _, err := peerAddress(s, name); err == nil {
			t.Fatal("accepted external target", name)
		}
	}
	base.UserID = tailcfg.UserID(8)
	if _, err := peerAddress(s, "Faro"); err == nil {
		t.Fatal("accepted a different owner")
	}
	base.UserID = 7
	tags := views.SliceOf([]string{"tag:test"})
	base.Tags = &tags
	if _, err := peerAddress(s, "Faro"); err == nil {
		t.Fatal("accepted tagged infrastructure")
	}
	base.Tags = nil
	s.Peer[key.NewNode().Public()] = base
	if _, err := peerAddress(s, "Faro"); err == nil {
		t.Fatal("ambiguous name")
	}
}

func TestLoopbackSecretAndRotation(t *testing.T) {
	var hits atomic.Int32
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		hits.Add(1)
		if r.URL.Query().Has("_ft") {
			t.Error("listener credential reached the upstream")
		}
		if r.URL.Path == "/upgrade" {
			conn, buf, err := w.(http.Hijacker).Hijack()
			if err != nil {
				return
			}
			defer conn.Close()
			_, _ = buf.WriteString("HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n")
			_ = buf.Flush()
			_, _ = io.Copy(conn, conn)
			return
		}
		fmt.Fprint(w, r.URL.Query().Get("keep"))
	}))
	defer up.Close()
	host := strings.TrimPrefix(up.URL, "http://")
	f, err := openForward(host, (&net.Dialer{}).DialContext, net.Listen)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(f.close)
	client := http.Client{Timeout: time.Second}
	base := "http://" + f.listener.Addr().String()
	for _, path := range []string{"/?keep=q", "/?_ft=wrong", "/?_ft=" + f.secret + "&_ft=other"} {
		r, err := client.Get(base + path)
		if err != nil {
			t.Fatal(err)
		}
		r.Body.Close()
		if r.StatusCode != 403 || hits.Load() != 0 {
			t.Fatal("unverified request was forwarded")
		}
	}
	r, err := client.Get(base + "/?keep=valid&_ft=" + f.secret)
	if err != nil {
		t.Fatal(err)
	}
	b, _ := io.ReadAll(r.Body)
	r.Body.Close()
	if string(b) != "valid" {
		t.Fatal("query was lost")
	}
	ws, err := net.DialTimeout("tcp", f.listener.Addr().String(), time.Second)
	if err != nil {
		t.Fatal(err)
	}
	defer ws.Close()
	fmt.Fprintf(ws, "GET /upgrade?_ft=%s HTTP/1.1\r\nHost: localhost\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", f.secret)
	reader := bufio.NewReader(ws)
	status, err := http.ReadResponse(reader, nil)
	if err != nil || status.StatusCode != 101 {
		t.Fatal("upgrade failed", err)
	}
	oldPort, oldSecret := f.port(), f.secret
	next, err := f.endpoint(oldPort)
	if err != nil || f.port() == oldPort || f.secret == oldSecret {
		t.Fatal("the reported port was not replaced with a fresh endpoint", err)
	}
	again, err := f.endpoint(oldPort)
	if err != nil || again["localPort"] != next["localPort"] || again["secret"] != next["secret"] {
		t.Fatal("a late report rotated the replacement", err)
	}
	res, err := client.Get(next["url"].(string) + "/?_ft=" + oldSecret)
	if err != nil {
		t.Fatal(err)
	}
	res.Body.Close()
	if res.StatusCode != http.StatusForbidden {
		t.Fatal("the new listener accepted the old secret")
	}
	ws.SetDeadline(time.Now().Add(time.Second))
	if _, err := ws.Write([]byte("x")); err != nil {
		t.Fatal(err)
	}
	if ch, err := reader.ReadByte(); err != nil || ch != 'x' {
		t.Fatal("replacement interrupted an existing websocket", err)
	}
	f.close()
	_ = ws.SetReadDeadline(time.Now().Add(time.Second))
	if _, err := reader.ReadByte(); err == nil {
		t.Fatal("rotated websocket remained open")
	} else if e, ok := err.(net.Error); ok && e.Timeout() {
		t.Fatal("upgraded socket did not close")
	}
	ctx, cancel := context.WithTimeout(context.Background(), time.Second)
	defer cancel()
	req, _ := http.NewRequestWithContext(ctx, "GET", base, nil)
	if closed, err := client.Do(req); err == nil {
		closed.Body.Close()
		t.Fatal("rotated listener accepted another connection")
	}
}

type fixtureListener struct {
	*memnet.Listener
	addr *net.TCPAddr
}

func (l *fixtureListener) Addr() net.Addr { return l.addr }

type fixtureTransport func(*http.Request) (*http.Response, error)

func (rt fixtureTransport) RoundTrip(r *http.Request) (*http.Response, error) { return rt(r) }

func TestReplacingTheReportedPortLetsTheTransferFinish(t *testing.T) {
	peerIP := netip.MustParseAddr("100.64.0.2")
	peer := memnet.Listen(net.JoinHostPort(peerIP.String(), "80"))
	defer peer.Close()
	finish := make(chan struct{}, 1)
	defer close(finish)
	var probes atomic.Int32
	server := &http.Server{Handler: http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.Method == http.MethodHead && r.URL.Path == "/api/health" {
			probes.Add(1)
			w.WriteHeader(http.StatusUnauthorized)
			return
		}
		fmt.Fprint(w, "first")
		w.(http.Flusher).Flush()
		select {
		case <-finish:
			fmt.Fprint(w, "last")
		case <-r.Context().Done():
		}
	})}
	go server.Serve(peer)
	defer server.Close()

	var listeners []*fixtureListener
	bindFails := false
	listen := func(network, address string) (net.Listener, error) {
		if network != "tcp4" || address != "127.0.0.1:0" {
			t.Fatal("forwarder must bind to loopback")
		}
		if bindFails {
			return nil, net.ErrClosed
		}
		addr := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 41000 + len(listeners)}
		l := &fixtureListener{memnet.Listen(addr.String()), addr}
		listeners = append(listeners, l)
		return l, nil
	}
	f, err := openForward(peer.Addr().String(), peer.Dial, listen)
	if err != nil {
		t.Fatal(err)
	}
	defer f.close()
	first := listeners[0]
	oldPort, oldSecret := f.port(), f.secret
	control := &local.Client{OmitAuth: true, Transport: fixtureTransport(func(r *http.Request) (*http.Response, error) {
		if r.URL.Path != "/localapi/v0/status" {
			return nil, fmt.Errorf("healthy route triggered %s", r.URL.Path)
		}
		status := ipnstate.Status{BackendState: "Running", Self: &ipnstate.PeerStatus{UserID: 7},
			Peer: map[key.NodePublic]*ipnstate.PeerStatus{key.NewNode().Public(): {UserID: 7, HostName: "fixture.test", TailscaleIPs: []netip.Addr{peerIP}}}}
		body, err := json.Marshal(status)
		if err != nil {
			return nil, err
		}
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(string(body)))}, nil
	})}
	node := &Node{local: control, forwards: map[string]*forward{"fixture.test:80": f}}
	opts := ConnectOptions{Host: "Fixture.test", Port: 80, ReplacePort: oldPort}
	client := &http.Client{Transport: &http.Transport{DialContext: first.Dial}, Timeout: 3 * time.Second}
	defer client.CloseIdleConnections()
	resp, err := client.Get("http://" + first.addr.String() + "/transfer?_ft=" + oldSecret)
	if err != nil {
		t.Fatal(err)
	}
	defer resp.Body.Close()
	begin := make([]byte, 5)
	if _, err := io.ReadFull(resp.Body, begin); err != nil || string(begin) != "first" || !f.busy() {
		t.Fatal("transfer did not begin", err)
	}
	bindFails = true
	if _, err := node.Connect(opts); err == nil || f.port() != oldPort || f.secret != oldSecret {
		t.Fatal("failed replacement lost the working endpoint")
	}
	bindFails = false
	next, err := node.Connect(opts)
	if err != nil || f.port() == oldPort || f.secret == oldSecret {
		t.Fatal("replacement failed", err)
	}
	again, err := node.Connect(opts)
	if err != nil || again["localPort"] != next["localPort"] || again["secret"] != next["secret"] {
		t.Fatal("a stale report replaced the listener again")
	}
	newClient := &http.Client{Transport: &http.Transport{DialContext: listeners[1].Dial}, Timeout: time.Second}
	defer newClient.CloseIdleConnections()
	rejected, err := newClient.Get(next["url"].(string) + "/?_ft=" + oldSecret)
	if err != nil {
		t.Fatal(err)
	}
	rejected.Body.Close()
	if rejected.StatusCode != http.StatusForbidden {
		t.Fatal("old secret worked at the new port")
	}
	if probes.Load() != 0 {
		t.Fatal("replacePort probed the tunnel")
	}
	checked, err := node.Connect(ConnectOptions{Host: opts.Host, Port: opts.Port, Reset: true, CheckTunnel: true})
	if err != nil || probes.Load() != 1 || checked["localPort"] == next["localPort"] {
		t.Fatal("checkTunnel did not probe and replace the healthy route", err)
	}
	first.Close() // The old listening port's grace has ended while its transfer is still in flight.
	finish <- struct{}{}
	if end, err := io.ReadAll(resp.Body); err != nil || string(end) != "last" {
		t.Fatal("the original stream did not finish", err)
	}
}

func TestPendingUpstreamDialCannotVetoRecovery(t *testing.T) {
	for _, reuse := range []bool{false, true} {
		t.Run(fmt.Sprintf("keepalive=%t", reuse), func(t *testing.T) {
			addr := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 41001}
			ln := &fixtureListener{memnet.Listen(addr.String()), addr}
			waiting := make(chan struct{})
			release := make(chan struct{})
			// The dial of the request that waits: the only one, or the one after the first request's and those it
			// brings to have connections ready.
			var dials, its atomic.Int32
			its.Store(1)
			if reuse {
				its.Store(1 + spareConns + 1)
			}
			dial := func(ctx context.Context, _, _ string) (net.Conn, error) {
				n := dials.Add(1)
				if n == 1 && reuse {
					client, peer := net.Pipe()
					go func() {
						defer peer.Close()
						if _, err := http.ReadRequest(bufio.NewReader(peer)); err == nil {
							// The WebView keeps its connection to Faro, but the next upstream request must dial.
							fmt.Fprint(peer, "HTTP/1.1 200 OK\r\nConnection: close\r\nContent-Length: 0\r\n\r\n")
						}
					}()
					return client, nil
				}
				if n == its.Load() {
					close(waiting)
				}
				select {
				case <-release:
				case <-ctx.Done():
				}
				return nil, net.ErrClosed
			}
			f, err := openForward("fixture.test:80", dial, func(string, string) (net.Listener, error) { return ln, nil })
			if err != nil {
				t.Fatal(err)
			}
			defer f.close()
			defer close(release)
			ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
			defer cancel()
			conn, err := ln.Dial(ctx, "tcp", addr.String())
			if err != nil {
				t.Fatal(err)
			}
			defer conn.Close()
			conn.SetDeadline(time.Now().Add(2 * time.Second))
			send := func(path string) {
				if _, err := fmt.Fprintf(conn, "GET %s?_ft=%s HTTP/1.1\r\nHost: fixture.test\r\n\r\n", path, f.secret); err != nil {
					t.Fatal(err)
				}
			}
			if reuse {
				send("/first")
				res, err := http.ReadResponse(bufio.NewReader(conn), nil)
				if err != nil {
					t.Fatal(err)
				}
				res.Body.Close()
				if res.StatusCode != 200 {
					t.Fatal(res.Status)
				}
			}
			send("/api/events")
			select {
			case <-waiting:
			case <-ctx.Done():
				t.Fatal("the request never started dialing")
			}
			refreshed := false
			node := &Node{forwards: map[string]*forward{"fixture.test:80": f}}
			if !needsReopen(true, func(time.Duration) bool { return false }, node.busy, func() { refreshed = true }, func() bool { return true }) || !refreshed {
				t.Fatal("waiting for an upstream socket vetoed recovery")
			}
		})
	}
}

func TestOnlyBaseFramesKeepAnUpgradedConnectionBusyAfterSleep(t *testing.T) {
	addr := &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: 41002}
	ln := &fixtureListener{memnet.Listen(addr.String()), addr}
	upstream, peer := net.Pipe()
	defer peer.Close()
	var dials atomic.Int32
	f, err := openForward("fixture.test:80", func(context.Context, string, string) (net.Conn, error) {
		if dials.Add(1) > 1 {
			return nil, net.ErrClosed
		}
		return upstream, nil
	}, func(string, string) (net.Listener, error) { return ln, nil })
	if err != nil {
		t.Fatal(err)
	}
	defer f.close()
	var bootTime atomic.Int64
	bootTime.Store(int64(time.Hour))
	f.activityNow = bootTime.Load
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	conn, err := ln.Dial(ctx, "tcp", addr.String())
	if err != nil {
		t.Fatal(err)
	}
	defer conn.Close()
	deadline, _ := ctx.Deadline()
	conn.SetDeadline(deadline)
	peer.SetDeadline(deadline)
	go func() {
		if _, err := http.ReadRequest(bufio.NewReader(peer)); err == nil {
			fmt.Fprint(peer, "HTTP/1.1 101 Switching Protocols\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n\x81\x01x")
		}
	}()
	if _, err := fmt.Fprintf(conn, "GET /events?_ft=%s HTTP/1.1\r\nHost: fixture.test\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n", f.secret); err != nil {
		t.Fatal(err)
	}
	stream := bufio.NewReader(conn)
	res, err := http.ReadResponse(stream, nil)
	if err != nil {
		t.Fatal(err)
	}
	defer res.Body.Close()
	if res.StatusCode != http.StatusSwitchingProtocols {
		t.Fatal(res.Status)
	}
	var frame [3]byte
	if _, err := io.ReadFull(stream, frame[:]); err != nil || string(frame[:]) != "\x81\x01x" || !f.busy() {
		t.Fatal("lost a live upgraded transfer", err)
	}
	bootTime.Add(int64(5 * time.Minute))
	if f.busy() {
		t.Fatal("pre-sleep traffic survived five minutes away")
	}
	// A sleeping base can accept a buffered write while sending nothing back.
	closeFrame := []byte{0x88, 0x82, 1, 2, 3, 4, 0x03 ^ 1, 0xe8 ^ 2}
	if _, err := conn.Write(closeFrame); err != nil {
		t.Fatal(err)
	}
	var received [8]byte
	if _, err := io.ReadFull(peer, received[:]); err != nil || string(received[:]) != string(closeFrame) {
		t.Fatal("base did not receive the close frame", err)
	}
	if !needsReopen(true, func(time.Duration) bool { return false }, f.busy, func() {}, func() bool { return true }) {
		t.Fatal("a close frame from the WebView vetoed recovery")
	}
	if _, err := peer.Write([]byte{0x88, 0x00}); err != nil {
		t.Fatal(err)
	}
	var reply [2]byte
	if _, err := io.ReadFull(stream, reply[:]); err != nil || reply != [2]byte{0x88, 0} || !f.busy() {
		t.Fatal("the base's reply did not refresh activity", err)
	}
}

func TestThePagesPermissionIsGivenHere(t *testing.T) {
	var asked []string
	up := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		asked = append(asked, r.Method+" "+r.URL.String())
	}))
	defer up.Close()
	f, err := openForward(strings.TrimPrefix(up.URL, "http://"), (&net.Dialer{}).DialContext, net.Listen)
	if err != nil {
		t.Fatal(err)
	}
	defer f.close()
	send := func(method, origin, secret string) *http.Response {
		t.Helper()
		r, _ := http.NewRequest(method, "http://"+f.listener.Addr().String()+"/api/state?a=1&_ft="+secret, nil)
		r.Header.Set("Origin", origin)
		if method == http.MethodOptions {
			r.Header.Set("Access-Control-Request-Method", "PATCH")
			r.Header.Set("Access-Control-Request-Headers", "authorization,x-new")
		}
		resp, err := http.DefaultClient.Do(r)
		if err != nil {
			t.Fatal(err)
		}
		resp.Body.Close()
		return resp
	}
	yes := send(http.MethodOptions, page, f.secret)
	h := yes.Header
	if yes.StatusCode != http.StatusNoContent || h.Get("Access-Control-Allow-Origin") != page || h.Get("Access-Control-Allow-Methods") != "PATCH" || h.Get("Access-Control-Allow-Headers") != "authorization,x-new" {
		t.Fatal("the app's page was not told it may send its request", yes.Status, h)
	}
	if no := send(http.MethodOptions, page, "wrong"); no.StatusCode != http.StatusForbidden || len(asked) != 0 {
		t.Fatal("answered somebody without the secret, or asked the base", no.Status, asked)
	}
	send(http.MethodPatch, page, f.secret)
	send(http.MethodOptions, "null", f.secret)
	if strings.Join(asked, ", ") != "PATCH /api/state?a=1, OPTIONS /api/state?a=1" {
		t.Fatal("the request itself, and any other page's question, are for the base:", asked)
	}
}

func TestTheFirstConnectionBringsAFewMoreAlong(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		var ends []net.Conn // the base's end of each connection dialed
		var mu sync.Mutex
		f := &forward{ahead: &spares{}, dial: func(context.Context) (net.Conn, error) {
			time.Sleep(80 * time.Millisecond)
			c, peer := net.Pipe()
			mu.Lock()
			defer mu.Unlock()
			ends = append(ends, peer)
			return c, nil
		}}
		get := func(wait time.Duration) {
			t.Helper()
			began := time.Now()
			if _, err := f.connect(t.Context()); err != nil || time.Since(began) != wait {
				t.Fatalf("waited %v for a connection, not %v (%v)", time.Since(began), wait, err)
			}
		}
		get(80 * time.Millisecond)
		time.Sleep(time.Second)
		synctest.Wait()
		if len(ends) != 1+spareConns {
			t.Fatal("dialed", len(ends))
		}
		get(0)
		get(0)
		time.Sleep(spareTime)
		get(80 * time.Millisecond) // nobody asked for the other two in time
		synctest.Wait()
		closed := 0
		for _, peer := range ends {
			_ = peer.SetReadDeadline(time.Now().Add(time.Second))
			if _, err := peer.Read(make([]byte, 1)); err == io.EOF {
				closed++
			}
		}
		if closed != 2 || len(ends) != 2+spareConns {
			t.Fatal("closed", closed, "dialed", len(ends))
		}
	})
}
