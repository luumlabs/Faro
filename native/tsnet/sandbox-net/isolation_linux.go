package main

import (
	"encoding/binary"
	"errors"
	"fmt"
	"io"
	"os"
	"runtime"

	"faro/tsnet/sandbox-net/internal/networkpolicy"

	"golang.org/x/sys/unix"
)

type mountIdentity struct {
	Target string
	Device uint64
	Inode  uint64
}

// Older Debian versions of bwrap resolve bind sources by name. Keep each
// checked inode open until the mount is made, and compare the mounted target
// to it in the new root before running the payload.
func verifyMounts(mounts []mountIdentity) error {
	for _, m := range mounts {
		var st unix.Stat_t
		if err := unix.Stat(m.Target, &st); err != nil {
			return err
		}
		if uint64(st.Dev) != m.Device || st.Ino != m.Inode {
			return errors.New("sandbox mount changed during setup")
		}
	}
	return nil
}

// Both sides accept only mount operations before the fixed guest entry point.
// Capability and namespace flags belong to the trusted setup program alone.
func walkMounts(args []string, mode string, pin func(int) error) error {
	for i := 0; i < len(args); {
		option := args[i]
		i++
		switch option {
		case "--":
			if len(args)-i >= 4 && args[i] == launcher && args[i+1] == "inside" && args[i+2] == mode {
				return nil
			}
			return errors.New("invalid sandbox entry point")
		case "--bind", "--ro-bind":
			if len(args)-i < 2 {
				return errors.New("incomplete mount")
			}
			if pin != nil {
				if err := pin(i); err != nil {
					return err
				}
			}
			i += 2
		case "--symlink":
			i += 2
		case "--tmpfs", "--remount-ro":
			i++
		default:
			return errors.New("unexpected sandbox option")
		}
	}
	return errors.New("missing sandbox command separator")
}

// Read through the pinned descriptor, so replacing resolv.conf cannot change
// which file is adapted. A scoped resolver needs the guest interface name.
func guestResolver(source *os.File) (*os.File, error) {
	info, err := source.Stat()
	if err != nil {
		return nil, err
	}
	if !info.Mode().IsRegular() {
		return nil, errors.New("resolver configuration is not a regular file")
	}
	reader, err := os.OpenFile(fmt.Sprintf("/proc/self/fd/%d", source.Fd()), os.O_RDONLY|unix.O_NONBLOCK, 0)
	if err != nil {
		return nil, err
	}
	defer reader.Close()
	const limit = 1 << 20
	config, err := io.ReadAll(io.LimitReader(reader, limit+1))
	if err != nil {
		return nil, err
	}
	if len(config) > limit {
		return nil, errors.New("resolver configuration too large")
	}
	adapted := networkpolicy.GuestResolverConfig(string(config))
	if adapted == string(config) {
		return source, nil
	}
	fd, err := unix.MemfdCreate("sandbox-resolv.conf", unix.MFD_CLOEXEC)
	if err != nil {
		return nil, err
	}
	file := os.NewFile(uintptr(fd), "sandbox-resolv.conf")
	if _, err := file.WriteString(adapted); err != nil {
		file.Close()
		return nil, err
	}
	return file, nil
}

func pinMounts(args []string, mode string, files *[]*os.File, mounts *[]mountIdentity) error {
	return walkMounts(args, mode, func(i int) error {
		fd, err := unix.Openat2(unix.AT_FDCWD, args[i], &unix.OpenHow{Flags: unix.O_PATH | unix.O_CLOEXEC, Resolve: unix.RESOLVE_NO_SYMLINKS})
		if err != nil {
			return err
		}
		file := os.NewFile(uintptr(fd), "sandbox-mount")
		if args[i-1] == "--ro-bind" && args[i+1] == "/etc/resolv.conf" {
			adapted, err := guestResolver(file)
			if err != nil {
				file.Close()
				return err
			}
			if adapted != file {
				file.Close()
				file = adapted
				fd = int(adapted.Fd())
			}
		}
		*files = append(*files, file)
		var st unix.Stat_t
		if err := unix.Fstat(fd, &st); err != nil {
			return err
		}
		if kind := st.Mode & unix.S_IFMT; kind != unix.S_IFREG && kind != unix.S_IFDIR {
			return errors.New("invalid sandbox mount")
		}
		*mounts = append(*mounts, mountIdentity{Target: args[i+1], Device: uint64(st.Dev), Inode: st.Ino})
		args[i] = fmt.Sprintf("/proc/self/fd/%d", len(*files)+2)
		return nil
	})
}

