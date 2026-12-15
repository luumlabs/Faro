//go:build android && cgo

package main

import (
	"encoding/json"
	"testing"
)

func TestConnectRequestKeepsTheWebViewOptions(t *testing.T) {
	var r request
	if err := json.Unmarshal([]byte(`{"op":"connect","host":"fixture.test","port":80,"replacePort":41234,"checkTunnel":true,"reset":true,"revision":7,"queuedMs":42}`), &r); err != nil {
		t.Fatal(err)
	}
	if r.Host != "fixture.test" || r.Port != 80 || r.ReplacePort != 41234 || !r.CheckTunnel || !r.Reset || r.Revision != 7 || r.QueuedMs != 42 {
		t.Fatal("connect lost a bridge option")
	}
}

func TestDestroyRequiresTheActivityOwner(t *testing.T) {
	var r request
	if err := json.Unmarshal([]byte(`{"op":"destroy","owner":8}`), &r); err != nil || r.Owner != 8 {
		t.Fatal("lost the Activity owner", err)
	}
	if _, err := dispatch(request{Op: "destroy"}); err == nil {
		t.Fatal("destroy without an owner became an explicit stop")
	}
}
