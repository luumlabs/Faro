<p align="right"><b>English</b> · <a href="ROADMAP.es.md">Español</a></p>

# Faro roadmap

Faro is in early access. This page says what works today and what comes next, without dates.

## Works today

- **Bases.** The Mac app, on Apple silicon with macOS 14 or later. Faro Server, run from a Mac terminal, installed on
  Debian (amd64 or arm64) or started with Docker. On a Debian desktop, the **Faro Base** window lets you chat on the PC
  and pair a phone.
- **Phones and tablets.** [Build the mobile client](docs/mobile-source.md) for iPhone and iPad running iOS 18.1 or later, or for Android 7.0 or later. Pair it with your base over Tailscale. An Android 14 emulator retained notification permission when upgrading from build 66 to 68.
- **Conversations by topic.** A background helper reviews recent questions. When local Splash has capacity, this starts while Faro replies. Suggestions appear after the reply. When the topic changes, it can suggest starting a session, returning to Faro or resuming another conversation. It also searches older titles, checks your questions against the destination and shows both the subject and the session before you decide. To find the start of a topic, the helper can review up to 64 questions within the latest 128 dialogue entries. It shortens long excerpts to leave room for follow-ups and identifies unrelated questions along the way. Accepting carries the selected text exchanges over in full without repeating past actions.
- **Parallel work.** Faro can delegate searches, analysis and finished drafts, then review the results. Keep chatting and correct the assignment while helpers work.
- **Products.** A bundled plugin groups options into small cards with details published by the store. Open a card, attach it to a question or select several. Some stores restrict access, so prices can remain unverified.
- **Local tools.** Unit price comparisons and time zone conversions work offline on bases that support sandboxed plugins.
- **Progress in chat.** During longer assignments, a short sentence above the current step tells you what Faro is doing or has just checked. Tap the activity line to see earlier steps. The summary folds away when the answer arrives.
- **Photos.** Swipe through the photos in a reply. Tap one to zoom in, save or share it. Comparisons and step-by-step guides keep their own layouts.
- **Visual answers.** Faro can show the range of prices by option, compare before and after on one scale, or mark expected progress against a goal. In chat, Faro can recognize paired readings, ranges, distributions, flows and daily patterns in the figures you give it. Each numerical chart also has a data view. Charts preserve fractional measurements when you read or copy them, including small percentage changes in a KPI. Faro can also show dated milestones, family relationships and reporting lines. Charts work inside slides too.
  For a presentation on competing quotes, Faro can put the prices on one slide and close with the decision to be made.
- **File search.** Ask the chat to find files by name in folders your macOS or Linux base can access. On Linux it searches the agent’s workspace and your document folders first and skips network mounts.
- **Returning to chat.** When you return from another app, Faro checks the connection to your base before sending what you typed. It keeps your draft while reconnecting. From Android build 68, the chat saves ordinary drafts as you type. We tested updating with the chat open and with Faro in the background on an Android 14 emulator.
- **Watching for changes.** Ask Faro to watch the time, room or cancellation of an appointment in its calendar. You can ask for the first change or every change. The base checks the field you chose before it calls a model. You can ask the chat what it is watching or stop an alert.
- **Memory.** One Faro in every conversation. It remembers what was said in the others, by words and by meaning, with
  the date and the place, and can read them again. It learns when a chat goes quiet, writes its own skills, and forgets
  for real.
- **Acting for you.** In the Mac app: its own browser, which you can take over at any time, your Mac's apps in the
  background, Apple's apps and Proton. On Linux: workspace desktops, isolated in a container or on a monitor you share
  from your PC. In KDE, Faro can select one of two displays for capture and pointer input. Connectors to more than 50 services, and any MCP server.
