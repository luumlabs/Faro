package com.faro.mobile;

import org.junit.Test;
import static org.junit.Assert.*;

public class WakeChecksTest {
    @Test public void concurrentRequestsAndAnOfflineReturnGetAtMostOneCheckOnTheLivePath() {
        WakeChecks wake = new WakeChecks();
        wake.resumed(60_000);
        assertFalse(wake.prepare(true));
        assertFalse(wake.take(true, false));
        assertFalse(wake.take(false, true));
        assertTrue(wake.take(true, true));
        assertFalse(wake.take(true, true));
        wake.resumed(60_001);
        assertTrue(wake.take(true, true));
    }

    @Test public void aFiveMinuteReturnMayPrepareAReadUntilTheWebViewRequestsRecovery() {
        WakeChecks wake = new WakeChecks();
        wake.resumed(299_999);
        assertFalse(wake.prepare(true));
        wake.resumed(300_000);
        assertFalse(wake.prepare(false));
        assertTrue(wake.prepare(true));
        assertTrue(wake.take(true, true));
        assertFalse(wake.prepare(true));
        wake.resumed(0);
        assertFalse(wake.prepare(true));
    }

    @Test public void changingWifiAndCellularWhileTheAppStaysOpenAllowsOneFreshRecovery() {
        WakeChecks wake = new WakeChecks();
        wake.resumed(300_001);
        assertTrue(wake.take(true, true));
        assertFalse(wake.take(true, true));

        wake.pathChanged();
        assertFalse(wake.take(true, false));
        assertFalse(wake.prepare(true));
        assertTrue(wake.take(true, true));
        assertFalse(wake.take(true, true));
        wake.pathChanged();
        assertTrue(wake.take(true, true));
    }
}
