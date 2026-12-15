package androidclient

import "golang.org/x/sys/unix"

// Android's monotonic clock pauses in deep sleep. Boot time includes that gap.
func activityNanos() int64 {
	var ts unix.Timespec
	if unix.ClockGettime(unix.CLOCK_BOOTTIME, &ts) != nil {
		return 0
	}
	return ts.Nano()
}
