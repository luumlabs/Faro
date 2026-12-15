package main

import (
	"os"
	"os/exec"
	"runtime"
	"strconv"
	"testing"
	"unsafe"

	"golang.org/x/sys/unix"
)

func TestOnlyMountsCanPrecedeTheFixedGuestEntryPoint(t *testing.T) {
	end := []string{"--", launcher, "inside", "none", "fixture", "--cap-add", "ALL"}
	for _, args := range [][]string{end, append([]string{"--ro-bind", "/one", "/two", "--tmpfs", "/holder", "--remount-ro", "/holder"}, end...)} {
		if err := walkMounts(args, "none", nil); err != nil {
			t.Fatal(err)
		}
	}
	for _, args := range [][]string{{"--"}, {"--bind"}, {"--tmpfs", "/work"}, {"--", "fixture"}, {"--", launcher, "inside", "local", "fixture"}, append([]string{"--cap-add", "ALL"}, end...)} {
		if err := walkMounts(args, "none", nil); err == nil {
			t.Errorf("accepted %v", args)
		}
	}
}

// Use a disposable child: setup changes its death signal and descriptor flags.
func TestSetupRearmsParentDeathAndClosesHostDescriptorsOnExec(t *testing.T) {
	if os.Getenv("FARO_TEST_SETUP_FDS") == "1" {
		runtime.LockOSThread()
		defer runtime.UnlockOSThread()
		if err := setup([]string{strconv.Itoa(os.Getppid())}); err == nil || err.Error() != "invalid setup arguments" {
			t.Fatal("setup did not finish its initial checks", err)
		}
		var signal int32
		if err := unix.Prctl(unix.PR_GET_PDEATHSIG, uintptr(unsafe.Pointer(&signal)), 0, 0, 0); err != nil || signal != int32(unix.SIGKILL) {
			t.Fatal("parent death was not rearmed", signal, err)
		}
		for fd := 3; fd <= 5; fd++ {
			flags, err := unix.FcntlInt(uintptr(fd), unix.F_GETFD, 0)
			if err != nil || flags&unix.FD_CLOEXEC == 0 {
				t.Fatalf("fd %d flags %d: %v", fd, flags, err)
			}
		}
		return
	}
	f, err := os.Open("/dev/null")
	if err != nil {
		t.Fatal(err)
	}
	defer f.Close()
	cmd := exec.Command(os.Args[0], "-test.run=^TestSetupRearmsParentDeathAndClosesHostDescriptorsOnExec$")
	cmd.Env = append(os.Environ(), "FARO_TEST_SETUP_FDS=1")
	cmd.ExtraFiles = []*os.File{f, f, f}
	if output, err := cmd.CombinedOutput(); err != nil {
		t.Fatalf("%v: %s", err, output)
	}
}
