package networkpolicy

import (
	"net/netip"
	"testing"
)

func TestDestinationPolicy(t *testing.T) {
	const host = "192.0.2.9"
	const remote = "198.51.100.7"
	for _, tc := range []struct {
		mode, ip string
		port     uint16
		want     bool
	}{
		{"none", remote, 443, false}, {"internet", remote, 47820, true}, {"internet", host, 443, false}, {"internet", "::ffff:127.0.0.1", 80, false},
		{"internet", "240.0.0.4", 443, false}, {"local", "240.0.0.4", 1143, true}, {"local", "240.0.0.4", 47820, false},
		{"local", "2001:db8:ffff::1", 47820, false}, {"local", "::1", 1143, true}, {"local", host, 47820, false}, {"local", remote, 47820, true},
	} {
		t.Run(tc.mode+"/"+tc.ip, func(t *testing.T) {
			p := Policy{Mode: tc.mode, Blocked: map[uint16]bool{47820: true}, Remote: func(ip netip.Addr) bool { return ip.String() == remote }}
			_, got := p.PermittedPeer(netip.MustParseAddr(tc.ip), tc.port)
			if got != tc.want {
				t.Fatalf("permitted = %t, want %t", got, tc.want)
			}
		})
	}
}

func TestMetadataIsDeniedEvenWhenRoutedAsUnicast(t *testing.T) {
	for _, mode := range []string{"internet", "local"} {
		for _, address := range []string{"169.254.169.254", "169.254.0.1", "::ffff:169.254.255.254", "100.100.100.200", "fd00:ec2::254", "fd20:ce::254", "fd20:ce::254%fixture", "fd00:c1::a9fe:a9fe", "fe80::1", "febf::1"} {
			p := Policy{Mode: mode, Remote: func(netip.Addr) bool { return true }}
			if _, ok := p.PermittedPeer(netip.MustParseAddr(address), 80); ok {
				t.Errorf("%s permits %s", mode, address)
			}
		}
	}
}

func TestOnlyConfiguredLoopbackResolversGetTheDNSException(t *testing.T) {
	p := Policy{Mode: "internet", Resolvers: Nameservers("nameserver 127.0.0.53 # stub\n nameserver ::1;stub\n# nameserver 127.0.0.2\nnameserver 192.0.2.9"), Remote: func(netip.Addr) bool { return false }}
	for _, test := range []struct {
		ip    string
		port  uint16
		allow bool
	}{
		{"240.0.0.53", 53, true}, {"240.0.0.53", 54, false}, {"240.0.0.2", 53, false}, {"2001:db8:ffff::1", 53, true}, {"192.0.2.9", 53, true},
	} {
		if _, ok := p.PermittedPeer(netip.MustParseAddr(test.ip), test.port); ok != test.allow {
			t.Errorf("%v: permitted %v", test, ok)
		}
	}
	p.Blocked = map[uint16]bool{53: true}
	if _, ok := p.PermittedPeer(netip.MustParseAddr("240.0.0.53"), 53); ok {
		t.Fatal("reserved port offered as DNS")
	}
}

func TestLinkLocalDNSOnlyOnTheConfiguredAddressAndPort(t *testing.T) {
	for _, mode := range []string{"internet", "local", "none"} {
		for _, raw := range []string{"169.254.169.254", "169.254.169.253", "fe80::53%eth0"} {
			resolver := netip.MustParseAddr(raw)
			ip := resolver.WithZone("")
			p := Policy{Mode: mode, Resolvers: Nameservers("nameserver " + raw), Remote: func(netip.Addr) bool { return true }}
			peer, ok := p.PermittedPeer(ip, 53)
			if ok != (mode != "none") || ok && peer.Addr() != resolver {
				t.Errorf("%s %s: %v %v", mode, raw, peer, ok)
			}
			for _, dst := range []netip.AddrPort{netip.AddrPortFrom(ip, 80), netip.MustParseAddrPort("169.254.33.1:53")} {
				if _, allowed := p.PermittedPeer(dst.Addr(), dst.Port()); allowed {
					t.Errorf("%s permits %s", mode, dst)
				}
			}
			p.Blocked = map[uint16]bool{53: true}
			if _, allowed := p.PermittedPeer(ip, 53); allowed {
				t.Errorf("%s permits reserved DNS port for %s", mode, raw)
			}
		}
	}
}

func TestGuestResolverUsesItsOwnInterface(t *testing.T) {
	config := "search example.test\nnameserver fe80::53%eth3 # host scope\nnameserver 169.254.169.254\n"
	want := "search example.test\nnameserver fe80::53%faro0 # host scope\nnameserver 169.254.169.254\n"
	if got := GuestResolverConfig(config); got != want {
		t.Fatalf("guest resolver config %q", got)
	}
}
