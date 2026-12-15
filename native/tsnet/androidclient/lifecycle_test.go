package androidclient

import (
	"context"
	"errors"
	"io"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"testing"
	"testing/synctest"
	"time"

	"tailscale.com/client/local"
	"tailscale.com/net/tstun"
	"tailscale.com/tsd"
	"tailscale.com/tsnet"
	"tailscale.com/types/logger"
	"tailscale.com/util/eventbus"
	"tailscale.com/util/usermetric"
)

type retiringServer struct {
	system *tsd.System
	close  func() error
}

func (s retiringServer) Sys() *tsd.System { return s.system }
func (s retiringServer) Close() error     { return s.close() }

func TestRetirementReleasesTunBeforeServerClose(t *testing.T) {
	bus := eventbus.New()
	defer bus.Close()
	device := tstun.NewFake()
	tun := tstun.Wrap(logger.Discard, device, new(usermetric.Registry), bus)
	defer tun.Close()
	sys := tsd.NewSystem()
	sys.Tun.Set(tun)
	err := retireServer(retiringServer{sys, func() error {
		select {
		case _, open := <-device.Events():
			if !open {
				return nil
			}
		default:
		}
		return errors.New("server close reached an open tun")
	}})
	if err != nil {
		t.Fatal(err)
	}
	for _, partial := range []*tsd.System{nil, tsd.NewSystem()} {
		called := false
		if err := retireServer(retiringServer{partial, func() error { called = true; return nil }}); err != nil || !called {
			t.Fatal("partially started server did not close")
		}
	}
}

