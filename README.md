![Faro — the app icon and a lighthouse sweeping the coast](.github/media/preview/faro.gif)

<p align="center"><strong>Your always-on personal AI agent. Free and open source.</strong><br>Start a task on Mac or Linux. Pick it up on iPhone, iPad or Android.</p>

<p align="center"><a href="#get-started"><strong>Download</strong></a> · <a href=".github/media/preview/faro-en.mp4?raw=1">Demo · 20 s</a> · <a href="docs/features.md">Features</a> · <a href="README.es.md" lang="es">Español</a></p>

## Faro on Screen · Mac 0.3.2

> Add one pack of fresh blueberries for under six dollars.

[![Watch Faro compare groceries in Safari and fill a cart without checking out.](.github/media/preview/faro-on-screen.jpg)](https://luumlabs.github.io/Faro/Faro-by-Voice-1080p.mp4)

[**Breakfast by voice · 1 min 55 s**](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-by-Voice-1080p.mp4) · Edited demo with some manual navigation. We passed transcripts of synthetic speech to DeepSeek.

[Download Faro for Mac](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-0.3.2-mac.zip) and press **Control + Space** over any app. Choose **Guide me** for pointers or **Take action** to let Faro click and type.

<p align="center"><img src=".github/media/preview/faro-voice-panel.gif" width="238" height="48" alt="Faro speaking in the compact Mac panel. The speaker button silences replies."></p>

**Talk and listen.** Install **Parakeet** in *Settings → How I work → Voice* for live dictation in chat and the panel. **⌘D** toggles the mic. Faro reads its answer aloud, then listens again. Press **Esc twice** to stop. On the development branch the panel hears you from the key and has no modes: ask where something is and a light goes to it, ask for it and Faro does it. [Setup and permissions](docs/features.md#faro-on-screen)

## While you’re away

> Keep an eye on my flight. If I need to leave early, let me know.

Faro checks your connected inbox and calendar and respects quiet hours. Catch up in the **Logbook**. On the development branch, **Tasks** keeps scheduled work out of your chat.

![Roadworks on the way to the airport. Faro suggests leaving at 7:30, shows an insurance comparison in progress and scrolls to tomorrow’s agenda.](.github/media/preview/logbook-en.gif)

## Keep talking while Faro works

Ask about hotels while helpers compare flights and trains. Check their progress or change the plan. Come back to the trip a month later and Faro remembers how it stood, with a link to the message where you talked about it.

![Four helpers working on a Japan trip, a progress report with sources and a suggestion to start a dedicated conversation.](.github/media/preview/helpers-en.webp)

**Go from a voice note to a plan.** Swipe through the slides and pick a route right in the chat.

![A three-day itinerary for Tenerife. Selecting the Anaga cloud forest adds the route to the plan.](.github/media/preview/slides-en.gif)

**Which bag is lighter? Why did my bill jump?** Select products to compare or chart a spreadsheet.

![A row of daypacks with prices and two selected, beside an interactive chart of monthly electricity use.](.github/media/preview/compare-en.webp)

**Away from your Mac?** Ask Faro to check a website or find a photo in your files right from your phone.

![A browser showing available trail passes, a photo of Teide and a video from the Mac.](.github/media/preview/field-en.webp)

## Your model, your apps

[Switch models mid-chat](docs/models.md). Run locally, bring an API key or use a supported subscription. Provider fees may apply.

![Faro’s model picker with Qwen4 35B A3B. Local options include Ollama, LM Studio and Splash. Cloud options include OpenAI, Claude, Gemini and DeepSeek.](.github/media/preview/models-en.webp)

Choose from [50+ connections](server/src/services/connectors.json). On Mac, use Mail, Messages, Notes and Shortcuts too.

![Gmail, Google Calendar, Drive, Notion, GitHub, Slack, Outlook and Home Assistant](.github/media/preview/connections.webp)

[Voice, images, skills and MCP](docs/features.md) · [Watch the full tour](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4)

[![Watch the trip unfold across Faro’s Logbook on Mac, chat on iPhone and itinerary on iPad.](.github/media/preview/devices-en.png)](https://luumlabs.github.io/Faro/Faro-Codex.mp4)

*The travel examples use sample data and show Qwen.*

## Get started

Leave your Mac or Linux **base** running. Pick a model and [pair your phone or tablet](docs/building.md#pair-with-your-base) over your private Tailscale network.

| Device | Download |
| --- | --- |
| Mac · Apple silicon, macOS 14+ | [Faro 0.3.2 · signed and notarized](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-0.3.2-mac.zip) |
| Linux · server | [x86-64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [ARM64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) · [Docker](docs/plataformas.md#start-the-base-with-docker-compose) |
| iPhone & iPad · iOS/iPadOS 18.1+ | [IPA](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) · [Sign it yourself](docs/building.md#install-the-github-ipa) · No push notifications |
| Android 7+ | [Signed APK](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) |

[Latest release](https://github.com/luumlabs/Faro/releases/latest) · [Verify downloads](docs/security-model.md#verify-a-faro-download) · [Mobile source](docs/mobile-source.md) · [Help](https://luumlabs.github.io/Faro/support.html) · [Privacy policy](https://luumlabs.github.io/Faro/privacy.html)

**Autonomous** by default, Faro can send messages on request. Choose **Careful** to review sensitive actions. Payments require authorization.

<details>
<summary><strong>Where your data goes</strong></summary>

Your base stores chats, memory and routines. Review what Faro remembers or start an ephemeral chat. Hosted models receive request context. Searches and connected apps can share data with external services even with a local model.

[Privacy by feature](docs/privacy.md) · [Security and the Vault](docs/security-model.md) · [Removal and recovery](docs/privacy.md#locked-screen-access-and-uninstalling) · [Report a vulnerability privately](SECURITY.md)

</details>

[Report a bug](https://github.com/luumlabs/Faro/issues/new) with a short example free of private data.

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

<a href="LICENSE.md">AGPL-3.0-only</a> · <a href="TRADEMARKS.md">Trademarks</a> · <a href="NOTICE.md">Notice</a> · <a href="THIRD_PARTY_NOTICES.md">Credits</a>
