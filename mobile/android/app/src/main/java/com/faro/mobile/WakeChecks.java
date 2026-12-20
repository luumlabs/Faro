package com.faro.mobile;

/** The first failed WebView connection may ask for one native recovery in this foreground cycle. */
final class WakeChecks {
    private boolean checked;
    private boolean longWake;

    void resumed(long awayMs) {
        checked = false;
        longWake = awayMs >= 300_000;
    }

    // The WebView can diagnose a new path without a foreground transition. Observations
    // from the old route must not block recovery or start an unrelated long-wake probe.
    void pathChanged() {
        checked = false;
        longWake = false;
    }

    boolean take(boolean requested, boolean currentPath) {
        if (checked || !requested || !currentPath) return false;
        checked = true;
        return true;
    }

    boolean prepare(boolean currentPath) {
        return !checked && longWake && currentPath;
    }
}
