// Faro's unprivileged relay. Only this process opens host IP sockets. The program
// inside bubblewrap gets a private network stack and never inherits a host socket.
package main

import (
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"net"
	"net/netip"
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"strings"
	"syscall"
	"time"

	"faro/tsnet/sandbox-net/internal/networkpolicy"

	"github.com/jsimonetti/rtnetlink"
	"golang.org/x/sys/unix"
	"gvisor.dev/gvisor/pkg/tcpip"
	"gvisor.dev/gvisor/pkg/tcpip/adapters/gonet"
	"gvisor.dev/gvisor/pkg/tcpip/header"
	"gvisor.dev/gvisor/pkg/tcpip/link/fdbased"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv4"
	"gvisor.dev/gvisor/pkg/tcpip/network/ipv6"
	"gvisor.dev/gvisor/pkg/tcpip/stack"
	"gvisor.dev/gvisor/pkg/tcpip/transport/tcp"
	"gvisor.dev/gvisor/pkg/tcpip/transport/udp"
	"gvisor.dev/gvisor/pkg/waiter"
)

const launcher = "/usr/lib/faro-server/sandbox-net"

func check(err error) {
	if err != nil {
		fmt.Fprintln(os.Stderr, "sandbox:", err)
		os.Exit(1)
	}
}

// The setup code is static. The connector's loader, PATH and Node options belong
// only to the final program. Never start a host utility with its environment.
var clean = []string{"PATH=/usr/sbin:/usr/bin:/sbin:/bin"}

type launchData struct {
	Environment []string
	Mounts      []mountIdentity
}

func main() {
	runtime.LockOSThread()
	args := os.Args[1:]
	if len(args) < 2 {
		check(errors.New("missing sandbox arguments"))
	}
	if args[0] == "setup" {
		check(setup(args[1:]))
		return
	}
	if args[0] == "inside" {
		check(inside(args[1:]))
		return
	}
	if args[0] == "probe-peer" {
		check(probePeer(args[1:]))
		return
	}
	parent, err := strconv.Atoi(args[0])
	check(err)
	args = args[1:]
	check(unix.Prctl(unix.PR_SET_PDEATHSIG, uintptr(unix.SIGKILL), 0, 0, 0))
	if os.Getppid() != parent {
		check(errors.New("sandbox parent exited"))
	}
	if len(args) < 4 {
		check(errors.New("missing sandbox policy"))
	}
	mode := args[0]
	if mode == "probe" {
		mode = "local"
		allowed, denied, err := probeListeners()
		check(err)
		args[1] = strconv.Itoa(denied.Addr().(*net.TCPAddr).Port)
		args = append(args, allowed.Addr().String(), denied.Addr().String())
	}
	if mode != "local" && mode != "internet" && mode != "none" {
		check(errors.New("invalid network policy"))
	}
	blocked := map[uint16]bool{}
	for _, raw := range strings.FieldsFunc(args[1], func(c rune) bool { return c == ',' }) {
		n, err := strconv.ParseUint(raw, 10, 16)
		check(err)
		blocked[uint16(n)] = true
	}
	// The trusted parent passes environment entries through a private descriptor,
	// so connector credentials do not appear in a host process's command line.
	env, err := unix.MemfdCreate("sandbox-env", unix.MFD_CLOEXEC)
	check(err)
	envFile := os.NewFile(uintptr(env), "sandbox-env")
	pair, err := unix.Socketpair(unix.AF_UNIX, unix.SOCK_SEQPACKET|unix.SOCK_CLOEXEC, 0)
	check(err)
	peer := os.NewFile(uintptr(pair[1]), "sandbox-setup")
	callback, err := strconv.ParseUint(args[2], 10, 16)
	check(err)
	if callback != 0 && (mode != "local" || callback < 1024 || blocked[uint16(callback)]) {
		check(errors.New("invalid sandbox callback port"))
	}
	cmd := exec.Command("/usr/lib/faro-server/sandbox-ns", append([]string{strconv.Itoa(os.Getpid()), mode, args[2]}, args[3:]...)...)
	cmd.Env = clean
	cmd.Stdin = os.Stdin
	cmd.Stdout = os.Stdout
	cmd.Stderr = os.Stderr
	cmd.ExtraFiles = []*os.File{peer, envFile}
	cmd.SysProcAttr = &syscall.SysProcAttr{Pdeathsig: syscall.SIGKILL}
	data := launchData{}
	for _, entry := range os.Environ() {
		if os.Getenv("FARO_BOX_ENV") == "1" {
			name, ok := strings.CutPrefix(entry, "FARO_BOX_ENV_")
			if !ok {
				continue
			}
			entry = name
		}
		data.Environment = append(data.Environment, entry)
	}
	check(pinMounts(cmd.Args[4:], mode, &cmd.ExtraFiles, &data.Mounts))
	check(json.NewEncoder(envFile).Encode(data))
	_, err = envFile.Seek(0, 0)
	check(err)
	if err := cmd.Start(); errors.Is(err, unix.EACCES) {
		check(errors.New("FARO_SANDBOX_GROUP"))
	} else {
		check(err)
	}
	for _, f := range cmd.ExtraFiles[2:] {
		f.Close()
	}
	peer.Close()
	envFile.Close()
	if mode != "none" {
		go func() { check(relay(pair[0], mode, blocked, uint16(callback))) }()
	}
	if err := cmd.Wait(); err != nil {
		if e, ok := err.(*exec.ExitError); ok && e.ExitCode() > 0 {
			os.Exit(e.ExitCode())
		}
		check(err)
	}
}

