package androidclient

import (
	"context"
	"fmt"
	"io"
	"net/http"
	"path/filepath"
	"testing"
	"time"
	"unsafe"

	"faro/tsnet/internal/tailnettest"
	"github.com/tailscale/wireguard-go/device"
	"tailscale.com/tsnet"
	"tailscale.com/types/key"
	"tailscale.com/types/logger"
)

// The phone slept and the base let go of the session, as WireGuard does three minutes after a handshake. The phone's
// keys look seconds old to it: its Go clock stood still. What is asked right behind the wake is answered at once all the
// same. Left to itself, WireGuard would shake hands again ten seconds or more later.
func TestAWakeReadiesTheSessionTheBaseLetGoOf(t *testing.T) {
	t.Setenv("TS_LOGS_DIR", "") // open() points both into the node's folder
	t.Setenv("XDG_DATA_HOME", "")
	control := tailnettest.Control(t)
	control.RequireAuth, control.AllNodesSameUser = false, true
	ctx, cancel := context.WithTimeout(context.Background(), 90*time.Second)
	defer cancel()

	base := &tsnet.Server{Dir: t.TempDir(), Hostname: "faro-mac", ControlURL: control.HTTPTestServer.URL, Logf: logger.Discard, UserLogf: logger.Discard}
	defer base.Close()
	up, err := base.Up(ctx)
	if err != nil {
		t.Fatal(err)
	}
	listener, err := base.Listen("tcp", ":80")
	if err != nil {
		t.Fatal(err)
	}
	go http.Serve(listener, http.HandlerFunc(func(w http.ResponseWriter, _ *http.Request) { io.WriteString(w, "base") }))

	var node Node
	dir := filepath.Join(t.TempDir(), "faro-tailnet")
	if err := node.Start(dir, "faro-android", control.HTTPTestServer.URL, 1); err != nil {
		t.Fatal(err)
	}
	defer node.Stop(dir, false, 0)
	for {
		if s, _ := node.Status(); s.State == "running" {
			break
		}
		if ctx.Err() != nil {
			t.Fatal("the phone's node did not start")
		}
		time.Sleep(20 * time.Millisecond)
	}
	// One request as the page makes it: the address first, then a connection of its own.
	ask := func(limit time.Duration) error {
		ctx, cancel := context.WithTimeout(ctx, limit)
		defer cancel()
		endpoint, err := node.Connect(ConnectOptions{Host: up.TailscaleIPs[0].String(), Port: 80})
		if err != nil {
			return err
		}
		req, err := http.NewRequestWithContext(ctx, "GET", fmt.Sprintf("%v/?_ft=%v", endpoint["url"], endpoint["secret"]), nil)
		if err != nil {
			return err
		}
		resp, err := (&http.Transport{DisableKeepAlives: true}).RoundTrip(req)
		if err != nil {
			return err
		}
		defer resp.Body.Close()
		if resp.StatusCode != http.StatusOK {
			return fmt.Errorf("the forwarder said %d", resp.StatusCode)
		}
		return nil
	}
	// Two new nodes with no relay between them take some tries to find each other.
	for err := ask(time.Second); err != nil; err = ask(time.Second) {
		if ctx.Err() != nil {
			t.Fatal(err)
		}
		node.Wake()
	}
	self, err := node.local.StatusWithoutPeers(ctx)
	if err != nil {
		t.Fatal(err)
	}
	time.Sleep(2 * time.Second) // a handshake begun anew is given this long before another
	forget(base, self.Self.PublicKey)
	node.Wake()
	if err := ask(3 * time.Second); err != nil {
		t.Fatal(err)
	}
}

func forget(base *tsnet.Server, phone key.NodePublic) {
	// A peer that was idle may already be gone from the base's device, and its session with it.
	if peer, ok := base.Sys().Engine.Get().PeerByKey(phone); ok && peer.IsValid() {
		// wgint.Peer is one pointer to the device's peer (../wake checks it).
		(*(**device.Peer)(unsafe.Pointer(&peer))).ZeroAndFlushAll()
	}
}
