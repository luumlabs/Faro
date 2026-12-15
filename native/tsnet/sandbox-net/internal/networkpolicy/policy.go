package networkpolicy

import (
	"net/netip"
	"strings"
)

var metadata = map[netip.Addr]bool{
	netip.MustParseAddr("100.100.100.200"):    true,
	netip.MustParseAddr("fd00:ec2::254"):      true,
	netip.MustParseAddr("fd20:ce::254"):       true,
	netip.MustParseAddr("fd00:c1::a9fe:a9fe"): true,
}

type Policy struct {
	Mode      string
	Blocked   map[uint16]bool
	Resolvers map[netip.Addr]netip.Addr
	Remote    func(netip.Addr) bool
}

func resolverLine(line string) (string, netip.Addr) {
	if i := strings.IndexAny(line, "#;"); i >= 0 {
		line = line[:i]
	}
	fields := strings.Fields(line)
	if len(fields) != 2 || fields[0] != "nameserver" {
		return "", netip.Addr{}
	}
	ip, err := netip.ParseAddr(fields[1])
	if err != nil {
		return "", netip.Addr{}
	}
	return fields[1], ip.Unmap()
}

func Nameservers(config string) map[netip.Addr]netip.Addr {
	resolvers := map[netip.Addr]netip.Addr{}
	for _, line := range strings.Split(config, "\n") {
		if _, ip := resolverLine(line); ip.IsValid() {
			resolvers[ip.WithZone("")] = ip
		}
	}
	return resolvers
}

// Apply the policy to the actual numeric peer after undoing the tunnel's loopback translation.
func (p Policy) PermittedPeer(ip netip.Addr, port uint16) (netip.AddrPort, bool) {
	ip = ip.Unmap().WithZone("")
	if ip.Is4() {
		octets := ip.As4()
		if octets[0] == 240 {
			octets[0] = 127
			ip = netip.AddrFrom4(octets)
		}
	} else if ip == netip.MustParseAddr("2001:db8:ffff::1") {
		ip = netip.IPv6Loopback()
	}
	peer := netip.AddrPortFrom(ip, port)
	if (p.Mode != "internet" && p.Mode != "local") || !ip.IsValid() || ip.IsUnspecified() || ip.IsMulticast() ||
		ip == netip.MustParseAddr("255.255.255.255") {
		return peer, false
	}
	// Only the configured DNS service is reachable on a link-local or metadata host.
	if resolver, ok := p.Resolvers[ip]; port == 53 && !p.Blocked[port] && ok {
		return netip.AddrPortFrom(resolver, port), true
	}
	if ip.IsLinkLocalUnicast() || metadata[ip] {
		return peer, false
	}
	if p.Mode == "internet" || p.Blocked[port] {
		if ip.IsLoopback() {
			return peer, false
		}
		return peer, p.Remote(ip)
	}
	return peer, true
}

// The host's interface name generally does not exist in the private namespace.
// Give libc a valid zone there; the relay retains the host zone when dialing.
func GuestResolverConfig(config string) string {
	lines := strings.Split(config, "\n")
	for i, line := range lines {
		value, ip := resolverLine(line)
		if ip.Is6() && ip.IsLinkLocalUnicast() {
			lines[i] = strings.Replace(line, value, ip.WithZone("faro0").String(), 1)
		}
	}
	return strings.Join(lines, "\n")
}
