<p align="right"><b>English</b> · <a href="privacy.es.md">Español</a></p>

# Privacy

- Your base stores conversations, memory and routines in SQLite and keeps rotating local backups. Faro.app uses
  `~/Library/Application Support/Faro`. Standalone Faro Server on macOS uses `~/Library/Application Support/Faro Server/data`.
  On Linux the default is `~/.local/share/faro`, or `$XDG_DATA_HOME/faro` when you set it. Docker Compose stores the base
  in the `data` volume and its encryption key in `keys`. The optional isolated desktop has its own `desktop-home` volume.
- The base's HTTP service listens on loopback. Paired phones and tablets reach it through the private tunnel.
  iPhone and iPad protect pairing credentials in the Keychain. Android encrypts the pairing record with a key held by
  Android Keystore. The client can also keep unfinished messages locally so you can return to a draft. It keeps up to
  50 drafts for up to 30 days and excludes incognito conversations.
  On Android, sending, clearing or expiring a draft removes it from Faro. The device’s database journal may temporarily
  retain fragments of an ordinary draft. Faro never writes an incognito draft to this storage.
- Time Machine, APFS snapshots and other backup tools can retain older copies of that folder, including an incognito
  conversation backed up while it was open. Forgetting, ending an incognito chat and *Erase everything* clean Faro's
  working data and its own managed backups; they cannot erase copies already held by those external tools. Faro does
  not exclude your data from Time Machine. You control exclusions and retention in your backup tool.
- Luum Labs operates no service that receives your conversations and uses no advertising, telemetry or analytics in Faro.
  The iPhone and iPad app declares no tracking or collection by its publisher.
- The following features contact external services when used.
  - The model provider you choose receives the request. A model hosted on your own base can process it there.
  - When a client requests usage from the base (`GET /api/model-usage`), the base may use your key to check
    your balance with OpenRouter (`/key` and, if needed, `/credits`) or DeepSeek (`/user/balance`).
    The request contains no messages or memories. The base caches the result for about 90 seconds unless
    the client requests a refresh. Opening the Faro chat does not trigger this lookup.
  - In ordinary chats, Faro can search the public web, Reddit and other forums, or YouTube. The search terms go to Exa, which finds pages and forums, and to DuckDuckGo, which finds Reddit threads. So do the other ways of asking the same thing that the model adds. YouTube searches send them to YouTube. This also applies when you ask a local model to search in a regular chat.
    If Exa reaches its limit or does not answer, the base may send those terms to Mwmbl and, when you look for a
    product, to DuckDuckGo. This is the same in a chat, in delegated work and in scheduled work.
    To look for Reddit threads on your own instance instead of DuckDuckGo, set `FARO_REDDIT_BACKUP=searxng`
    and `SEARXNG_URL` on the base and enable JSON responses on that instance. Configuring an address for
    the `/searxng` command alone does not change where they are looked for.
    A search opens the best pages it finds by itself and requests them directly from their publishers. If a page needs a browser to draw itself, or does not answer, the base can send its address to Jina Reader. If the publisher refuses it, Faro does not ask for it elsewhere. Links you paste that were not found by this search open only with the publisher. The base keeps the articles it read for a week so they open from the answer, except in incognito.
    A Reddit thread is requested from Reddit by its public number, without your words. If Reddit refuses it or takes too long, the base can request that same number from Arctic Shift, a public archive of Reddit. When you open a comment, Faro says which of the two it came from. YouTube receives the video identifier when Faro asks for its description or publicly available subtitles.
    These readers operate without your browser sessions or accounts. A description comes from the video publisher. Subtitles, when available, provide evidence of what was said.
    To show a source's own icon under an answer, the base asks that publisher's site for it when the source comes into view. Six common publishers' icons ship with Faro and need no request. Faro makes no icon request in incognito or with *Use DuckDuckGo only*.
    In incognito, search terms go only to DuckDuckGo. Choose *Use DuckDuckGo only* in Settings for the same behavior in ordinary chats. The publishers of the pages and threads Faro opens receive the page request, not your terms, and nobody else receives it: not Exa, Mwmbl, Jina Reader or Arctic Shift. If you configure SearXNG, `/searxng terms` sends that search to your instance.
  - your memories (to index them) and memory searches, through Venice or OpenAI **only when that is the provider of
    Faro's own model** (never through another provider you did not choose for Faro, never for incognito chats, and never
    when you use a model on your Mac or turn on *Search by meaning on this Mac*);
  - **Faro on Screen in the direct Mac download**. Opening the voice-first version of the panel starts the microphone when available and allowed by macOS. Completed phrases go to the selected model as instructions. Press Command + D to mute or Esc twice to stop. If you share a display, your model can receive images of windows on that display or text your Mac reads from them. Other apps and notifications may be visible. Moving the panel keeps the same display shared. The model can also read the active window even if it is on another monitor. Local dictation sends transcribed words to the model. If you choose Gemini Live and turn on your microphone, Google receives live audio and images while it is on. In a voice-only session, the microphone remains active in the compact panel. The speaker button silences spoken replies. Collapsing while sharing a display ends video and audio. Closing the panel always stops capture. Your provider’s retention policy applies.
  - **Faro on Screen history.** Your Mac keeps up to 200 text messages after the panel closes. Recent dialogue
    can be sent back to the same model on the same connection when you resume. Your regular model has access
    to Faro’s central memory. Screen captures, audio, permissions and raw tool results stay out of the transcript.
    Faro excludes this thread from its backups and exports. Remove it in **On Screen history → Clear history**.
  - **Live dictation with Parakeet.** When you start recording on a paired device, small audio packets travel
    to your base over the private connection. The base sends back partial text as you speak. Opening the app
    may preload model weights for up to 30 seconds without accessing the microphone. Each recording gets
    a separate decoder. Only the final text you send enters the conversation.
  - your voice when you dictate in a regular chat, through Groq, Venice or OpenAI if you have connected one, unless dictation is set to
    Parakeet (installing it does that) or to the Mac's own recognition; and the text Faro reads aloud, through Venice or
    OpenAI if you have connected one, unless you chose the Mac's voices, or through Groq if you chose its voice (it
    reads English only). Never for incognito chats or when Faro uses a model on your Mac: then Faro uses the Mac's own
    dictation and voices;
  - the description of an image you ask Faro to create, through Venice or OpenAI (or a local server you set up);
  - the sites and services you ask Faro to use, and the connectors you add;
  - Tailscale coordinates the private connection between your iPhone, iPad or Android device and the base.
    If you enable Apple push notifications, the base sends Apple the device's push token, a generic alert and an encrypted
    payload. The paired iPhone or iPad can decrypt the notice for the lock screen.
  - downloads you ask for: the dictation and local semantic-search (`bge-m3`) models from Hugging Face, Proton Mail Bridge and, if you say yes, Proton's
    command-line tools for Pass and Drive, `uv` for Python connectors;
  - the installed app's check for a new version on GitHub, whose signature is verified with a key the app carries.
