<p align="right"><b>English</b> · <a href="plataformas.es.md">Español</a></p>

# Faro on Linux, servers and mobile devices

Faro needs a base: the computer that keeps your conversations, files, settings, permissions and backups, and does the work. Your phone or tablet pairs with it over your own private Tailscale network. A base can also offer a **workspace desktop**: a graphical session where Faro can work, on the same machine or in an isolated guest, even on a machine without a monitor.

| Base | Where Faro acts | What pairs with it |
| --- | --- | --- |
| The Mac app | Your Mac: its apps, in the background, and Faro's own browser. | iPhone, iPad and Android |
| Faro Server from a Mac terminal | A Linux workspace desktop reached over SSH, or a macOS guest in a virtual machine, which is still being tested. | iPhone, iPad and Android |
| A Debian desktop PC | An isolated Linux desktop, or a monitor you share from the PC. You can also chat in the **Faro Base** window. | iPhone, iPad and Android |
| A Debian server or a container | An isolated Linux desktop with a virtual display. | iPhone, iPad and Android |

An iPhone, iPad or Android device pairs with any of these bases the same way: the base shows a code, and you scan or paste it in the app. Faro for Android has only been checked on emulators so far: checks on real Android phones are still pending. Windows may come later as a workspace guest.

## Run Faro Server from a Mac terminal

On Apple silicon, the standalone archive includes Node, SQLite and Faro's private tunnel. To make the archive from a `Faro.app` you built and signed, run `server/deploy/macos/package.sh /path/to/Faro.app Faro-Server-macOS-arm64.tar.gz`. Extract the directory under `~/Applications`. If you leave the executable in Documents, macOS may prevent `launchd` from opening it even if it runs from Terminal.

```sh
mkdir -p "$HOME/Applications"
tar -xzf Faro-Server-macOS-arm64.tar.gz -C "$HOME/Applications"
"$HOME/Applications/FaroServer/bin/faro-server" serve
```

In another terminal, run `"$HOME/Applications/FaroServer/bin/faro-server" status`. Open the Tailscale sign-in link. Once connected, run the same command with `pair` to display the QR. An iPhone, iPad or Android on the same private network can pair. The base advertises as `faro-mac-server` and uses an available local port. It keeps its identity and chats in `~/Library/Application Support/Faro Server/data`, its key in `~/.config/faro/server.key` and working files in `~/Faro Server/Work`. Keep separate private backups of the key and the data. Faro.app can keep using its own base.

Faro Server remembers the local port assigned on its first start. If another application occupies it, the base stays available on a temporary port and reclaims its usual port on the next start after it becomes free. If a provider requires a fixed OAuth redirect even during a conflict, you can set a port for this base. For example, run `export FARO_PORT=47830` before `serve` or before generating the launchd file below. The file keeps that port across restarts. Copy the address Faro displays under **Settings › Connections** into the service.

To start Faro at login, stop the foreground process with Ctrl+C first. Run the following commands under the same account you used to pair your phone.

```sh
cli="$HOME/Applications/FaroServer/bin/faro-server"
job="$HOME/Library/LaunchAgents/com.luumlabs.faro.server.plist"
mkdir -p "$HOME/Library/LaunchAgents"
"$cli" launchd-plist > "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
"$cli" status
```

Unload the service with `launchctl bootout "gui/$(id -u)/com.luumlabs.faro.server"`. To disable it at later logins as well, remove its plist from `~/Library/LaunchAgents`. On a dedicated Mac, `launchd-plist --system` generates a LaunchDaemon that runs as the current account. An administrator can place the package in a stable location accessible at boot, generate the plist from there as the service account, install it as `root:wheel` with mode `0644` in `/Library/LaunchDaemons` and load it with `sudo launchctl bootstrap system /Library/LaunchDaemons/com.luumlabs.faro.server.plist`. Use one service mode per base. [Apple’s launchd services guide](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)

