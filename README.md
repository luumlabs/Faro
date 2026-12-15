![Faro](.github/media/preview/faro.gif)

<p align="center"><strong>A personal AI assistant that keeps working when you leave your desk.</strong></p>
<p align="center">Run it on your Mac or Linux server. Continue on iPhone, iPad or Android.</p>
<p align="center"><a href="#get-started"><b>Download Faro</b></a> &nbsp; · &nbsp; <a href="https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4">Watch the one-minute tour</a> &nbsp; · &nbsp; <a href="docs/features.md">All features</a> &nbsp; · &nbsp; <a href="README.es.md" lang="es">Español</a></p>

I built Faro for myself. I wanted to leave a task running on my Mac and check on it from my phone. Halfway through planning a trip, I could say *“Actually, let’s take the train instead.”* I wanted to be able to change the model just as easily and keep the conversation.

[![A train to Valencia on the Mac. The same trip is one tap away in the Logbook on the phone.](.github/media/preview/devices-en.png)](.github/media/preview/faro-en.mp4?raw=1)

<p align="center"><a href=".github/media/preview/faro-en.mp4?raw=1">Watch the 20-second demo</a> &nbsp; · &nbsp; <a href="#what-can-i-ask-it-to-do">Try a task</a> &nbsp; · &nbsp; <a href="#models-and-connections">Models and apps</a> &nbsp; · &nbsp; <a href="#what-stays-on-my-computer">Privacy</a></p>

**Faro is free, open source and early.** You supply the model. Run one locally, sign in with a supported plan or bring an API key. External services may charge for use. The demos show the real interface with sample conversations and an illustrative Qwen selection.

## A trip starts as a question

> Can you find a flight to Japan in April? And what would three nights in Kyoto cost?

**Give it a place.** When a topic takes over the everyday chat, Faro can suggest a new conversation or find one you already have. It checks the messages inside a possible match. You see what would move and decide. The originals stay put.

**Keep talking.** While Faro compares flights, it can hand the hotel search to a helper. Open the helper’s activity to see what it has read. Ask another question or say *“Direct flights only.”* Faro can change course and bring the results together.

**Come back tomorrow.** The Logbook shows what needs you, what’s still running and what’s on your calendar. Open a matching appointment to resume the conversation. Ask Faro to watch for a reply or a price change and tell it when to leave you alone.

