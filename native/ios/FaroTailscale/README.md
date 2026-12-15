# FaroTailscale (Capacitor plugin, iOS)

> **Note.** This folder is the reference copy of the plugin's Swift sources. The Faro app does not need the manual
> wiring described below: it builds the plugin from `mobile/plugins/faro-tailscale`, a Swift package that
> Capacitor adds by itself on `npx cap sync ios`, with `TailscaleKit.xcframework` built by
> `native/ios/build-tailscalekit.sh`. The steps below are for a Capacitor project that does not use that package.

Embeds a Tailscale node in the Faro iPhone app with **TailscaleKit** (Tailscale's
official `libtailscale` Swift wrapper). The Tailscale VPN app is **not** needed.
The plugin then exposes **loopback forwarders**: the WebView talks plain
HTTP/WebSocket to `http://127.0.0.1:<localPort>`, and each TCP connection is
piped through the tailnet to the Faro base (the `faro-tsnet` sidecar, port 80).

```
WKWebView ──http/ws──▶ 127.0.0.1:<localPort> (NWListener)
                         │  one TCP conn ⇄ one tailnet conn (tailscale_dial)
                         ▼
                 tailnet (WireGuard, userspace) ──▶ <base>:80 (faro-tsnet) ──▶ Faro server
```

| File | Purpose |
|---|---|
| `FaroTailscalePlugin.swift` | Capacitor glue (`CAPPlugin` + `CAPBridgedPlugin`, jsName `FaroTailscale`) |
| `TailnetController.swift` | Owns the `TailscaleNode`, state tracking, dialing |
| `LoopbackForwarder.swift` | `NWListener` on 127.0.0.1 + bidirectional piping (Foundation/Network only) |
| `TailnetJournal.swift` | Local state transitions, elapsed milliseconds and numeric results in `Library/Caches/Faro/tailnet-timing.log`. The file resets at 512 KiB. Initialization removes the two legacy raw logs from this cache. |
| `definitions.ts` | TypeScript interface + `registerPlugin<FaroTailscalePlugin>('FaroTailscale')` |
| `../Frameworks/TailscaleKit.xcframework` | iOS device arm64 + iOS Simulator arm64, built by `../build-tailscalekit.sh` |

## Requirements

* **iOS deployment target ≥ 18.1** — that is TailscaleKit's minimum (set by the
  official Xcode project). With a lower target, `import TailscaleKit` fails to compile.
* **Simulator: arm64 only** (Apple Silicon Macs). The xcframework has no x86_64
  simulator slice. Normal Run builds only the active arch, which is fine; for
  generic/CI simulator builds add `EXCLUDED_ARCHS[sdk=iphonesimulator*] = x86_64`
  to the App target.
* Capacitor 7 or 8 with Swift Package Manager (verified against
  capacitor-swift-pm 7.6.10 and 8.6.0, in both Swift 5 and Swift 6 language modes).

## Wiring it into the Capacitor iOS app (`mobile/ios/App`)

### 1. Add TailscaleKit.xcframework — Embed & Sign

1. Open `App.xcworkspace` (or `App.xcodeproj`) in Xcode and select the **App** target.
2. General → **Frameworks, Libraries, and Embedded Content** → `+` → *Add Other…* →
   *Add Files…* → choose `native/ios/Frameworks/TailscaleKit.xcframework`
   (leave "Copy items if needed" **off** to keep referencing the repo copy).
3. Set its Embed column to **Embed & Sign**. (The framework is unsigned; Xcode
   signs it with your team when embedding. It is a dynamic framework, so it must be embedded.)

Xcode adds it to *Link Binary With Libraries* and *Embed Frameworks*
(Code Sign On Copy) and sets the framework search path automatically.

### 2. Add the plugin sources to the App target

Add all six Swift files in this folder to the **App** target, including
`ForegroundGate.swift`, `TailnetBackground.swift` and `TailnetJournal.swift`.
Do not add `README.md` / `definitions.ts` to the target. The App target
already depends on Capacitor through SPM (`CapApp-SPM`), so `import Capacitor`
resolves; `import TailscaleKit` resolves via step 1.

### 3. Register the plugin instance

Local (non-npm) plugins must be registered by hand. Create
`App/MainViewController.swift`:

```swift
import UIKit
import Capacitor

class MainViewController: CAPBridgeViewController {
    override open func capacitorDidLoad() {
        bridge?.registerPluginInstance(FaroTailscalePlugin())
    }
}
```

Then in `Main.storyboard` select the *Bridge View Controller* scene and set
Identity inspector → **Custom Class** to `MainViewController` (Module: `App`,
"Inherit Module From Target" checked).

### 4. Info.plist

```xml
<!-- Lets the WebView/URLSession load http://127.0.0.1:<port> (no TLS on loopback). -->
<key>NSAppTransportSecurity</key>
<dict>
    <key>NSAllowsLocalNetworking</key>
    <true/>
</dict>

<!-- Recommended: lets Tailscale talk peer-to-peer to the base on the same Wi-Fi
     (direct LAN UDP triggers iOS's Local Network prompt). If denied, traffic
     still works via NAT traversal/DERP relays, just slower. -->
<key>NSLocalNetworkUsageDescription</key>
<string>Faro connects directly to your base on this network for faster, private access.</string>
```

No entitlements or Network Extension are needed (TailscaleKit runs entirely in
userspace inside the app process). TailscaleKit uses WireGuard encryption, so
answer App Store export-compliance questions accordingly.

## Using it from the web side

Copy `definitions.ts` into the UI (or import it from here), then:

```ts
import { FaroTailscale } from './definitions';
import { Browser } from '@capacitor/browser'; // or window.open

await FaroTailscale.addListener('status', async (s) => {
  if (s.state === 'needsLogin' && s.authURL) await Browser.open({ url: s.authURL });
});

await FaroTailscale.start({ hostname: 'faro-iphone' });

// Call once the node is running. Use the actual paired base's DNS name.
async function endpoint(host: string, path: '/api/health' | '/api/events') {
  const { url, secret } = await FaroTailscale.connect({ host, port: 80 });
  const target = new URL(path, url);
  target.searchParams.set('_ft', secret);
  if (path === '/api/events') target.protocol = 'ws:';
  return target.href;
}

async function openEvents(host: string, token: string) {
  const health = await fetch(await endpoint(host, '/api/health'));
  if (!health.ok) throw new Error('Faro base unavailable');
  const ws = new WebSocket(await endpoint(host, '/api/events'));
  ws.onopen = () => ws.send(JSON.stringify({ type: 'auth', token }));
  return ws;
}
```

* `host` is the base's MagicDNS name or tailnet IP — the `faro-tsnet` sidecar
  reports both in its `running` event (`dnsName`, `ips`). Prefer the full
  MagicDNS name or the 100.x address.
* `connect()` returns `{localPort, url, secret}`. Every connection must send
  `secret` as the `_ft` query parameter of its **first request line**
  (`GET /api/state?_ft=<secret> HTTP/1.1`; the UI adds it to every URL, so CORS
  preflights and WebSocket upgrades carry it too). Anything else is closed
  without dialing: other apps on the phone can reach 127.0.0.1 but cannot use
  the tunnel. Call `connect()` before **every** request and never cache the
  port (see below). Connections opened while the node is not `running` are
  closed immediately (the dial is never left blocking while waiting for login).
* Caps: 16 connections may wait for their first request line (the oldest is
  dropped first), 80 in all; 10 s to identify, 5 min idle.