func TestWaitingForRetirementReleasesTheMutexAndReservesTheDirectory(t *testing.T) {
	var node Node
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	entered, release := make(chan struct{}), make(chan struct{})
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	returned := make(chan error, 1)
	go func() {
		node.mu.Lock()
		defer node.mu.Unlock()
		change := node.changeServer(dir, true, 0, func(*tsnet.Server, *local.Client) (*tsnet.Server, *local.Client, error) {
			close(entered)
			<-release
			return nil, nil, errors.New("fixture close failed")
		})
		returned <- node.waitForOpen(ctx, change, false)
	}()
	<-entered
	defer close(release)
	status := make(chan Status, 1)
	go func() { s, _ := node.Status(); status <- s }()
	select {
	case s := <-status:
		if s.State != "starting" {
			t.Fatal(s)
		}
	case <-time.After(time.Second):
		t.Fatal("status waited behind retirement")
	}
	cancel()
	select {
	case err := <-returned:
		if !errors.Is(err, context.Canceled) {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("caller could not leave retirement")
	}
	if s, _ := node.Status(); s.State != "error" {
		t.Fatal("a stalled reopen must let the page retry", s)
	}
	node.mu.Lock()
	defer node.mu.Unlock()
	if node.change == nil || node.directory != dir {
		t.Fatal("another server could take the directory before retirement finished")
	}
}

func TestFailedReopenPublishesAnErrorUntilAnExplicitStop(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	if err := os.WriteFile(dir, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	node := &Node{directory: dir, server: &tsnet.Server{Hostname: "fixture"}}
	node.mu.Lock()
	err := node.reopen(context.Background())
	node.mu.Unlock()
	if err == nil || node.server != nil {
		t.Fatal("reopen should fail after retiring the old server")
	}
	for i := 0; i < 2; i++ {
		if s, _ := node.Status(); s.State != "error" {
			t.Fatal("ready page missed restart signal", s)
		}
	}
	if err := node.Start(dir, "fixture", "", 1); err == nil {
		t.Fatal("retry reused the failed node")
	}
	if err := node.Stop(dir, false, 0); err != nil {
		t.Fatal(err)
	}
	if s, _ := node.Status(); s.State != "stopped" {
		t.Fatal(s)
	}
}

func holdFixtureOpen(node *Node, dir string, finish <-chan struct{}, fail bool) *serverChange {
	node.mu.Lock()
	defer node.mu.Unlock()
	return node.changeServer(dir, true, 0, func(*tsnet.Server, *local.Client) (*tsnet.Server, *local.Client, error) {
		<-finish
		if fail {
			return nil, nil, errors.New("fixture open failed")
		}
		lc := &local.Client{OmitAuth: true, Transport: fixtureTransport(func(r *http.Request) (*http.Response, error) {
			if r.URL.Path == "/localapi/v0/logout" {
				return &http.Response{StatusCode: http.StatusNoContent, Body: http.NoBody}, nil
			}
			return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"BackendState":"Running"}`))}, nil
		})}
		return &tsnet.Server{}, lc, nil
	})
}

func TestStartKeepsObservingAnOpenPastTheBridgeDeadline(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	for _, final := range []string{"running", "error"} {
		t.Run(final, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var node Node
				finish := make(chan struct{})
				change := holdFixtureOpen(&node, dir, finish, final == "error")
				before := time.Now()
				recovery := make(chan error, 1)
				go func() {
					ctx, cancel := context.WithTimeout(context.Background(), 12*time.Second)
					defer cancel()
					node.mu.Lock()
					defer node.mu.Unlock()
					recovery <- node.waitForOpen(ctx, change, false)
				}()
				err := node.Start(dir, "fixture", "", 1)
				waited := time.Since(before)
				recoveryErr := <-recovery
				pending, _ := node.Status()
				close(finish)
				<-change.done
				if err != nil || waited != 10*time.Second || pending.State != "starting" {
					t.Fatalf("plugin could not keep polling the open: start %v, status %v", err, pending)
				}
				if !errors.Is(recoveryErr, context.DeadlineExceeded) {
					t.Fatal("checked connect outlived its own deadline", recoveryErr)
				}
				if s, err := node.Status(); err != nil || s.State != final {
					t.Fatal("poller missed the actual open result", s, err)
				}
			})
		})
	}
}

func TestStartWaitingOnlyForLogoutStillReturnsItsTimeout(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	synctest.Test(t, func(t *testing.T) {
		node := &Node{change: &serverChange{done: make(chan struct{})}, directory: dir}
		if err := node.Start(dir, "fixture", "", 1); !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal("plugin accepted a start with no open to observe", err)
		}
		if s, _ := node.Status(); s.State != "stopped" {
			t.Fatal(s)
		}
	})
}

func TestConcurrentWakeChecksAndStopsLetEveryServerChangeFinish(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	synctest.Test(t, func(t *testing.T) {
		node := &Node{directory: dir, owner: 1}
		var workers sync.WaitGroup
		for _, request := range []func(){
			func() { _, _ = node.Status() },
			node.Wake,
			func() { _, _ = node.Connect(ConnectOptions{Host: "fixture.test", Port: 80, CheckTunnel: true}) },
			func() { _ = node.Stop(dir, false, 0) },
			func() { _ = node.Stop(dir, false, 1) },
			func() {
				node.mu.Lock()
				defer node.mu.Unlock()
				change := node.changeServer(dir, true, 0, func(*tsnet.Server, *local.Client) (*tsnet.Server, *local.Client, error) {
					time.Sleep(time.Millisecond)
					return &tsnet.Server{}, nil, nil
				})
				_ = node.waitForOpen(context.Background(), change, false)
			},
		} {
			workers.Go(func() {
				for range 16 {
					request()
				}
			})
		}
		workers.Wait()
		if node.change != nil {
			t.Fatal("a server change was left pending")
		}
	})
}

func TestUnrequestedBackendStopAsksThePageToRestart(t *testing.T) {
	node := &Node{local: &local.Client{OmitAuth: true, Transport: fixtureTransport(func(*http.Request) (*http.Response, error) {
		return &http.Response{StatusCode: http.StatusOK, Body: io.NopCloser(strings.NewReader(`{"BackendState":"Stopped"}`))}, nil
	})}}
	if s, err := node.Status(); err != nil || s.State != "error" || !node.failed {
		t.Fatal("an unexpected stop looked intentional", s, err)
	}
}

func TestNewActivityTakesOverBeforeAnOldDestroyCanStopIt(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	server := &tsnet.Server{}
	node := Node{owner: 1, directory: dir, server: server}
	if err := node.Start(dir, "fixture", "", 2); err != nil {
		t.Fatal(err)
	}
	if err := node.Stop(dir, false, 1); err != nil {
		t.Fatal(err)
	}
	if node.server != server || node.owner != 2 || node.stops != 0 {
		t.Fatal("old Activity changed the new owner's node")
	}
	if err := node.Start(dir, "fixture", "", 1); err == nil {
		t.Fatal("a queued start reclaimed the node")
	}
}

// An unexpected second open fails at MkdirAll before it can start a real node.
func fixtureStatePath(t *testing.T) string {
	t.Helper()
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	if err := os.WriteFile(dir, []byte("fixture"), 0600); err != nil {
		t.Fatal(err)
	}
	return dir
}

func TestNewActivityObservesTheOpenBehindOldDestroys(t *testing.T) {
	dir := fixtureStatePath(t)
	for _, tc := range []struct {
		name, final string
		delay       time.Duration
	}{
		{"early success", "running", time.Second},
		{"late success", "running", 12 * time.Second},
		{"late failure", "error", 12 * time.Second},
	} {
		t.Run(tc.name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				node := &Node{owner: 1}
				finish := make(chan struct{})
				open := holdFixtureOpen(node, dir, finish, tc.final == "error")
				for range 2 {
					go node.Stop(dir, false, 1)
				}
				synctest.Wait()
				time.AfterFunc(tc.delay, func() { close(finish) })
				before := time.Now()
				err := node.Start(dir, "fixture", "", 2)
				waited := time.Since(before)
				pending, _ := node.Status()
				<-open.done
				synctest.Wait()
				wantState := "starting"
				if tc.delay < 10*time.Second {
					wantState = tc.final
				}
				if err != nil || waited != min(tc.delay, 10*time.Second) || pending.State != wantState {
					t.Fatalf("new Activity could not poll the open: start %v after %v, status %v", err, waited, pending)
				}
				if s, err := node.Status(); err != nil || s.State != tc.final {
					t.Fatal("old destroy hid the outcome of the open", s, err)
				}
			})
		})
	}
}

func TestStartRespectsAStopQueuedBeforeAnActivityDestroy(t *testing.T) {
	for _, kind := range []string{"stop", "logout", "same owner destroy"} {
		t.Run(kind, func(t *testing.T) {
			dir := fixtureStatePath(t)
			synctest.Test(t, func(t *testing.T) {
				node := &Node{owner: 1}
				finish := make(chan struct{})
				holdFixtureOpen(node, dir, finish, false)
				go node.Stop(dir, false, 1)
				synctest.Wait()
				if err := node.Start(dir, "fixture", "", 2); err != nil {
					close(finish)
					t.Fatal("second Activity could not observe the open", err)
				}
				successor := int64(3)
				if kind == "same owner destroy" {
					successor = 2
				} else {
					go node.Stop(dir, kind == "logout", 0)
					synctest.Wait()
				}
				go node.Stop(dir, false, 2)
				synctest.Wait()
				err := node.Start(dir, "fixture", "", successor)
				pending, _ := node.Status()
				close(finish)
				synctest.Wait()
				if !errors.Is(err, context.DeadlineExceeded) || pending.State != "stopped" {
					t.Fatalf("start adopted an open that was being stopped: %v, %v", err, pending)
				}
				if s, err := node.Status(); err != nil || s.State != "stopped" || node.server != nil {
					t.Fatal("queued stop lost", s, err)
				}
				if kind == "logout" {
					if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
						t.Fatal("logout left the fixture identity behind", err)
					}
				}
			})
		})
	}
}

func TestNewActivityWaitsForADestroyThatAlreadyBegan(t *testing.T) {
	dir := fixtureStatePath(t)
	synctest.Test(t, func(t *testing.T) {
		node := &Node{owner: 1}
		opened, closing, closed := make(chan struct{}), make(chan struct{}), make(chan struct{})
		holdFixtureOpen(node, dir, opened, false)
		node.mu.Lock()
		destroy := node.changeServer(dir, false, 1, func(*tsnet.Server, *local.Client) (*tsnet.Server, *local.Client, error) {
			close(closing)
			<-closed
			return nil, nil, nil
		})
		node.mu.Unlock()
		close(opened)
		<-closing
		err := node.Start(dir, "fixture", "", 2)
		s, _ := node.Status()
		close(closed)
		<-destroy.done
		if !errors.Is(err, context.DeadlineExceeded) || s.State != "stopped" {
			t.Fatal("new Activity inherited an open that was already closing", err, s)
		}
	})
}

func TestLogoutFinishesInOrderEvenIfTheCallerHasTimedOut(t *testing.T) {
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	if err := os.Mkdir(dir, 0700); err != nil {
		t.Fatal(err)
	}
	synctest.Test(t, func(t *testing.T) {
		reopening := &serverChange{done: make(chan struct{}), opening: true}
		node := &Node{owner: 1, directory: dir, change: reopening}
		loggedOut := make(chan error, 1)
		go func() { loggedOut <- node.Stop(dir, true, 0) }()
		if err := <-loggedOut; !errors.Is(err, context.DeadlineExceeded) {
			t.Fatal(err)
		}
		if _, err := os.Stat(dir); err != nil {
			t.Fatal("logout touched the directory during retirement", err)
		}
		close(reopening.done)
		synctest.Wait()
		if _, err := os.Stat(dir); !errors.Is(err, os.ErrNotExist) {
			t.Fatal("queued logout lost", err)
		}
	})
}
