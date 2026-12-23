package androidclient

import (
	"bufio"
	"context"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"reflect"
	"strings"
	"testing"
	"time"

	"faro/tsnet/wake"
	"tailscale.com/client/local"
)

func TestRefreshOnlyRestartsControlOnARunningNode(t *testing.T) {
	const status = "/localapi/v0/status?peers=false"
	const start = "/localapi/v0/start"
	for _, state := range []string{"Running", "Starting", "Stopped", "NeedsLogin", "status unavailable", "start failed"} {
		t.Run(state, func(t *testing.T) {
			var calls []string
			node := &Node{wakes: new(wake.Node), local: &local.Client{OmitAuth: true, Transport: fixtureTransport(func(r *http.Request) (*http.Response, error) {
				path := r.URL.RequestURI()
				calls = append(calls, path)
				code, body := 200, ""
				switch path {
				case status:
					if state == "status unavailable" {
						return nil, net.ErrClosed
					}
					reported := state
					if state == "start failed" {
						reported = "Running"
					}
					body = fmt.Sprintf(`{"BackendState":%q}`, reported)
				case start:
					code = http.StatusNoContent
					if state == "start failed" {
						code = http.StatusServiceUnavailable
					}
				}
				return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
			})}}
			node.refreshControl(context.Background())
			want := []string{status}
			if state == "Running" || state == "start failed" {
				want = append(want, start)
			}
			if state == "Running" {
				want = append(want, "/localapi/v0/debug?action=rebind", "/localapi/v0/debug?action=restun", "/localapi/v0/status")
			}
			if !reflect.DeepEqual(calls, want) {
				t.Fatalf("got %v, want %v", calls, want)
			}
		})
	}
}

func TestCheckedConnectChargesTheWorkerQueueAgainstItsDeadline(t *testing.T) {
	node := &Node{local: &local.Client{OmitAuth: true, Transport: fixtureTransport(func(r *http.Request) (*http.Response, error) {
		<-r.Context().Done()
		return nil, r.Context().Err()
	})}}
	start := time.Now()
	opts := ConnectOptions{Host: "fixture.test", Port: 80, CheckTunnel: true, QueuedMs: 24_975}
	if _, err := node.Connect(opts); !errors.Is(err, context.DeadlineExceeded) || time.Since(start) > time.Second {
		t.Fatal("checked lookup outlived its remaining budget", err)
	}
	opts.QueuedMs, opts.Host = 26_000, ""
	if _, err := node.Connect(opts); !errors.Is(err, context.DeadlineExceeded) {
		t.Fatal("expired check began work", err)
	}
	opts.CheckTunnel = false
	if _, err := node.Connect(opts); !errors.Is(err, errPeer) {
		t.Fatal("ordinary lookup used the check deadline", err)
	}
}

func TestOnlyTwoSilentReadsOnAnIdleUnchangedPathReopenTheNode(t *testing.T) {
	first := []time.Duration{firstRead}
	both := []time.Duration{firstRead, 3 * time.Second}
	for _, tt := range []struct {
		name                    string
		earlySilence            bool
		answersDuring           time.Duration
		busyAfter, changedAfter int
		wantReads               []time.Duration
		wantRefresh, wantReopen bool
	}{
		{name: "healthy", answersDuring: firstRead, wantReads: first},
		{name: "transfer", busyAfter: 1, wantReads: first},
		{name: "control refresh recovered", answersDuring: 3 * time.Second, wantReads: both, wantRefresh: true},
		{name: "still silent", wantReads: both, wantRefresh: true, wantReopen: true},
		{name: "early silence", earlySilence: true, wantReads: []time.Duration{3 * time.Second}, wantRefresh: true, wantReopen: true},
		{name: "transfer began during refresh", busyAfter: 2, wantReads: both, wantRefresh: true},
		{name: "already in background", changedAfter: -1},
		{name: "path changed during first read", changedAfter: 1, wantReads: first},
		{name: "path changed during second read", changedAfter: 2, wantReads: both, wantRefresh: true},
	} {
		t.Run(tt.name, func(t *testing.T) {
			var reads []time.Duration
			var refreshed bool
			probe := func(timeout time.Duration) bool {
				reads = append(reads, timeout)
				return timeout == tt.answersDuring
			}
			busy := func() bool { return tt.busyAfter > 0 && len(reads) >= tt.busyAfter }
			current := func() bool { return tt.changedAfter == 0 || len(reads) < tt.changedAfter }
			reopen := needsReopen(tt.earlySilence, probe, busy, func() { refreshed = true }, current)
			if !reflect.DeepEqual(reads, tt.wantReads) || refreshed != tt.wantRefresh || reopen != tt.wantReopen {
				t.Fatalf("reads %v, refresh %t, reopen %t", reads, refreshed, reopen)
			}
		})
	}
}

func TestProbeRequiresAnHTTPResponseFromThePeer(t *testing.T) {
	target := &url.URL{Scheme: "http", Host: "fixture.test:80"}
	f := &forward{target: target, transport: &http.Transport{}}
	f.transport.DialContext = func(ctx context.Context, network, addr string) (net.Conn, error) {
		if addr != target.Host {
			t.Errorf("unexpected peer %q", addr)
		}
		client, peer := net.Pipe()
		go func() {
			defer peer.Close()
			r, err := http.ReadRequest(bufio.NewReader(peer))
			if err != nil {
				t.Error(err)
				return
			}
			if r.Method != "HEAD" || r.URL.RequestURI() != "/api/health" {
				t.Errorf("unexpected health request %s %s", r.Method, r.URL)
			}
			fmt.Fprint(peer, "HTTP/1.1 503 Service Unavailable\r\nContent-Length: 0\r\n\r\n")
		}()
		return client, nil
	}
	if !f.probe(context.Background(), time.Second) {
		t.Fatal("a peer's HTTP error still proves the route")
	}
	f.transport.DialContext = func(context.Context, string, string) (net.Conn, error) { return nil, net.ErrClosed }
	if f.probe(context.Background(), time.Second) {
		t.Fatal("failed upstream dial counted as a response")
	}
}

func TestOnlyRecentSilenceForTheSameForwardAndPathCanBeReused(t *testing.T) {
	f := &forward{}
	done := make(chan struct{})
	close(done)
	p := &wakeProbe{target: f, revision: 1, started: time.Now(), done: done}
	if !p.silent(context.Background(), f, 1) {
		t.Fatal("lost the overlapping failed read")
	}
	if p.silent(context.Background(), f, 2) || p.silent(context.Background(), &forward{}, 1) {
		t.Fatal("reused an unrelated read")
	}
	p.answered = true
	if p.silent(context.Background(), f, 1) {
		t.Fatal("old success hid the later failure")
	}
	p.answered = false
	p.started = p.started.Add(-6 * time.Second)
	if p.silent(context.Background(), f, 1) {
		t.Fatal("reused an expired observation")
	}
}
