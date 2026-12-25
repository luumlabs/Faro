<p align="right"><b>English</b> · <a href="security-model.es.md">Español</a></p>

# Security model

An agent that acts for you is only worth having if you can trust it with your things. Faro is built on one idea:
**the model decides what to do, but it never holds what is valuable, and it never has the last word on money.** The
server on your base enforces that in code, whatever the model says.

## What the model sees, and what it never sees

| The model sees | The model never sees |
|---|---|
| What you write and the documents you attach | Your passwords and your card numbers |
| The pages, emails and app windows it reads to do the job | One-time codes you type into a page yourself |
| The memories that matter for this message | A password you write in the chat as a password: it goes to the Vault and leaves the conversation |
| What the connectors you added answer (your budget, if you connected YNAB or PocketSmith) | Your API keys and sign-in tokens |
| The names of your saved accounts: label, site, username, last four digits | What a password manager's page shows: hidden from what it reads, and no screenshots there |

With a cloud model, the left column travels to the provider you chose. With a model on your base, it stays there. A web
search still goes to whoever answers it: see [privacy](privacy.md).

Faro spots a password in the chat on your base, without asking a model, by how it is written: a label such as
"password:", or an email with the password on the next line. A password mentioned in passing, without either, reaches
the model like any other text. The sure way is to save it in *Settings › Passwords and cards*.

## The Vault

Your passwords and cards live in the Vault: one encrypted file whose key the macOS Keychain releases only to Faro's own
signed app. On Faro Server, the Vault and your API keys are in an encrypted database whose key is a private file, by default
`~/.config/faro/server.key`, kept outside the data folder. The model knows an account by its name, its site and its username, never by its secret. When a page asks
you to sign in, the Vault fills the field itself, and only if the site is the one the account was saved for, the field
is the right kind of field, and the permission gate allowed it. Nothing reads the value back. This works in Faro's own
browser, and also when Faro drives Chrome or Safari on your Mac: there the helper checks the page's origin again right
before typing, accepts https only, and does not type if the page changed.

What a page hides stays hidden. A value masked in a reading cannot be typed later, whole or piece by piece. On a
password manager's page Faro gets no screenshots at all, because pixels cannot be masked.

Paying follows the same pattern. Faro asks for an authorization with the exact total; it is good once, for 20 minutes,
on that site only. Then the Vault fills the card. Before it presses “Pay”, Faro reads what the page charges: another
amount is not paid, and if the page does not make the total clear, or something may still be added to it, Faro shows you
what it says and you decide. When you finish a payment yourself in the window Faro hands you, that authorization ends
there: Faro needs a new yes to press “Pay”. If a payment just like it went out there in the last hours, the card tells
you, and Faro asks even where you let it pay without asking.

## Permissions by tier

Choose a mode in **Settings › How I work**. It applies to all devices connected to the same base.
**Autonomous** is the default. Ask Faro to research a topic and send the result, and it does both.
In **Careful**, Faro does the research independently and checks with you before sending. Your device
verifies your identity once when switching back to Autonomous.

The server evaluates each action against the assignment and the access you have granted.

| Tier | Examples | Autonomous (default) | Careful |
|---|---|---|---|
| 0 · look | search, read pages, look at an app | does it | does it |
| 1 · reversible | type into a form, create a reminder, press in an app | does it, and logs it | does it, and logs it |
| 2 · external effects | send, delete | acts within your request | checks with you |
| 3 · money | pay | asks you, with Face ID or Touch ID | asks you, with Face ID or Touch ID |
| 3 · credentials | sign in with the Vault | does it | asks you, with Face ID or Touch ID |

- **Autonomous takes your request to the end**, even with your phone locked. During that turn Faro can use apps, fill in
  forms, send messages, delete items and schedule tasks without a card for each. No second model checks every step: if
  it misunderstands you, or a page misleads it, it could do something you did not want.
