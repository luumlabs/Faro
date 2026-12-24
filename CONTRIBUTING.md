# Contributing to Faro

Thanks for helping out. Faro is free and open source under the [AGPL-3.0](LICENSE.md), and pull requests are welcome.
Everyone taking part follows the [Code of Conduct](CODE_OF_CONDUCT.md). You can write in English or Spanish.

## Before you start

- **Bugs and ideas** go in an [issue](https://github.com/luumlabs/faro/issues/new/choose) first, so we can agree on the
  approach before you write code. Small fixes (typos, an obvious bug) can go straight to a pull request.
- **Security problems** never go in a public issue or pull request: see [`SECURITY.md`](SECURITY.md).
- **Never** put API keys, passwords, one-time codes, bank details, your Apple Team ID or anything personal in issues,
  pull requests, tests or screenshots. Tests use made-up people and data (Ana, Marta, `example.com`,
  `tail1234.ts.net`), and fake keys say so (`FAKE`, `0123456789`).

## Working on the code

Setup and commands are in [`docs/building.md`](docs/building.md). The essentials:

- **Carry changes through every supported edition.** Check the Mac and Linux bases, server-only and container builds, and the iPhone, iPad and Android clients. Implement shared behavior once and exercise each affected entry point. In the pull request, say which platforms you tested. When a platform lacks a capability, identify the missing part and the test that will close it.
- **TypeScript, strict.** The server runs its TypeScript directly on Node 26; the interface is React; the Mac app is
  Electron. `npm run typecheck` checks all of them.
- **Every interface text goes through i18n**, in both English and Spanish (`ui/src/i18n/en` and `ui/src/i18n/es`, the
  same under `server/src/i18n`, and `desktop/src/i18n` for the Mac app's menus and dialogs). `npm run i18n:check`
  finds text that is not translated.
- **Behavior comes with a test.** Server, interface and desktop tests use Node's own test runner (`*.test.ts` next to
  the others in `server/test`, `ui/test` and `desktop/test`). They run against fakes and temporary folders: no real
  app, no macOS prompt, nothing of yours.
- **The security model stays whole.** What the model may see, the permission gate and its tiers, the Vault, the
  sandbox and the private tunnel are described in [`docs/security-model.md`](docs/security-model.md). A change
  that widens what Faro may do without the owner's proof will not be merged.
- **No new dependencies** without asking first in the issue. Prefer permissive licenses (MIT, BSD, ISC, Apache-2.0).
  Copyleft dependencies (GPL, LGPL, AGPL) only after discussing it, and **never in `ui/`, `shared/`, `mobile/` or
  `native/ios/`**: those go into the iPhone and iPad app, which will also be offered on the App Store (see point 3
  below), and all but `native/ios/` go into the Android app too.
- **iPhone and iPad signing stays yours.** Sign with your own `mobile/ios/App/Signing.local.xcconfig` (never
  committed). If you sign through Xcode's window, don't commit the `DEVELOPMENT_TEAM` or bundle id it writes into
  `project.pbxproj`.

Before opening the pull request, run:

```bash
npm run typecheck
npm test
npm run i18n:check
native/macctl/build.sh --test                  # if you touched native/macctl or native/locked-use
swift test --package-path native/locked-use    # if you touched native/locked-use (after its prepare.py)
```

`npm run check` runs all of it at once (the tests of Faro's own browser in Electron, the iPhone app's Swift tests and
faro-tsnet's Go tests too), says what it skipped for want of `swift` or `go`, and lists what failed.
The browser tests (`npm run test:browser -w desktop`) open hidden Electron windows on a temporary profile, so
they need no one at the Mac and run in CI too.

The README's pictures are the demo (`npm run demo`), photographed by `npm run pictures` in both languages, by day and by
night. If you change something they show, take them again on a Mac, look at them, and run
`swift -swift-version 6 scripts/pictures/check.swift`, which reads each one whole.

Before making a repository public, fetch its branches and tags in a full checkout and run
`python3 scripts/check-index.py --history`. It checks the index, then looks for credential patterns
and local files in reachable revisions, including deleted files and commit messages. It flags
machine-generated author and committer addresses separately. Review those addresses before sharing
the repository. The command runs locally, never rewrites history, and cannot detect every secret.
A shallow checkout cannot verify the complete history. Local checks run
`python3 scripts/check-index.py --worktree` to review staged content, unstaged edits and new files
outside Git's ignore rules. The scanner checks for local signing files, databases, personal home
paths, private network names, release placeholders and unexpected update sources. CI checks the
index and runs the scanner's synthetic repository tests.

Mac and iOS releases use the entire committed tree. An explicit `FARO_PUBLIC_DIR` must point to
a checkout whose target commit has exactly the same files and modes. Otherwise the scripts use
the current checkout. Use `desktop/scripts/release-mac.sh --check-source` to verify the Mac source
without packaging, signing or uploading. Run `desktop/scripts/release-mac.sh --check-release` to
also check GitHub visibility, the release tag, the updater key and the local signing tools. This
command leaves the keys and the checkout unchanged. For iOS, `bash mobile/scripts/build-ios-push.sh --check-source`
checks the tree, npm packages, Go modules and native tunnel without needing Apple signing credentials.
The separate `--bump` operation commits the desktop version
and its entry in `package-lock.json` together.

The desktop type check also checks `desktop/test` in strict mode (`desktop/tsconfig.test.json`). Dynamic Electron
and VM fixtures use explicit `any` where they intentionally stand in for browser internals; the actual Faro imports
keep their types checked.

`bash scripts/check-native-integrations.sh` runs two additional native checks, also called by `npm run check` and CI:

- `native/protected-peer/test-signed-peer.sh` checks the signed desktop engine, a wrong PID and a client signed with
  another identifier. It needs an existing Apple code-signing identity; without one it reports a skip. It signs only
  temporary test executables and never creates or imports certificates.
- `server/test/macctl-integracion.test.ts` drives the real helper against a disposable AppKit fixture, with temporary
  helper data and private-state paths. It never drives your apps or changes macOS privacy settings. Missing
  Accessibility or Screen Recording permission is reported as skipped coverage. To run only this test from `server/`:
  `FARO_MACCTL_IT=1 node test/hermetico.mjs test/macctl-integracion.test.ts`. This hermetic invocation builds its own
  helper with Swift. Ordinary `npm test` keeps this interactive integration opt-in.

`native/macctl` builds against the sources `native/locked-use/prepare.py` generates (they are not in git):
`native/macctl/build.sh` runs it first. Before a plain `swift build` or `swift test` in `native/macctl` on a fresh
clone, run `python3 native/locked-use/prepare.py` once; otherwise SwiftPM says the `FaroLockInstaller` sources are
missing.

Keep each pull request to one change, explain what it does and why, and add screenshots for anything you can see.

Some code comments cite design notes, reviews and audits under `docs/` that were written while building Faro. Those
notes are not part of the repository (`docs/` is ignored, but for the guides the READMEs link to), so the comment
itself has to say what matters.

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
