package androidclient

import (
	"context"
	"errors"
	"net/netip"
	"os"
	"path/filepath"
	"time"

	"faro/tsnet/signin"
	"faro/tsnet/wake"
	"tailscale.com/client/local"
	"tailscale.com/envknob"
	"tailscale.com/logtail"
	"tailscale.com/tsd"
	"tailscale.com/tsnet"
)

type serverChange struct {
	done     chan struct{}
	opening  bool
	observed bool // An explicit start has arranged for the plugin to poll this open.
	err      error
}

// The operation keeps exclusive ownership of the state directory until it actually finishes,
// even if the bridge caller times out. Status and new lifecycle requests can still take the mutex.
func (node *Node) changeServer(directory string, opening bool, destroyOwner int64,
	work func(*tsnet.Server, *local.Client) (*tsnet.Server, *local.Client, error)) *serverChange {
	previous := node.change
	change := &serverChange{done: make(chan struct{}), opening: opening}
	node.cancelProbe()
	node.change, node.directory = change, directory
	if opening {
		node.openForNextOwner = change
		node.failed = false
	} else if destroyOwner == 0 {
		node.openForNextOwner = nil
	}
	go func() {
		if previous != nil {
			<-previous.done
		}
		node.mu.Lock()
		// A newer start may have claimed the node while this destroy waited for a reopen.
		if destroyOwner == 0 || destroyOwner == node.owner {
			old, client, forwards := node.server, node.local, node.forwards
			node.server, node.local, node.forwards = nil, nil, nil
			node.mu.Unlock()
			for _, f := range forwards {
				f.close()
			}
			server, lc, err := work(old, client)
			node.mu.Lock()
			node.server, node.local, node.failed = server, lc, err != nil
			change.err = err
			if server != nil {
				node.forwards = make(map[string]*forward)
				node.base, node.wakes = netip.Addr{}, new(wake.Node)
				node.login = signin.Watch{}
			}
		}
		if node.openForNextOwner == change {
			node.openForNextOwner = nil
		}
		if node.change == change {
			node.change = nil
			if node.server == nil && !node.failed && !opening {
				node.directory = ""
			}
		}
		close(change.done)
		node.mu.Unlock()
	}()
	return change
}

// Called with mu locked and returns with it locked.
func (node *Node) waitChange(ctx context.Context, change *serverChange) error {
	node.mu.Unlock()
	select {
	case <-ctx.Done():
	case <-change.done:
	}
	node.mu.Lock()
	// Completion can race with the deadline while the caller takes the mutex again.
	select {
	case <-change.done:
		return change.err
	default:
		return ctx.Err()
	}
}

func (node *Node) waitForOpen(ctx context.Context, change *serverChange, observe bool) error {
	if observe {
		change.observed = true
		node.failed = false
	}
	err := node.waitChange(ctx, change)
	if node.change == change {
		// Start hands a pending open to the plugin's status poller. A checked
		// connect still has to report its deadline to the waiting WebView.
		if observe {
			return nil
		}
		node.failed = !change.observed
	}
	return err
}

func (node *Node) validDirectory(directory string) bool {
	return filepath.IsAbs(directory) && filepath.Base(directory) == "faro-tailnet" && (node.directory == "" || directory == node.directory)
}

func (node *Node) Start(directory, hostname, control string, owner int64) error {
	node.mu.Lock()
	defer node.mu.Unlock()
	if !node.validDirectory(directory) || owner <= 0 || owner < node.owner {
		return errors.New("invalid mobile node owner or directory")
	}
	if owner > node.owner && node.openForNextOwner != nil {
		// Every destroy queued behind this unfinished open belongs to an older Activity and will skip its work.
		node.change = node.openForNextOwner
	}
	node.owner = owner
	stops := node.stops
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	for node.change != nil && !node.change.opening {
		if err := node.waitChange(ctx, node.change); err != nil && ctx.Err() != nil {
			return err
		}
	}
	if stops != node.stops || owner != node.owner {
		return errPeer
	}
	change := node.change
	if change == nil {
		if node.server != nil && !node.failed {
			return nil
		}
		change = node.open(directory, hostname, control)
	}
	err := node.waitForOpen(ctx, change, true)
	if stops != node.stops || owner != node.owner {
		return errPeer
	}
	return err
}

func (node *Node) open(directory, hostname, control string) *serverChange {
	return node.changeServer(directory, true, 0, func(old *tsnet.Server, _ *local.Client) (*tsnet.Server, *local.Client, error) {
		if old != nil {
			if err := retireServer(old); err != nil {
				return nil, nil, err
			}
		}
		if err := os.MkdirAll(directory, 0700); err != nil {
			return nil, nil, err
		}
		envknob.SetNoLogsNoSupport()
		logtail.Disable()
		// Android has neither a writable working directory nor a Unix home.
		if err := os.Setenv("TS_LOGS_DIR", directory); err != nil {
			return nil, nil, err
		}
		if err := os.Setenv("XDG_DATA_HOME", filepath.Join(directory, "data")); err != nil {
			return nil, nil, err
		}
		server := &tsnet.Server{Dir: directory, Hostname: hostname, ControlURL: control,
			Logf: func(string, ...any) {}, UserLogf: func(string, ...any) {}}
		// LocalClient starts the server. Even a partially initialized server needs retiring.
		lc, err := server.LocalClient()
		if err != nil {
			_ = retireServer(server)
			return nil, nil, err
		}
		return server, lc, nil
	})
}

// A destroy request carries the Activity's owner. Explicit stop and logout use zero.
func (node *Node) Stop(directory string, logout bool, destroyOwner int64) error {
	node.mu.Lock()
	defer node.mu.Unlock()
	if destroyOwner != 0 && destroyOwner != node.owner {
		return nil
	}
	if !node.validDirectory(directory) {
		return errors.New("invalid private state directory")
	}
	node.stops++
	ctx, cancel := context.WithTimeout(context.Background(), 10*time.Second)
	defer cancel()
	change := node.changeServer(directory, false, destroyOwner, func(old *tsnet.Server, lc *local.Client) (*tsnet.Server, *local.Client, error) {
		if lc != nil && logout {
			logoutCtx, cancel := context.WithTimeout(context.Background(), 4*time.Second)
			_ = lc.Logout(logoutCtx)
			cancel()
		}
		if old != nil {
			if err := retireServer(old); err != nil {
				return nil, nil, err
			}
		}
		if logout {
			return nil, nil, os.RemoveAll(directory)
		}
		return nil, nil, nil
	})
	return node.waitChange(ctx, change)
}

func retireServer(server interface {
	Sys() *tsd.System
	Close() error
}) error {
	// Release packet injection before tsnet waits for the netstack workers.
	if sys := server.Sys(); sys != nil {
		if tun, ok := sys.Tun.GetOK(); ok {
			_ = tun.Close()
		}
	}
	return server.Close()
}