func inside(args []string) error {
	if len(args) < 2 {
		return errors.New("missing sandbox command")
	}
	// The final program inherits stdio only, even if a future bwrap keeps another fd.
	if err := unix.CloseRange(3, ^uint(0), unix.CLOSE_RANGE_CLOEXEC); err != nil {
		return err
	}
	envFile := os.NewFile(4, "sandbox-launch")
	var data launchData
	if err := json.NewDecoder(envFile).Decode(&data); err != nil {
		return err
	}
	envFile.Close()
	if err := verifyMounts(data.Mounts); err != nil {
		return err
	}
	// Bubblewrap drops every capability before the first guest executable.
	var caps [2]unix.CapUserData
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	if err := unix.Capget(&hdr, &caps[0]); err != nil {
		return err
	}
	if caps != [2]unix.CapUserData{} {
		return errors.New("sandbox retained capabilities")
	}
	os.Clearenv()
	for _, v := range data.Environment {
		if k, val, ok := strings.Cut(v, "="); ok {
			os.Setenv(k, val)
		}
	}
	path, err := exec.LookPath(args[1])
	if err != nil {
		return err
	}
	return unix.Exec(path, args[1:], os.Environ())
}

// Network setup runs against the installed system utilities before any caller-supplied
// mounts. Bubblewrap receives only mount operations and runs the guest without capabilities.
func setup(args []string) error {
	if len(args) < 1 {
		return errors.New("missing relay PID")
	}
	parent, err := strconv.Atoi(args[0])
	if err != nil {
		return err
	}
	if err := unix.Prctl(unix.PR_SET_PDEATHSIG, uintptr(unix.SIGKILL), 0, 0, 0); err != nil {
		return err
	}
	if os.Getppid() != parent {
		return errors.New("sandbox relay exited")
	}
	args = args[1:]
	// Network utilities inherit stdio only. Keep the launch file and pinned
	// mounts open here and pass precisely those descriptors to bubblewrap.
	if err := unix.CloseRange(3, ^uint(0), unix.CLOSE_RANGE_CLOEXEC); err != nil {
		return err
	}
	if len(args) < 3 || (args[0] != "local" && args[0] != "internet" && args[0] != "none") {
		return errors.New("invalid setup arguments")
	}
	// Even a mistaken administrative invocation must leave the host network alone.
	mapping, err := os.ReadFile("/proc/self/uid_map")
	if err != nil {
		return err
	}
	fields := strings.Fields(string(mapping))
	if len(fields) != 3 || fields[0] != "0" || fields[2] != "1" {
		return errors.New("expected a private user namespace")
	}
	// The namespace creator is also executable directly. Treat its arguments
	// exactly like the arguments the relay pinned, including the command boundary.
	lastPinned := 4
	if err := walkMounts(args[2:], args[0], func(int) error { lastPinned++; return nil }); err != nil {
		return err
	}
	callback, err := strconv.ParseUint(args[1], 10, 16)
	if err != nil {
		return err
	}
	if args[0] != "none" {
		fd, err := unix.Open("/dev/net/tun", unix.O_RDWR|unix.O_CLOEXEC|unix.O_NONBLOCK, 0)
		if err != nil {
			return err
		}
		req, err := unix.NewIfreq("faro0")
		if err != nil {
			return err
		}
		req.SetUint16(unix.IFF_TUN | unix.IFF_NO_PI)
		if err = unix.IoctlIfreq(fd, unix.TUNSETIFF, req); err != nil {
			return err
		}
		// Only the peer on the other end of faro0 can open a host socket.
		for _, line := range []string{
			"link set lo up", "link set faro0 up",
			"addr add 192.0.2.1/32 dev faro0", "-6 addr add 2001:db8::1/128 dev faro0 nodad",
			"route add default dev faro0", "-6 route add default dev faro0", "-6 route replace fe80::/10 dev faro0 src 2001:db8::1",
		} {
			c := exec.Command("/usr/sbin/ip", strings.Fields(line)...)
			c.Dir = "/"
			c.Env = clean
			c.Stderr = os.Stderr
			if err = c.Run(); err != nil {
				return err
			}
		}
		// A host loopback source is invalid on a Linux tunnel. Translate loopback
		// in the private namespace; conntrack restores the original peer on replies.
		// Allow loopback sources only on this namespace's private tunnel. A chain's name
		// must not be an nft keyword (snat, dnat, masquerade…): the parser refuses it.
		if err := os.WriteFile("/proc/sys/net/ipv4/conf/faro0/route_localnet", []byte("1"), 0); err != nil {
			return err
		}
		except := ""
		inbound := ""
		if callback != 0 {
			except = fmt.Sprintf("tcp dport %d return", callback)
			inbound = fmt.Sprintf("chain input_nat { type nat hook prerouting priority dstnat; iifname faro0 ip daddr 192.0.2.1 tcp dport %d dnat to 127.0.0.1; }", callback)
		}
		rules := `table ip faro {
 chain output { type nat hook output priority dstnat; policy accept;
  ` + except + `
  ip daddr 127.0.0.0/8 dnat ip prefix to ip daddr map { 127.0.0.0/8 : 240.0.0.0/8 }
 }
 chain post { type nat hook postrouting priority srcnat; oifname faro0 ip saddr 127.0.0.0/8 snat to 192.0.2.1; }
 ` + inbound + `
}
table ip6 faro {
 chain output { type nat hook output priority dstnat; policy accept;
  ` + except + `
  ip6 daddr ::1 dnat to 2001:db8:ffff::1
 }
 chain post { type nat hook postrouting priority srcnat; oifname faro0 ip6 saddr ::1 snat to 2001:db8::1; }
}`
		nft := exec.Command("/usr/sbin/nft", "-f", "-")
		nft.Dir = "/"
		nft.Env, nft.Stdin, nft.Stderr = clean, strings.NewReader(rules), os.Stderr
		if err = nft.Run(); err != nil {
			return err
		}
		if err = unix.Sendmsg(3, []byte{1}, unix.UnixRights(fd), nil, 0); err != nil {
			return err
		}
		unix.Close(fd)
		ack := make([]byte, 1)
		if n, err := unix.Read(3, ack); err != nil || n != 1 || ack[0] != 1 {
			return errors.New("private network setup failed")
		}
	}
	unix.Close(3)
	if err := unix.Prctl(unix.PR_SET_NO_NEW_PRIVS, 1, 0, 0, 0); err != nil {
		return err
	}
	filter, err := guestFilter(args[0] != "none")
	if err != nil {
		return err
	}
	defer filter.Close()
	if err := dropBoundingSet(); err != nil {
		return err
	}
	const bwrap = "/usr/bin/bwrap"
	flags := []string{bwrap, "--unshare-ipc", "--unshare-pid", "--unshare-uts", "--unshare-cgroup-try",
		"--new-session", "--die-with-parent", "--cap-drop", "ALL", "--seccomp", strconv.Itoa(int(filter.Fd())), "--proc", "/proc", "--dev", "/dev",
		"--tmpfs", "/tmp", "--tmpfs", "/var/tmp"}
	for fd := 4; fd <= lastPinned; fd++ {
		if _, err := unix.FcntlInt(uintptr(fd), unix.F_SETFD, 0); err != nil {
			return err
		}
	}
	return unix.Exec(bwrap, append(flags, args[2:]...), clean)
}

