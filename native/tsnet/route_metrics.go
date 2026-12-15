package main

import (
	"strconv"
	"strings"
)

// routePackets extracts just the ten per-path counters in the embedded SDK.
// An incomplete sample must never be reported as zero relay traffic.
func routePackets(data []byte) ([6]uint64, bool) {
	var counts [6]uint64
	seen := make(map[string]bool, 10)
	for line := range strings.SplitSeq(string(data), "\n") {
		fields := strings.Fields(line)
		if len(fields) != 2 {
			continue
		}
		name, path, ok := strings.Cut(fields[0], `{path="`)
		if !ok || !strings.HasSuffix(path, `"}`) {
			continue
		}
		index := 0
		switch name {
		case "tailscaled_inbound_packets_total":
		case "tailscaled_outbound_packets_total":
			index = 3
		default:
			continue
		}
		switch strings.TrimSuffix(path, `"}`) {
		case "direct_ipv4", "direct_ipv6":
		case "derp":
			index++
		case "peer_relay_ipv4", "peer_relay_ipv6":
			index += 2
		default:
			continue
		}
		value, err := strconv.ParseUint(fields[1], 10, 64)
		if err != nil || seen[fields[0]] {
			return [6]uint64{}, false
		}
		seen[fields[0]] = true
		counts[index] += value
	}
	return counts, len(seen) == 10
}
