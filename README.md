<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset=".github/media/faro-dark.webp">
    <img src=".github/media/faro-light.webp" alt="Faro. A lighthouse on its rock, its light going round over the sea.">
  </picture>
</p>

<p align="center"><strong>A personal assistant that stays awake on your own computer.</strong><br>Free and open source. Made first for models that run at home.</p>

<p align="center"><a href="https://github.com/luumlabs/faro/releases/download/v0.4.7/Faro-0.4.7-mac.zip"><strong>Download for Mac</strong></a> · <a href="#get-started">Linux, iPhone, iPad and Android</a> · <a href="#look-around-first">Look around first</a> · <a href="README.es.md" lang="es">Español</a></p>

## It works while you don’t

> Keep an eye on my flight. If I need to leave early, let me know.

Faro goes back over what you have in hand, day and night. It looks, takes notes, looks again, and calls you only for what can’t wait. The rest is in the **Logbook** when you want it, and the quiet hours are yours to set.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/logbook-en-dark.webp">
  <img src=".github/media/logbook-en-light.webp" alt="The Logbook on a Mac: a notice about tomorrow’s flight, what Faro has in hand with its latest notes, and today’s agenda. Beside it, a locked phone with the same notice: leave around 7:30, there’s road work.">
</picture>

## Faro on Screen

> Where do I change the chart type?