// Ask the kernel about the numeric destination just before dialing, including
// routes marked local that are not primary addresses of a network interface.
func remoteRoute(c *rtnetlink.Conn, ip netip.Addr) bool {
	family := uint8(unix.AF_INET6)
	if ip.Is4() {
		family = unix.AF_INET
	}
	routes, err := c.Route.Get(&rtnetlink.RouteMessage{Family: family, DstLength: uint8(ip.BitLen()), Attributes: rtnetlink.RouteAttributes{Dst: ip.AsSlice()}})
	return err == nil && len(routes) == 1 && routes[0].Type == unix.RTN_UNICAST
}

func destination(id stack.TransportEndpointID, policy networkpolicy.Policy) (string, bool) {
	ip, ok := netip.AddrFromSlice(id.LocalAddress.AsSlice())
	if !ok {
		return "", false
	}
	peer, ok := policy.PermittedPeer(ip, id.LocalPort)
	return peer.String(), ok
}

func relay(sock int, mode string, blocked map[uint16]bool, callback uint16) error {
	oob := make([]byte, unix.CmsgSpace(4))
	_, n, _, _, err := unix.Recvmsg(sock, make([]byte, 1), oob, 0)
	if err != nil {
		return err
	}
	msgs, err := unix.ParseSocketControlMessage(oob[:n])
	if err != nil || len(msgs) != 1 {
		return errors.New("no private tunnel")
	}
	fds, err := unix.ParseUnixRights(&msgs[0])
	if err != nil || len(fds) != 1 {
		return errors.New("no private tunnel descriptor")
	}
	defer unix.Close(sock)
	link, err := fdbased.New(&fdbased.Options{FDs: fds, MTU: 1500})
	if err != nil {
		return err
	}
	s := stack.New(stack.Options{NetworkProtocols: []stack.NetworkProtocolFactory{ipv4.NewProtocolWithOptions(ipv4.Options{AllowExternalLoopbackTraffic: true}), ipv6.NewProtocolWithOptions(ipv6.Options{AllowExternalLoopbackTraffic: true})}, TransportProtocols: []stack.TransportProtocolFactory{tcp.NewProtocol, udp.NewProtocol}})
	if e := s.CreateNIC(1, link); e != nil {
		return errors.New(e.String())
	}
	if e := s.SetPromiscuousMode(1, true); e != nil {
		return errors.New(e.String())
	}
	if e := s.SetSpoofing(1, true); e != nil {
		return errors.New(e.String())
	}
	s.SetRouteTable([]tcpip.Route{{Destination: header.IPv4EmptySubnet, NIC: 1}, {Destination: header.IPv6EmptySubnet, NIC: 1}})
	// One netlink connection serializes route queries. Check each outgoing
	// datagram so a routing change cannot turn an existing flow into host access.
	routes, err := rtnetlink.Dial(nil)
	if err != nil {
		return err
	}
	resolv, _ := os.ReadFile("/etc/resolv.conf")
	policy := networkpolicy.Policy{Mode: mode, Blocked: blocked, Resolvers: networkpolicy.Nameservers(string(resolv)), Remote: func(ip netip.Addr) bool { return remoteRoute(routes, ip) }}
	slots := make(flowSlots, 256)
	tf := tcp.NewForwarder(s, 0, cap(slots), func(r *tcp.ForwarderRequest) {
		if !slots.acquire() {
			r.Complete(true)
			return
		}
		defer slots.release()
		dst, ok := destination(r.ID(), policy)
		if !ok {
			r.Complete(true)
			return
		}
		host, err := net.DialTimeout("tcp", dst, 15*time.Second)
		if err == nil {
			if _, stillAllowed := destination(r.ID(), policy); !stillAllowed {
				host.Close()
				r.Complete(true)
				return
			}
		}
		if err != nil {
			r.Complete(true)
			return
		}
		var q waiter.Queue
		ep, e := r.CreateEndpoint(&q)
		r.Complete(e != nil)
		if e != nil {
			host.Close()
			return
		}
		guest := gonet.NewTCPConn(&q, ep)
		bridgeTCP(guest, host.(*net.TCPConn), 30*time.Second)
	})
	s.SetTransportProtocolHandler(tcp.ProtocolNumber, tf.HandlePacket)
	datagrams := make(flowSlots, 256)
	uf := udp.NewForwarder(s, func(r *udp.ForwarderRequest) bool {
		dst, ok := destination(r.ID(), policy)
		if !ok {
			return false
		}
		if !datagrams.acquire() {
			return false
		}
		host, err := net.Dial("udp", dst)
		if err != nil {
			datagrams.release()
			return false
		}
		var q waiter.Queue
		ep, e := r.CreateEndpoint(&q)
		if e != nil {
			host.Close()
			datagrams.release()
			return false
		}
		guest := gonet.NewUDPConn(&q, ep)
		id := r.ID()
		go func() {
			defer datagrams.release()
			done := make(chan struct{})
			go func() { copyPackets(guest, host, nil, 30*time.Second); close(done) }()
			copyPackets(host, guest, func() bool { _, ok := destination(id, policy); return ok }, 30*time.Second)
			<-done
		}()
		return true
	})
	s.SetTransportProtocolHandler(udp.ProtocolNumber, uf.HandlePacket)
	if callback != 0 {
		if err := publishCallback(s, callback, slots); err != nil {
			if !errors.Is(err, unix.EADDRINUSE) {
				return err
			}
			// Only this fixed record is displayed by Faro. Guest stderr stays private.
			fmt.Fprintf(os.Stderr, "FARO_CALLBACK_BUSY %d\n", callback)
		} else {
			fmt.Fprintf(os.Stderr, "FARO_CALLBACK_READY %d\n", callback)
		}
	}
	_, err = unix.Write(sock, []byte{1})
	return err
}

