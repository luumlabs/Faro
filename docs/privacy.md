<p align="right"><b>English</b> · <a href="privacy.es.md">Español</a></p>

# Privacy

Your chats, memory and routines live on your **base**, the computer where you installed Faro. Luum Labs operates no service
that receives your conversations and uses no advertising, telemetry or analytics in Faro. This page says what can leave your
computer, and who receives it.

## What stays with you

| Your base | Where it keeps your data |
| --- | --- |
| Faro for Mac | `~/Library/Application Support/Faro` |
| Faro Server on a Mac | `~/Library/Application Support/Faro Server/data` |
| Linux | `~/.local/share/faro`, or `$XDG_DATA_HOME/faro` if you set it |
| Docker | The volumes `data`, `keys` for its encryption key, and `desktop-home` for the optional desktop |

- **Your phone or tablet** reaches the base through your private network. It can keep up to 50 unfinished messages, for up to
  30 days. iPhone and iPad protect pairing credentials in the Keychain. Android encrypts the pairing record with a key held by
  Android Keystore. Its app tells the base which time zone its clock is in, so that Faro follows your day when you travel. It
  does not say where you are.
- **Your hours.** To learn when you sleep, the base notes when you use Faro or its Mac, and never what you do there. It keeps
  the last 30 days, with the time zone you were in.
- **Ephemeral chats** are erased when you start another chat, when Faro restarts or after 12 hours without use. Their unfinished
  messages are not kept. If you use a model in the cloud, its service does receive them.
- **Copies.** Faro keeps a few recent copies of its data on the base. Time Machine and other backup programs keep their own, and
  Faro cannot erase those, not even with *Erase everything*. You decide in that program what it copies.

## Who receives what

