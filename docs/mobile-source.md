<p align="right"><b>English</b> · <a href="mobile-source.es.md">Español</a></p>

# Build Faro for phones and tablets

You can build the Android, iPhone and iPad apps from this repository. To use them you also need a base of your own, on a
[Mac](building.md#the-mac-app) or on [Linux](plataformas.md).

## Set up dependencies

You need Node 26.15.0, npm 11.21.3 and Go 1.27.3 or later on your `PATH`.

```sh
git clone https://github.com/luumlabs/Faro.git
cd Faro
npm ci
```

## Android

You can build it on a Mac or on Linux with an x86-64 processor. Install JDK 21, Android SDK 36, Build Tools 36.0.0 and NDK
27.3.13750724, and set `JAVA_HOME` and `ANDROID_HOME`.

```sh
bash mobile/scripts/build-android.sh debug
```

The app is `mobile/android/app/build/outputs/apk/debug/app-debug.apk`, signed with the development key of your computer. Keep that
key: Android only installs a new version over the one you have if both carry the same.

To install it, or to sign one for other people, follow
[Build and verify Faro on Android](plataformas.md#build-and-verify-faro-on-android).

## iPhone and iPad

You need a Mac with Apple silicon and Xcode 26 or later.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/ios/build-tailscalekit.sh
bash mobile/scripts/build-ios.sh --sideload
```

This leaves `mobile/build/Faro-Mobile-GitHub.ipa`, still unsigned. [Sign it with your own account](building.md#install-the-github-ipa)
to install it. If you would rather sign and install from Xcode, see [Build with Xcode](building.md#build-with-xcode).

## Base network tunnel

Every base already carries its end of the private tunnel. Build it only if you are going to change it. You also need Python 3.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/amd64
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/arm64
```

They end in `native/tsnet/bin/linux-amd64/faro-tsnet` and `native/tsnet/bin/linux-arm64/faro-tsnet`.

### Access

The iPhone recovers its pairing from the Keychain, opens its embedded Tailscale node and reaches a forwarding port on its own
loopback. That port requires a secret per connection. The Mac's connector checks the peer's identity, and that the target service
knows the base's key. The API checks the device's token and the limits of each operation. Your home router can keep its usual inbound
settings. The private network's rules still apply, over a direct connection or through a relay.

## Check the mobile packages

CI also installs the packages of the phone apps on their own, as they were on a fixed date, and compares them with a recorded digest.
To do the same in an empty folder:

```sh
project=$(mktemp -d)
for f in mobile/community-workspace.json mobile/scripts/prepare-community-lock.mjs ui/package.json mobile/package.json \
  mobile/plugins/faro-secure/package.json mobile/plugins/faro-tailscale/package.json; do
  mkdir -p "$project/$(dirname "$f")" && cp "$f" "$project/$f"
done
cp mobile/community-workspace.json "$project/package.json"
(cd "$project" && npm run setup)
```

## If a phone takes long to come back

Faro for Mac writes down each return, in `~/Library/Application Support/Faro/logs`.

- **`resumed`**, in `server.log`, says how long the phone was away, how long it took to be ready and in how many tries.
- **`tailnet websocket rtt`**, in the same file, is how long a message takes to go to the phone and back, in milliseconds.
- **`route packets`**, in `tailnet.log`, appears when you run `pkill -USR1 faro-tsnet`. It counts the packets that travelled directly,
  through Tailscale’s relays (`derp`) or through a relay of yours (`peer_relay`). Take one count before and another after, and
  subtract. [Types of connection](https://tailscale.com/docs/reference/connection-types)
