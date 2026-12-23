package main

import (
	"bufio"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/netip"
	"os"
	"path/filepath"
	"strings"
	"testing"
	"time"

	"faro/tsnet/internal/tailnettest"
	"tailscale.com/ipn"
	"tailscale.com/ipn/ipnstate"
)

// testSidecar is one run() of the sidecar, driven like the Mac app drives it:
// the config on stdin, status events on stdout.
type testSidecar struct {
	t      *testing.T
	events chan Event
	stdin  *io.PipeWriter
	exit   chan int
}

func startTestSidecar(t *testing.T, stateDir, controlURL string) *testSidecar {
	t.Helper()
	t.Setenv("XDG_DATA_HOME", "") // run() points it into the state dir; restored after the test
	stdinR, stdinW := io.Pipe()
	statusR, statusW := io.Pipe()
	s := &testSidecar{t: t, events: make(chan Event, 64), stdin: stdinW, exit: make(chan int, 1)}
	args := []string{"--state-dir", stateDir, "--hostname", "faro-mac", "--target", "127.0.0.1:9", "--listen-port", "80", "--control-url", controlURL}
	if testing.Verbose() {
		args = append(args, "--verbose")
	}
	go func() {
		code := run(args, statusW, stdinR)
		statusW.Close()
		s.exit <- code
	}()
	go func() {
		defer close(s.events)
		sc := bufio.NewScanner(statusR)
		for sc.Scan() {
			var ev Event
			if json.Unmarshal(sc.Bytes(), &ev) == nil {
				s.events <- ev
			}
		}
	}()
	if _, err := io.WriteString(stdinW, `{"proxyKey":"`+strings.Repeat("k", 43)+`"}`+"\n"); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { s.stdin.Close() })
	return s
}

// next returns the next event of one of the wanted types; any type in
// unwanted fails the test.
func (s *testSidecar) next(timeout time.Duration, wanted string, unwanted ...string) Event {
	s.t.Helper()
	deadline := time.After(timeout)
	for {
		select {
		case ev, ok := <-s.events:
			if !ok {
				s.t.Fatalf("sidecar ended while waiting for %q", wanted)
			}
			s.t.Logf("event: %+v", ev)
			if ev.Type == wanted {
				return ev
			}
			for _, u := range unwanted {
				if ev.Type == u {
					s.t.Fatalf("got %q (%+v) while waiting for %q", u, ev, wanted)
				}
			}
		case <-deadline:
			s.t.Fatalf("no %q event within %v", wanted, timeout)
		}
	}
}

// stop closes stdin, which is how the sidecar learns that Faro quit.
func (s *testSidecar) stop() {
	s.t.Helper()
	s.stdin.Close()
	select {
	case code := <-s.exit:
		if code != 0 {
			s.t.Fatalf("sidecar exit code %d", code)
		}
	case <-time.After(20 * time.Second):
		s.t.Fatal("sidecar did not stop")
	}
}

// stateKeys are the keys of tailscaled.state (never the values: they hold
// the node's private keys).
func stateKeys(t *testing.T, stateDir string) map[string]bool {
	t.Helper()
	b, err := os.ReadFile(filepath.Join(stateDir, "tailscaled.state"))
	if err != nil {
		t.Fatal(err)
	}
	var m map[string]json.RawMessage
	if err := json.Unmarshal(b, &m); err != nil {
		t.Fatal(err)
	}
	keys := map[string]bool{}
	for k := range m {
		if strings.HasPrefix(k, "profile-") {
			k = "profile-*"
		}
		keys[k] = true
	}
	return keys
}

// The owner signs in through the login page a while after Faro started, uses
// the private network, quits Faro and opens it again: the Mac must still be
// signed in, and the state file must hold the profile.
//
// It did not: the monitor took the moment the login page was completed (still
// NeedsLogin, the auth URL gone) for a node that nobody had offered a login,
// and asked for a second one. tailscale then ran on the first login without
// ever writing it to the state file.
func TestInteractiveLoginSurvivesARestart(t *testing.T) {
	control := tailnettest.Control(t)
	// The first status read must come before the login page exists, and the
	// netmap after the login is known to be complete, as with the real server.
	controlURL := "http://" + tailnettest.SlowLink(t, control.HTTPTestServer.Listener.Addr().String(), 60*time.Millisecond)
	stateDir := filepath.Join(t.TempDir(), "tailscale")

	first := startTestSidecar(t, stateDir, controlURL)
	login := first.next(30*time.Second, "needs_login", "running")
	if login.AuthURL == "" {
		t.Fatal("needs_login without an auth URL")
	}
	// A person takes longer than kickAfter to sign in.
	time.Sleep(kickAfter + time.Second)
	if !control.CompleteAuth(login.AuthURL) {
		t.Fatalf("control does not know %q", login.AuthURL)
	}
	first.next(30*time.Second, "running", "needs_login", "error")
	first.stop()

	keys := stateKeys(t, stateDir)
	for _, k := range []string{"_machinekey", "_profiles", "_current-profile", "profile-*"} {
		if !keys[k] {
			t.Errorf("tailscaled.state has no %q after the login (keys: %v)", k, keys)
		}
	}

	second := startTestSidecar(t, stateDir, controlURL)
	second.next(30*time.Second, "running", "needs_login", "error")
	second.stop()
}

