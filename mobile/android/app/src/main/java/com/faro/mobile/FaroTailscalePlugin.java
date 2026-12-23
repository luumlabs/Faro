package com.faro.mobile;

import android.content.Context;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.os.SystemClock;
import com.getcapacitor.JSObject;
import com.getcapacitor.Plugin;
import com.getcapacitor.PluginCall;
import com.getcapacitor.PluginMethod;
import com.getcapacitor.annotation.CapacitorPlugin;
import java.io.File;
import java.io.DataInputStream;
import java.io.FileInputStream;
import java.net.URI;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Set;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.RejectedExecutionException;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.TimeUnit;
import org.json.JSONObject;

@CapacitorPlugin(name = "FaroTailscale")
public final class FaroTailscalePlugin extends Plugin {
    static { System.loadLibrary("faronet"); }
    private static native byte[] nativeRequest(byte[] request);
    private static volatile long revision;
    private static final AtomicLong nextOwner = new AtomicLong();
    private final long owner = nextOwner.incrementAndGet();

    // The worker can be inside a blocking health check when Android reports a different path.
    private static synchronized void interruptCheck() {
        JSObject options = new JSObject();
        options.put("op", "revision");
        options.put("revision", ++revision);
        nativeRequest(options.toString().getBytes(StandardCharsets.UTF_8));
    }
    private final ScheduledExecutorService worker = Executors.newSingleThreadScheduledExecutor();
    private final List<PluginCall> starting = new ArrayList<>();
    private volatile boolean destroyed;
    private boolean active = true;
    private boolean started;
    private boolean running;
    private int looks;
    private final WakeChecks wakeChecks = new WakeChecks();
    private long deadline;
    private long leftAt;
    private boolean pathChanged;
    private final DefaultPath path = new DefaultPath(() -> submit(this::refreshInterfaces));
    private String lastStatus;
    private String directory;
    private ConnectivityManager connectivity;
    private ConnectivityManager.NetworkCallback callback;

    private void submit(Runnable action) {
        if (destroyed) return;
        try { worker.execute(action); } catch (RejectedExecutionException ignored) { }
    }