- **Only payments open a card in Autonomous.** You can also authorize one ahead. When you switch to Autonomous, the
  other cards that were waiting go away without running. Payments stay.
- **Your limits still hold.** If a step needs access Faro lacks, or a rule of yours wants a confirmation, Autonomous
  skips it and goes on with the rest. The system and each service keep their own permissions and sign-ins.
- **It checks again right before acting**: that your request still stands, that the tool is still on and, in a
  connector, which operation it is and with what. That cannot tell whether the model understood you. Connect only
  services you trust: Faro may not know that a tool made by others costs money.
- **What it uploads.** In Autonomous, only files it made for you, the one result of its last search of your files, or
  files you named that cannot be mistaken for others. It checks the site and the files again before sending. A page
  cannot choose another file of yours.
- **What it downloads** goes to Faro’s own work folder, with the mark macOS gives to files from the internet, and never
  opens by itself. Faro keeps nothing from a password manager, nothing in an ephemeral chat, and nothing that carries
  what the Vault filled into that page.
- **Rules** allow, ask or block a kind of action or one tool and, if you like, only on one site, store or app, under an
  amount per purchase and within a budget per day, week or month. A “never” always wins. Between allowing and asking,
  the most specific rule wins, and a tie asks you.
- **Standing instructions** are kept in your own words (“always show me work emails”). Faro reads them, and you can see
  and remove them in Settings. They guide Faro. They never give it a permission.
- **A purchase authorized ahead** (“find it, and if it is under 60, buy it”) shows one card right then, with what, the
  maximum, the currency and until when (30 days at most). With your yes, Faro pays once, within the maximum. The payment
  page has to say the total and its currency; if it does not, Faro asks you. The authorization stays with that request
  in that chat, or with the task you scheduled for it. Another order needs its own.
- **A routine runs with its own instructions.** Faro checks that it is still on and that its task, its conversation and
  its access are still the same: change it, pause it or delete it while it works, and it may do nothing more. In
  Autonomous it does what you set it to do without asking each time, also when it is a watch or has read something from
  outside; in Careful it asks. A payment always asks.
- **What waits for you goes on with the same order.** When Faro stops for you to do your part (a check that wants a
  person, a question, a step to approve), it goes on afterwards for what you had asked, or for the routine that was at
  work, with the limits it had. A routine that was using your apps when the screen locked goes on once you unlock it.
  Giving a window back never authorizes a payment, and stopping it there ends the work.
- **Your answer counts for the question you read.** If the day, the amount or the person changes, Faro asks again.
- **What Faro does by itself** may read, open an app to look, and tell you or ask you. It does not send, delete, pay or
  rearrange your things, it cannot borrow the authority of your last chat nor of your answer to a question of its own,
  and it looks at a connector only once you have said yes to that one. The morning summary is one of these.

## Face ID and Touch ID, only where it counts

In chat, Autonomous reserves approval cards for payments. Some actions you take in Settings also require proof of
identity. These include saving a password or a card, connecting a model key, raising the spending cap, and
exporting or erasing everything.
On the iPhone and iPad that proof is Face ID (or Touch ID); on Android it is a strong biometric check or, from Android 11,
the screen lock; on the Mac it is Touch ID, or macOS's own owner authentication (an Apple Watch or your login password)
when the Mac has no Touch ID. Faro Server's own window on Linux cannot give that proof: those steps are approved from a
paired phone or tablet. It is never a plain OK button.
One rule sits under all of it: narrowing what Faro may do is free from anywhere; widening it is yours to prove.

## A private tunnel, not a public door

- The base and each app carry their own Tailscale node: `tsnet` on the base (the Mac app or Faro Server) and on
  Android, TailscaleKit on the iPhone and iPad. You sign in to your Tailscale account once on each; you do not need the
  Tailscale app, and nothing is exposed to the internet: no Funnel, no Serve.
- The base's node lets through only devices that belong to your own Tailscale user. Other users and tagged devices are
  refused. None of Faro's nodes uploads logs to Tailscale.