// A pathname socket inside a chosen folder could belong to a host key agent,
// even across network namespaces. Allow IP sockets in the private stack and
// local socket pairs. Reject other socket families, alternate syscall ABIs and
// asynchronous socket creation. The filter is inherited through fork and exec.
func guestFilter(network bool) (*os.File, error) {
	var arch uint32
	switch runtime.GOARCH {
	case "amd64":
		arch = unix.AUDIT_ARCH_X86_64
	case "arm64":
		arch = unix.AUDIT_ARCH_AARCH64
	default:
		return nil, errors.New("unsupported sandbox architecture")
	}
	const load = unix.BPF_LD | unix.BPF_W | unix.BPF_ABS
	const eq = unix.BPF_JMP | unix.BPF_JEQ | unix.BPF_K
	const ret = unix.BPF_RET | unix.BPF_K
	ipResult := uint32(unix.SECCOMP_RET_ALLOW)
	if !network {
		ipResult = unix.SECCOMP_RET_ERRNO | uint32(unix.EAFNOSUPPORT)
	}
	filter := []unix.SockFilter{
		{Code: load, K: 4}, // seccomp_data.arch
		{Code: eq, K: arch, Jt: 1}, {Code: ret, K: unix.SECCOMP_RET_KILL_PROCESS},
		{Code: load, K: 0}, // seccomp_data.nr
		{Code: unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K, K: 0x40000000, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_KILL_PROCESS},
		// Close nested user namespaces after setup. Ordinary fork,
		// exec and threads keep working through clone's scalar flags.
		{Code: eq, K: unix.SYS_CLONE3, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.ENOSYS)},
		{Code: eq, K: unix.SYS_SETNS, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)},
		{Code: eq, K: unix.SYS_CLONE, Jt: 1}, {Code: eq, K: unix.SYS_UNSHARE, Jf: 3},
		{Code: load, K: 16}, {Code: unix.BPF_JMP | unix.BPF_JSET | unix.BPF_K, K: unix.CLONE_NEWUSER, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)},
		{Code: load, K: 0},
		{Code: eq, K: unix.SYS_IO_URING_SETUP, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.ENOSYS)},
		// A new terminal session does not detach Linux's per-user keyrings.
		{Code: eq, K: unix.SYS_KEYCTL, Jt: 2}, {Code: eq, K: unix.SYS_ADD_KEY, Jt: 1},
		{Code: eq, K: unix.SYS_REQUEST_KEY, Jf: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EPERM)},
		// Only connected stream pairs are needed for subprocess stdio. Datagram
		// pairs can address a pathname socket in a host mount.
		{Code: eq, K: unix.SYS_SOCKETPAIR, Jf: 8},
		{Code: load, K: 16}, {Code: eq, K: unix.AF_UNIX, Jt: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EAFNOSUPPORT)},
		{Code: load, K: 24}, {Code: unix.BPF_ALU | unix.BPF_AND | unix.BPF_K, K: 0xf},
		{Code: eq, K: unix.SOCK_STREAM, Jt: 1}, {Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EAFNOSUPPORT)}, {Code: ret, K: unix.SECCOMP_RET_ALLOW},
		{Code: eq, K: unix.SYS_SOCKET, Jt: 1}, {Code: ret, K: unix.SECCOMP_RET_ALLOW},
		{Code: load, K: 16},                   // seccomp_data.args[0], socket domain
		{Code: eq, K: unix.AF_NETLINK, Jf: 4}, // interface discovery, confined to this namespace
		{Code: load, K: 32}, {Code: eq, K: unix.NETLINK_ROUTE, Jt: 1},
		{Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EAFNOSUPPORT)}, {Code: ret, K: unix.SECCOMP_RET_ALLOW},
		{Code: eq, K: unix.AF_INET, Jt: 2}, {Code: eq, K: unix.AF_INET6, Jt: 1},
		{Code: ret, K: unix.SECCOMP_RET_ERRNO | uint32(unix.EAFNOSUPPORT)}, {Code: ret, K: ipResult},
	}
	// Bubblewrap installs this before its first guest exec, even if a bind
	// target changed. A guest never runs a thread ahead of the filter.
	fd, err := unix.MemfdCreate("sandbox-seccomp", 0)
	if err != nil {
		return nil, err
	}
	f := os.NewFile(uintptr(fd), "sandbox-seccomp")
	if err = binary.Write(f, binary.NativeEndian, filter); err == nil {
		_, err = f.Seek(0, 0)
	}
	if err != nil {
		f.Close()
		return nil, err
	}
	return f, nil
}

// The mapped root needs capabilities for one more exec to build the mount
// namespace. It carries them to bwrap as inheritable bits. --cap-drop ALL
// clears those bits before guest exec, with an already empty bounding set.
func dropBoundingSet() error {
	hdr := unix.CapUserHeader{Version: unix.LINUX_CAPABILITY_VERSION_3}
	var caps [2]unix.CapUserData
	if err := unix.Capget(&hdr, &caps[0]); err != nil {
		return err
	}
	// Only these capabilities are needed to prepare the mount namespace.
	const mountCaps = 1<<unix.CAP_SYS_ADMIN | 1<<unix.CAP_SYS_CHROOT | 1<<unix.CAP_DAC_OVERRIDE | 1<<unix.CAP_SETPCAP
	caps[0].Inheritable = caps[0].Permitted & mountCaps
	caps[1].Inheritable = 0
	if err := unix.Capset(&hdr, &caps[0]); err != nil {
		return err
	}
	for capability := 0; ; capability++ {
		err := unix.Prctl(unix.PR_CAPBSET_DROP, uintptr(capability), 0, 0, 0)
		if errors.Is(err, unix.EINVAL) {
			return nil
		}
		if err != nil {
			return err
		}
	}
}