// Browsers can resolve localhost to either loopback family. Both listeners
// reach the connector's fixed IPv4 callback, never a request-supplied peer.
func publishCallback(s *stack.Stack, callback uint16, slots flowSlots) error {
	addr := tcpip.AddrFrom4([4]byte{192, 0, 2, 2})
	if e := s.AddProtocolAddress(1, tcpip.ProtocolAddress{Protocol: ipv4.ProtocolNumber, AddressWithPrefix: addr.WithPrefix()}, stack.AddressProperties{}); e != nil {
		return errors.New(e.String())
	}
	listener, err := net.ListenTCP("tcp4", &net.TCPAddr{IP: net.IPv4(127, 0, 0, 1), Port: int(callback)})
	if err != nil {
		return fmt.Errorf("localhost callback %d: %w", callback, err)
	}
	v6, err := net.ListenTCP("tcp6", &net.TCPAddr{IP: net.IPv6loopback, Port: int(callback)})
	if err != nil && !errors.Is(err, unix.EAFNOSUPPORT) && !errors.Is(err, unix.EADDRNOTAVAIL) {
		listener.Close()
		return fmt.Errorf("IPv6 localhost callback %d: %w", callback, err)
	}
	accept := func(listener *net.TCPListener) {
		for {
			host, err := listener.AcceptTCP()
			if err != nil {
				return
			}
			if !slots.acquire() {
				host.Close()
				continue
			}
			go func() {
				defer slots.release()
				ctx, cancel := context.WithTimeout(context.Background(), 5*time.Second)
				defer cancel()
				target := tcpip.FullAddress{NIC: 1, Addr: tcpip.AddrFrom4([4]byte{192, 0, 2, 1}), Port: callback}
				guest, err := gonet.DialContextTCP(ctx, s, target, ipv4.ProtocolNumber)
				if err != nil {
					host.Close()
					return
				}
				bridgeTCP(host, guest, 30*time.Second)
			}()
		}
	}
	go accept(listener)
	if v6 != nil {
		go accept(v6)
	}
	return nil
}
