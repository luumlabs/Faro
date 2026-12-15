![Faro](.github/media/preview/faro.gif)

<p align="center"><strong>A personal AI assistant that runs on your Mac or Linux server.</strong></p>

<p align="center"><a href="README.es.md" lang="es">Español</a> · <a href=".github/media/preview/faro-en.mp4?raw=1">Watch the film · 20s</a> · <a href="https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4">Full tour · 60s</a> · <a href="#get-started">Get started</a></p>

Ask Faro when your train leaves. On the way to the station, open the trip in your Logbook and tap **Resume**. Ask if you’ll make it to lunch. Faro can check both appointments without making you explain the trip again.

[![A chat on Mac about the train to Valencia, alongside the same trip on a phone.](.github/media/preview/devices-en.png)](.github/media/preview/faro-en.mp4?raw=1)

Speak or type. Choose which files, calendars and apps Faro can use. It can watch for a reply, prepare a report and follow up while your phone is in your pocket. Your base needs to stay on.

[Features](docs/features.md) · [How it works](docs/how-it-works.md) · [Permissions](docs/security-model.md) · [Privacy](docs/privacy.md)

## Get started

[**Download Faro**](https://github.com/luumlabs/Faro/releases/latest) · [Verify your download](docs/security-model.md#verify-a-faro-download) · Free and open source under the [AGPL](LICENSE.md). Hosted models may charge for usage.

| Device | What to download | First step |
| --- | --- | --- |
| Mac with Apple silicon · macOS 14+ | [Mac app](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-0.2.0-mac.zip) | Unzip, move Faro to Applications and choose a model. |
| Linux · x86-64 or ARM64 | [x86-64 server](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [ARM64 server](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) | Follow the included guide or [use Docker](docs/plataformas.md#start-the-base-with-docker-compose). |
| Android 7+ | [Android APK](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) | Install the APK and pair with a running base. |
| iPhone and iPad · iOS 18.1+ | [Community IPA](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) | [Sign it yourself](docs/mobile-source.md) before installing. Push notifications are unavailable in this edition. |

**How it works**

1. **Choose where Faro runs.** Download the Mac app above, build the [Mac app](docs/building.md#the-mac-app), run the [Linux server](docs/plataformas.md#run-faro-server-from-source) or use [Docker Compose](docs/plataformas.md#start-the-base-with-docker-compose).
2. **Choose a model.** Connect Ollama, LM Studio or oMLX locally, or use a hosted provider like OpenAI, DeepSeek or OpenRouter. [Models and costs](docs/models.md)
3. **Pair your phone or tablet.** Download or build the [iPhone, iPad or Android client](docs/mobile-source.md) and connect to your base over your private Tailscale network. [Connection guide](docs/mobile-source.md#measuring-a-paired-iphone-connection)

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

## Your data

You can run Faro without signing up. Your base stores your conversations and memory. You can inspect memories, ask Faro to forget something or start an ephemeral chat. Hosted models receive the context needed for a request. Web searches go to the search service you select. If you enabled locked-screen access, turn it off before uninstalling.

[Privacy by feature](docs/privacy.md) · [Removal and recovery](docs/privacy.md#locked-screen-access-and-uninstalling) · [Report a vulnerability](SECURITY.md)

<sub>The demo uses the Faro interface with fictional data. The Qwen selection is illustrative.</sub>

---

[Roadmap](ROADMAP.md) · [Changelog](CHANGELOG.md) · [Contribute](CONTRIBUTING.md) · [AGPL-3.0-only](LICENSE.md) · [Trademarks](TRADEMARKS.md) · [Notice](NOTICE.md) · [Credits](THIRD_PARTY_NOTICES.md)