- Standalone Faro Server keeps stored credentials encrypted. Its default key file on macOS and Linux is
  `~/.config/faro/server.key`. Back it up privately and separately from the base data. [Server storage and recovery](plataformas.md)
- In the installed Mac desktop app, your API keys, passwords and cards are in one encrypted file whose key the macOS Keychain
  releases only to Faro's signed app. While you develop (`npm run app`) they are in a plain `secrets.dev.json` file
  (readable only by you) in `~/Library/Application Support/Faro Dev`, separate from the installed app, on port 47822 by default. The installed app imports a leftover development secrets file in its own data folder into encrypted storage, verifies the write, then removes the plaintext file. For everyday use, [build the installed app](building.md#for-everyday-use).
- *Settings › Your data* exports a copy of what Faro keeps about you (your conversations, memory, routines, standing
  instructions, the Logbook, payments, what you approved and the labels of your Vault; never a password or card
  number), or erases it. Erasing also empties plugins' data folders; your passwords and cards, the model and your paired
  devices stay.

## Locked-screen access and uninstalling

*Settings › This Mac › Use the Mac with the screen locked* is optional and asks for administrator approval. It
installs a root service, its installer, a shield and watchdog in `/Library/Application Support/Faro/LockedUse`, a
LaunchDaemon and an authorization plug-in. It saves and extends the `system.login.screensaver` authorization rule;
FileVault's boot login is unchanged. Remove protected access in that same settings panel before deleting Faro.app.
Dragging the app to the Trash does not remove these system components. If the app is already gone, run:

```bash
sudo "/Library/Application Support/Faro/LockedUse/FaroLockInstaller" recover
```

This restores the saved rule and removes Faro's installed components. If recovery reports an error, keep the
installation intact and reinstall the same signed Faro version for its recovery panel. Do not delete the plug-in or
reset the authorization database by hand. [Exact paths and recovery](../native/locked-use/README.md#removal-and-recovery).

The data folder, **Faro Safe Storage** Keychain item, login item and optional stay-running supervisor are separate
from Faro.app. [Their removal and retained backups](../SECURITY.md#uninstalling-faro).

## Local writing and web sources

Choose “Use Faro without an account” in the App Store editions for iPhone, iPad and Mac. Notes, text you open, lists and conversations stay in memory on that device. The device searches the current note. On compatible systems, Apple Intelligence can answer using that note and recent messages in the current conversation. These sessions do not sync to a Faro base. Closing this workspace clears them. The original files you opened stay where they were.

The Mac App Store base and an updated base paired with an App Store iOS client use the same web policy across shared conversations and background tasks. Public searches in a live chat use the Mwmbl API for destination links. Private searches do not fall back to another index. A configured SearXNG command remains separate. The automated reader skips restricted publishers, including YouTube, Reddit and Apple. You can open their links in your own browser. Source badges are locally generated initials.
