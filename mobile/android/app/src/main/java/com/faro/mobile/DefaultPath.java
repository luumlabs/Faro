package com.faro.mobile;

import java.net.InetAddress;
import java.util.Set;

/** The default network callbacks run in order. A late loss can belong to the previous network. */
final class DefaultPath {
    private final Runnable refreshInterfaces;
    private long network;
    private String iface;
    private Set<String> addresses;

    DefaultPath(Runnable refreshInterfaces) {
        this.refreshInterfaces = refreshInterfaces;
    }

    boolean available(long handle) {
        if (network == handle) return false;
        network = handle;
        iface = null;
        addresses = null;
        return true;
    }

    boolean lost(long handle) {
        return network == handle && available(0);
    }

    boolean properties(long handle, String name, Set<String> primaryAddresses) {
        // Go needs all addresses even when the app is in the background or the default path stayed the same.
        refreshInterfaces.run();
        if (network != handle || name == null) return false;
        // The first properties describe the network just announced by onAvailable.
        boolean changed = iface != null && (!iface.equals(name) || !addresses.equals(primaryAddresses));
        iface = name;
        addresses = primaryAddresses;
        return changed;
    }

    static String address(InetAddress address, int prefix) {
        if (address.isLinkLocalAddress() || address.isLoopbackAddress() || address.isAnyLocalAddress() || address.isMulticastAddress()) return null;
        byte[] bytes = address.getAddress();
        if (bytes.length == 4) return address.getHostAddress() + "/" + prefix;
        // IPv6 privacy addresses rotate on the same link. Compare their routed prefix.
        int bits = Math.min(prefix, 64);
        for (int i = 0; i < bytes.length; i++) {
            int keep = Math.max(0, Math.min(8, bits - 8 * i));
            bytes[i] &= (byte) (0xff << (8 - keep));
        }
        return java.util.Arrays.toString(bytes) + "/" + bits;
    }
}
