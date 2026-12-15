package com.faro.mobile;

/** One system credential result belongs to one call, one key and the message shown for it. */
final class ScreenLockApproval<T> {
    // Allow the credential activity to return and Keystore to start the signing operation.
    static final int WINDOW_SECONDS = 5;

    static boolean mayFallBack(int sdk, boolean secure, boolean absent, boolean unknownWithoutFingerprint) {
        return sdk < 30 && secure && (absent || unknownWithoutFingerprint);
    }

    record Request<T>(T call, String alias, String message) {
        boolean matchesKey(String activeAlias, boolean screenLock) {
            return screenLock && alias.equals(activeAlias);
        }
    }
    private Request<T> pending;

    boolean busy() { return pending != null; }

    void begin(T call, String alias, String message) {
        if (busy()) throw new IllegalStateException();
        pending = new Request<>(call, alias, message);
    }

    Request<T> finish(T call, boolean confirmed) {
        Request<T> shown = pending;
        pending = null;
        return confirmed && shown != null && shown.call() == call ? shown : null;
    }
}
