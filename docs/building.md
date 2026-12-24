<p align="right"><b>English</b> · <a href="building.es.md">Español</a></p>

# Build from source

To use Faro, [download it](../README.md#get-started). This page is for opening it from its code, signing it for your own iPhone
or iPad, and changing it.

## What you need

To look around in [the demo](#develop), **Node 26** is enough. For the Mac app you need:

- **A Mac with Apple silicon** and macOS 15.6 or later. The app you build runs on macOS 14 or later.
- **Xcode 26 or later**, which brings git and python3. Select it with
  `sudo xcode-select -s /Applications/Xcode.app`.
- **Node 26** with its npm, from [nodejs.org](https://nodejs.org), nvm or fnm. To package the app, install the version in
  `.nvmrc`, 26.15.0. Homebrew’s Node cannot go inside it.
- **Go 1.27.3 or later**, for the private tunnel to your phone.
- [A model](models.md) for Faro to think with.

The first build takes longer, because it downloads npm packages, Electron, Go modules and a Python that reads YouTube.

## The Mac app

```bash
git clone https://github.com/luumlabs/Faro.git
cd Faro
npm ci
```

Put Go inside the project and build the tunnel. This is only for reaching Faro from your phone: without it, Faro opens all the
same.

```bash
mkdir -p .toolchain
tar -xzf ~/Downloads/go1.27.*.darwin-arm64.tar.gz -C .toolchain   # from https://go.dev/dl/
GOPROXY= native/tsnet/build.sh                                    # GOPROXY= only the first time, to download its modules
```

If you already have Go 1.27.3 or later, run `ln -s "$(go env GOROOT)" .toolchain/go` in place of the second line. Then open Faro:

```bash
npm run app
```

It asks what to call you and which model to think with, and stays in the menu bar. This is the development version. Its data
is in `~/Library/Application Support/Faro Dev`, apart from the Faro you have installed, and it keeps keys in a plain file, so use
test ones.

- **For Faro to use your Mac’s apps**, build `macctl` first with `native/macctl/build.sh`. Without the
  [native helpers](#the-native-helpers), Faro opens but cannot do what each one gives it.
- **To use another Node 26**, run `FARO_NODE=/absolute/path/to/node npm run app`.
- **To bring your keys from the environment**, run `FARO_IMPORT_ENV_KEYS=1 npm run app`. Faro takes `OPENAI_API_KEY`,
  `DEEPSEEK_API_KEY`, `VENICE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENCODE_API_KEY`,
  `COMMAND_CODE_API_KEY` and `FARO_ANTHROPIC_API_KEY`.

### For everyday use

```bash
npm run pack -w desktop            # → desktop/release/Faro.app
```

Drag `Faro.app` to *Applications*. It carries its own Node, so the Mac that opens it needs nothing else. If a build fails, the
app you had stays where it was.

- **Your certificate.** With an Apple signing certificate in your keychain, macOS remembers what you allowed from one build to
  the next. A free Apple account gets one in *Xcode › Settings › Accounts*. Without it, macOS asks again after each build and Faro
  cannot work with the screen locked.
- **New versions.** A copy you built tells you when there is one, but cannot install it. Pull and build again.
- **Another folder.** `FARO_OUT_DIR=/absolute/path npm run pack -w desktop`.
- **If Faro stops**, macOS can open it again. `scripts/install-supervisor.sh /Applications/Faro.app` asks it to, `--dry-run`
  shows what that would do, and `scripts/uninstall-supervisor.sh` undoes it.
- **If port 47820 is taken** by another program, or by Faro in another account of the Mac, Faro says so when it opens. Close the
  other one and try again.

## iPhone and iPad

You need iOS or iPadOS 18.1 or later, and a base of your own that is running.

### Install the GitHub IPA

You sign the app with your own Apple account, from a computer with macOS, Windows or Linux.

1. Download `Faro-Mobile-GitHub.ipa` and `SHA256SUMS` from the [latest release](https://github.com/luumlabs/Faro/releases/latest),
   and [check the file](security-model.md#verify-a-faro-download).
2. Install [iloader](https://iloader.app/), which is one way to sign it. It needs iTunes on Windows and `usbmuxd` on Linux.
3. Connect the iPhone or iPad by USB, unlock it and tap **Trust**. In iloader, sign in with your Apple account and import the
   IPA.
4. On the device, turn on **Settings › Privacy & Security › Developer Mode** and restart if it asks. If iOS says “Untrusted
   Developer”, trust your account in **Settings › General › VPN & Device Management**.
5. Open Faro and [pair it with your base](#pair-with-your-base).

With a free Apple account, the signature lasts seven days. To renew it, install Faro again over the copy you have, with the same
account. This edition has no push notifications: with the app closed, iOS decides when Faro may look for new ones.

### Build with Xcode

First build the tunnel, once. It needs [Go inside the project](#the-mac-app).

```bash
GOPROXY= native/ios/build-tailscalekit.sh    # → native/ios/Frameworks/TailscaleKit.xcframework
```

**For the Simulator**, run `mobile/scripts/build-ios.sh`.

**For your own iPhone or iPad**, write your team and a bundle id of yours in a file that git ignores, then build and install:

```bash
cp mobile/ios/App/Signing.example.xcconfig mobile/ios/App/Signing.local.xcconfig
# edit it: your Team ID (Xcode › Settings › Accounts) and a bundle id, such as com.faro.mobile.yourname
npm run build -w ui && (cd mobile && npx cap sync ios)
bash mobile/scripts/ios-licenses.sh
xcodebuild build -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath mobile/build \
  -xcconfig mobile/ios/App/Signing.local.xcconfig -allowProvisioningUpdates
xcrun devicectl device install app --device <your device> mobile/build/Build/Products/Release-iphoneos/App.app
```

You can also open the project in Xcode with `npm run open:ios -w mobile`, after the `cap sync` and license lines, and choose your
team there. Leave those changes out of a pull request.

**For notices with the app closed**, you need a paid Apple Developer account. Build with `mobile/scripts/build-ios-push.sh`, and give
your base your push key (`.p8`) in *Settings › Mobile devices › Notices with the iPhone or iPad closed*.

### Pair with your base

The base and the phone meet in your own private Tailscale network, so both sign in with the same account. You do not need the
Tailscale app.

1. **Get a code.** In Faro for Mac, open **Settings › Mobile devices › Connect a device**. In the window of a Debian PC, choose
   **Faro Base › Connect a device**. With [Faro Server](plataformas.md), run `faro-server pair`.
2. **On the iPhone or iPad**, set up Face ID or Touch ID, open Faro and sign in to the same Tailscale network when prompted.
   [Android](plataformas.md#build-and-verify-faro-on-android) pairs the same way.
3. **Scan the code**, or choose **Paste the code**. If it has expired, ask the base for another.

## Develop

```bash
npm run demo        # the real Faro with an invented week, in your browser
```

It needs no model and no key, sends nothing anywhere, and is all gone when you close it. The page reloads as you save, so it is
the quickest way to work on the interface. `npm run demo es` opens it in Spanish.

| Folder | What is in it |
|---|---|
| `server/` | The server: Faro’s loop, tools, permissions, memory and providers. `server/plugins` has the plugins it comes with, and `server/deploy` the packages for Linux and containers |
| `ui/` | The interface, in React. The Mac, Linux, iPhone, iPad and Android all use it |
| `desktop/` | The Mac app, in Electron: windows, Faro’s own browser, keys, updates and the packager |
| `mobile/` | The iPhone, iPad and Android apps, in Capacitor, with a plugin for the approval key and another for the tunnel |
| `native/` | Swift and Go helpers |
| `shared/` | What the server, the interface and the Mac app have in common |
| `scripts/` | The demo, the README’s pictures and the checks |

**With a server of your own**, for what the demo does not have. Each line goes in its own terminal, and the tokens are only for
development:

```bash
FARO_DATA_DIR=.faro-dev FARO_PORT=47821 FARO_ADMIN_TOKEN=devtoken FARO_STRONG_TOKEN=devstrong FARO_SECRETS=file node server/src/main.ts
npm run dev -w ui   # then open http://localhost:5174/#server=http://127.0.0.1:47821&token=devtoken
```

This server does not touch your calendar, your mail or your apps. To work inside Electron instead, run `npm run dev:ui` in one
terminal and `npm run dev:desktop` in another.

### Tests

`npm run check` runs everything below and says what it skipped for lack of a tool. Clone the project inside your home folder, not
in `/tmp`, where some tests of the sandbox fail.

| Part | Command |
|---|---|
| Server, interface and Mac app | `npm test`, or one of them with `npm test -w server`, `-w ui` or `-w desktop` |
| Types | `npm run typecheck` |
| Texts without a translation | `npm run i18n:check` |
| Faro’s own browser, in Electron | `npm run test:browser -w desktop` |
| `macctl` | `native/macctl/build.sh --test` |
| The tunnel | `native/tsnet/build.sh test` |
| Working with the screen locked | `python3 native/locked-use/prepare.py && swift test --package-path native/locked-use` |
| Signing on the iPhone | `npm run test:secure -w mobile` |

- **With a real model**, `FARO_EVAL_KEY_FILE=<file with the key> node server/test/eval-conversada.ts` checks that it asks when it
  should. It uses DeepSeek unless you add a provider and a model.
- **A provider and its cache**: `node server/test/smoke-providers.ts <provider> <model>`, with `<PROVIDER>_API_KEY`.
- **Against the server above**, with its two tokens in the environment: `node server/test/e2e-security.ts`, `e2e-queue.ts` and
  `e2e-chat.ts "<message>"`.

### The README’s pictures

`npm run pictures` photographs the demo on a Mac, in both languages, by day and by night, and leaves the pictures in
`.github/media/`. To repeat one, name its album and the picture: `npm run pictures es chat`. Look at them before you commit them.

### The native helpers

`npm run pack -w desktop` builds the ones that are missing. Each has its own script too:

| Helper | What it gives Faro | Build |
|---|---|---|
| `macctl` | Using your Mac’s apps | `native/macctl/build.sh` |
| `faro-tsnet` | The private tunnel | `native/tsnet/build.sh` |
| `faro-voice` | Dictation on the Mac | `native/voice/build.sh` |
| `faro-auth` | Proof that it is you, on a Mac without Touch ID | `native/auth/build.sh` |
| `faro-pdftext` | The text of a PDF | `native/pdftext/build.sh` |
| `faro_notices.node` | Knowing whether macOS lets Faro notify you | `native/notices/build.sh` |
| Cua Driver, optional | Clicks and keys in apps that stay in the background | `native/cua/prepare.sh` |

- Build `macctl` with its script. A bare `swift build` misses the sources that the script prepares.
- `native/cua/prepare.sh` takes Cua Driver 0.47.10 from the `CuaDriver.app` you have in *Applications*
  ([trycua/cua](https://github.com/trycua/cua)). Without it, `macctl` clicks and types in its own way.
- `npm run app` does not bring Agent Reach 1.6.1, which finds YouTube videos and reads their subtitles. Add it with
  `python3 server/scripts/provision-agent-reach.py server/agent-reach`.

Pull requests are welcome. Please read [`CONTRIBUTING.md`](../CONTRIBUTING.md) first.

## The Mac App Store edition

### Test the base in App Sandbox

```bash
npm run test:store -w desktop
```

It builds a test app inside App Sandbox and uses it as somebody would: the welcome screen, a message, an attachment, a restart, and
a value kept in the Keychain. It also checks that nothing outside the app can be read. You need a signing identity and port 47822
free. The windows stay hidden.

- `FARO_MAS_ZIP` is the path of an Electron for the App Store that you have already downloaded.
- `FARO_MAS_MODEL` is the name of a model on port 8000, to use it instead of the simulated one.
- `FARO_MAS_SIMULATOR=<UDID>` also pairs an iPhone or iPad. It makes a throwaway simulator like the one with that UDID, and needs the
  [iOS tunnel](#build-with-xcode).

### Prepare the Mac App Store package

```sh
npm run pack:store -w desktop -- --preview
npm run pack:store -w desktop -- --distribution "$FARO_PROFILE" "$FARO_PACKAGE"
```

The first line builds the package, checks it and throws it away. The second signs the one you will upload, and prints its SHA-256. It
needs a clean checkout that is already on GitHub, the
[distribution profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) of
`com.luumlabs.faro`, and app and installer identities of the same team. Give both paths in full, outside the project, with a new name
for the package.

## Publish a version

### Before publishing for Mac

`desktop/scripts/release-mac.sh --check-release` checks the source, the packages, GitHub, the update key and the signing tools, and
builds nothing. `--check-source` stops at the source and the packages.

- `--dry-run` does everything but upload to GitHub. Apple still receives the build to notarize it, unless you add `--no-notarize`.
- Installed copies only accept updates signed with the same update key. If yours is not in its usual place, set
  `FARO_RELEASE_KEY_FILE`.
- Each build is numbered with the minute, in UTC, when it was made. `FARO_BUILD` sets another number for the Mac, and `IOS_BUILD`
  for iPhone and iPad.

**For the iPhone and iPad**, `bash mobile/scripts/build-ios-push.sh --production` leaves `mobile/build/export/App.ipa` once it has
checked its signatures, profiles and contents. Start from a clean commit. To sign with a certificate you have on the Mac, give the
UUIDs of its two profiles in `IOS_APP_PROFILE` and `IOS_NOTICES_PROFILE`.

### Node for Mac distribution

The app that is published carries a Node built from source, with the notices of the libraries inside it. You need Xcode, Python 3.12,
Ninja and Rust 1.91.1. Download the archive named in `server/deploy/node-runtime/node-source.sha256` from nodejs.org.

```sh
runtime_dir="$PWD/.toolchain/faro-mac-node-26.15.0"
bash server/deploy/node-runtime/build-macos.sh "$HOME/Downloads/node-v26.15.0.tar.xz" "$runtime_dir"
FARO_MAC_NODE_RUNTIME="$runtime_dir" npm run pack -w desktop
```

### Cua Driver from source

The packager can build Cua Driver 0.47.10 too, from commit `630d27859141de96a74e2b3d986f77a536a6e348` of
[trycua/cua](https://github.com/trycua/cua). Put Rust and Cargo 1.97.1 on your PATH and run
`FARO_CUA_SOURCE=/path/to/cua npm run pack -w desktop`.
