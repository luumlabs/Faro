//go:build !linux

package androidclient

import "time"

// Host tests can also exercise the forwarder on systems without Linux's boot clock.
func activityNanos() int64 { return time.Now().UnixNano() }