    @Override public void load() {
        directory = new File(getContext().getNoBackupFilesDir(), "faro-tailnet").getAbsolutePath();
        connectivity = (ConnectivityManager) getContext().getSystemService(Context.CONNECTIVITY_SERVICE);
        Network initial = connectivity.getActiveNetwork();
        if (initial != null) {
            path.available(initial.getNetworkHandle());
            recordProperties(initial, connectivity.getLinkProperties(initial));
        }
        callback = new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network net) {
                if (path.available(net.getNetworkHandle())) changedPath(true);
            }
            @Override public void onLinkPropertiesChanged(Network net, LinkProperties properties) {
                if (recordProperties(net, properties)) changedPath(true);
            }
            @Override public void onLost(Network net) {
                if (path.lost(net.getNetworkHandle())) changedPath(false);
            }
        };
        connectivity.registerDefaultNetworkCallback(callback);
        worker.scheduleWithFixedDelay(() -> {
            if (!lookNow()) return;
            try { observe(); } catch (Exception e) { expireStarts(); }
        }, 1, 2, TimeUnit.SECONDS);
    }

    /** At every turn while something is waited for. Once connected only the end of its sign-in is left to see: one in eight. */
    private boolean lookNow() {
        if (!started) return false;
        if (!starting.isEmpty()) return true;
        return active && (!running || ++looks % 8 == 0);
    }

    private JSObject request(String operation, JSObject options) throws Exception {
        if (operation.equals("start") || operation.equals("wake") || operation.equals("interfaces")) NetworkInterfaces.addTo(options, connectivity);
        options.put("op", operation);
        options.put("owner", owner);
        options.put("debug", BuildConfig.DEBUG);
        options.put("directory", directory);
        byte[] data = nativeRequest(options.toString().getBytes(StandardCharsets.UTF_8));
        if (data == null) throw new IllegalStateException();
        JSONObject reply = new JSONObject(new String(data, StandardCharsets.UTF_8));
        if (!reply.has("result")) throw new IllegalStateException(reply.optString("debugDetail", "Private network unavailable."));
        return new JSObject(reply.getJSONObject("result").toString());
    }

    private void expireStarts() {
        if (SystemClock.elapsedRealtime() >= deadline) {
            for (PluginCall call : starting) call.reject("Private network did not become ready.", "TIMEOUT");
            starting.clear();
        }
    }

    private JSObject observe() throws Exception {
        JSObject result = request("status", new JSObject());
        String state = result.getString("state");
        running = state.equals("running");
        if (state.equals("error") || state.equals("stopped")) {
            started = false;
            for (PluginCall call : starting) call.reject("Private network stopped.", "TUNNEL_UNAVAILABLE");
            starting.clear();
        }
        String identity = result.toString();
        if (!identity.equals(lastStatus)) { lastStatus = identity; notifyListeners("status", result); }
        if (state.equals("running") || state.equals("needsLogin") || state.equals("needsMachineAuth")) {
            for (PluginCall call : starting) call.resolve(result);
            starting.clear();
        } else expireStarts();
        return result;
    }

    @PluginMethod public void start(PluginCall call) {
        submit(() -> {
            try {
                if (!started) {
                    JSObject options = new JSObject();
                    options.put("hostname", "faro-android");
                    // Only the separate debug APK can direct its node to a loopback test coordinator.
                    String control = call.getString("controlURL");
                    if (BuildConfig.DEBUG && control == null) {
                        // A disposable emulator can provision its coordinator across a package replacement.
                        // Only the debug app's private sandbox or adb run-as can create this two-byte port.
                        File portFile = new File(getContext().getNoBackupFilesDir(), "qa-coordinator.port");
                        if (portFile.isFile()) {
                            try (DataInputStream input = new DataInputStream(new FileInputStream(portFile))) {
                                control = "http://127.0.0.1:" + input.readUnsignedShort();
                            }
                        }
                    }
                    if (control != null) {
                        URI u = URI.create(control);
                        if (!BuildConfig.DEBUG || !"http".equals(u.getScheme()) || !"127.0.0.1".equals(u.getHost()) || u.getPort() < 1)
                            throw new IllegalArgumentException();
                        options.put("control", control);
                    }
                    request("start", options);
                    started = true;
                }
                if (starting.isEmpty()) deadline = SystemClock.elapsedRealtime() + 60000;
                starting.add(call);
                try { observe(); } catch (Exception transientStatus) { expireStarts(); }
            } catch (Exception e) { starting.remove(call); call.reject(BuildConfig.DEBUG && e.getMessage() != null ? e.getMessage() : "Private network could not start.", "TUNNEL_UNAVAILABLE"); }
        });
    }

    @PluginMethod public void status(PluginCall call) {
        submit(() -> { try { call.resolve(observe()); } catch (Exception e) { call.reject("Private network unavailable.", "TUNNEL_UNAVAILABLE"); } });
    }

    @PluginMethod public void connect(PluginCall call) {
        long requestedRevision = revision;
        long requestedAt = SystemClock.elapsedRealtime();
        submit(() -> {
            try {
                JSObject options = new JSObject();
                options.put("host", call.getString("host", ""));
                options.put("port", call.getInt("port", 80));
                options.put("reset", call.getBoolean("reset", false));
                int replacePort = call.getInt("replacePort", 0);
                if (replacePort > 0 && replacePort <= 65535) options.put("replacePort", replacePort);
                boolean currentPath = running && active && requestedRevision == revision && connectivity.getActiveNetwork() != null;
                options.put("checkTunnel", wakeChecks.take(call.getBoolean("checkTunnel", false), currentPath));
                options.put("longWake", wakeChecks.prepare(currentPath));
                options.put("revision", requestedRevision);
                options.put("queuedMs", SystemClock.elapsedRealtime() - requestedAt);
                call.resolve(request("connect", options));
            } catch (Exception e) { call.reject("The base is unavailable on the private network.", "TUNNEL_UNAVAILABLE"); }
        });
    }

    private void stop(PluginCall call, boolean logout) {
        interruptCheck();
        submit(() -> {
            try {
                request(logout ? "logout" : "stop", new JSObject());
                started = false;
                wakeChecks.resumed(0);
                for (PluginCall pending : starting) pending.reject("Private network stopped.", "STOPPED");
                starting.clear();
                observe();
                call.resolve();
            } catch (Exception e) { call.reject("Could not close the private network.", "TUNNEL_UNAVAILABLE"); }
        });
    }

    @PluginMethod public void stop(PluginCall call) { stop(call, false); }
    @PluginMethod public void logout(PluginCall call) { stop(call, true); }

    private void invalidate() {
        if (!started) return;
        try { request("wake", new JSObject()); } catch (Exception ignored) { }
    }
    private void refreshInterfaces() {
        if (!started) return;
        try { request("interfaces", new JSObject()); } catch (Exception ignored) { }
    }
    private boolean recordProperties(Network network, LinkProperties properties) {
        if (properties == null) return false;
        Set<String> addresses = new HashSet<>();
        for (LinkAddress address : properties.getLinkAddresses()) {
            String value = DefaultPath.address(address.getAddress(), address.getPrefixLength());
            if (value != null) addresses.add(value);
        }
        return path.properties(network.getNetworkHandle(), properties.getInterfaceName(), addresses);
    }

    private void changedPath(boolean online) {
        if (destroyed) return;
        interruptCheck();
        submit(() -> {
            wakeChecks.pathChanged();
            if (active) invalidate(); else pathChanged = true;
            JSObject event = new JSObject();
            event.put("online", online);
            event.put("changed", true);
            notifyListeners("networkChanged", event);
        });
    }

    @Override protected void handleOnPause() {
        interruptCheck();
        long pausedAt = SystemClock.elapsedRealtime();
        submit(() -> { active = false; leftAt = pausedAt; });
    }
    @Override protected void handleOnResume() {
        long resumedAt = SystemClock.elapsedRealtime();
        long wallTime = System.currentTimeMillis();
        submit(() -> {
            long away = leftAt == 0 ? 0 : Math.max(0, resumedAt - leftAt);
            boolean suspended = pathChanged || away >= 60000;
            wakeChecks.resumed(away);
            pathChanged = false; active = true; leftAt = 0;
            JSObject event = new JSObject();
            event.put("suspended", suspended); event.put("awayMs", away);
            event.put("returnedAt", wallTime); event.put("online", connectivity.getActiveNetwork() != null);
            notifyListeners("foreground", event);
            // A queued connect sees the listeners after the wake has refreshed the path.
            if (suspended) invalidate();
        });
    }

    @Override protected void handleOnDestroy() {
        interruptCheck();
        destroyed = true;
        if (callback != null) connectivity.unregisterNetworkCallback(callback);
        worker.execute(() -> {
            for (PluginCall call : starting) call.reject("Activity closed.", "STOPPED");
            starting.clear();
            try { request("destroy", new JSObject()); } catch (Exception ignored) { }
        });
        worker.shutdown();
    }
}
