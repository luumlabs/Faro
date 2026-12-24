<p align="right"><b>English</b> · <a href="building.es.md">Español</a></p>

# Build from source

## What you need

- A Mac with Apple silicon and **macOS 15.6 or later** to build (that is what Xcode 26 needs). The `Faro.app` you
  build runs on macOS 14 or later.
- **Xcode 26 or later** (tested with Xcode 27; Xcode 26 should be enough), selected with
  `sudo xcode-select -s /Applications/Xcode.app`. The native helpers need Swift 6.2, and the iPhone and iPad app needs
  Xcode itself.
- **Node 26** with its npm (`.nvmrc` pins 26.15.0), from [nodejs.org](https://nodejs.org) or with nvm or fnm. The server
  runs its TypeScript directly on Node and uses `node:sqlite`. To package the app, install the version in `.nvmrc`
  with its development headers. Check the installation with `zsh native/node-headers.sh` from the project root.
- git and python3 (python3 comes with Xcode's command line tools).
- **Go 1.27.3 or later**, kept inside the project in `.toolchain/go`, for the private tunnel (below).
- The first build downloads npm packages, Electron and the Go modules. An iOS build also downloads Tailscale’s libtailscale and the Capacitor Swift packages. Faro ships the audited Proton Pass extension in `desktop/third-party/proton-pass-1.43.0.zip`. The build checks the archive, the extension identity and the complete extracted file tree. You can also supply the original audited CRX with `FARO_PASS_CRX`. The GPL license ships with the extension. [Upstream source](https://github.com/ProtonMail/WebClients/tree/proton-pass%401.43.0/applications/pass-extension)
- Choose [a model](models.md) running on your Mac, a ChatGPT plan or a supported provider's API key.

## The Mac app

Run these commands at the root of your Faro checkout. The repository has everything the Mac app is built from, including `desktop/scripts/assemble-mac.sh` and `native/tsnet/build.sh`.

```bash
npm ci

# Go for the private tunnel, kept inside the project (the darwin-arm64 archive from https://go.dev/dl/)
mkdir -p .toolchain
tar -xzf ~/Downloads/go1.27.*.darwin-arm64.tar.gz -C .toolchain
# or, with a Go 1.27.3 or later already installed: ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY= native/tsnet/build.sh     # the first time: it fetches the Go modules; later builds work offline

npm run app                        # builds the interface and opens Faro in Electron, for development
```

In development, Faro uses the Node that ran npm (including nvm/fnm). To choose another Node 26 or later explicitly, run `FARO_NODE=/absolute/path/to/node npm run app`. The packaged app always uses its bundled Node.

The installed app uses local port 47820. If another macOS account is running Faro, or another program uses that port, Faro names the conflict at startup. Close the other copy or release the port before trying again. Simultaneous copies in different macOS accounts are not currently supported.

The first time, Faro asks what to call you and which model to think with. It stays in the menu bar.

`npm run app` is for development. Its keys and Vault items are kept in a plain file, and the native helpers that are
not built yet stay unavailable (Faro starts without them). Start it with `FARO_IMPORT_ENV_KEYS=1` to import keys for
providers you haven’t configured yet. Faro reads `DEEPSEEK_API_KEY`, `VENICE_API_KEY`, `OPENAI_API_KEY`,
`OPENROUTER_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENCODE_API_KEY`, `COMMAND_CODE_API_KEY` (for Command Code) or
`FARO_ANTHROPIC_API_KEY`.

### For everyday use

To build the app, use the commands below. The build makes the native
helpers it is missing, and the app carries its own Node and npm, so the Mac needs nothing else installed to run it:

```bash
npm run pack -w desktop            # → desktop/release/Faro.app
```

The packager builds and verifies the app in a temporary folder inside the output directory. If the build fails,
the previous app stays in place. A successful build replaces only `Faro.app` and leaves the files next to it untouched.
To choose another destination, use `FARO_OUT_DIR="/absolute/path" npm run pack -w desktop`.

Drag `desktop/release/Faro.app` to *Applications*. With an Apple signing certificate in your keychain (an Apple
Development certificate, which a free Apple account gets in *Xcode › Settings › Accounts*, or a Developer ID), the app
is signed with the hardened runtime and macOS remembers its permissions across builds. Without one it is signed ad hoc:
macOS asks for its permissions again after each build, and working with the screen locked (which needs a real
signature) is left out. Copies you build yourself check for new versions but can't install the signed ones: pull and
build again.

Each build carries a build number of its own: the UTC minute it was made in (`scripts/build-number.sh`, for example
`2601011200`), so a later build always has the higher one. `FARO_BUILD` sets another.

The first time, Faro offers to keep the Mac awake, so your iPhone can always reach it. `scripts/install-supervisor.sh`
installs a LaunchAgent that opens Faro again if it stops. It watches the copy of Faro you name
(`scripts/install-supervisor.sh /path/to/Faro.app`, or `FARO_APP=/path/to/Faro.app`); otherwise the one this checkout
built (`desktop/release/Faro.app`), then the one in *Applications*, then the one in `~/Applications`. It says which
one it picked; `--dry-run` shows what it would do without touching anything.

### Test the base in App Sandbox

On an Apple silicon Mac with the build tools above and a local signing identity, run
`npm run test:store -w desktop`. The script downloads the Mac App Store edition of the pinned Electron version
and checks its SHA-256 before extraction. To reuse a download, set `FARO_MAS_ZIP` to its absolute path.
Leave development port 47822 free.

The test signs a temporary app with a separate container. The main process verifies the packaged resources.
A test driver then opens the welcome screen, sends a message through the base and restarts the server to verify
chat persistence. Both Electron and the server runtime must be denied access to a control file outside the app.
The test uses in-memory credentials and a simulated local provider. To exercise a model already running on
local port 8000, set `FARO_MAS_MODEL` to its identifier.

With the simulated provider, the test completes onboarding, attaches a text file from the container and checks
that the model receives its contents and the chat shows the answer. Test the native macOS picker and external
documents separately. The suite also checks the capabilities advertised by the store edition. Faro keeps its
own browser and calendar. Host app control, searching the home folder, terminal access and tools requiring
a second process sandbox are unavailable in this edition. Direct downloads retain their capabilities.

Faro then starts twice through the desktop main process with a test profile. The checks cover the welcome
screen, quick panel, authenticated window connection and shutdown logs. The second launch decrypts a random
value saved during the first using the Keychain. macOS may retain the test container and storage key for this
separate test application. The windows stay hidden.

With Xcode, the Go toolchain and iOS dependencies prepared, prefix the command with
`FARO_MAS_SIMULATOR=<UDID>`. This identifier only selects the simulator model. The test creates a disposable
simulator and connects the sandboxed base and the iOS client to an isolated local network. It checks pairing,
sessions, draft recovery on return, delivery of a single message and revocation. This phase uses a simulated
provider. Test physical devices separately.

### Prepare the Mac App Store package

Run `npm run pack:store -w desktop -- --preview` on an Apple silicon Mac with Xcode, a local signing identity
and the Go toolchain configured. The preview uses the distribution entry point in a separate container. It
checks the signature and startup integrity, builds a temporary package, expands it and compares file contents,
links and permissions. It discards the package on exit. Also run the test above to exercise the interface.

Distribution requires a clean checkout synced to GitHub, the [macOS distribution profile](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)
for `com.luumlabs.faro` and app and installer signing identities from the same team. Keep both the profile and
the output outside the repository. Use absolute paths and a new package filename.

```sh
npm run pack:store -w desktop -- --distribution "$FARO_PROFILE" "$FARO_PACKAGE"
```

The command signs the app and its [Apple installer](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution),
checks the contents and prints the SHA-256. Validation in App Store Connect and submission for review are
separate steps. [Electron explains](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide)
why the distribution build needs to go through Apple before it can run. Keep the direct download for everyday use.

### Before publishing for Mac

Run `desktop/scripts/release-mac.sh --check-release` at the project root. It checks the source, dependencies, repository visibility, GitHub tag, updater key, Developer ID identity and Apple tools. It queries GitHub without creating a release, changing any keys or building the app. Use `--check-source` to check just the source and dependencies.

If Faro already carries a public key, existing installations need an update signed with the matching original private key. Set `FARO_RELEASE_KEY_FILE` to its location. The Developer ID identity signs the app separately.

The notarization profile is checked at submission time. `--dry-run` skips publication to GitHub and submits the build to Apple for notarization. To rehearse without that submission, use `--dry-run --no-notarize`.

### Node for Mac distribution

To ship OpenSSL and JavaScript library credits in the package’s legal notices, build Node on an Apple silicon Mac with Xcode, Python 3.12, Ninja and Rust 1.91.1 with Cargo. Download the source archive named in `server/deploy/node-runtime/node-source.sha256` from the official Node distribution. The recipe checks its SHA-256 before extraction. Run from the repository root and select a new output directory.

```sh
mkdir -p .toolchain
runtime_dir="$PWD/.toolchain/faro-mac-node-26.15.0"
bash server/deploy/node-runtime/build-macos.sh "$HOME/Downloads/node-v26.15.0.tar.xz" "$runtime_dir"
FARO_MAC_NODE_RUNTIME="$runtime_dir" npm run pack -w desktop
```

Packaging checks the executable, ABI, SQLite, signatures, TLS and accompanying notices. The standalone server exported from this app also uses the selected runtime.

### Cua Driver from source

The Mac packager can rebuild Cua Driver 0.47.10 from upstream commit `630d27859141de96a74e2b3d986f77a536a6e348`. Put Rust and Cargo 1.97.1 on PATH and set `FARO_CUA_SOURCE` to a local clone of the upstream `trycua/cua` repository. Run the Mac packaging command with that variable set. Cargo fetches the dependencies in the upstream lockfile. A populated cache also works with `CARGO_NET_OFFLINE=true`.

The recipe checks the source archive, lockfile and cryptography library. It compares all seven affected assembly objects before linking, preserves the original credits in `CUA-CRYPTO-NOTICE` and validates the driver version and signature before packaging.

### The native helpers

`npm run pack -w desktop` builds them when they are missing; you can also build each one by itself.

| Helper | What it gives Faro | Build |
|---|---|---|
| `macctl` (Swift) | Using the Mac's apps through accessibility | `native/macctl/build.sh` |
| `faro-tsnet` (Go) | The base's end of the private tunnel that iPhone, iPad and Android use | `native/tsnet/build.sh` |
| `faro-voice` (Swift) | On-device dictation | `native/voice/build.sh` |
| `faro-auth` (Swift) | Owner authentication on a Mac without Touch ID | `native/auth/build.sh` |
| `faro-pdftext` (Swift) | The text of an attached PDF | `native/pdftext/build.sh` |
| `faro_notices.node` | Knowing whether macOS lets Faro notify | `native/notices/build.sh` |
| Cua Driver (optional) | Delivering clicks and keys to apps in the background | `native/cua/prepare.sh` |

- Always build `macctl` with `native/macctl/build.sh`: it first prepares the locked-screen sources it links
  (`native/locked-use/prepare.py`), so a bare `swift build` in `native/macctl` fails on a fresh clone.
- `native/cua/prepare.sh` downloads nothing. It takes Cua Driver from a `CuaDriver.app` 0.47.10 you installed in
  *Applications* (from [trycua/cua](https://github.com/trycua/cua)), after checking its signature and hash. Without it,
  `macctl` uses its own input engine.
- The dictation models are not in the repository: Faro downloads them inside the app when you ask (*Settings › How I
  work*).

## iPhone and iPad

Your iPhone or iPad needs iOS or iPadOS 18.1 or later and a running Faro base of your own. The base can be a Mac, a Debian PC, or Faro Server on a server or in a container. If your server has no display, use a desktop computer to install the app on the mobile device.

### Install the GitHub IPA

For a fresh checkout of the public repository, follow the [community Android and iOS build instructions](mobile-source.md).

1. On the computer, download `Faro-Mobile-GitHub.ipa` and `SHA256SUMS` from the same release. [Check the file against the published checksum](security-model.md#verify-a-faro-download) before signing it.
2. One option for Linux, macOS and Windows is **iloader**. Download the stable version from the project’s site. Linux needs `usbmuxd` to recognize the device over USB. [Official iloader site](https://iloader.app/)
3. Connect the iPhone or iPad over USB, unlock it and tap **Trust** if prompted. In iloader, select the device, sign in with your own Apple account, choose **Import IPA** and select the Faro file. Signing associates this installation with your account.
4. To open the development build, enable **Settings › Privacy & Security › Developer Mode** and confirm the restart if iOS asks. If you see “Untrusted Developer”, trust your own account under **Settings › General › VPN & Device Management**.
5. Open Faro. Get a pairing code from your base and scan it with the mobile app. [Pair with your base](#pair-with-your-base)

With Apple’s free Personal Team, signing expires after seven days. To renew it, install over the existing copy using the same account and app identifier. The GitHub edition stays free after every renewal. [Apple Personal Team terms](https://developer.apple.com/help/account/basics/about-your-developer-account)

### Build with Xcode

**Once: TailscaleKit.** The tunnel inside the app is built from Tailscale's official `libtailscale`, at a pinned
commit, with the project's Go toolchain. Run it after `native/tsnet/build.sh` has run once:

```bash
GOPROXY= native/ios/build-tailscalekit.sh    # → native/ios/Frameworks/TailscaleKit.xcframework
```

Until then `mobile/plugins/faro-tailscale/ios/Frameworks/TailscaleKit.xcframework`, a link to that framework, points
at nothing and Xcode cannot build the app.

**In the Simulator:**

```bash
mobile/scripts/build-ios.sh                  # interface → cap sync → a build for the iOS Simulator
mobile/scripts/test-store-ios.sh <UDID>      # launch, Keychain and notices on a simulator it creates and deletes; the UDID gives the model
```

**On your own iPhone or iPad** (iOS 18.1 or later):

```bash
cp mobile/ios/App/Signing.example.xcconfig mobile/ios/App/Signing.local.xcconfig
# edit it: your Team ID (Xcode › Settings › Accounts) and a bundle id of your own, e.g. com.faro.mobile.yourname
npm run build -w ui && (cd mobile && npx cap sync ios)
bash mobile/scripts/ios-licenses.sh          # the license texts of the app's native parts, into the app
xcodebuild build -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath mobile/build \
  -xcconfig mobile/ios/App/Signing.local.xcconfig -allowProvisioningUpdates
xcrun devicectl device install app --device <your device> mobile/build/Build/Products/Release-iphoneos/App.app
```

`Signing.local.xcconfig` is never committed. You can also open the project in Xcode (`npm run open:ios -w mobile`,
after the `cap sync` and `ios-licenses.sh` lines above), pick your team in *Signing & Capabilities* and change the
bundle id; just don't send those changes in a pull request.

- The GitHub edition receives notices from the base while it is open. With the app closed, iOS decides when to let it check the base in the background. Faro fetches pending notices when it reconnects.
- Notices at once with the app closed need a paid Apple Developer account: your own push key (`.p8`), entered on the
  Mac in *Settings › Mobile devices › Notices with the iPhone or iPad closed*, and a build with
  `mobile/scripts/build-ios-push.sh`. That script gives every build a number of its own in the same way (`IOS_BUILD`
  sets another), which TestFlight and the App Store need to keep rising, and says the version and number when it ends.
- Run `bash mobile/scripts/build-ios-push.sh --production` from a clean commit to export a distribution package locally. The final check opens the exported IPA and verifies signatures, identifiers, push settings, shared Keychain access and privacy manifests. It checks the [embedded distribution profiles](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) for the app and its notification extension, including expiration and authorized entitlements. It verifies each signature against the certificate in the corresponding profile, including embedded frameworks. It compares each interface file against the build and the copy synced by Capacitor. The package reaches `mobile/build/export/App.ipa` only after these checks pass. For local signing, set `IOS_APP_PROFILE` and `IOS_NOTICES_PROFILE` to the UUIDs of the installed App Store profiles for the app and its notification extension. Apple review and publication are separate steps in App Store Connect.
- Faro is permanently free on GitHub and the App Store. Both iPhone and iPad connect to the same running Faro base. Before submitting the app for review, select the free price in **App Store Connect › Monetization › Pricing and Availability**. Check pricing in every enabled storefront and review any scheduled price changes. [Apple’s pricing guide](https://developer.apple.com/help/app-store-connect/manage-app-pricing/set-a-price)

### Pair with your base

Connect the base to your private Tailscale network. In Faro for Mac, open **Settings › Mobile devices › Connect a device**. On a Debian desktop, open **Faro Base › Pair a device**. With Faro Server, run `faro-server status` and, once the network is connected, run `faro-server pair` on the base. [Faro Server guide](plataformas.md)

On the iPhone or iPad, set up Face ID or Touch ID, open Faro and sign in to the same Tailscale network when prompted. Scan the QR code from your base or choose **Paste the code**. If it expires, generate another one on the base.

## Develop

| Folder | What it is |
|---|---|
| `server/` | The Faro server (Node; TypeScript run as it is): Faro's loop, tools, the permission gate, memory, providers and services. `server/mcp/proton` is the Proton connector; `server/plugins` holds the six plugins Faro comes with. `server/deploy` packages Faro Server: the Debian packages with the **Faro Base** window, the container images and the standalone Mac archive. |
| `ui/` | The interface (React, Vite), shared by the Mac app, the Faro Base window on Linux, the iPhone, the iPad and Android: Logbook, Faro and Settings. `ui/src/art` holds the lighthouse and the watercolor. |
| `desktop/` | The Mac app (Electron): window, menu bar, <kbd>⌥</kbd> <kbd>Space</kbd> panel, Faro's own browser, the secret store, the tunnel and updates. `desktop/scripts` assembles `Faro.app`. |
| `mobile/` | The iPhone, iPad and Android app: a Capacitor shell around `ui/dist`, with two native plugins, `faro-secure` (the approval key: Secure Enclave and Face ID on iOS, Android Keystore and biometrics on Android) and `faro-tailscale` (the tunnel). The iOS side lives in `mobile/plugins` and `mobile/ios`, the Android side in `mobile/android`. |
| `native/` | Native helpers: `macctl`, `cua`, `tsnet`, `ios` (TailscaleKit), `voice`, `auth`, `pdftext`, `notices`, and `locked-use` with `protected-peer` (working with the screen locked). |
| `shared/` | Code that server, interface and desktop share so they cannot drift: proofs, widening rules, the calendar model, the live view. |
| `scripts/` | The stay-running supervisor, the scanner for untranslated text, the demo (`scripts/demo`) and the README's pictures (`scripts/pictures`). |

**Work on the interface in a browser**, against a development server with its own data folder (the tokens here are
local development values, nothing more):

```bash
FARO_DATA_DIR=.faro-dev FARO_PORT=47821 FARO_ADMIN_TOKEN=devtoken FARO_STRONG_TOKEN=devstrong FARO_SECRETS=file node server/src/main.ts
npm run dev -w ui   # then open http://localhost:5174/#server=http://127.0.0.1:47821&token=devtoken
```

A server on a data folder other than Faro's own does not drive your Mac: it cannot read your calendar, search your mail
or click in your apps. To work on the interface inside Electron instead, run `npm run dev:ui` in one
terminal and `npm run dev:desktop` in another.

**Tests**

| Part | Command |
|---|---|
| Server, interface and desktop, in turn | `npm test` |
| Server · interface · desktop | `npm test -w server` · `npm test -w ui` · `npm test -w desktop` |
| Faro's own browser, in a real Electron | `npm run test:browser -w desktop` |
| Types | `npm run typecheck` |
| Text that is not translated | `npm run i18n:check` |
| `macctl` (Swift) | `native/macctl/build.sh --test` |
| The tunnel (Go) | `native/tsnet/build.sh test` |
| The locked-screen service (Swift) | `python3 native/locked-use/prepare.py && swift test --package-path native/locked-use` |
| The iPhone's signing core (Swift, cross-checked with Node) | `npm run test:secure -w mobile` |

The test suites cover the server, interface and desktop, plus Swift and Go. A few tests skip
until the native helpers they need are built. Clone the repository somewhere in your home folder rather than under
`/tmp`: some sandbox tests check that a write next to the checkout is refused, and the sandbox always allows temporary
folders.

With a real model: `FARO_EVAL_KEY_FILE=<file with the key> node server/test/eval-conversada.ts` measures whether it asks
at the right moment, obeys "show me first" and asks about money up front, without touching your Mac or your mail. It
uses DeepSeek's `deepseek-flash` unless you name a provider and a model after it
(`… eval-conversada.ts openai <model>`); the file then holds that provider's key. Without the file it takes
`DEEPSEEK_API_KEY`.
`node server/test/smoke-providers.ts <provider> <model>` checks a provider's adapter and its cache with
`<PROVIDER>_API_KEY`.

Against the development server above, with the same `FARO_ADMIN_TOKEN` and `FARO_STRONG_TOKEN` in the environment:
`node server/test/e2e-security.ts` (the API's boundaries), `node server/test/e2e-queue.ts` (the queue and "Stop") and
`node server/test/e2e-chat.ts "<message>"`.

**Faro with an invented week.** `npm run demo` opens the real Faro in your browser with an invented week, a scripted model
and an invented web (`scripts/demo`). It needs no model and no key, asks nothing of anybody outside your computer, and
its data is a temporary folder that is removed when you close it. The page reloads as you save, so it is also a good
place to work on the interface. `npm run demo es` opens it in Spanish.

**The README's pictures** are that demo, photographed in hidden windows by `npm run pictures` (`scripts/pictures`): both
languages, by day and by night, into `.github/media/`. It needs a Mac and takes a few minutes. To take one again, name
its album and the picture: `npm run pictures es chat`. Look at what it made before you commit it.

Pull requests are welcome. Please read [`CONTRIBUTING.md`](../CONTRIBUTING.md) first.

## Agent Reach on the base

The macOS app, standalone macOS server, Docker image and Debian package carry Agent Reach 1.6.1 in `server/agent-reach`, which finds YouTube videos and reads their subtitles. Mobile clients use the paired base. A development checkout can build the same runtime from the repository root:

```sh
python3 server/scripts/provision-agent-reach.py server/agent-reach
```

The build downloads a checksum-pinned CPython and wheels for this architecture, checks all SHA-256 digests, then installs offline into a movable directory. The packaged command is `server/agent-reach/bin/agent-reach`. Its Python, CA bundle, distribution lock and license texts travel with it. Normal searches never install software. Set `FARO_DISABLE_CLI_SEARCH=1` on the base to turn its web search off. [Upstream release](https://github.com/Panniantong/Agent-Reach/releases/tag/v1.6.1)
