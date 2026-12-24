<p align="right"><b>English</b> · <a href="ROADMAP.es.md">Español</a></p>

# Where Faro is going

Faro is in early access. This page says what comes next, without dates. What it does today is in the
[guide to its features](docs/features.md), and what each version changed is in the [changelog](CHANGELOG.md).

Faro is free, and it will stay free.

## Next

- **A lighter Mac app.** Draw its window with the web view macOS already has, and start Chromium only when Faro browses.
  Today the app carries a whole browser for its own window, and that is most of what it takes in memory.
- **Every engine, measured.** Faro follows what Ollama, LM Studio, oMLX, Splash and llama.cpp say of themselves. Time
  each one with a small model and a large one, over hours of work, and say what to expect of it.
- **Search, compared.** Ask the same questions in the chat and in `faro-research` with a local model, and compare what
  each one finds, how right it is and how long it takes.
- **More voices.** Try live dictation with other Spanish accents, farther from the microphone and with everyday noise.
  In 24 recordings of Latin American Spanish (670 words, from
  [Google's FLEURS](https://huggingface.co/datasets/google/fleurs)), raising quiet speech took the errors from 32 to 26,
  and from 53 to 43 with noise added. At normal volume they stayed at 26.
- **Real hardware.** Android phones, PCs with several monitors, and Faro with VoiceOver and with reduced motion on a
  physical iPhone. Both passed in the simulator, in English and in Spanish.
- **Workspace desktops.** A macOS guest in a virtual machine and, later, Windows.

## Before the general release

- **Every pair.** Each base (the Mac app, the Mac terminal, Debian and Docker) with iPhone, iPad and Android: pairing,
  chat, permissions, losing the connection, coming back and removing a device.
- **Every download.** Each one installed from outside the project, with its signature and its origin checked.
- **The App Store.** Faro for iPhone, iPad and Mac. The
  [test in the App Sandbox](docs/building.md#test-the-base-in-app-sandbox) and the
  [Mac package](docs/building.md#prepare-the-mac-app-store-package) are there. Pairing with physical devices, a base for
  the reviewers, the privacy details and Apple's own checks remain.
- **A film.** Faro in motion, with invented data and captions in both languages.

## Known limits

- An IPA signed with a free Apple account lasts seven days. Sign it again and install it over the one you have.
- Notices with the app closed need a paid Apple developer account and a push key of your own on iPhone and iPad. On
  Android they arrive while Faro is running.
- A Mac app you build yourself sees the new versions but can't install the signed ones.
- One Faro app per Mac: two macOS accounts can't have it open at the same time.

## Follow along

New versions are in [Releases](https://github.com/luumlabs/Faro/releases).
[Issues](https://github.com/luumlabs/Faro/issues) is the place to say what broke or what you miss.