[What should wake you up?](https://luumlabs.github.io/Faro/Faro-Codex.mp4) This 43-second film follows a sample trip through Faro and shows how we [test quiet hours](server/test/proactividad-profundidad.test.ts#L270-L306).

![The Logbook shows a reminder to leave early for the airport, a travel insurance search in progress and today’s appointments.](.github/media/preview/logbook-en.gif)

[How sessions work](docs/features.md#sessions-and-reviews) · [Helpers and long jobs](docs/features.md#long-jobs-and-handing-over-control) · [Watches, quiet hours and limits](docs/features.md)

## What can I ask it to do?

| Try asking | What happens |
| --- | --- |
| “Which month did we use the least electricity?” | Attach a spreadsheet. Explore the chart, switch to the numbers and ask about a spike. |
| “Find a daypack that fits under the seat.” | Compare product cards with prices and sources. Select two bags and ask which is lighter. |
| “I need 90 uninterrupted minutes before five.” | Use Plan B to test a different schedule without changing the calendar. Ask for a warning if the last open slot is about to disappear. |
| “Turn these notes into three slides.” | Add documents, photos or a voice note. Browse the slides, choose an option right on a slide or dictate a change. |
| “Watch for the hotel’s reply. Draft an answer when it arrives.” | Connect a mailbox, set a follow-up and keep the draft for review. Background checks depend on the source, your limits and an awake base. |
| “Find last week’s photos on my Mac.” | Browse the results in a carousel, zoom in and save or share a photo from your phone. |

![A monthly electricity chart with its underlying data available, alongside three daypacks with prices and selectable product cards.](.github/media/preview/compare-en.webp)

## Models and connections

- **Switch models in the chat.** Run Qwen or another compatible model with Ollama, LM Studio, oMLX or Splash. Connect OpenAI, Anthropic, DeepSeek, Gemini, Venice or OpenRouter, or sign in with a supported ChatGPT plan. You can set a spending cap for models with known pricing. [Model setup and costs](docs/models.md)
- **Search and browse.** Faro can research the web, Reddit and YouTube, show sources and open pages in its browser. Take control when a site needs you. Search providers, available tools and limits vary by installation. [Search and privacy](docs/privacy.md#local-writing-and-web-sources)
- **Connect the apps you use.** The [catalog](server/src/services/connectors.json) has over 50 entries, including Gmail, Google Calendar, Slack, Notion, GitHub and Home Assistant. On Mac, Faro can also work with Mail, Messages, Notes, Shortcuts and local files. You choose what to connect.
- **Teach it a workflow.** Save a procedure as a skill, inspect changes and restore an earlier version. Add an MCP server or a plug-in. Dictation, spoken replies and image generation support local or hosted options. [Voice, images and integrations](docs/features.md#voice-images-plugins-and-connections)

## Get started

Start with **one base**. It holds your conversations and runs the work. A phone or tablet connects to that base over your private Tailscale network. Leave the base running to use it away from home.

| Device | Download | First step |
| --- | --- | --- |
| Apple silicon Mac · macOS 14+ | [Mac app](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-0.2.0-mac.zip) | Unzip, move Faro to Applications and choose a model. Signed and notarized. |
| Linux · command-line base | [x86-64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [ARM64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) | Follow the included guide or [use Docker Compose](docs/plataformas.md#start-the-base-with-docker-compose). |
| Android 7+ | [Signed APK](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) | Install the APK. Generate a pairing code on your base. |
| iPhone and iPad · iOS/iPadOS 18.1+ | [Community IPA](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) | [Sign the IPA yourself](docs/building.md#install-the-github-ipa) before installing. This edition has no push notifications. |

[Latest release](https://github.com/luumlabs/Faro/releases/latest) · [Verify a download](docs/security-model.md#verify-a-faro-download) · [Pair a device](docs/building.md#pair-with-your-base) · [Build mobile from source](docs/mobile-source.md) · [Help](https://luumlabs.github.io/Faro/support.html) · [Privacy policy](https://luumlabs.github.io/Faro/privacy.html)

## What stays on my computer?

Your base stores conversations, memory and routines. Review what Faro remembers, ask it to forget something or open an ephemeral chat. Hosted models receive the context needed for a request. Web searches and connected apps can send data to external services even with a local model.

**Autonomous is the default.** If you ask Faro to send a message through a connected account, it can send it. Choose **Careful** to review sensitive actions first. Payments need your authorization. Operating system permissions and sign-ins still apply.

[Privacy by feature](docs/privacy.md) · [Security and the Vault](docs/security-model.md) · [Removal and recovery](docs/privacy.md#locked-screen-access-and-uninstalling) · [Report a vulnerability privately](SECURITY.md)

## Help me improve Faro

If a task goes sideways, [open an issue](https://github.com/luumlabs/Faro/issues/new) with your device, model, what you asked and what happened instead. A small example with made-up data helps me reproduce it. Please leave out private conversations and credentials.

<details>
<summary><strong>Run the development app on a Mac</strong></summary>

Install the [prerequisites](docs/building.md#what-you-need) and [set up Go](docs/building.md#the-mac-app). From the repository root, run

```sh
npm ci
GOPROXY= native/tsnet/build.sh
npm run app
```

Development builds store keys in a plain file. Use test credentials. For everyday use, follow the [packaging guide](docs/building.md#for-everyday-use).

</details>

[Contribute](CONTRIBUTING.md) · [Architecture](docs/how-it-works.md) · [Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md)

<sub><a href="LICENSE.md">AGPL-3.0-only</a> · <a href="TRADEMARKS.md">Trademarks</a> · <a href="NOTICE.md">Notice</a> · <a href="THIRD_PARTY_NOTICES.md">Credits</a></sub>
