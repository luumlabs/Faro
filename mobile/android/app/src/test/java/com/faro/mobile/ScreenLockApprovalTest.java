package com.faro.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class ScreenLockApprovalTest {
    @Test public void onlyAnOlderPhoneWithASecureLockCanFallBackAfterKeystoreRefusesAPerUseKey() {
        assertEquals(5, ScreenLockApproval.WINDOW_SECONDS);
        for (int sdk = 24; sdk <= 29; sdk++) {
            assertTrue(ScreenLockApproval.mayFallBack(sdk, true, true, false));
            assertTrue(ScreenLockApproval.mayFallBack(sdk, true, false, true));
            assertFalse(ScreenLockApproval.mayFallBack(sdk, false, true, false));
            assertFalse(ScreenLockApproval.mayFallBack(sdk, true, false, false));
        }
        assertFalse(ScreenLockApproval.mayFallBack(30, true, true, false));
        assertFalse(ScreenLockApproval.mayFallBack(35, true, false, true));
    }

    @Test public void confirmationReturnsTheShownMessageOnceEvenWhenAnotherRequestArrives() {
        ScreenLockApproval<Object> lock = new ScreenLockApproval<>();
        Object call = new Object();
        String message = "faro-approval:v2:fixture:approve:shown-hash:-";
        lock.begin(call, "paired", message);
        assertThrows(IllegalStateException.class, () -> lock.begin(new Object(), "other", "different action"));
        var shown = lock.finish(call, true);
        assertEquals(message, shown.message());
        assertTrue(shown.matchesKey("paired", true));
        assertFalse(shown.matchesKey("replacement", true));
        assertFalse(shown.matchesKey("paired", false));
        assertNull(lock.finish(call, true));
    }

    @Test public void cancellationAndLostCallsCannotReleaseASignature() {
        ScreenLockApproval<Object> lock = new ScreenLockApproval<>();
        Object call = new Object();
        lock.begin(call, "paired", "first");
        assertNull(lock.finish(call, false));
        assertNull(lock.finish(call, true));
        lock.begin(call, "paired", "second");
        assertNull(lock.finish(new Object(), true));
        assertNull(lock.finish(call, true));
        lock.begin(call, "paired", "third");
        assertNull(lock.finish(null, false));
        assertFalse(lock.busy());
        assertNull(new ScreenLockApproval<>().finish(call, true));
    }
}
