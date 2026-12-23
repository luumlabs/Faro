// Package signin tells when a node that needs a login has to be asked for one. The base (the sidecar) and Android's app
// use it as they read their node's status; the iPhone's TailnetController keeps the same rule in Swift (SignInWatch).
package signin

import (
	"time"

	"tailscale.com/ipn"
)

// Patience is how long a node may need a login with no page to complete. tsnet asks for one by itself as the node
// starts; after a later logout or an expired key nobody does.
const Patience = 8 * time.Second

// Watch follows one node from one read of its status to the next. The zero value is a node that has just started.
type Watch struct {
	since   time.Time // it needs a login since then
	offered bool      // there was a page for it
	asked   bool
}

// Overdue says that nobody has offered the page a node needs: ask the backend for an interactive login. Once for each
// time the node comes to need one: the backend goes on trying by itself.
//
// A page that was there and is gone, with the node still in need of a login, is one the person has just completed: the
// node is fetching its first network map. Another login then would begin with a new node key while the node runs on the
// first, which tailscale never writes to the state file: the next start would ask to sign in again.
func (w *Watch) Overdue(state, authURL string) bool {
	if state != ipn.NeedsLogin.String() {
		*w = Watch{}
		return false
	}
	if w.since.IsZero() {
		w.since = time.Now()
	}
	w.offered = w.offered || authURL != ""
	if w.offered || w.asked || time.Since(w.since) < Patience {
		return false
	}
	w.asked = true
	return true
}
