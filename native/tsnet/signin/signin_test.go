package signin

import (
	"testing"
	"testing/synctest"
	"time"
)

const page = "https://login.example/a/1"

type read struct {
	after          time.Duration
	state, authURL string
	overdue        bool
}

func TestOverdue(t *testing.T) {
	for name, reads := range map[string][]read{
		"a node that starts asks by itself": {
			{0, "NeedsLogin", "", false}, {Patience - time.Second, "NeedsLogin", "", false}, {time.Minute, "NeedsLogin", page, false}},
		"a page just completed is no page missing": {
			{0, "NeedsLogin", "", false}, {time.Second, "NeedsLogin", page, false}, {time.Minute, "NeedsLogin", "", false}, {time.Minute, "NeedsLogin", "", false}, {0, "Running", "", false}},
		"the key expires later: asked once, after a while": {
			{0, "Running", "", false}, {time.Hour, "NeedsLogin", "", false}, {time.Second, "NeedsLogin", "", false}, {Patience, "NeedsLogin", "", true}, {time.Minute, "NeedsLogin", "", false}},
		"and again the next time": {
			{0, "NeedsLogin", "", false}, {Patience, "NeedsLogin", "", true}, {0, "NeedsLogin", page, false}, {0, "Running", "", false},
			{time.Hour, "NeedsLogin", "", false}, {Patience, "NeedsLogin", "", true}},
	} {
		t.Run(name, func(t *testing.T) {
			synctest.Test(t, func(t *testing.T) {
				var w Watch
				for i, r := range reads {
					time.Sleep(r.after)
					if got := w.Overdue(r.state, r.authURL); got != r.overdue {
						t.Fatalf("read %d (%s %q): overdue = %v, want %v", i, r.state, r.authURL, got, r.overdue)
					}
				}
			})
		})
	}
}
