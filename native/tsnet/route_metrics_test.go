package main

import (
	"fmt"
	"strings"
	"testing"
)

func TestRoutePackets(t *testing.T) {
	var data strings.Builder
	data.WriteString("# HELP unrelated\nunrelated_metric 42\n")
	for i, path := range []string{"direct_ipv4", "direct_ipv6", "derp", "peer_relay_ipv4", "peer_relay_ipv6"} {
		for j, direction := range []string{"inbound", "outbound"} {
			fmt.Fprintf(&data, "tailscaled_%s_packets_total{path=%q} %d\n", direction, path, i+1+j)
		}
	}
	counts, ok := routePackets([]byte(data.String()))
	if !ok || counts != [6]uint64{3, 3, 9, 5, 4, 11} {
		t.Fatalf("unexpected route counts %v, complete=%t", counts, ok)
	}
	for _, invalid := range []string{"", strings.Replace(data.String(), "derp", "unavailable", 1), data.String() + data.String()} {
		if _, ok := routePackets([]byte(invalid)); ok {
			t.Fatal("accepted incomplete or duplicated route metrics")
		}
	}
}
