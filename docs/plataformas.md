<p align="right"><b>English</b> · <a href="plataformas.es.md">Español</a></p>

# Faro on Linux, servers and mobile devices

Faro lives on one computer of yours, its base. Your conversations, files and settings stay there, and that is where it works. Your
phone or tablet pairs with the base over your own private Tailscale network: the base shows a code, and you scan it or paste it.

| Base | Where Faro can work |
| --- | --- |
| [The Mac app](../README.md#get-started) | Your Mac’s apps and Faro’s own browser |
| [A computer with Debian or Ubuntu](#install-faro-server-on-debian) | [A desktop of its own](#a-desktop-for-faro) or [a monitor you share](#share-a-monitor) |
| [A container](#start-the-base-with-docker-compose) | A desktop of its own |
| [A Mac without the app](#run-faro-server-from-a-mac-terminal) | A desktop on another computer |

## Install Faro Server on Debian

It works on Debian 12, Ubuntu 24.04 and later versions, with or without a monitor. The package brings its own Node and the private tunnel.

1. Download `faro-server` from the [latest release](https://github.com/luumlabs/Faro/releases/latest) and
   [check the file](security-model.md#verify-a-faro-download). `dpkg --print-architecture` tells you which one is yours, `amd64` or `arm64`.
2. Open a terminal in the folder where you saved it, with the account that will own Faro. Install it and join the group of its sandbox:

   ```sh
   sudo apt install ./faro-server_*_"$(dpkg --print-architecture)".deb
   sudo usermod -aG faro-sandbox "$(id -un)"
   ```

3. Log out of every session and log back in, so that your account gets the group. If its services keep running while you are away, run
   `sudo systemctl restart "user@$(id -u).service"` first, which restarts them all.
4. Start Faro:

   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now faro-server.service
   faro-server status
   ```

5. Open in a browser the `authURL` that appears and sign in to Tailscale. When `faro-server status` says `running`, run
   `faro-server pair` and scan the code with your phone. If the computer has a monitor, you can also do this from
   [a window](#the-faro-base-window).

Plugins, connectors that run on the base and YouTube videos need that sandbox. Add only the account that runs Faro to the group: whoever
belongs to it can create the user namespaces that Ubuntu restricts.

### Afterwards

- **Start with the computer**, before anybody logs in: `sudo loginctl enable-linger "$USER"`.
- **Port 47820 is taken.** Faro stays stopped. Free it, or run `systemctl --user edit faro-server.service` and add
  `Environment=FARO_PORT=47830` under `[Service]` to use another. Then restart it. If you registered a sign-in address with the old port
  in some service, change it there too.
- **Restart it**: `systemctl --user restart faro-server.service`. It also restarts by itself after failing three checks in a row, one a
  minute. `journalctl --user -u faro-server.service` shows what happened.
- **Update.** Install the new package, run `systemctl --user daemon-reload` and restart it.
- **Uninstall.** Run `systemctl --user disable --now faro-server.service` first. Your data stays in your home folder.
- **Language and region.** With *Settings › You › Language* on *Automatic*, Faro takes them from the system. Restart it if you change them.
- **Your data and its key.** The data is kept in `$XDG_DATA_HOME/faro` (default `~/.local/share/faro`). The encrypted credential store uses
  a key in `$XDG_CONFIG_HOME/faro/server.key` (default `~/.config/faro/server.key`). Keep a private backup of the key separately from the
  data backup. An existing 32-byte key can be supplied through `FARO_SERVER_KEY_FILE`.
- **Debian 13 on ARM64.** The sandbox does not start with its cloud kernel, `6.12.121+deb13-cloud-arm64`. Faro works, but without what
  needs the sandbox. It does start with `7.3.4+deb13-cloud-arm64`, from the package `linux-image-cloud-arm64` of
  [Debian Backports](https://backports.debian.org/Instructions/).

## The Faro Base window

If the computer has a monitor, you can chat on it and pair your devices without a terminal. Download `faro-base-desktop` too, of the same
version as `faro-server`, and install both:

```sh
arch=$(dpkg --print-architecture)
sudo apt install ./faro-server_*_"$arch".deb ./faro-base-desktop_*_"$arch".deb
```

Join the group and log back in, as [above](#install-faro-server-on-debian), and then:

1. Open **Faro Base** from the applications menu and choose **Start Faro at sign-in**. Faro keeps running when you close the window.
2. **Open Faro** opens the chat. The first time, you choose the model it thinks with. You do not need Tailscale for this.
3. To use Faro from your phone, choose **Connect to Tailscale** and sign in with the same account as on the phone. Then choose
   **Connect a device** and scan the code.
4. **Remove**, beside the name of a device, takes away its access.

Steps that need to verify that it is you are approved from a paired phone or tablet.

### Share a monitor

In a Wayland session, Faro can work on a monitor of the computer.

1. In **Faro Base**, choose **Share this screen** and allow remote control in the system’s dialog. If you have several monitors, choose
   one: GNOME asks you in that dialog, and Plasma in a window of Faro.
2. On your phone, open **Workspace desktop** in a chat. With **Take control** you use the monitor yourself, and with
   **Give Faro control** Faro uses it in that chat.
3. To finish, choose **Stop sharing** or close Faro Base. If you change your monitors, share again.

To paste text, Faro uses the clipboard of the computer and replaces what was in it. Tick **Paste into a terminal** if the app pastes with
Ctrl+Shift+V.

## Start the base with Docker Compose

From the root of the repository:

```sh
docker compose -f server/deploy/compose.yaml up --build -d
docker compose -f server/deploy/compose.yaml exec faro faro-server status
docker compose -f server/deploy/compose.yaml exec faro faro-server pair
```

`status` shows the link to sign in to Tailscale. Open it before you ask for a code with `pair`.

- **Stop it**: `docker compose -f server/deploy/compose.yaml down`. Your data and the key to its credentials stay in two volumes, apart.
- **What it cannot do.** Plugins, connectors that run on the base, YouTube videos and dictation on the base itself need the
  [Debian package](#install-faro-server-on-debian).
- **Time zone.** It is the one of your computer, or your phone’s when its app is on another hour. If your engine has no `/etc/localtime`, take
  that mount out of the file and give the zone in `TZ`, for example `Europe/Madrid`.
- **Language and region.** They come from the terminal where you run Compose. If you change them, run `up -d` again.

### Models on the computer that runs Docker

Faro looks there for Ollama (port 11434), LM Studio (1234), oMLX or Splash (8000) and llama.cpp (8080 or 9931). What it finds appears in
*Settings › AI model*. With the model server running, this checks that Faro reaches Ollama:

```sh
docker compose -f server/deploy/compose.yaml exec faro node -e "fetch('http://host.docker.internal:11434/api/tags').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
```

`200` means that it does. For LM Studio, write `1234/v1/models` instead of `11434/api/tags`.

On Linux with Docker Engine, these servers only listen on `127.0.0.1` unless you say otherwise, and the container cannot reach them there.
Have them listen on the address of Docker’s bridge, often `172.17.0.1`. `ip -4 addr show docker0` tells you yours.

- **LM Studio**: `lms server start --bind 172.17.0.1 --port 1234`.
- **llama.cpp**: start `llama-server` with `--host 172.17.0.1`.
- **Ollama**, installed as a service: run `sudo systemctl edit ollama.service`, add the lines below with your address, and then run
  `sudo systemctl daemon-reload` and `sudo systemctl restart ollama`. From then on, its commands need the address too:
  `OLLAMA_HOST=http://172.17.0.1:11434 ollama list`.

```ini
[Unit]
After=docker.service

[Service]
Environment="OLLAMA_HOST=172.17.0.1:11434"
```

Faro connects to them without a key, and so can any other container. If you open the port in your firewall, open it only for Faro’s network.

## A desktop for Faro

A base can have a **workspace desktop**, even without a monitor: a Linux desktop with an editor, a file manager and a terminal. It is
isolated: it has no network and does not see your files or Faro’s keys. Its own files are kept when you stop it. A base that has one uses it
instead of a monitor you share.

**If the base is in a container**, start the two together:

```sh
desktop_compose() { docker compose -f server/deploy/compose.yaml -f server/deploy/compose.desktop.yaml "$@"; }
desktop_compose up --build -d
desktop_compose exec faro faro-server status
desktop_compose exec faro faro-server desktop status
```

**If you installed the Debian package**, start the desktop with Docker from the root of the repository, with the account that runs Faro:

```sh
export FARO_DESKTOP_UID="$(id -u)" FARO_DESKTOP_GID="$(id -g)"
export FARO_DESKTOP_DIR="$HOME/.local/share/faro-desktop"
install -d -m 700 "$FARO_DESKTOP_DIR" "$FARO_DESKTOP_DIR/control" "$FARO_DESKTOP_DIR/home"
docker compose -f server/deploy/desktop.host.yaml up --build -d
systemctl --user edit faro-server.service
```

Add these lines to the service, and then run `systemctl --user restart faro-server.service` and `faro-server desktop status`:

```ini
[Service]
Environment=FARO_DESKTOP_SOCKET=%h/.local/share/faro-desktop/control/control.sock
```

**To use it**, open **Workspace desktop** in a chat on your phone. **Take control** lets you touch and type, and **Give Faro control** lets
Faro work in it while you watch. Only one chat at a time has it. If you have control and leave it for 15 minutes, it is free again.

**From a terminal**, `faro-server desktop take` takes control back. A program of yours can use the desktop too:

- `faro-server desktop observe picture.jpg` saves what is on the screen and gives you its `session` and its `frame`.
- `faro-server desktop act` reads one action in JSON, with that `session`, that `frame`, an `id` you have not used and an `action` such as
  `{"kind":"open","app":"editor"}`. Observe again after each one.
- In a container, write `desktop_compose exec -T faro` before them. Without the name of a file, the picture comes in the answer, in `image`.

## Run Faro Server from a Mac terminal

It is the base for a Mac with Apple silicon where you do not want the app. It does not use the Mac’s apps or a browser. Make the package from
a `Faro.app`, downloaded or [built by you](building.md#for-everyday-use):

```sh
server/deploy/macos/package.sh /Applications/Faro.app Faro-Server-macOS-arm64.tar.gz
mkdir -p "$HOME/Applications"
tar -xzf Faro-Server-macOS-arm64.tar.gz -C "$HOME/Applications"
"$HOME/Applications/FaroServer/bin/faro-server" serve
```

In another terminal, run `"$HOME/Applications/FaroServer/bin/faro-server" status`, open the Tailscale link and sign in. The same command with
`pair` shows the code.

- **Your data** is in `~/Library/Application Support/Faro Server/data`, its key in `~/.config/faro/server.key` and its work in
  `~/Faro Server/Work`, apart from those of the app. Keep separate private backups of the key and the data.
- **The port** is always the one it got the first time. If another app has it, Faro uses a temporary one until it starts again. To choose it
  yourself, run `export FARO_PORT=47830` before `serve` and before the lines below.

**To start it when you log in**, stop it with Ctrl+C and run:

```sh
cli="$HOME/Applications/FaroServer/bin/faro-server"
job="$HOME/Library/LaunchAgents/com.luumlabs.faro.server.plist"
mkdir -p "$HOME/Library/LaunchAgents"
"$cli" launchd-plist > "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
"$cli" status
```

Leave the folder in `~/Applications`: from Documents, macOS may not let it start by itself. To take it out, run
`launchctl bootout "gui/$(id -u)/com.luumlabs.faro.server"` and remove that file.

**To start it before anybody logs in**, on a Mac only for Faro, put the folder where it can be read when the Mac starts and run its
`launchd-plist --system` with the account that will own Faro. Save the result as `/Library/LaunchDaemons/com.luumlabs.faro.server.plist`, owned by
`root:wheel` and with mode `0644`, and load it with `sudo launchctl bootstrap system` and that path. Use one of the two ways, not both.

### Give it a Linux desktop

On the Linux computer, start [the desktop](#a-desktop-for-faro) as for the Debian package, down to the line with `desktop.host.yaml`. From
the Mac, open an SSH tunnel to it, with your own account, path and host:

```sh
install -d -m 700 "$HOME/.faro-sockets"
ssh -N -o ExitOnForwardFailure=yes -L "$HOME/.faro-sockets/linux.sock:/home/user/.local/share/faro-desktop/control/control.sock" my-linux-vm
```

Leave it open. In another terminal, run `export FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/linux.sock"` before `serve` or before
`launchd-plist`. `faro-server desktop status` tells you if they see each other.

### Give it a virtual Mac

This is still being tested. Prepare a virtual Mac only for Faro with [terminal-mac](https://github.com/govijr/terminal-mac#one-time-guest-setup),
and inside it allow Screen Recording and Accessibility for TerminalMacGuest. Then, with Python 3 and your own two paths:

```sh
FARO_RUNTIME="$HOME/Applications/FaroServer"
VM_CLI="$HOME/.local/bin/terminal-mac"
install -d -m 700 "$HOME/.faro-sockets"
"$VM_CLI" up faro --no-view
python3 "$FARO_RUNTIME/faro-guest/macos_guest.py" --terminal-mac "$VM_CLI" \
  --machine faro --socket "$HOME/.faro-sockets/mac.sock"
```

Leave it running and start Faro with `export FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/mac.sock"`. In **Workspace desktop**, **Find an app** opens
Spotlight and **Save** presses ⌘S. To finish, stop the bridge and run `terminal-mac stop faro`.

## Run Faro Server from source

On Linux, with the version of Node in `.nvmrc` and Go 1.27.3 or later, from the root of the repository:

```sh
npm ci
npm run build -w server
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY= native/tsnet/build.sh     # GOPROXY= only the first time, to download its modules
arch=$(.toolchain/go/bin/go env GOHOSTARCH)
export FARO_TSNET_BIN="$PWD/native/tsnet/bin/linux-$arch/faro-tsnet"
node server/dist/faro-server.js serve
```

From another terminal, `node server/dist/faro-server.js` takes the same words as the package: `status`, `pair`, `devices` to see what is
paired, and `revoke <id>` to remove a device. If you already use the development server with plaintext credentials, choose another
`FARO_DATA_DIR` for this service.

## Build the packages

On Debian 12 or later, with Docker Buildx. This leaves the server and the window in `server/build/deb`:

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target deb --output type=local,dest=server/build/deb -f server/deploy/Dockerfile .
```

The packages that are published are made with `release-deb`. It builds Node 26.15.0 from its source and adds the legal notices of what it
contains:

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target release-deb \
  --output type=local,dest=server/build/release -f server/deploy/Dockerfile .
```

- **If it runs out of memory**, add `--build-arg FARO_NODE_JOBS=2`. It uses three jobs if you say nothing.
- **To build Node only once**, export it with `--target release-node` and `dest=server/build/runtime-$arch`. In the next versions, add
  `--build-context release-node=server/build/runtime-$arch` to the command above.
- **To try the Mac package**, run `python3 server/scripts/test-macos-server.py "$HOME/Applications/FaroServer"`.

### On GitHub

CI builds, installs and tests the packages on both architectures, and attests where they come from. Run this from the commit you want to
publish, with your own `BRANCH` and `RUN_ID`:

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

GitHub keeps them for seven days. To take Node from a version already published instead of building it, add `-f runtime_tag=vX.Y.Z` to the
first line. Publishing them in a release is a separate step.

## Build and verify Faro on Android

Faro for Android works on Android 7.0 or later. So far it has only been tried on emulators. [Prepare the tools](mobile-source.md#android), and
from the root of the repository:

```sh
npm ci
npm run build:android -w mobile -- debug
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Open Faro, sign in to Tailscale with the account of your base, and scan or paste its code. This app is `com.faro.mobile.debug` and lives
beside the published one, `com.faro.mobile`.

On Android 7–10, signing an approval requires an enrolled strong biometric. On Android 11 or later, the system can also use the device
credential. Android Keystore holds the approval key and encrypts the pairing record.

### Sign a version

Raise `faroVersionCode` in `mobile/android/gradle.properties` and give your key in `FARO_ANDROID_KEYSTORE`, `FARO_ANDROID_KEY_ALIAS`,
`FARO_ANDROID_STORE_PASSWORD` and `FARO_ANDROID_KEY_PASSWORD`. Then:

```sh
npm run build:android -w mobile -- release
python3 mobile/scripts/package-android.py mobile/android/app/build/outputs/apk/release/app-release.apk \
  dist/android --previous /path/to/last/Faro-Android.apk
```

- `--previous` is the APK that people have installed. For the first version, write `--first-certificate SHA256_FINGERPRINT` instead, with the
  fingerprint of your certificate.
- The script checks the signature, the version and the three architectures. It leaves in a new folder the APK, `SHA256SUMS` and `RELEASE.md`,
  with notes in both languages.
- Keep the key and a copy of it in private. Without it you cannot update what people have installed.

### Try it with a Linux base

With a debug APK installed and not paired in a disposable emulator, and a test base you reach by SSH:

```sh
python3 mobile/scripts/test-android-linux.py HOST emulator-PORT --ssh-config SSH_CONFIG --check-approval
```

It pairs them and approves a step, with the PIN of the emulator in `FARO_QA_EMULATOR_PIN`. With `--base-window --restart-base` it uses the
Faro Base window and restarts the server halfway. With `--check-notices` it also tries the buttons of the notices.