| What you use | Who receives it | What they get |
| --- | --- | --- |
| A model on your computer | Nobody | Nothing |
| A model in the cloud | The service you chose | Your messages and attachments, and what Faro reads to answer: memories, files, mail, pages. Also when it works by itself |
| Searches | Exa, DuckDuckGo and others | [Your search words](#when-faro-searches), also with a model on your computer |
| Dictation and reading aloud | Groq, Venice or OpenAI, if you connected one | [Your voice, or the text](#your-voice) |
| Creating an image | Venice, OpenAI or a server of yours | Its description |
| The weather | Open-Meteo | The name of the city |
| Your connections, and the sites you send Faro to | Each of them | What the task needs |
| A paired phone or tablet | Tailscale | It coordinates the private connection |
| Apple notifications, if you turn them on | Apple | The device’s push token, a generic alert and an encrypted payload |
| New versions of the Mac app | GitHub | A question every 6 hours. The app checks the signature of what it downloads |
| Models, programs and connectors you ask Faro to install | Hugging Face, GitHub, Proton, npm or PyPI | The download |

## When Faro searches

- **Exa** gets your words, and the other ways of asking the same thing that the model adds. It finds pages and forums.
- **DuckDuckGo** gets them to find Reddit threads, unless Faro reads Reddit with your account.
- **Mwmbl** gets them if Exa does not answer. When you are looking for a product, DuckDuckGo may get them too.
- **YouTube** gets them when you look for videos, and sees which one Faro opens to read its description or its subtitles.
- **The sites Faro opens** get a visit from your base, not your words. If a page needs a browser, Faro’s own opens it apart,
  without your sessions, and keeps nothing. A base without the Mac app can send the address to Jina Reader instead. Faro keeps
  the articles it reads for a week.
- **What Faro looks up on its own initiative with a model on your computer**, for your morning summary too, goes only to
  DuckDuckGo, and to Reddit if you said yes. If DuckDuckGo does not answer, it asks you once whether it may use Exa and the others
  too. What you ask for is searched as in the chat, even when Faro does it later or every day.

**Reddit** shows its threads only to people who have signed in. Faro asks you once whether it may read them with the session you
have in its browser on the Mac. If you say yes, Reddit gets your words and the threads Faro opens, and sees them as yours. Faro
only reads there. It never votes or writes, opens at most 90 pages an hour, and stops if Reddit asks who is there. You can turn
it off in Settings, with *Read Reddit with your account*. Without your account, or when Reddit does not answer, Faro asks Arctic
Shift, a public archive, for each thread by its number.

**To search in private**, use an ephemeral chat, or turn on *Private search* in Settings for every chat. Your words then go only
to DuckDuckGo, each page is asked only of its own site, and your Reddit account is not used.

**If you have a SearXNG of your own**, set `SEARXNG_URL` on the base. `/searxng words` sends that search only to it, and with
`FARO_REDDIT_BACKUP=searxng` it also finds the Reddit threads in place of DuckDuckGo. It has to answer in JSON.

## Your memory

If Faro thinks with Venice or OpenAI, it can search your memory by what things mean. For that, the same service receives your
memories, what you ask and your chats of the last year. It never receives ephemeral chats, what your bank connection showed or
what a model on your computer answered.

With any other model Faro searches by words. Turn on *Search by meaning on this Mac* and a model on your Mac searches by meaning,
with nothing leaving it.

## Your voice

- **Dictation** uses Faro’s own model if you install it on the base. If not, it uses Groq, Venice or OpenAI when you have connected
  one, and otherwise your Mac’s own recognition. Tell Faro in the chat if you want another.
- **Reading aloud** uses Venice or OpenAI when you have connected one, and otherwise your Mac’s voices. Groq reads only if you
  choose it, and only in English.
- **With a model on your Mac, or in an ephemeral chat**, your voice and the text stay on your Mac. There is one exception: if you
  chose a cloud service for dictation yourself, it is used, though never in an ephemeral chat.
- **From your phone**, your voice travels to the base over the private network. With Faro’s own model the words come back as you speak.

## Faro on Screen

This is in the Mac app you download from GitHub. The shortcut shows the panel and turns the microphone on. With the panel away, it
is off.

- **Your voice** becomes words on your Mac, with Faro’s own model or Apple’s on-device recognition. If neither is there, your
  dictation service does it.
- **Your model gets** those words, and the text and controls of the window in front.
- **It can also see** the windows on the display where the panel is, or the text your Mac reads in them. With a model in the cloud
  Faro asks you first, and asks again if you change to another. The eye on the panel closes that view.
- **Password managers, System Settings, terminals and the notifications that pop up stay out of that picture.** Any other app can be
  seen, and so can a private window of your browser. If it is not for Faro, close it or close the panel.
- **Closing the panel or locking the Mac** ends the microphone and the view.
- **What you say and what Faro answers** stay in a chat like any other. Of your screen, Faro keeps only which window it was.

## Passwords and keys

- Standalone Faro Server keeps stored credentials encrypted. Its default key file on macOS and Linux is
  `~/.config/faro/server.key`. Back it up privately and separately from the base data. [Server storage and recovery](plataformas.md)
- In the installed Mac desktop app, your API keys, passwords and cards are in one encrypted file whose key the macOS Keychain
  releases only to Faro's signed app. While you develop (`npm run app`) they are in a plain `secrets.dev.json` file
  (readable only by you) in `~/Library/Application Support/Faro Dev`, separate from the installed app, on port 47822 by default. The installed app imports a leftover development secrets file in its own data folder into encrypted storage, verifies the write, then removes the plaintext file. For everyday use, [build the installed app](building.md#for-everyday-use).

## Taking your data, or erasing it

Both are in *Settings › Your data*. **Export** gives you a copy of what Faro keeps about you: chats, memory, routines, standing
instructions, the Logbook, payments, what you approved and the labels of your Vault. It never includes a password or a card
number.

**Erase everything** deletes all that, the copies on the base, the data of your plugins and Faro’s work folder, and signs Faro’s
browser out of every site. Your passwords and cards, the model and your paired devices stay.

## Moving Faro to another Mac

What Faro has is in your account of the Mac, in two places that need each other: its folder,
`~/Library/Application Support/Faro`, and the **Faro Safe Storage** item of your login keychain, the only key to the passwords,
API keys and sign-ins of that folder. A copy of the folder alone opens with your chats and your memory, and an empty Vault.

1. On the old Mac, update Faro. If you gave it access with the screen locked, remove it in *Settings › This Mac*. Then quit Faro.
2. Move your account with [Apple’s assistant](https://support.apple.com/en-us/102613) while you set the new Mac up for the first
   time: that is when [your keychains go along](https://support.apple.com/guide/keychain-access/copy-keychains-to-another-mac-kyca1121/mac).
   It can also read a Time Machine backup of the old one. If the new one is already in use, take Faro’s folder to the same place and
   the keychain by hand, as that page explains, **before you open Faro there**: without its key it makes another. macOS asks for the
   password that keychain had.
3. Do not open Faro on the old Mac again. Both would do the same work, and your phone would find two bases that say they are the same one.
4. Open Faro on the new Mac and give it its permissions again in *Settings › This Mac*. From then on it opens by itself, as it did
   on the old one.
5. Before you erase the old Mac, check on the new one that a password of your Vault opens and that your phone connects.

If Faro says it couldn’t open your secrets, the key did not come along. They are set aside, not lost: when that key is in the
keychain, in place of the one Faro made, Faro takes them back as it opens. That is why the old Mac goes last.

## Locked-screen access and uninstalling

*Settings › This Mac › Use the Mac with the screen locked* is optional and asks for administrator approval. It installs a
service, its installer, a shield and a watchdog in `/Library/Application Support/Faro/LockedUse`, a LaunchDaemon and an
authorization plug-in. It saves and extends the `system.login.screensaver` rule. FileVault’s boot login does not change.

Remove it in that same place before you delete Faro.app. Dragging the app to the Trash leaves these components on the Mac. If the
app is already gone, run

```bash
sudo "/Library/Application Support/Faro/LockedUse/FaroLockInstaller" recover
```

It restores the saved rule and removes what was installed. If it reports an error, leave everything as it is and reinstall the
same signed version of Faro to use its recovery panel. Do not delete the plug-in or reset the authorization database by hand.
[Exact paths and recovery](../native/locked-use/README.md#removal-and-recovery)

Your data folder, the **Faro Safe Storage** item in the Keychain, the login item and the optional supervisor are apart from
Faro.app. [How to remove them](../SECURITY.md#uninstalling-faro)

## The App Store editions

**Use Faro without an account** opens a notebook that lives only in the memory of that iPhone, iPad or Mac. Nothing in it reaches
a base, and closing it erases it. Files you opened stay where they were. On compatible systems, Apple Intelligence can answer
about the note you are on.

A base from the Mac App Store, or one paired with an app from the App Store, searches the web less. In a live chat it asks Mwmbl
for links, and in private it does not search. It does not read YouTube, Reddit or Apple pages by itself. You open those in your
browser.