* Every request reaching the Faro server carries `X-Faro-Tailnet-User`,
  `X-Faro-Tailnet-Node`, `X-Faro-Tailnet-Addr` and `X-Faro-Via: tailscale`
  (set by the base's sidecar). The WebView's origin is `capacitor://localhost`,
  so the Faro server must allow that origin for CORS (REST) and accept it as
  the `Origin` of WebSocket upgrades.
* `stop()` closes all forwarders and the node. The node identity persists in
  `Application Support/FaroTailscale` (excluded from iCloud/iTunes backup so the
  node key is never cloned to another device). `logout()` resets the node's
  auth (best effort), stops it and deletes that directory (the phone was
  removed from Faro).
* Rejections carry `code`: `NOT_STARTED`, `TIMEOUT`, `TAILSCALE_ERROR`,
  `STOPPED`, `INVALID_ARGUMENT`.

### Events

| Event | Payload |
|---|---|
| `status` | `{state:"starting"}` · `{state:"needsLogin", authURL}` · `{state:"needsMachineAuth", message}` · `{state:"running", ips, dnsName, hostname}` (re-sent when IPs change) · `{state:"error", message}` · `{state:"stopped"}` |
| `forwarderClosed` | `{host, port, localPort, message}` — no listening port could be bound after several tries; call `connect()` again later |
| `networkChanged` | `{online, changed}` when network reachability or the active interface changes |
| `foreground` | `{awayMs, returnedAt, suspended, online}` on return to the foreground |

### Background / foreground

iOS suspends the app in the background; tailnet connections and open
WebSockets drop and Tailscale reconnects on resume. iOS can also give a
suspended app's loopback port **to another app**, so a port is never bound
twice: after a possible suspension (the app/scene `willEnterForeground`
notifications, or a gap in the forwarder's 1 s heartbeat, which also catches
background wake-ups) the next `connect()` binds a fresh ephemeral port with a
fresh secret. The old listener keeps accepting for 3 s (requests already handed
its port), then closes. No `allowLocalEndpointReuse`. Reconnect WebSockets on
`visibilitychange`/`resume`.

Back from a suspension, or after a change of network path, the node is told it
woke (`FaroTsnetWoke`: rebind, look for its paths, warm the peer). WireGuard
starts a handshake behind the first packet it gets once its keys are old; a
packet sent before the node has a path is lost, and WireGuard waits 5 s
(`RekeyTimeout`) before it tries again. So while the wake lasts (`holdLimit`,
4 s at most) **nothing goes out through the node** (`ForegroundGate.holdsTunnel`,
the `hold` of every forwarder that serves the WebView; the wake's own route
probe is not held):

* a connection closed by the wake is closed towards the WebView at once, and
  its tunnel end is let go when the wake is done;
* what the WebView sends on an older connection waits, and does not count as
  a sign of life;
* a new dial waits (`connect()` already does).

A connection that moved bytes in the last 2 s keeps flowing.

After a failed connection, the controller checks whether the local engine
has finished shutting down. A closed `Engine.Done()` channel means the
engine cannot carry another request. Faro reopens it with the saved device
identity. Concurrent requests wait for the same replacement. If an active
transfer still has data to deliver, the next quiet lookup can finish the
recovery. Unpairing invalidates the previous identity and any pending reopen.

An unreachable base can leave a healthy local engine running. In that case
Faro checks the route, refreshes the control session if necessary and checks
the route again before deciding whether to restart.

The hold keeps the app's packets back; it cannot keep back WireGuard's own
timers, which come due the instant the process runs again, before anything can
tell the node. The handshake they retry then goes into the sockets iOS took,
and WireGuard sends no other for `RekeyTimeout`: with keys the base no longer
takes, a return took 5 s (the devices' journals, 11 Dec 2026). The wake does
not wait for it. Once Disco shows that the path answers, a peer whose last
handshake is two minutes old by the wall clock begins it anew before the first
ping, and so does one whose session stays silent behind a ping
(`restartHandshake` in `tailscalekit/faro_rebind.go`, through wireguard-go's
own `ExpireCurrentKeypairs`; once in 2 s for a peer).

One sleep is told twice: by the beat, as the process runs again, and by the
return to the front right behind it, which says it may be that same sleep
(`slept` 2, over a path that did not change while away). The node has nothing
to do then when the first wake left the base answering. When the first found
no path and dialed the relays again, the second does not dial them once more
(4 s).

The tunnel end of a closed connection also waits while there is **no path at
all** (`ForegroundGate.holdsEnds`, the forwarders' `holdEnds`), for `holdLimit`
at most, for example while Wi-Fi joins again as the phone is unlocked. A path
that comes back and its wake begin in one step
(`notePath(online:changedWhileAway:wakes:)`). Dials do not wait for a path:
the phone's view of it can be out of date.

What the hold cannot cover (the base's log shows `resumed …` with what each try
did, `server/src/api/ws.ts`):

* **The node's own timers.** It acknowledges and resends on its own the
  moment the process runs again, before it is told it woke. With old keys that
  is a handshake sent into sockets that are gone: the wake begins it anew once
  the path answers (above), so it costs the wake and not `RekeyTimeout`.
* **An older connection that receives as the app comes back.** It moved bytes
  recently, so it is left open and what the WebView sends on it is not held.
  Closing every connection after a suspension would cut transfers that do
  survive one.
* **No path for longer than `holdLimit`.** The kept ends are let go and the
  handshake behind them is lost; WireGuard retries it every 5 s, and the wake
  of the path that comes back begins it anew.
* **A freeze.** The limits use a clock that keeps counting while the process
  is frozen, so a hold cannot span one: it lasts 4 s at most, begins in the
  foreground, and iOS gives an app longer than that after it leaves the front.

## Implementation notes (TailscaleKit API used)

* `Configuration(hostName:path:authKey:controlURL:ephemeral:)` with
  `controlURL: kDefaultControlURL`, `ephemeral: false`; `path` = Application Support/FaroTailscale.
* `TailscaleNode(config:logger:)` (starts the node), `up()` (awaited in a task;
  returns once Running, throws on backend errors such as a bad auth key),
  `statusJSON()` (polled every 1 s, 5 s once running — ipnstate.Status JSON:
  `BackendState`, `AuthURL`, `TailscaleIPs`, `Self.DNSName`), `close()`, and the
  `tailscale` handle.
* `LocalAPIClient(localNode:logger:).startLoginInteractive()` — only if the
  node sits in NeedsLogin without an auth URL for 8 s (e.g. after key expiry).
* `tailscale_dial(handle, "tcp", "host:port", &fd)` / `tailscale_errmsg` — the C
  functions exported by TailscaleKit.framework. TailscaleKit's
  `OutgoingConnection` actor only exposes `send()`, so the raw fd (an AF_UNIX
  socketpair that libtailscale pipes to the tailnet TCP connection, with
  half-close support) is used for the bidirectional pipe.
* `LogSink` passes the discard descriptor to the Go runtime. With
  `start({verbose:true})`, the Swift SDK's messages use private system log
  fields. The timing journal excludes addresses, ports and SDK messages.

## Verification harness

`native/ios/_verify/verify.sh` (not part of the app) runs a macOS runtime test
of `LoopbackForwarder.swift` (echo/half-close/8 MiB/100 concurrent
connections/dial failure; no dial without the secret, auth deadline, pending
cap, idle timeout, fresh port after `markStale()` and after a real
SIGSTOP/SIGCONT suspension; and the hold: while a wake lasts nothing is said
or dialed through the tunnel, nothing is lost, the tunnel ends also wait for a
path, and nothing waits past `holdLimit`), of `ForegroundGate.swift`, and of
`TailnetController.swift` with a
fake TailscaleKit (node lifecycle, the long wake, and a return from a
suspension with a socket from before still open), and compiles + links these sources against
`TailscaleKit.xcframework` and Capacitor with `xcodebuild` for the iOS
Simulator (Swift 6 and Swift 5 modes) and iOS device SDKs.
`FARO_CAPACITOR=7 ./verify.sh` checks Capacitor 7.

Rebuild the framework with `native/ios/build-tailscalekit.sh` (uses the Go
toolchain in `<root>/.toolchain`). It builds nothing unless the Go tests of
Faro's additions pass (`_verify/stream_test.go`): the stream's half-close, what
a wake decides (which peers, which relays, when a second wake is none), the
control refresh, local engine termination, identity preservation, and the handshake begun anew between two devices of the
pinned WireGuard, inside one `RekeyTimeout`.

For an end-to-end check with a packaged Mac base, run the following command
from the repository root. The simulator ID selects a model and OS version.
The driver creates a fresh simulator, temporary base and isolated network,
then removes them when the test finishes. Choose a new screenshot path.

```sh
python3 mobile/scripts/test-linux-base.py \
  macos:/Applications/Faro.app/Contents/Resources "$SIMULATOR_UDID" \
  --background-seconds 62 --offline-on-return --interrupt-mobile-tunnel \
  --send-while-offline --sessions-screenshot "$TMPDIR/faro-sessions.png" --diagnose-path
```

This exercise checks separate drafts, queues one message while the base
is offline, verifies delivery in SQLite, and revokes the temporary pairing.
Use `--restart-base` in place of the three outage flags to check a base
restart with the local network engine intact.