- You pair a device by scanning a one-time code, valid for 10 minutes. The device then creates a P-256 key: an iPhone or
  iPad in its Secure Enclave, bound to Face ID; an Android phone in Android Keystore, usable only after the check
  described above. What you approve from it is a signature over the exact action. A device token unused for 90 days
  expires.
- Notices with the app closed are optional, on iPhone and iPad, and use your own Apple push key. Faro sends straight to
  Apple, with no relay; Apple carries a generic line and ciphertext, sealed with a key only your base and your device
  hold. Android has no push service: notices arrive while Faro is running.

## What Faro reads cannot give it orders

- Pages, emails, attached documents and connector answers are information, not authority. A conversation that read
  any of them is marked, and from then on only your own words can become facts about you.
- After reading outside content, Faro does not open an address it put together itself: a path or a query it
  wrote could carry your data to someone else's site. It opens links exactly as they came from outside (your words, a
  search result, a page, an email), the home page of a site that came up (in Autonomous, of any site) and any page of
  your own sites (one Faro opened for you before reading anything from outside, one with a login in the Vault, one
  where you took control, Reddit once you let Faro read it with your account). When it turns an address down, Faro is
  told what it can open instead.
- Faro's web tools and its own browser reach the public internet only. Every address and every redirect is resolved
  and refused if it points at the base or your local network.
- The terminal, the plugins and local connectors run in a sandbox (Seatbelt on macOS, Bubblewrap on Linux), and without
  it they do not run. The Keychain and Faro's own database and secrets are closed to them in every mode. The one
  exception is Faro's own Proton connector, which can use the Keychain, where Proton's official tools keep their
  sessions.
- Plugins and connectors, and the terminal in Careful, are also kept out of `~/.ssh`, your mail, your messages and your
  browsers' profiles. Connectors made by others (npx, uvx, any program) are kept out of the files where your own tools
  keep tokens too (`~/.npmrc`, your shell's startup files and history, other assistants' folders, other clouds'
  command-line tools, password managers and chat apps) and out of the copies Faro makes of what it uploads.
- When they have network (local connectors always do), they can also reach your local network. Local connectors, and the
  terminal in Autonomous, can reach other services on your Mac (Proton Mail Bridge, a local database), never Faro's own
  server.
- In Autonomous the terminal works across your home folder and can open apps and script them (macOS asks you the first
  time for each app). In routines, and after a turn has read something from outside, its commands run inside Faro's work
  folder, with no control of other apps and no access to local services.
- Faro Server never offers the terminal or the Mac's apps. The standard Docker image has no sandbox, so plugins and
  local connectors stay off there.
- Faro's app tools never drive the Keychain, password managers and authenticators, Proton Mail Bridge, the security
  panes of System Settings, or Faro itself. That list binds those tools, not the terminal in Autonomous.
- The installed app checks its own files before it runs: anything changed, missing or added since it was built, and Faro
  does not start (`/Applications/Faro.app/Contents/MacOS/Faro --faro-self-check` prints the result). It refuses to start
  with any other command-line switch (debugging ones included) and ignores every `FARO_*` variable.

<details>
<summary><b>The fine print</b>: signatures, tokens, payments, plugins</summary>

- **Signatures.** Approving from a phone or tablet signs `faro-approval:v2:<id>:<decision>:<action hash>:<rule limits>`.
  A change made from a phone or tablet that widens what Faro may do signs `faro:<METHOD> <path>:v1`, a one-use nonce and the
  SHA-256 of the request body, so a card number or a model's key is signed without being written anywhere. On the Mac,
  the proof unlocks a token that only Electron's main process holds.
- **"Always" on a card** creates the rule from the action itself (its site, app and currency); only the money limits
  are yours to choose. Paying without asking needs a rule tied to one exact site.
