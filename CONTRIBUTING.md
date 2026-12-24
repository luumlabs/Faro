# Contributing to Faro

Thanks for helping out. Faro is free and open source under the [AGPL-3.0](LICENSE.md), and pull requests are welcome, in
English or Spanish. Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md).

## Before you start

- **Bugs and ideas** go in an [issue](https://github.com/luumlabs/faro/issues/new/choose) first, so we can agree on the
  approach before you write code. Small fixes (typos, an obvious bug) can go straight to a pull request.
- **Security problems** never go in a public issue or pull request: see [`SECURITY.md`](SECURITY.md).
- **Never** put API keys, passwords, one-time codes, bank details, your Apple Team ID or anything personal in issues,
  pull requests, tests or screenshots. Tests use made-up people and data (Ana, Marta, `example.com`,
  `tail1234.ts.net`), and fake keys say so (`FAKE`, `0123456789`).

## Working on the code

[`docs/building.md`](docs/building.md) has the setup and the commands. The quickest way to see a change is
`npm run demo`: the real Faro, with an invented week and no model to connect.

- **Every edition counts.** Write shared behavior once, and check what you touch on the bases (Mac, Linux, container) and
  the phones (iPhone, iPad, Android). Say in the pull request which ones you tried and what one of them cannot do.
- **TypeScript, strict.** The server runs its TypeScript directly on Node 26, the interface is React and the Mac app is
  Electron. Comments are in English and say why, not what.
- **Every text on screen in both languages**, English and Spanish: `ui/src/i18n`, `server/src/i18n` and, for the menus and
  dialogs of the Mac app, `desktop/src/i18n`. `npm run i18n:check` finds what is missing.
- **Behavior comes with a test**, next to the others in `server/test`, `ui/test` and `desktop/test`. Tests use Node's own
  runner, fakes and temporary folders: no real app, no macOS prompt, nothing of yours.
- **The security model stays whole.** What the model may see, the permission gate, the Vault, the sandbox and the private
  tunnel are described in [`docs/security-model.md`](docs/security-model.md). A change that widens what Faro may do
  without the owner's proof will not be merged.
- **No new dependencies** without asking first in the issue. Prefer permissive licenses (MIT, BSD, ISC, Apache-2.0).
  Copyleft ones (GPL, LGPL, AGPL) only after discussing it, and **never in `ui/`, `shared/`, `mobile/` or
  `native/ios/`**: those go into the iPhone and iPad app, which will also be offered on the App Store (see point 3
  below), and all but `native/ios/` go into the Android app too.
- **Your Apple signing stays yours.** Sign with your own `mobile/ios/App/Signing.local.xcconfig`, which is never
  committed. If you sign through Xcode's window, leave the `DEVELOPMENT_TEAM` and the bundle id it writes into
  `project.pbxproj` out of your commit.

Before you open the pull request:

```bash
npm run typecheck
npm test
npm run i18n:check
```

`npm run check` runs those and everything else: Faro's own browser in hidden windows, and the Swift and Go parts. It
says what it skipped for want of `swift` or `go`, and lists what failed. Keep each pull request to one change, explain
what it does and why, and add screenshots of anything you can see.

**The README's pictures** are the demo, photographed by `npm run pictures` in both languages, by day and by night. If you
change something they show, take them again on a Mac, look at them, and run
`swift -swift-version 6 scripts/pictures/check.swift`, which reads each one whole.

### If you touch the native code

`native/macctl` builds against sources that `native/locked-use/prepare.py` writes and git does not keep. Run it once on
a fresh clone, or SwiftPM says that the `FaroLockInstaller` sources are missing.

```bash
native/macctl/build.sh --test                  # native/macctl or native/locked-use
swift test --package-path native/locked-use    # native/locked-use
bash scripts/check-native-integrations.sh      # the signed helpers and macctl against a window made for the test
```

The last one signs only temporary programs, with an Apple identity you already have, and never drives your apps. Without
an identity, or without the Accessibility and Screen Recording permissions, it says what it skipped.

### Publishing

A release is built from a clean tree identical to the commit it is tagged at. `desktop/scripts/release-mac.sh` and
`mobile/scripts/build-ios-push.sh` explain at their top how they are used, and with `--check-source` they check the
source without building anything.
Before you make a copy of the repository public, `python3 scripts/check-index.py --history` looks for keys and local
files in everything git can reach. It runs on your computer, changes nothing and cannot find every secret.

## License of your contribution (contributor license agreement)

By sending a contribution (a pull request, a patch or a suggested change) you agree that:

1. it's your own work, or you have the right to submit it, and it doesn't include code or assets under licenses
   incompatible with the AGPL-3.0. Any third-party code or assets in it are named in the pull request with their
   license, and in `ui/`, `shared/`, `mobile/` and `native/ios/` only permissive licenses are accepted (MIT, BSD, ISC,
   Apache-2.0, 0BSD);
2. it's licensed under the [AGPL-3.0-only](LICENSE.md), with the additional terms under section 7 in
   [`NOTICE.md`](NOTICE.md), like the rest of Faro; and
3. you also grant Luum Labs (and any successor or assignee that maintains Faro) a perpetual, worldwide, non-exclusive,
   royalty-free and irrevocable license to use, copy, modify, sublicense and distribute your contribution under other
   license terms as well, including commercial ones, and a perpetual, worldwide, non-exclusive, royalty-free,
   irrevocable patent license to make, use, sell, offer for sale, import and otherwise transfer your contribution, on
   the terms of section 3 of the Apache License 2.0.

You keep the copyright of your work. Point 3 is what will let Luum Labs offer the iPhone and iPad app on the App
Store, whose terms are not the AGPL's, and keep Faro's licensing flexible, without having to ask every contributor
again. The version in this repository stays free and under the AGPL-3.0, and the iPhone and iPad app stays free to
build from it.

Forking, cloning, building for yourself and opening a pull request under the name «Faro» as it is are all fine. A
modified version that you distribute to others as an app, a download or a service needs its own name and icon: see [`TRADEMARKS.md`](TRADEMARKS.md) and the
additional terms under section 7 of the license in [`NOTICE.md`](NOTICE.md).
