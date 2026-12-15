package com.faro.mobile;

/** The first failed WebView connection may ask for one native recovery in this foreground cycle. */
final class WakeChecks {
    private boolean checked;
    private boolean longWake;

    void resumed(long awayMs) {
        checked = false;
        longWake = awayMs >= 300_000;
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
