<p align="right"><b>English</b> · <a href="mobile-source.es.md">Español</a></p>

# Build Faro Mobile from GitHub

You can build the Android, iPhone and iPad clients from this repository. To chat, pair the client with your own Faro base on Mac or Linux.

## Set up dependencies

Use Node 26.15.0 and npm 11.21.3 in a fresh checkout. From the repository root, run the following command.

```sh
npm ci
```

To check that the mobile dependencies resolve to the reviewed set on their own, copy the mobile workspace into an empty folder and run its `setup` script there, as CI does. It resolves the packages at a pinned registry date, checks the resulting lock against a recorded digest, and installs them without running install scripts. You can run it again.

```sh
project=$(mktemp -d)
for f in mobile/community-workspace.json mobile/scripts/prepare-community-lock.mjs ui/package.json mobile/package.json \
  mobile/plugins/faro-secure/package.json mobile/plugins/faro-tailscale/package.json; do
  mkdir -p "$project/$(dirname "$f")" && cp "$f" "$project/$f"
done
cp mobile/community-workspace.json "$project/package.json"
(cd "$project" && npm run setup)
```

## Android

The build was tested with JDK 21, Go 1.27.4, Android SDK 36, Build Tools 36.0.0 and NDK 27.3.13750724. Set `JAVA_HOME` and `ANDROID_HOME` and put `go` on your `PATH`. On Linux or macOS, run the following command.

```sh
bash mobile/scripts/build-android.sh debug
```

Find the APK at `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. The first build downloads Go and Gradle dependencies. Keep the signing key to upgrade an installation and retain its pairing. The debug APK uses your local development key. Official GitHub packages use a separate distribution key. More on Android, including release signing, is in [Build and verify Faro on Android](plataformas.md#build-and-verify-faro-on-android).

## iPhone and iPad

On an Apple silicon Mac, use Xcode with the iPhone SDK and Go 1.27.4. In a fresh checkout, link your Go installation and build the framework from the pinned source.

```sh
mkdir -p .toolchain
ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/ios/build-tailscalekit.sh
bash mobile/scripts/build-ios.sh --sideload
```

The resulting `mobile/build/Faro-Mobile-GitHub.ipa` can be signed with your own account and installed on an iPhone or iPad. The GitHub edition remains free. The archive includes license notices for the interface and the native tunnel.

## Base network tunnel

If you already have a Faro base running on Mac or Linux, you can pair the mobile app with it. To set up a new base, see [building the Mac app](building.md#the-mac-app) or [Faro on Linux, servers and mobile devices](plataformas.md). Faro Server's packages already include the tunnel; build it yourself only to work on it.

On Linux or macOS with Go 1.27.4 and Python 3, choose the base architecture. These commands prepare the compiler and build both executables.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/amd64
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/arm64
```

The files are written to `native/tsnet/bin/linux-amd64/faro-tsnet` and `native/tsnet/bin/linux-arm64/faro-tsnet`.

## Measuring a paired iPhone connection

A session has three steps you can observe: the phone's node needs a route to the base, Faro's WebSocket has to authenticate, and the visible chat has to receive the current state. A long pause in the third step can leave the reconnecting notice on screen even while the tunnel works.

### Local measurements

On a build with route diagnostics, a local `SIGUSR1` sent to the Mac's embedded connector, from the account that runs it, adds a `route packets` sample to `logs/tailnet.log` in Faro's data folder. Check that the installed build supports the signal first: earlier builds lack the handler. Sampling reads the counters and opens no connections.

Take two samples from the same process, just before and after an operation, and subtract the inbound and outbound counters of each kind. `direct` adds up IPv4 and IPv6, `derp` counts traffic through DERP relays and `peer_relay` traffic through peer relays. The counters cover every peer of the base and start again when the connector starts. An incomplete read is logged as `unavailable`. An available DERP region does not, by itself, say which way a request travelled. [Tailscale connection types](https://tailscale.com/docs/reference/connection-types)

For a device that Tailscale authenticated, the first keepalive of each WebSocket measures the round trip from the Mac. The `tailnet websocket rtt` entry records only milliseconds.

The server's `resumed` entries measure the time from the client noticing its return to WebSocket authentication. To measure when you can write again, also check that the notice is gone and the editor is ready, with a test draft. Launch times measured with XCTest can include the cost of activating the app and querying accessibility.

### Access

The iPhone recovers its pairing from the Keychain, opens its embedded Tailscale node and reaches a forwarding port on its own loopback. That port requires a secret per connection. The Mac's connector checks the peer's identity, and that the target service knows the base's key. The API checks the device's token and the limits of each operation. Your home router can keep its usual inbound settings. The private network's rules still apply, over a direct connection or through a relay.