Press **Control + Space** over any app on your Mac and say it. A light goes to the control you asked about. Or ask for it done, and Faro clicks and types in that window without taking your pointer. Talk over it to change its mind. **Esc twice** stops it. [How it sees and hears](docs/features.md#faro-on-screen)

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/screen-en-dark.webp">
  <img src=".github/media/screen-en-light.webp" alt="A small lighthouse appears over a spreadsheet of electricity bills. Asked where the chart type is, its light draws a circle round the Chart button. Asked to make it a line and add November, Faro does both and says it is the lowest month since May.">
</picture>

## Your own model first

Faro is made for models that run on your computer. It finds **Ollama, LM Studio, oMLX, Splash and llama.cpp** by itself, lets your chat go ahead of its own work, and reads the conversation while you type so that the answer starts sooner. With a model of yours there is no meter. It can think all day.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/model-en-dark.webp">
  <img src=".github/media/model-en-light.webp" alt="Settings, AI model: I think with Qwen4 35B A3B, oMLX, on your Mac.">
</picture>

You can also bring a key or a supported subscription for a model in the cloud, and [switch in the middle of a chat](docs/models.md).

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/models-dark.webp">
  <img src=".github/media/models-light.webp" alt="Ollama, LM Studio, oMLX, Splash, Claude, OpenAI, Gemini and DeepSeek">
</picture>

## It gets things done

> I need a daypack for Mount Teide, with room for water and a jacket.

Faro has a browser of its own. It looks, compares and fills the basket while you do something else. When there is money involved it stops and asks: it never pays without your yes.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/chat-en-dark.webp">
  <img src=".github/media/chat-en-light.webp" alt="Three daypacks side by side in a chat on the Mac, with their prices and what tells them apart. On the phone, the chosen one waits in the basket and Faro asks whether it can pay.">
</picture>

## It shows you

Charts that turn into tables. Slides you can answer. Articles you can read right there. When a picture says it better than a paragraph, you get the picture.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/answers-en-dark.webp">
  <img src=".github/media/answers-en-light.webp" alt="Three phones: electricity by month with November in warm light, a slide that asks which walk to prepare, and articles to read without leaving the chat.">
</picture>

## It reads before it answers

> Is the Teide cable car worth it in December?

Faro asks the web in several ways at once and opens the pages instead of trusting their summaries. It reads **Reddit** too, with your account and once you say yes, because the useful part is often what people tell each other. Every quote takes you to where it was said.

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/search-en-dark.webp">
  <img src=".github/media/search-en-light.webp" alt="An answer about the cable car that quotes two people from Reddit by name and lists its five sources.">
</picture>

## It knows your apps

<picture>
  <source media="(prefers-color-scheme: dark)" srcset=".github/media/apps-dark.webp">
  <img src=".github/media/apps-light.webp" alt="Gmail, Google Calendar, Drive, Notion, GitHub, Slack, Outlook and Home Assistant">
</picture>

[More than 50 connections](server/src/services/connectors.json), your own [plugins and MCP servers](docs/features.md#voice-images-plugins-and-connections), and on the Mac also Mail, Messages, Notes and Shortcuts.

## Get started

1. Install Faro on a computer that stays on. It is your **base**: your chats, memory and routines live there.
2. Choose a model in **Settings › AI model**.
3. [Pair your phone or tablet](docs/building.md#pair-with-your-base) over your private Tailscale network, and pick up any chat where you left it.

| Device | Download |
| --- | --- |
| Mac · Apple silicon, macOS 14+ | [Faro 0.4.7 · signed and notarized](https://github.com/luumlabs/faro/releases/download/v0.4.7/Faro-0.4.7-mac.zip) |
| Linux · Debian 12+, Ubuntu 24.04+ | [x86-64](https://github.com/luumlabs/faro/releases/download/v0.4.7/faro-server_0.4.7-1_amd64.deb) · [ARM64](https://github.com/luumlabs/faro/releases/download/v0.4.7/faro-server_0.4.7-1_arm64.deb) · [Install it](docs/plataformas.md#install-faro-server-on-debian) · [Docker](docs/plataformas.md#start-the-base-with-docker-compose) |
| iPhone & iPad · iOS/iPadOS 18.1+ | [IPA](https://github.com/luumlabs/faro/releases/download/v0.4.7/Faro-Mobile-GitHub.ipa) · [Sign it yourself](docs/building.md#install-the-github-ipa) · No push notifications |
| Android 7+ | [Signed APK](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) |

[Latest release](https://github.com/luumlabs/Faro/releases/latest) · [Verify downloads](docs/security-model.md#verify-a-faro-download) · [Mobile source](docs/mobile-source.md) · [Help](https://luumlabs.github.io/Faro/support.html) · [Privacy policy](https://luumlabs.github.io/Faro/privacy.html)

### Look around first

No model, no key and nothing to set up. This opens the real Faro in your browser with an invented week, an invented model and an invented web. It sends nothing anywhere, and it is all gone when you close it. You need [Node 26](docs/building.md#what-you-need).

```sh
git clone https://github.com/luumlabs/Faro.git
cd Faro
npm ci
npm run demo
```

## It is yours

**Your base keeps it.** Chats, memory and routines stay on your computer. You can read what Faro remembers, change it, or make it forget. Ephemeral chats leave nothing behind.

**You decide how far it goes.** Faro starts **Autonomous** and can send a message when you ask for it. Choose **Careful** to look at sensitive steps first. Payments always need your authorization.

**What leaves your computer.** A model in the cloud receives the request it answers. Searches and connected apps reach their own services, also with a local model.

[Privacy by feature](docs/privacy.md) · [Security and the Vault](docs/security-model.md) · [Removal and recovery](docs/privacy.md#locked-screen-access-and-uninstalling) · [Report a vulnerability privately](SECURITY.md)

## Make it better

[Report a bug](https://github.com/luumlabs/Faro/issues/new) with a short example free of private data, or read how to [contribute](CONTRIBUTING.md), [how Faro works](docs/how-it-works.md), [where it is going](ROADMAP.md) and [what has changed](CHANGELOG.md).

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

*The pictures are Faro as it is, taken from the demo above. The week, the shops and the people quoted in them are invented, and so is the spreadsheet under Faro on Screen.*

<a href="LICENSE.md">AGPL-3.0-only</a> · <a href="TRADEMARKS.md">Trademarks</a> · <a href="NOTICE.md">Notice</a> · <a href="THIRD_PARTY_NOTICES.md">Credits</a>
