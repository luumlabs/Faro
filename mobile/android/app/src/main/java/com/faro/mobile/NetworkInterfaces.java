package com.faro.mobile;

import android.net.ConnectivityManager;
import android.net.LinkProperties;
import android.net.Network;
import com.getcapacitor.JSObject;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.net.SocketException;
import java.util.Enumeration;
import org.json.JSONArray;

final class NetworkInterfaces {
    static void addTo(JSObject options, ConnectivityManager manager) throws Exception {
        JSONArray interfaces = new JSONArray();
        Enumeration<NetworkInterface> all;
        try {
            all = NetworkInterface.getNetworkInterfaces();
        } catch (SocketException unavailable) {
            // Keep the previous snapshot. The next network callback will refresh it.
            return;
        }
        while (all != null && all.hasMoreElements()) {
            NetworkInterface net = all.nextElement();
            JSObject item = new JSObject();
            item.put("name", net.getName()); item.put("index", net.getIndex());
            try {
                item.put("mtu", net.getMTU()); item.put("up", net.isUp()); item.put("loopback", net.isLoopback());
                item.put("multicast", net.supportsMulticast());
            } catch (SocketException removed) {
                // A disappearing cellular interface must not discard the current Wi-Fi path.
                continue;
            }
            JSONArray addresses = new JSONArray();
            for (InterfaceAddress address : net.getInterfaceAddresses()) {
                if (address.getAddress() == null) continue;
                String ip = address.getAddress().getHostAddress();
                int zone = ip.indexOf('%');
                addresses.put((zone < 0 ? ip : ip.substring(0, zone)) + "/" + address.getNetworkPrefixLength());
            }
            item.put("addresses", addresses); interfaces.put(item);
        }
        Network network = manager.getActiveNetwork();
        LinkProperties active = network == null ? null : manager.getLinkProperties(network);
        options.put("interfaces", interfaces);
        options.put("defaultRoute", active == null ? "" : active.getInterfaceName());
    }
}