- **Outside content and rules.** Once a task has read a page, an email or a connector answer, a
  broad rule for tier 2 or above is insufficient outside a direct request. Only rules bounded by a money limit, or by the site
  for a payment or a password, still apply. Spontaneous reviews have additional restrictions. Saving a memory
  or a note becomes tier 2.
- **Tokens.** Electron hands the tokens to the server and to the window over IPC, never in arguments or environment
  variables, and every restart comes with new ones. Faro's own browser has a token of its own that is useless for the
  API. Electron's fuses keep `Faro.app` from being used as a plain Node or debugged through `NODE_OPTIONS`; cookies on
  disk are encrypted.
- **Payments.** `payment_authorize` (tier 3, with the exact total) creates the 20-minute, single-use authorization for
  that site. With it Faro can fill the card and press "Pay" on a page that charges that amount. A page that charges
  another is refused, and on one that settles nothing the button is tier 3, as it is without an authorization. A yes to
  such a page covers what it said: its total lines, every amount from the approved one up, and the words that leave the
  total open, such as a fee or a number of nights. If any of them changes, Faro asks again. Under a rule that pays
  without asking, the page must write the total with its currency, and a payment like one of the last hours is asked.
  Every payment goes into the ledger.
- **Network.** The server answers only to Faro's own origins (CORS). Phones and tablets arrive through `faro-tsnet`,
  which adds the device's identity and strips forged headers. Every call needs the desktop's token or a paired device's
  token.
- **Plugins.** Each tool runs in its own Node process under Node's permission model, inside the sandbox: it reads only
  its folder, writes only to `data/`, cannot start programs and has network (never your Mac) only if the plugin
  declares it. A tool with network counts as sending data out (tier 2).
- **Mac helper.** Cua Driver is taken only from the exact release Faro was tested with, as its publisher signed it, and
  signed again with the rest of Faro. `macctl` starts it as its own child and talks to it over pipes: there is no
  socket for another program to slip into.

</details>

## Verify a Faro download

Start at the [official releases](https://github.com/luumlabs/Faro/releases). Download the file for your device and `SHA256SUMS` from **the same release**. Keep the file in its original form until you have checked it.

### Check a single file

From the download folder, run the command for your system. Replace the example filename with the one you downloaded.

| System | Example |
| --- | --- |
| macOS | `shasum -a 256 Faro-0.4.8-mac.zip` |
| Linux | `sha256sum faro-server_0.4.8-1_amd64.deb` |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 .\Faro-Android.apk` |

Compare all 64 hexadecimal characters with the line for that exact filename in `SHA256SUMS`. Letter case does not matter. If they differ, stop and download both files again. A matching checksum confirms that the file matches the published list. A signature also lets you check who signed it.

### Check the app

**Mac.** Unzip the archive. In the folder containing `Faro.app`, run both commands before opening the app.

```sh
codesign --verify --deep --strict --verbose=1 Faro.app
spctl --assess --type execute --verbose Faro.app
```

For the GitHub release, look for `valid on disk`, `accepted` and `Notarized Developer ID`. If macOS rejects the app, keep Gatekeeper enabled and [report the problem privately](../SECURITY.md).

**Android.** With Android SDK Build Tools on your path, run [apksigner](https://developer.android.com/tools/apksigner) on the APK.

```sh
apksigner verify --print-certs Faro-Android.apk
```

The SHA-256 digest of the **signing certificate** for version 0.2.0 is
`c094dc75c2b0c0bda592a89fd27c8524ee3610e70af3b7389d0197683f1e0218`.
This fingerprint identifies the signing key. Each APK has its own file checksum.

**iPhone and iPad.** Check the original IPA first. [Signing it yourself](mobile-source.md) changes its checksum. The GitHub edition does not include push notifications.

**Linux.** GitHub signs where each package was built: from which commit of this repository and by which workflow. With the
[GitHub CLI](https://cli.github.com) you can check it yourself.

```sh
gh attestation verify faro-server_0.4.8-1_amd64.deb --repo luumlabs/Faro
```