- **Autonomy.** Settings lets you choose between Autonomous, the default, and Careful. Autonomous follows your assignment without stopping at every step. Careful adds confirmations for sensitive actions. Payments require your biometric approval, which you can give in advance for a specific purchase.
- **Safety.** The Vault keeps passwords and card numbers out of model messages. In Autonomous mode, only payments and advance purchase authorizations open approval cards in chat. Settings such as saving a password or exporting all data require a separate identity check. [How verification works](docs/security-model.md)
- **Models and voice.** Anthropic, OpenAI, Google Gemini, DeepSeek, Venice, Groq, xAI Grok, OpenRouter and more, or a
  local model through Ollama, LM Studio, llama.cpp, oMLX or Splash. Daily and monthly spending caps. Claude Code,
  installed and opened on your base. From Docker you can also choose a model served by the host. On Mac, Parakeet recognizes Spanish on device and adjusts quiet recordings.
  Across 24 Latin American Spanish recordings (670 words), the adjustment reduced word errors from 32 to 26 at low volume and from 53 to 43 with added noise at that volume, while errors at the original volume stayed at 26. [Google FLEURS speech corpus](https://huggingface.co/datasets/google/fleurs)

## Known limits

- If you sign the community IPA yourself with a free Apple account, the certificate for that installation lasts seven days. Sign it again and install over the existing copy to renew it.
- With the app closed, notices that arrive at once need a paid Apple developer account and your own push key on iPhone
  and iPad. Android has no push service: new notices arrive while Faro is running.
- Copies of the Mac app you build yourself look for new versions but cannot install the signed ones.
- One Faro app per Mac: copies open at the same time in two macOS accounts are not supported.

## Next

### Conversations and parallel work

- **Sessions.** Test conversations beyond the 128-entry window and switches between languages with no shared vocabulary. Repeat the stale destination test with a physical phone accepting a suggestion after another device changed the target.
- **Delegation.** Measure latency during long jobs on smaller local models and remote providers. Check which corrections survive a reconnect.
- **Products.** Extend tests across storefronts, variants and currencies. Assess coverage when search providers reach their limits.
- **Plugins.** Check upgrades on Linux bases with and without sandbox support while preserving existing preferences.
- **Interface.** Review Logbook, progress updates, keyboard access, contrast and reduced motion on mobile and desktop.

### Distribution and platforms

- **App Store.** Publish Faro as a free app on iPhone, iPad and Mac. Verify reviewer access with an isolated base, privacy disclosures and pricing in every territory. The [App Sandbox test](docs/building.md#test-the-base-in-app-sandbox) covers isolation, startup, the quick panel, onboarding, text attachments from the container and recovery of an encrypted value after quitting. [Mac packaging](docs/building.md#prepare-the-mac-app-store-package) compares the contents before and after making the installer. Pairing across physical devices, compatible tools and Apple validation remain.
- **Distribution.** Prepare signed downloads and installation instructions for each platform. Automatic Mac updates still need the original updater signing key.
- **Checks on real hardware.** Test Android phones and repeat the VoiceOver and Reduce Motion journeys on a physical iPhone. Both accessibility journeys passed in English and Spanish in the iPhone simulator.
- **Spanish dictation.** Test live dictation in Faro with speakers of different Spanish accents, at several microphone distances and with everyday background noise.
- **Dark mode.** Slightly darken Faro’s backgrounds and panels. Keep the shade closer to the current one than to the original, which was too dark. Preserve text readability and leave light mode unchanged.
- **Workspace desktops:** a macOS guest in a virtual machine, and checks on Linux PCs with several physical monitors.

## Launch plan

The manual preview is the first distribution milestone. The general release and its promotion follow the sequence below. Each phase closes when its outcome has been verified.

| Phase | What to verify |
| --- | --- |
| 0 · Foundations | Build the public repository from a clean checkout and identify the exact revision tested by CI. |
| 1 · Audit | Pair each base (Mac app, Mac terminal, Debian and Docker) with iPhone, iPad and Android. Test pairing, chat, permissions, disconnect, resume and revocation. Identify physical devices and simulators in the results. |
| 2 · Privacy | Review code, public history, packages, logs and each frame intended for publication. Use fictional demo data and check each edition against the privacy guide. |
| 3 · Web, YouTube and Reddit | Test natural questions that need one or more of these sources. General web searches also check Reddit. Faro chooses which pages, threads or captions to read. Check citations and their links, including cases where captions are missing or a site limits access. Compare coverage, accuracy and elapsed time in chat and in `faro-research` with the same questions and a local model. |
| 4 · Learning during idle time | Review summaries from multiple conversations since the last pass, including short chats. Exclude incognito chats and pages read on the web. Consolidate only self-taught skills and preserve skills the person taught Faro. Respect pauses and budgets, and ask for approval for a new plugin. |
| 5 · Helpers and long-running work | Run hours-long jobs with both fast and slow models. You can now follow each temporary helper in the chat and adjust the assignment. Measure answer quality, cost and how quickly Faro takes corrections when the model is busy. Every 40 steps it checks for progress. The stop button remains available. After sleep or restart, resume pending work and request confirmation if an external action has an uncertain outcome. |
| 6 · Downloads | Check installation, signatures and provenance on each platform. Verify Mac notarization, automatic updates, both Debian architectures, Android upgrades and free iPhone and iPad distribution separately. |
| 7 · GitHub page | Lead both READMEs with the app icon. Record fresh demos of the available release and review the text, About, topics, links and public rendering in three passes. Each link should lead to the package and instructions for its platform. |
| 8 · Reddit video | Review the script and storyboard first. Prepare a 2D animated opening and scenes in the real app using fictional data, in 16:9 and 4:5, with English and Spanish captions. Check sound rights, privacy and each community’s rules before publication. |
| 9 · Full review | Remove duplicates and dead code, review dependencies, and repeat installation, testing and independent review on the same candidate. |
| 10 · Launch | Publish the approved release, verify downloads and checksums from outside the project, and coordinate promotion once the page and video are ready. |

**Installing Faro today.** Start with the [build guide](docs/building.md) or the [mobile instructions](docs/mobile-source.md). Check [Releases](https://github.com/luumlabs/faro/releases) for packaged builds when available.

**Changes in this version.** Answering a question in chat preserves its activity row and visual content. The current source uses Agent Reach for public web, Reddit and YouTube research in chat and in `faro-research`. A source can return a listing, page text, a video description or public subtitles. The sources row shows publisher icons and opens the list of titles and links. The base looks up public site icons for ordinary searches. During idle time, Faro can compare summaries from several chats when reviewing a self-taught skill. The chat can delegate reading up to four passages you paste and check quotations against their source. At step 40 of a long task, Faro also counts repeated calls and actions with external effects.

**Before publishing.** Open the English and Spanish READMEs while signed out. Check that their images and videos load and that every advertised download is available. Verify captions and music rights before sharing a film.

The December 8 plan groups 15 decisions into four areas. Faro will remain free.

- **Installation and distribution (1–6, 8).** Linux and Android test labs, public channels for iPhone and iPad, App Store Connect enrollment, Mac notarization, closed-app notices, custody of the Android signing key and Faro’s price. TestFlight can be used for testing ahead of the free App Store release.
- **Privacy (7, 13, 14).** Read-only comparisons with local data, review of model names in public examples, and confirmation that sample data are fictional.
- **Publication (9–11).** Music rights, review of old branches before archiving, and the scope of each publication. The preview and the Reddit announcement have separate reviews.
- **Using the base (12, 15).** Where to see a provider’s balance or limit, and how to configure and recover a headless base.

## Later

- Windows as a workspace guest.

## Follow along

- [CHANGELOG](CHANGELOG.md) says what changed in each version.
- [Releases](https://github.com/luumlabs/faro/releases) is where new versions are published.
- [Issues](https://github.com/luumlabs/faro/issues) is the place to report a bug or suggest an idea.
