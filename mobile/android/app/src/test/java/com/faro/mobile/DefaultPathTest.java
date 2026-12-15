package com.faro.mobile;

import java.net.InetAddress;
import java.util.Set;
import org.junit.Test;
import static org.junit.Assert.*;

public class DefaultPathTest {
    @Test public void repeatedPropertiesAndTemporaryIpv6AddressesKeepTheCheck() throws Exception {
        DefaultPath path = new DefaultPath(() -> {});
        assertTrue(path.available(10));
        String ipv4 = DefaultPath.address(InetAddress.getByName("192.0.2.7"), 24);
        String ipv6 = DefaultPath.address(InetAddress.getByName("2001:db8:1::1"), 64);
        assertFalse(path.properties(10, "cell0", Set.of(ipv4, ipv6)));
        assertFalse(path.available(10));
        String rotated = DefaultPath.address(InetAddress.getByName("2001:db8:1::1234"), 64);
        assertFalse(path.properties(10, "cell0", Set.of(rotated, ipv4)));
        assertNull(DefaultPath.address(InetAddress.getByName("fe80::5"), 64));
        assertTrue(path.properties(10, "cell0", Set.of(ipv4, DefaultPath.address(InetAddress.getByName("2001:db8:2::1"), 64))));
        assertTrue(path.properties(10, "cell1", Set.of(ipv4)));
        assertTrue(path.properties(10, "cell1", Set.of(DefaultPath.address(InetAddress.getByName("192.0.2.8"), 24))));
    }

    @Test public void onlyTheCurrentNetworkCanChangeOrLoseTheDefaultPath() {
        DefaultPath path = new DefaultPath(() -> {});
        assertTrue(path.available(1));
        assertTrue(path.available(2));
        assertFalse(path.properties(1, "old", Set.of("192.0.2.1/24")));
        assertFalse(path.lost(1));
        assertTrue(path.lost(2));
        assertFalse(path.lost(2));
    }

    @Test public void everyLinkPropertiesUpdateRefreshesInterfacesEvenWithoutAForegroundWake() {
        int[] refreshes = {0};
        DefaultPath path = new DefaultPath(() -> refreshes[0]++);
        path.available(10);
        assertFalse(path.properties(10, "wifi0", Set.of("192.0.2.1/24")));
        assertTrue(path.properties(10, "wifi0", Set.of("192.0.2.2/24")));
        assertFalse(path.properties(10, "wifi0", Set.of("192.0.2.2/24")));
        assertFalse(path.properties(9, "old", Set.of("192.0.2.3/24")));
        assertEquals(4, refreshes[0]);
    }
}
