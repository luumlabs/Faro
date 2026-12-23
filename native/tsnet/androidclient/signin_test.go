package androidclient

import (
	"fmt"
	"io"
	"net/http"
	"strings"
	"testing"
	"testing/synctest"
	"time"

	"faro/tsnet/signin"
	"tailscale.com/client/local"
)

// The app reads the status every other second while the person signs in. The page they complete goes away a moment
// before the node runs: asking for another login then would leave this one unsaved.
func TestASignInThatEndsIsNotAskedForAgain(t *testing.T) {
	synctest.Test(t, func(t *testing.T) {
		state, page, asked := "NeedsLogin", "", 0
		node := &Node{local: &local.Client{OmitAuth: true, Transport: fixtureTransport(func(r *http.Request) (*http.Response, error) {
			code, body := http.StatusOK, ""
			switch r.URL.Path {
			case "/localapi/v0/status":
				body = fmt.Sprintf(`{"BackendState":%q,"AuthURL":%q}`, state, page)
			case "/localapi/v0/login-interactive":
				code, asked = http.StatusNoContent, asked+1
			}
			return &http.Response{StatusCode: code, Body: io.NopCloser(strings.NewReader(body))}, nil
		})}}
		read := func(want string) {
			t.Helper()
			if s, err := node.Status(); err != nil || s.State != want || s.AuthURL != page {
				t.Fatalf("status %+v, %v; want %s", s, err, want)
			}
		}
		read("starting")
		page = "https://login.example/a/1"
		read("needsLogin")
		time.Sleep(time.Minute)
		page = ""
		read("starting")
		read("starting")
		state = "Running"
		read("running")
		if asked != 0 {
			t.Fatalf("asked for %d more logins while one was ending", asked)
		}
		state = "NeedsLogin" // the key expired, and nobody offers a page
		read("starting")
		time.Sleep(signin.Patience)
		read("starting")
		if asked != 1 {
			t.Fatalf("asked for %d logins for an expired key, want 1", asked)
		}
	})
}