// A sign-in that cannot be written to the state file must not look fine
// until the next start: the app is told while the node runs.
func TestUnsavedSignInIsReported(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes to read-only folders")
	}
	control := tailnettest.Control(t)
	stateDir := filepath.Join(t.TempDir(), "tailscale")

	s := startTestSidecar(t, stateDir, control.HTTPTestServer.URL)
	login := s.next(30*time.Second, "needs_login", "running")
	// From here on nothing can be created in the state dir, so the state
	// file (written to a temporary file, then renamed) cannot be replaced.
	if err := os.Chmod(stateDir, 0o500); err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { os.Chmod(stateDir, 0o700) })
	if !control.CompleteAuth(login.AuthURL) {
		t.Fatalf("control does not know %q", login.AuthURL)
	}
	s.next(30*time.Second, "running")
	ev := s.next(10*time.Second, "error")
	if !strings.HasPrefix(ev.Message, unsavedPrefix) || !strings.Contains(ev.Message, "permission denied") {
		t.Errorf("error message = %q, want %q… permission denied", ev.Message, unsavedPrefix)
	}
	s.stop()
	if keys := stateKeys(t, stateDir); keys["_current-profile"] {
		t.Errorf("the profile reached the disk after all (keys: %v): the test proves nothing", keys)
	}
}

// The moment the login page is completed looks like a node that needs a
// login and has no auth URL. That is not the time to ask for a login.
func TestMonitorLeavesAFinishedLoginAlone(t *testing.T) {
	fs := &fakeStatus{}
	m := &monitor{lc: fs, emit: func(Event) {}, logf: t.Logf, hostname: "faro-mac", port: 80}
	ctx := context.Background()

	// Start: no auth URL yet (the control server has not answered).
	fs.st = ipnstate.Status{BackendState: "NeedsLogin"}
	m.refresh(ctx)
	fs.st = ipnstate.Status{BackendState: "NeedsLogin", AuthURL: "https://login.tailscale.com/a/abc"}
	m.refresh(ctx)
	// Minutes later she completes the page: the URL is gone, the netmap is on its way.
	m.needsLoginSince = time.Now().Add(-kickAfter - time.Minute)
	fs.st = ipnstate.Status{BackendState: "NeedsLogin"}
	m.refresh(ctx)
	m.refresh(ctx)
	if fs.kicked != 0 {
		t.Errorf("StartLoginInteractive calls = %d after a completed login, want 0", fs.kicked)
	}
}

func TestMonitorSaysWhenTheSignInIsNotSaved(t *testing.T) {
	fs := &fakeStatus{st: ipnstate.Status{BackendState: "Running", TailscaleIPs: []netip.Addr{netip.MustParseAddr("100.64.0.1")}}}
	var events []Event
	var saveErr error = errors.New("disk full")
	m := &monitor{lc: fs, emit: func(e Event) { events = append(events, e) }, logf: t.Logf, hostname: "faro-mac", port: 80, saved: func() error { return saveErr }}
	ctx := context.Background()

	m.refresh(ctx)
	m.refresh(ctx) // unchanged: said once
	saveErr = nil  // a later write worked
	m.refresh(ctx)

	running := Event{Type: "running", Hostname: "faro-mac", IPs: []string{"100.64.0.1"}, Port: 80}
	want := []Event{running, {Type: "error", Message: "unsaved: disk full"}, running}
	gotJSON, _ := json.Marshal(events)
	wantJSON, _ := json.Marshal(want)
	if string(gotJSON) != string(wantJSON) {
		t.Errorf("events:\n got %s\nwant %s", gotJSON, wantJSON)
	}
}

func TestSessionStoreKnowsWhatIsOnDisk(t *testing.T) {
	if os.Geteuid() == 0 {
		t.Skip("root writes to read-only folders")
	}
	dir := t.TempDir()
	st, err := openSessionStore(filepath.Join(dir, "tailscaled.state"), t.Logf)
	if err != nil {
		t.Fatal(err)
	}
	write := func(k ipn.StateKey, v string) error { return st.WriteState(k, []byte(v)) }

	// Only the machine key, as on a node that never signed in (or whose
	// sign-in tailscale kept in memory).
	if err := write(ipn.MachineKeyStateKey, "privkey:00"); err != nil {
		t.Fatal(err)
	}
	if err := st.saved(); err == nil {
		t.Error("saved() = nil with no profile in the file")
	}
	if err := errors.Join(write("profile-abcd", "{}"), write(ipn.CurrentProfileStateKey, "profile-abcd")); err != nil {
		t.Fatal(err)
	}
	if err := st.saved(); err != nil {
		t.Errorf("saved() = %v with the profile in the file", err)
	}

	// A write that fails: the store has the new value, the file does not.
	os.Chmod(dir, 0o500)
	t.Cleanup(func() { os.Chmod(dir, 0o700) })
	if err := write("profile-abcd", `{"new":true}`); err == nil {
		t.Fatal("writing into a read-only folder worked")
	}
	if err := st.saved(); err == nil || !errors.Is(err, os.ErrPermission) {
		t.Errorf("saved() = %v after a failed write, want the permission error", err)
	}
	// The next write that works carries everything.
	os.Chmod(dir, 0o700)
	if err := write(ipn.KnownProfilesStateKey, "{}"); err != nil {
		t.Fatal(err)
	}
	if err := st.saved(); err != nil {
		t.Errorf("saved() = %v after a write that worked", err)
	}
}