On the Linux guest, follow [Add the desktop to the Debian package](#add-the-desktop-to-the-debian-package) through the command that starts `desktop.host.yaml`. This makes the socket available on the guest at `$FARO_DESKTOP_DIR/control/control.sock`. On the Mac, open an SSH tunnel to it. Replace the example host and absolute guest socket path with those for the account running your desktop. Use a new socket name inside a private local directory.

```sh
install -d -m 700 "$HOME/.faro-sockets"
ssh -N -o ExitOnForwardFailure=yes -L "$HOME/.faro-sockets/linux.sock:/home/user/.local/share/faro-desktop/control/control.sock" my-linux-vm
```

In another terminal export `FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/linux.sock"` before `serve` or before generating the plist. Check the session with `faro-server desktop status` using the executable path above. Keep the tunnel running while you use the workspace. The guest receives the actions you authorize through the phone or chat.

### A macOS workspace in a VM

This setup is still being tested. On Apple silicon, Faro Server can connect to a **terminal-mac** virtual Mac through a private Unix socket on the host. Set up a dedicated guest using the provider’s first-run flow. Open TerminalMacGuest inside the VM and grant it Screen Recording and Accessibility. Logging out or withdrawing permission stops frame delivery and releases control. The bridge requires Python 3 and the path to the terminal-mac executable. [Guest setup](https://github.com/govijr/terminal-mac#one-time-guest-setup)

```sh
# On the host Mac, substitute your two installation paths.
FARO_RUNTIME="$HOME/Applications/FaroServer"
VM_CLI="$HOME/.local/bin/terminal-mac"
install -d -m 700 "$HOME/.faro-sockets"
"$VM_CLI" up faro --no-view
python3 "$FARO_RUNTIME/faro-guest/macos_guest.py" --terminal-mac "$VM_CLI" \
  --machine faro --socket "$HOME/.faro-sockets/mac.sock"
```

With the bridge running, export `FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/mac.sock"` before launching Faro Server or generating its launchd service. Restart an existing service with the new configuration. On the paired phone, open **Workspace desktop**, take control and use **Find an app** to open Spotlight inside the guest. **Save** sends ⌘S. Hand control back to Faro from the same chat. To close the workspace, stop the bridge and run `terminal-mac stop faro`.

While the guest's permissions are pending, Faro shows a setup message and no image. Seeing the guest, typing in it and handing control over from a paired phone, once the guest has its permissions, are still to be checked. `python3 server/scripts/test-macos-guest.py` runs the protocol tests for handoff, retries and stale frames.

### Check the Mac package

To check the extracted package, run `python3 server/scripts/test-macos-server.py "$HOME/Applications/FaroServer"`. It starts a temporary launchd service, returns a cancelled ChatGPT sign-in to the local port where Faro started it, interrupts the creation of the key, kills the process, and checks that the base recovers its identity, its key and the browser callback.

## Install Faro Server on Debian

Run `dpkg --print-architecture` on the server to see whether it is `amd64` or `arm64`. Download `faro-server` for that architecture from the [latest release](https://github.com/luumlabs/Faro/releases/latest), with `faro-base-desktop` if the PC has a desktop, and [check the files](security-model.md#verify-a-faro-download). You can also [build the packages from source](#build-the-packages-from-source). Open a terminal in a folder that holds only packages of one version. Run these commands as the user who will own the base. Node and the private tunnel are included.

```sh
arch=$(dpkg --print-architecture)
sudo apt install ./faro-server_*_"$arch".deb
sudo usermod -aG faro-sandbox "$(id -un)"
```

The package enables a group-only system socket. On Ubuntu it creates a private namespace for each sandbox launch. The Faro Server service still runs under your account. Grant the group only to the account that runs Faro. Members can obtain a user namespace with full capabilities inside it on demand, which effectively exempts their accounts from Ubuntu’s restriction on unprivileged user namespaces. Log out of all sessions and log back in so the systemd user manager gets the new group. If lingering keeps the manager running, run `sudo systemctl restart "user@$(id -u).service"` first. This restarts all services for that account. From the new session, start Faro.

```sh
systemctl --user daemon-reload
systemctl --user enable --now faro-server.service
faro-server status
```

On Debian 13 arm64, Faro’s sandbox requires AppArmor to report the connecting client’s security label through `SO_PEERSEC` on a Unix stream socket. With the stock cloud kernel `6.12.121+deb13-cloud-arm64`, the kernel returned `ENOPROTOOPT` even with the account enrolled and all four Faro profiles in enforce mode. The base still runs. Plugins, local stdio connectors and the reader of YouTube videos stay unavailable. Check the base with `faro-server health` and the provider with `sudo journalctl -b -u 'faro-sandbox@*'`. The provider logs `unrecognized sandbox namespace client` if it cannot verify the label.

In an arm64 test VM, booting Debian’s `7.3.4+deb13-cloud-arm64` kernel from `trixie-backports` restored the production sandbox probe with the same Faro package and four enforcing profiles. A local connector could reach its permitted test service, and an account outside the sandbox group was still denied. On that kernel, `sudo cat /sys/kernel/security/apparmor/features/network_v9/af_unix` reported `yes`. If you administer the host, choose the Debian backports kernel package for its hardware and plan a reboot. The VM used `linux-image-cloud-arm64`. [Debian Backports instructions](https://backports.debian.org/Instructions/) · [Debian arm64 cloud kernel](https://packages.debian.org/trixie-backports/linux-image-cloud-arm64)

If the network state is `starting`, run `faro-server status` again once the tunnel has started. Open the `authURL` sign-in link in a browser when prompted. When the network state is `running`, run `faro-server pair` in your terminal and scan the QR code in Faro Mobile. The command also prints a code you can paste into the app. To start the base at boot before anyone logs in, an administrator can run `sudo loginctl enable-linger "$USER"`. After upgrading, run `systemctl --user daemon-reload` and `systemctl --user restart faro-server.service`. Before uninstalling, run `systemctl --user disable --now faro-server.service`. If the base stops answering three checks in a row (one a minute), it restarts by itself. The owner’s data and key live in their home directory.

If the local port (47820 by default) is busy, the service stays stopped. Check `journalctl --user -u faro-server.service` for the port number. Free that port, or run `systemctl --user edit faro-server.service` and add `Environment=FARO_PORT=47830` under `[Service]` to choose another. Run `systemctl --user restart faro-server.service`. If you changed the port, update any registered OAuth redirect that used it.

With **Settings › You › Language › Automatic**, the base uses its Linux environment’s language preferences and, for dates and numbers, the region from the first of `LC_ALL`, `LC_TIME` and `LANG` that is set. Choosing Spanish or English in Faro also sets the language on the paired mobile app. The bundled Compose configuration takes language and region from the environment where you run it. To apply an environment change, restart the Debian user service or run `docker compose up -d` again with your Compose file.

### Build the packages from source

From the repository root on Debian 12 or later with Docker Buildx, this command writes both packages to `server/build/deb`.

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target deb --output type=local,dest=server/build/deb -f server/deploy/Dockerfile .
```

Use the `release-deb` target for a package to publish. It builds Node 26.15.0 from verified source for the chosen architecture, tests the SQLite ABI and installs the OpenSSL assembly credits in `/opt/faro/OPENSSL-NOTICE` beside `Node-LICENSE`. The `deb` target produces a development package with the official Node.js binary verified against its release SHA-256 checksum. The two builds have distinct Debian versions. Both install the Debian image converter so chat can read HEIC and HEIF photos from a phone. The accompanying `Node-LICENSE` preserves the original Node license and the notices from bundled JavaScript. Packaging checks that the relocated addresses appear only in the notices.

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target release-deb \
  --output type=local,dest=server/build/release -f server/deploy/Dockerfile .
```

The first Node build uses three parallel jobs. Set `--build-arg FARO_NODE_JOBS=2` to reduce memory use. To reuse the same runtime across Faro releases, export the `release-node` target with `--output type=local,dest=server/build/runtime-$arch` and supply `--build-context release-node=server/build/runtime-$arch` when building `release-deb`. Packaging checks the architecture, version and notices again.

### Build and verify Debian distribution packages on GitHub

An operator can dispatch CI on the branch containing the intended release. This runs the native AMD64 and ARM64 Linux jobs and uses `release-deb` to compile Node from the pinned source. Each job checks available build resources, installs the resulting server and desktop packages, verifies the installed runtime and exercises systemd recovery and the GTK/WebKit chat. A separate job attests all four packages after both architectures pass.

```sh
gh workflow run ci.yml --repo luumlabs/faro --ref BRANCH -f release_debian=true
gh run list --repo luumlabs/faro --workflow ci.yml --branch BRANCH --event workflow_dispatch --limit 5
gh run watch RUN_ID --repo luumlabs/faro --exit-status
sha=$(gh run view RUN_ID --repo luumlabs/faro --json headSha --jq .headSha)
test "$sha" = "$(git rev-parse HEAD)" || exit 1
gh run download RUN_ID --repo luumlabs/faro --pattern "Faro-Debian-*-${sha}-release" --dir faro-debian
for arch in amd64 arm64; do
  (
    cd "faro-debian/Faro-Debian-${arch}-${sha}-release" || exit 1
    sha256sum -c SHA256SUMS || exit 1
    for file in ./*.deb; do
      gh attestation verify "$file" --repo luumlabs/faro --source-digest "$sha" \
        --signer-workflow luumlabs/Faro/.github/workflows/ci.yml || exit 1
    done
  ) || exit 1
done
```

If an earlier release published an attested server package, add `-f runtime_tag=vX.Y.Z` to the same command to reuse its Node executable. The job compares the recipe and verifies the SHA-256 digest and attestation from the official workflow on `main` at that source commit. It copies only Node and its two notices. Both architectures still build, install, test and attest new Faro packages for the new commit. A failed check stops the build. Omit `runtime_tag` to compile Node from source.

Run from the checkout at the intended commit and replace `BRANCH` and `RUN_ID` with the branch and workflow run. GitHub retains these downloads for seven days. Publication as a GitHub Release is a separate operator action.

## Pair from the Debian desktop

On a desktop PC, install the **Faro Base** window alongside the server. Run this in the directory containing the packages for this version:

```sh
sudo apt install ./faro-server_*_"$(dpkg --print-architecture)".deb ./faro-base-desktop_*_"$(dpkg --print-architecture)".deb
```

Before opening Faro Base for the first time, complete the sandbox group and new-login steps in [Install Faro Server on Debian](#install-faro-server-on-debian).

1. Open **Faro Base** in the applications menu and choose **Start Faro at sign-in**. Your user service keeps the base running when you close the window.
2. To chat on this PC, choose **Open Faro**. On first use, choose a model for your base. Local chat works before signing in to Tailscale. To connect a mobile device, choose **Connect to Tailscale** and sign in with the account you use on your iPhone, iPad or Android. The window detects when your network is ready.
3. Choose **Pair a device** and scan the QR from Faro Mobile. You can also copy the code and paste it on your phone. The window hides the QR when it expires or detects a newly paired device.
4. To withdraw access, choose **Remove** beside the device name and confirm. The chat stays on your PC.

The chat window loads the same interface as the phone, from files installed on the PC, and keeps your draft while its base restarts. Steps that need to verify that it is you are approved from a paired phone or tablet.

The local window runs on X11 and Wayland. On a Wayland desktop, install both Debian packages. On Ubuntu with AppArmor 4, the desktop package includes a profile for `/usr/bin/faro-base`, which WebKit uses to sandbox the chat. After upgrading a running base, finish the current turn and run `systemctl --user daemon-reload` followed by `systemctl --user restart faro-server`.

### Share a monitor from a Linux PC

To share the PC’s monitor, open Faro Base in a Wayland session. On X11, the window hides **Share this screen**. You can still chat and pair devices.

1. Open **Faro Base** on the PC and choose **Share this screen**. Allow remote interaction in the system dialog. On GNOME, choose your monitor there. On Plasma with several monitors, Faro displays a local preview of each one. Choose the screen you want to share. On desktops that offer clipboard access, pasting replaces the contents of the PC clipboard.
2. On the phone, open **Workspace desktop** in a chat. Choose **Take control** to interact yourself or **Give Faro control** for this chat. Keyboard shortcuts and pasted text go to the application with focus. Select **Paste into a terminal** for Ctrl+Shift+V.
3. Choose **Stop sharing** on the PC or close Faro Base to end the grant. Start sharing again if you change the monitor configuration. An explicit `FARO_DESKTOP_SOCKET` for an isolated desktop takes precedence. Headless installations can use the dedicated desktop described below.

Faro checks where the pointer really is before it presses a button or scrolls. Pasting needs a desktop portal that offers the clipboard. [RemoteDesktop portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) · [Clipboard portal](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Clipboard.html)

## Run Faro Server from source

Faro Server can start without a graphical session. On Linux (`amd64` or `arm64`), use the Node version from `.nvmrc` and the Go version from `native/tsnet/go.mod`. The tunnel build looks for Go in `.toolchain/go`. If that directory is missing and Go is on your PATH, run `mkdir -p .toolchain && ln -s "$(go env GOROOT)" .toolchain/go` at the repository root. Run the following commands from the same root.

```sh
npm ci
npm run build -w server
GOPROXY= native/tsnet/build.sh     # the first time: it fetches the Go modules; later builds work offline
arch=$(.toolchain/go/bin/go env GOHOSTARCH)
export FARO_TSNET_BIN="$PWD/native/tsnet/bin/linux-$arch/faro-tsnet"
node server/dist/faro-server.js serve
```

From a second terminal under the same account, run `node server/dist/faro-server.js status` for the private network state and sign-in link. After connecting, `pair` displays a short-lived code for the phone. Use `devices` to list paired devices and `revoke <id>` to revoke one. These commands use a private Unix socket. The HTTP API listens on loopback.

The data is kept in `$XDG_DATA_HOME/faro` (default `~/.local/share/faro`). The encrypted credential store uses a key in `$XDG_CONFIG_HOME/faro/server.key` (default `~/.config/faro/server.key`). Keep a private backup of the key separately from the data backup. An existing 32-byte key can be supplied through `FARO_SERVER_KEY_FILE`. If you already use the development server with plaintext credentials, choose another `FARO_DATA_DIR` for this service.

### Start the base with Docker Compose

Web and Reddit searches work in the standard Docker image. Reading YouTube videos, plugins and local stdio connectors require the local sandbox available with the Debian package on a compatible host or VM.

From the repository root, build and start the image with Docker Compose on your Linux container engine. Two named volumes keep the service data and the credential key apart.

Compose shares the Linux host’s `/etc/localtime` read-only and passes through `TZ` if set. Quiet hours, daily routines and the start of each day use the host’s time zone. On an engine without that file, omit its bind mount and supply the host’s zone through `TZ`, for example `Europe/Madrid`.

```sh
docker compose -f server/deploy/compose.yaml up --build -d
docker compose -f server/deploy/compose.yaml exec faro faro-server status
docker compose -f server/deploy/compose.yaml exec faro faro-server pair
```

Use the sign-in link from `status` to connect the private network before requesting a code with `pair`. The health check measures local service availability, including while waiting for sign-in. To stop it and keep both volumes, run `docker compose -f server/deploy/compose.yaml down`.

### Use the models served on the Docker host

In the container, Faro looks for Ollama (port 11434), LM Studio (1234) and oMLX (8000) on the computer that runs the container, at `host.docker.internal`. Compose maps that name to the host with `extra_hosts: host.docker.internal:host-gateway`. The models it finds appear in *Settings › AI model*, and choosing one keeps that address. Run this check with the model server running on the host.

```sh
docker compose -f server/deploy/compose.yaml exec faro node -e "fetch('http://host.docker.internal:11434/api/tags').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
```

`200` means the base reaches Ollama. For LM Studio, check `1234/v1/models` instead. Docker Desktop resolves `host.docker.internal` to the host by itself. Run the same check after changing the address your model server listens on.

On Linux with Docker Engine, `host-gateway` is the address of Docker’s default bridge, `docker0`, often `172.17.0.1`. If you set `host-gateway-ip` in Docker’s daemon configuration, it is that address instead. Ollama and LM Studio listen only on `127.0.0.1` by default, and the container cannot reach the host’s `127.0.0.1`. Have the server listen on the bridge address instead. Read it with `ip -4 addr show docker0`.

For Ollama installed as a systemd service, run `sudo systemctl edit ollama.service` and add these lines with your bridge address. `After=docker.service` starts Ollama once Docker has created the bridge, so the address exists when Ollama starts listening.

```ini
[Unit]
After=docker.service

[Service]
Environment="OLLAMA_HOST=172.17.0.1:11434"
```

Then run `sudo systemctl daemon-reload` and `sudo systemctl restart ollama`. Ollama’s commands on the host find the server through the same variable, so run them as `OLLAMA_HOST=http://172.17.0.1:11434 ollama list`. For LM Studio, start its server on the bridge address and on port 1234, where Faro looks for it: `lms server start --bind 172.17.0.1 --port 1234`.

Binding to the bridge limits the interfaces on which the model server listens. Faro’s local discovery connects without an API key. Check which containers and other networks can reach that address. Limit any host firewall allowance to the Faro container network and the model server port.

[Docker: `--add-host` and `host-gateway`](https://docs.docker.com/reference/cli/docker/container/run/#add-host) · [Docker: host gateway address](https://docs.docker.com/reference/cli/dockerd/#configure-host-gateway-ip) · [Docker Desktop: connect to a service on the host](https://docs.docker.com/desktop/features/networking/networking-how-tos/#connect-a-container-to-a-service-on-the-host) · [Ollama FAQ: `OLLAMA_HOST`](https://docs.ollama.com/faq) · [Ollama: its client reads `OLLAMA_HOST`](https://pkg.go.dev/github.com/ollama/ollama/api#ClientFromEnvironment) · [LM Studio: `lms server start`](https://lmstudio.ai/docs/cli/serve/server-start)

## Use the Linux desktop from a phone or terminal

From the repository root, start both services on a Linux container engine. On a Mac, use an engine that runs Linux containers. The guest includes an editor, a file manager and a terminal. Its home directory, the base conversations and the base keys have separate volumes.

```sh
desktop_compose() { docker compose -f server/deploy/compose.yaml -f server/deploy/compose.desktop.yaml "$@"; }
desktop_compose up --build -d
desktop_compose exec faro faro-server status
desktop_compose exec faro faro-server desktop status
```

Sign in to the base’s private network and pair the phone. In a chat, open **Workspace desktop**. **Take control** lets you tap the image and type into the active window. **Give Faro control** lets Faro use the desktop in that chat. You can watch it work and take control back. Other chats see that the desktop is busy. If the phone spends 15 minutes without viewing the desktop or sending input, control returns to the base owner. From the terminal, the owner can also reclaim it with `desktop_compose exec faro faro-server desktop take`.

`desktop observe` takes an optional path to a new file inside the container. With `exec -T` and no path, it sends JSON with the JPEG in its `image` field. Run this on the Docker host with Python 3 to save a new `desktop.jpg` and print the session and frame ID.

```sh
desktop_compose exec -T faro faro-server desktop observe | python3 -c '
import base64, json, os, sys
frame = json.load(sys.stdin)
picture = base64.b64decode(frame.pop("image"))
os.umask(0o077)
with open("desktop.jpg", "xb") as out:
    out.write(picture)
print(json.dumps(frame))
'
```

To send an input with `desktop act`, pass JSON on stdin containing `session`, `frame`, a unique `id` and an `action` such as `{"kind":"open","app":"editor"}`. Observe again after every input. A control change or guest restart invalidates the previous frame.

Run `desktop_compose down` to stop both services and keep the volumes. The guest uses a virtual display with no published VNC port. Graphical processes run as a dedicated user without network access, and the base receives access to the control socket. Host files and base keys stay outside the guest. Whoever has control in turn, you or Faro, works with the same windows and files in that guest.

### Add the desktop to the Debian package

Use the Linux account that runs the Faro service. From the repository root, run the following commands.

```sh
export FARO_DESKTOP_UID="$(id -u)" FARO_DESKTOP_GID="$(id -g)"
export FARO_DESKTOP_DIR="$HOME/.local/share/faro-desktop"
install -d -m 700 "$FARO_DESKTOP_DIR" "$FARO_DESKTOP_DIR/control" "$FARO_DESKTOP_DIR/home"
docker compose -f server/deploy/desktop.host.yaml up --build -d
systemctl --user edit faro-server.service
```

Add the following service override. Adjust the path if you chose a different directory. Then run `systemctl --user restart faro-server.service` and `faro-server desktop status`.

```ini
[Service]
Environment=FARO_DESKTOP_SOCKET=%h/.local/share/faro-desktop/control/control.sock
```

## Build and verify Faro on Android

Faro for Android is the free GitHub edition, built from this repository. It needs a running Faro base. Keep the base online, open Faro and scan or paste the base’s code. On Linux, run `faro-server status` to sign in to the private network and `faro-server pair` to generate the code. Use the same Tailscale account on both devices.

Emulators have been tested with Faro Server on Debian and macOS. On Android 14, a switch from Wi-Fi through an offline interval to mobile data restored a paired session and delivered the pending message once. Physical Android phones, closed-app notifications and updates signed with the distribution key still need verification.

Build on macOS or x86_64 Linux with the Node version from `.nvmrc`, JDK 21, the Go version from `native/tsnet/go.mod`, Android SDK platform 36, build tools 36.0.0 and NDK 27.3.13750724. Set `JAVA_HOME` and `ANDROID_HOME`. To build and install a debug APK without the release signing key, run these commands from the repository root.

```sh
npm ci
npm run build:android -w mobile -- debug
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

The debug APK installs as `com.faro.mobile.debug`. The release application ID is `com.faro.mobile`. Release builds include arm64-v8a, armeabi-v7a and x86_64. Android 7.0 (API 24) is the minimum. On Android 7–10, signing an approval requires an enrolled strong biometric. On Android 11 or later, the system can also use the device credential. Android Keystore holds the approval key and encrypts the pairing record.

On Android, each question keeps its own buttons when another question arrives with similar choices. Private questions open inside Faro. Immediate notices use the normal notification permission. When the base syncs a reminder without exact-alarm access, Android may adjust its delivery time.

Before signing a new release, increase `faroVersionCode` in `mobile/android/gradle.properties`. The version name comes from `mobile/package.json`. The release script requires all four environment variables `FARO_ANDROID_KEYSTORE`, `FARO_ANDROID_KEY_ALIAS`, `FARO_ANDROID_STORE_PASSWORD` and `FARO_ANDROID_KEY_PASSWORD`. Keep the signing key and its recovery copy private. [Android versioning](https://developer.android.com/studio/publish/versioning) · [App signing](https://developer.android.com/studio/publish/app-signing)

```sh
npm run build:android -w mobile -- release
python3 mobile/scripts/package-android.py mobile/android/app/build/outputs/apk/release/app-release.apk \
  dist/android --previous /path/to/last/Faro-Android.apk
```

Use the APK your users already have installed as the reference. For the first release, replace `--previous …` with `--first-certificate SHA256_FINGERPRINT` using the fingerprint from your public distribution certificate. Staging checks the app ID, signature, increasing version code, alignment and all three architectures. It writes the APK, `SHA256SUMS` and bilingual release notes (`RELEASE.md`) into a new directory. The notes explain the base requirement and how to update over the installation that holds the user's keys.

To rehearse an update, leave all four signing variables unset. From the repository root, build the two unsigned release APKs with Gradle and run the test.

```sh
(
  set -e
  npm run build -w ui
  npm run sync:android -w mobile
  cd mobile/android
  apk=app/build/outputs/apk/release/app-release-unsigned.apk
  ./gradlew :app:assembleRelease -PfaroVersionCode=1
  cp "$apk" app/build/previous.apk
  ./gradlew :app:assembleRelease -PfaroVersionCode=2
  python3 ../scripts/test-android-release.py app/build/previous.apk "$apk"
)
```

The test signs copies with disposable keys. Add `--serial emulator-PORT` to the Python command to check that Android keeps the camera grant and rejects a different signer and a downgrade.

To check pairing on a disposable emulator against a test Linux base, install an unpaired debug APK and run `python3 mobile/scripts/test-android-linux.py HOST emulator-PORT --ssh-config SSH_CONFIG --check-approval`. Supply the emulator-only PIN through `FARO_QA_EMULATOR_PIN`. With `--base-window --restart-base`, the test reads the QR from the Debian window, restarts the server while Android is in Settings, and removes access from the window. Add `--check-notices` to check the system actions for questions and reminders.
