<p align="right"><b>English</b> · <a href="features.es.md">Español</a></p>

# What Faro does, in detail

- **It reads what you hand it, and it listens.** Attach a PDF, a Word document, a spreadsheet or a photo. Tap the mic
  to dictate a message. Press <kbd>⌥</kbd> <kbd>Space</kbd> anywhere on the Mac for a quick question. When a table, a
  chart or a few slides say it better, that is what you get.
- **Photos in chat.** Swipe through photos in a reply or use the arrows. Tap a photo to open it full size,
  zoom in, save or share it. Comparisons and illustrated guides keep their own layouts.
- **It shows its work.** Faro puts a picture in the chat to show how it did a step, to compare a before and an after,
  or to explain something: what its browser or your Mac showed, a picture already in the chat, or one from a safe link
  or file. Charts come as bars, lines, pies and more, plus hierarchies, calendars, 2×2 matrices and flow diagrams. Slides
  have layouts for a picture with points, cards, steps, before and after, a callout, a gallery and links, and a slide
  that asks you to choose lets you answer in your own words on the slide.
- **It shows you the things it talks about.** A product, a listing, anything Faro found or is telling you about comes
  as a small square with its picture, several to a row so you can choose: its name, its price as the shop says it and
  whose it is, and only what is out of the ordinary (out of stock, an offer that ended, a price read another day). The
  picture is the shop's own, else the page's, else one Faro names; when there is none, a drawing of Faro's stands in.
  A touch opens the thing; the ring in the corner of its picture picks it, to ask about one or several.
- **It asks when it is not sure.** When a few answers cover a doubt, Faro asks in the chat in its own words and puts
  them under the question, small, to tap: the one it recommends carries a point of light, *Something else* lets you
  write yours, and *Later* leaves it for later. What you answered stays written there as your own words; if Faro was
  busy, your answer waits its turn.
- **Switch models in the chat.** Use the model button next to the microphone to choose a different model
  or adjust its reasoning effort. Review [spending and limits](models.md#what-is-left) in Settings.
- **It brings you files from your Mac.** Ask for a photo, a video, a sound or a document and Faro looks for it with
  Spotlight and in your Photos library, newest first, by words, kind and how recent. It hands it to you in the chat: a
  photo shows as itself (an iPhone's HEIC too), a video plays there and opens big, a sound plays in its row, and you
  can save any of them, or share it from the iPhone or the iPad. It never looks in Faro's own data, your keys, your
  mail, your browsers or hidden folders.
- **It comes back to things by itself.** When something needs another look later (a delivery, a price, an answer you
  are waiting for), Faro writes that look into its own agenda, once or repeating: every few hours, or every day at
  about the hour you usually ask. It tells you the way a person would ("I'll let you know again tomorrow") and gives
  you the hour if you ask. One that repeats every few hours waits for your morning instead of looking at night, and
  one that follows an appointment ends when you delete the appointment. *Settings › Rules and routines*
  lists each one, with "And then every day." under a look that repeats. Remove one of those and, for a
  month, Faro is reminded that you did whenever it plans one like it: for that it keeps a fingerprint of the look's
  key words, not the look, and drops it after the month or when you ask Faro to forget what it was about. Faro sees
  what its own work costs and paces itself with that: nothing with a model on your Mac, dollars against your daily
  cap for what it does by itself with a model paid per use, tokens with a plan. A call whose price Faro does not know
  is not in those dollars and the cap does not hold it; Faro is told how many there were. Ask it in the chat to lower
  that cap; raising or removing it is yours to confirm. A look it promised you has a small reserve besides the cap (a
  quarter of it): it is done on a day that spent the rest, tried again when it fails, and never dropped without telling
  you. Asking Faro to forget something also ends a look about it.
- **Short chat titles.** Faro gives each chat a short title after its first answer and changes it only when the topic
  really changes. Rename a chat in the conversations menu, on the Mac, the iPhone or the iPad, and Faro leaves the name
  alone. What you asked it to forget, and anything from an incognito chat, never reaches a title.

## Faro on Screen

In the direct Mac download, choose **File → Faro on Screen** or press **Control + Space**.
If another app uses that shortcut, the File menu shows the one Faro could register and lets you change it.
You can also open the panel from **Settings → This Mac**. Drag the header to move it out of the way.

**Voice on opening in the current source build.** The first time you open a panel, macOS may ask for
microphone access. With a working mic, the small lighthouse listens and shows your words underneath
as they arrive. Point at the lighthouse to see the voice controls. Click it or start typing to open
the chat. Without an available microphone, the text field opens instead. Video always starts separately.

Try “Find the Export button and underline it.” Faro can look up several labels in one pass or wait
up to five seconds for a control to appear. It can mark an exact, unique label without clicking.
When an action returns a verified new view, Faro can use those numbered controls on the next turn.
If the page or window changes, Faro needs to read it again.

1. Open an app and choose **Guide me**. Try “Where do I change the chart type?” Faro can read the controls
   in the window, point, circle a control, underline a label or leave a note. This mode cannot click or type.
2. Choose **Take action** and ask “Make it a bar chart.” Faro keeps the conversation and checks the window
   again before acting. You can add “Keep the legend on the right” while it works. The speed selector adjusts
   the pause between actions. Response time depends on your model.
3. Choose **Live**, pick a display and check the model. Capture starts when you confirm. The name of the
   shared display stays visible even if you drag the panel elsewhere. To switch displays, stop sharing and
   choose **Live** again. Sharing covers app windows on that display, including other apps you open.
   Your Mac captures up to two images a second for visual models or reads text once a second for text models.
   The model can receive the latest reading at each step. Identical frames reuse the current reading on
   your Mac. It expires after three seconds without a fresh sample. Browsers whose visible pages cannot
   be verified may be excluded from video. Active window access works across displays. If the model or
   connection changes, reopen the panel to connect to the selected model.
4. Press **Command + D** with the panel focused to toggle the microphone. Faro can show partial words,
   interrupt a step when you begin a correction and wait for a complete phrase before acting on it. It uses
   Parakeet by default once installed, or Apple recognition or dictation by phrase when needed.
   Leave the microphone on to hear your Mac read the reply. Use the speaker button to silence replies.
   With echo cancellation, speaking over a local reply can interrupt it. Faro briefly pauses playback
   to check that the voice continues. You can always use **Command + D** to interrupt and resume listening.
   Press it while listening to mute the mic. Streaming stops after eight minutes without recognized speech.
5. With a visual Google model and an API key, you can choose **Use Gemini Live**. While your mic is on, Google
   receives live audio and a stream of images. Charges may apply. In **Guide me**, you can hear spoken hints.
   Your usual panel model handles the transcribed instructions and controls the tools.
6. Select **Stop** or press **Esc twice** within a second to interrupt the task and end capture. This cannot undo
   a completed action. Keep talking in the compact panel in voice-only mode. Collapsing during screen sharing stops both video and audio. **×** closes the panel and stops capture.

The panel uses your connected model. Voice works separately, so the model does not need built-in audio.
If the connection is missing or the model reports that it cannot use tools, Faro offers compatible models
from your connected services when available. Your choice applies only to this panel. Your main chat keeps its model.

Accessibility lets Faro read and operate controls. Screen Recording lets it capture images. Hide sensitive
content and notifications before sharing. Choose a local model to keep the content on your Mac.

**One thread for your screen.** Expand the panel and open **On Screen history** to see what you said or typed.
Reopen it, even after restarting your Mac, and ask “What about the other column?” to pick up a recent exchange.
Your regular model shares Faro’s profile, notebook and pinned memories. Your main chat stays separate.
When you change connections or models, you can still read the local history. The new model starts without
the previous context.

Local history holds up to 200 text messages. **Clear history** removes that thread and closes the panel.
Completed changes in other apps stay in place.

## How I work

Select **Autonomous** or **Careful** in *Settings → How I work*. Autonomous is the default.
In both modes, Faro can read, search and navigate without asking at every step. When you ask Faro to
send a message through a connected account, Autonomous can send it as part of the assignment.
Careful checks with you first. In Autonomous, only payments open approval cards. Faro skips a step
if access is missing or your rules require a separate confirmation. You can authorize a specific
purchase when scheduling it. [How your limits work](security-model.md)

## Conversations and reviews

- **A conversation for each thing, and one Faro in all of them.** Talk about anything anywhere. Each conversation keeps
  its own thread and Faro never moves you out of the one you are in; what was said in one, it remembers in the rest. Ask
  in a new one “what was that hotel you liked for my mother?” and the answer links to the moment you talked about it.
- **Go to a moment, and back.** Open the menu beside Faro’s name and search for a few words, in any order, without
  accents and half written. One tap puts you at the message where they were said, with its date above it and the words
  marked, even if that was a year ago. At the top, the way back to the line you were reading. With a search model on your
  Mac, what was said *in other words* appears below. The search runs on your base; ephemeral chats stay out.
- **Pick up where you left off.** The list says how what is still open in each conversation stands, and a new one begins
  with what the two of you have in hand: one tap takes you to where it was talked about. Come back to one after weeks,
  and Faro knows how long it has been and what it did by itself since. Your draft waits for you in each.
- **Try a meeting with Plan B.** You have from 9:00 to 11:00 for a 90-minute draft.
  Coffee from 9:45 to 10:15 leaves two 45-minute gaps. Faro can suggest coffee at 9:00
  and starting work at 9:30. Trying this out leaves your calendar untouched.
- **Keep the last window in sight.** Say “I need 90 uninterrupted minutes for the proposal before 17:00.
  Let me know if I run out of room.” With the base running, Faro can adjust a check as the local calendar
  changes. All-day events and quiet hours count as busy. The deadline can be up to 7 days away.
  Apple copies depend on sync. The logbook shows the nearest visible commitment for the day.
  Alerts depend on connectivity, quiet hours and budget.
- **Return to a chat from your agenda.** If an appointment or reminder title matches a recent conversation,
  tap *Resume* in the logbook. Faro compares titles on the base, drops ties and excludes private,
  protected and externally flagged chats. Opening the chat sends no messages.
- **Chats and Tasks.** Open the menu beside Faro’s name and choose *Tasks* to see a scheduled job or watch.
  Each keeps its own history. An alert opens the result. Return to the previous chat to pick up your draft.
  You can ask about progress in the chat where you scheduled the work.
- **Tell Faro what to follow in chat.** With the base running, Faro reviews open items and connected sources.
  Upcoming commitments can trigger private preparation. A request made on three different days at similar
  times can lead to a single check ahead of the next occurrence. Dismiss or inspect a watch in *Settings › Rules and routines*.
- **What is new is seen within minutes.** Every five minutes Faro looks, without a model, for new mail in Apple Mail and
  for changes in your connected calendar. It never fetches message bodies for this, and only starts once an authorized
  search in Mail has worked. When something is new, your model gets one short question: what of it cannot wait? That
  starts a full look at once, and the rest stays for the next review. With a model paid per use, a review with nothing
  new is one short question too. Other sources depend on the reviews and the tools available. Quiet hours, spending
  limits and retries still apply.
- **It says when it cannot look.** If your mail, your calendar, a connector it reads, its model or one of your watches
  stops answering, Faro tells you once, in plain words, and tells you again when it can. What came meanwhile still counts
  as new, however long ago that was.
- **Set boundaries in chat.** Try “Keep Paris updates quiet between 19:00 and 08:00.” Matching alerts stay in
  your summary. You can change the hours in chat or remove the preference. Explicit alarms still ring.

## Long jobs and handing over control

- **Helpers in the chat.** Try “Compare routes to Valencia, look for accommodation and check which museums
  open on Monday.” In any conversation, the model decides whether to work alone, what
  to delegate and how many helpers to use. It can add another as new questions come up. Helpers
  waiting for resources appear as queued. Each helper can compare links or research the web, Reddit
  and YouTube. Tap a name to see its search channel, links checked and pages read.
  Helpers share matching searches on the same channel and matching page reads during the assignment.
- **Delegate a complete assignment.** Ask for an event program and an invitation in a few short
  messages. Faro can prepare the program while a helper writes the invitation. Faro reviews the
  finished draft. You can also add an assignment while Faro is reading other pages.
- **Change direction as Faro works.** Type “Only look at direct trains.” Faro receives the update, can
  redirect or stop part of the work and brings the results together in one answer. Stop ends the whole
  group. Temporary helpers analyze the assignment or check public sources. Only Faro operates your apps.
  Each request uses the selected model’s budget. This form of parallel work is off in incognito chats.
- **Ask another question while work continues.** Stay in the same chat. The immediate reply and the
  final report appear separately. With [Splash](https://github.com/incoai/splash/blob/main/docs/api.md),
  Faro prioritizes your messages and admits up to four concurrent reads per agent with Splash.
  It reduces concurrency when chat responses slow down or memory runs low. Splash schedules the
  actual generations. Other local engines retain their reading queue.

- **Updates while Faro works.** A short sentence appears above the current step, such as “I found two direct
  trains. I’m comparing departure times.” When the model works quietly, the app can show the latest verified
  step. Tap the activity line to see the details.
- **Progress that survives.** While Faro works on something long, the chat shows the step it is on, what is done and
  what is left. A short summary of it (the goal, what is done and pending, the last step it checked) is kept with the
  chat, so it survives a long conversation's summaries and a restart.
- **Messages while it works.** What you write while Faro works waits its turn, and is answered as soon as what it is
  doing ends. If it has to know right away, tap **Read now**: it reads it at its next step, never ahead of a step you
  already approved. A restart loses neither what waits nor what you asked it to read.
- **Pausing Faro.** From Settings or the menu, Faro stops working until you resume it. What it was doing, and what you
  write, answer or approve meanwhile, waits in its own conversation, in order, and goes on there when you resume it,
  even if the Mac restarted in between.
- **A job that takes the whole day.** A long job goes on by itself until it is done, without stopping to wait for your
  "go on"; you can stop it whenever you like, and what it may spend is yours to cap in Settings › AI model. What you
  told it about how to do the job, the scheduled task's order and the skills it had loaded stay in view as they were
  said, however many times the conversation has been summarized. On the way Faro sees the time, how long it has been
  at it, and whether another of its conversations is working at the same moment.
- **Real pauses.** Faro can let time pass, up to three hours at once, doing nothing and spending nothing: a break
  between two parts of a job, the time something really takes, looking again in a while. While it lasts you see it in
  the chat with its hour. Writing in that chat ends the pause. A scheduled check can run in its own
  conversation while the pause continues.
- **At a person's pace, when you ask.** Faro normally works straight through, at its own speed. Ask it to carry a job
  the way a person would and it organizes its own day: it notes how often it rests, at what hour it stops and at what
  hour it calls it a day (or what you tell it, if you do). A model does not feel time pass, so Faro keeps the clock for
  it: it tells it how long it has worked in a row, when a pause's hour has come, and when the end of the day is near
  and here. Stopping is its own decision: it finishes what it has in hand, stops where the work allows and for as long
  as it sees fit, and you see it in the chat as a pause of its own, with its hour. Nothing begins or is cut by itself
  at a fixed minute. The rhythm and its clock are kept in that conversation: a restart loses neither, and every other
  conversation goes on at its own speed. You change or remove it the same way, by asking.
- **A restart does not leave the job standing.** If Faro goes down in the middle of a job and no step was half done,
  it goes on by itself where it was when it is back, even after it had sent or changed things: every finished step has
  its result and is not done again. Only if it was cut in the very middle of something outside (a send, a delete, a
  payment) does it wait for your "go on", because whether that went through is not known.
- **Patience when the model does not answer.** If the network drops or the model's provider is saturated in the middle
  of a job, Faro does not give the job up: it waits, tries again with a little more room each time (for about six
  hours) and goes on from the very step it was at as soon as it is back. Meanwhile you read a line that says so, and if
  you write it tries at that moment, with your words in. If it had not begun anything, it tells you at once, as before;
  and no balance or a cap of yours wait for you.
- **Direct control on Mac.** While you have control, select *Open window* to use the original page in
  Faro’s browser. Check the site in the title bar. Close the window to return to the conversation.
  The session stays open. On iPhone and iPad, tap *2×* to enlarge the picture. Drag to position it,
  tap the spot you want, then tap *2×* again to scroll the page.
  Faro waits for automatic website checks. If the site requires a human check, complete it in the live view.
  Faro can resume once it detects that the site accepted the check. Some sites may refuse embedded browsers.
- **Stopping it on your Mac.** While Faro uses your Mac's apps, a small banner at the top of the screen says so. Press
  **Esc twice** within a second, in any app, and all its work there stops. A single Esc is yours: it goes to the app
  you are in.
- **Files from the web on Mac.** Ask for your invoice and Faro can bring it: what a page downloads, or a PDF it
  opens, is saved in its work folder, where it can read it, work on it and share it with you in the chat. What you
  download yourself while you have control goes there too.
- **Sign-in codes on Mac.** With access to Mail or Messages, Faro can fill a matching sign-in code.
  When you see a one-time lookup offer, choose *Yes, find it* or reply *yes* with that card in view.
  This applies to the current request only. Faro leaves payment codes to you.
- **Deep search.** Try “Which robot vacuum copes best with dog hair?” Faro looks for it in several ways at
  once, opens the best pages and reads the Reddit threads, with the votes and the date of each comment. If
  Reddit does not answer, it says so and listens to other forums that talk about it. Only what it read counts
  as a source, and the words it quotes from there open at their place when you tap them. If Exa reaches
  its limit or does not answer, it goes on searching with Mwmbl.
  [Search destinations and privacy settings](privacy.md).
- **Handing over control.** When you take the browser or the Mac, or Faro hands it to you (a CAPTCHA, a code), a hold
  you forget does not stay for ever. A strip with *Return control* shows while you hold it, and after 10 minutes without
  activity it says you have held it for a while. A browser hold nobody touched for 30 minutes is given back by itself:
  if Faro had handed it to you, it tells you, leaves a line in the chat so that “continue” picks it up again, and goes
  on with whatever does not need that page. A Mac hold is given back after 15 minutes without activity, once you have
  not touched the keyboard or mouse for a minute (never while you may be using the Mac), and Faro tells you the same
  way; if you were at the Mac meanwhile, it looks whether the step was done and goes on from there. Neither says the job
  was done. A hold in one chat does not freeze the others.

## Voice, images, plugins and connections

- **Dictate a message.** Tap the mic and stop to edit the transcript, or hold and release. In the chat, tap the
  arrow while recording to send once transcription finishes. If the connection drops, check the draft before
  sending. Spoken replies are optional. You can also choose *Listen* on an answer.
- **Engines.** Faro picks one from what you have connected. To dictate: Groq, Venice, OpenAI, a local
  OpenAI-compatible server (whisper.cpp, speaches) or macOS's on-device recognition (`native/voice`). To speak: Venice
  (Kokoro), OpenAI, a local server (Kokoro-FastAPI) or the Mac's own voices; and Groq (Orpheus), in English only and
  only if you choose its voice.
- **Live dictation.** Install Parakeet on the base and update both apps. Tap the microphone in chat on
  iPhone, iPad, Android, Mac or Linux. Words appear as you speak and may change as Faro hears more.
  Choose ✓ to edit the text, × to cancel and keep your draft, or the send arrow to send it.
  Paired devices need a connection to the base for previews. With an older base or a different
  dictation engine the transcript may arrive only after you finish. Faro on Screen also uses Parakeet on Mac.
- **Dictation on the Mac.** In *Settings › How I work* you can install the Parakeet model (670 MB): what you say is
  transcribed on your Mac and never leaves it, and the iPhone and iPad use it too. It understands Spanish and English,
  and other European languages, with punctuation, and tells the language by itself. An older model, SenseVoice
  (240 MB; English, Chinese, Japanese, Korean and Cantonese, no Spanish), keeps working where it is installed. Faro
  downloads only each model's pinned files, checks each one's size and SHA-256, and runs recognition in a sandbox without network access.
- **Dictation on Linux.** On a native x64 or arm64 Faro Server, install Parakeet (670 MB) in *Settings › How I work*.
  The base transcribes audio from chat and paired devices, including live previews. Model weights download only when
  you choose to install them. This option requires a working Faro sandbox and is unavailable in the standard Docker container.
- **Images**: `image_generate` with Venice, OpenAI or a local server. Charts, tables and slides are drawn by the
  interface.
- **Attachments**: PDF, Word and similar (`.docx`, `.doc`, `.odt`, `.rtf`), spreadsheets (`.xlsx`, `.csv`, `.tsv`),
  text and saved web pages, next to photos. Programs and compressed files are refused; nothing in a file is ever run.
  A document counts as outside content, even when you attached it.
- **Plugins** (`<data>/plugins/<name>/plugin.json`): instructions Faro reads, plus tools in JavaScript. Faro writes
  them with `plugin_create`. Faro ships with "Clima" (weather) and "Resumen de la mañana" (the morning brief).
- **Connections**: a gallery of more than 50 services (`server/src/services/connectors.json`). Those with OAuth and
  dynamic registration connect in one click: Faro registers itself, you sign in in your browser, and the tokens are
  kept in Faro's secret store and refreshed. Others take a key, or an OAuth client you create. Any MCP server can be
  added by address. For Python connectors Faro downloads one pinned version of `uv` and checks it against the checksum
  it carries.
- **Proton**: connected by talking. Faro downloads and verifies Proton Mail Bridge (pinned hash, signature,
  notarization), installs it only after your yes, and pins Bridge's certificate. If you say yes, it also downloads
  Proton's command-line tools for Pass and Drive, checked against the hashes it carries. Your Proton password never
  touches Faro.
- **Apple apps** (`server/src/tools/apple.ts`): searching, reading, drafting and sending mail.
  In Autonomous, Faro can send the message as part of your request. In Careful, the card shows recipients, subject and message. You can also look up contacts by name ("mum"), notes, Shortcuts, reading the
  Messages history (it needs Full Disk Access) and sending an iMessage. When macOS refuses a permission, the error says
  which switch to turn on.
- **Money**: Faro has no money screen and no bank feed of its own. Your budget reaches it through a connector from the
  gallery, under personal finance: YNAB or PocketSmith, each on its own official server and with its own sign-in in your
  browser. PocketSmith's server only reads; with YNAB you choose when you sign in whether Faro may only read, or also
  add transactions and move money between categories.
- **The Vault**: search your saved accounts by name or kind and edit one (a new password, the user, the sites, who can
  use it) without the saved secret ever being shown. On the iPhone and iPad Face ID signs the change, and a phone
  cannot widen who can use an entry.

## Memory

1. **A profile** of what Faro knows about you, always in the prompt. It is rebuilt at night from confident facts,
   without a model call. Corrections update their generated lines while preserving sections you wrote.
2. **Memories**: atomic, with a kind, an importance and an origin (you said it, Faro observed it or Faro inferred it).
   When available, Faro keeps the supporting source and words. Repeating a source is not new evidence; missing
   historical provenance is not guessed. Recall is hybrid: SQLite FTS5 plus embeddings from the provider of Faro's
   own model when it offers them (bge-m3 on Venice, text-embedding-3-small on OpenAI, or bge-m3 in your own Ollama on
   this Mac), or from **Search by meaning on this Mac** (*Settings › AI model*, a free 635 MB bge-m3 model running
   inside Faro with nothing leaving the Mac), weighed by relevance, importance, confidence and age, five at most. Your
   memories are never sent to a secondary provider you did not choose for Faro. When a cloud embedding provider has no
   credit, refuses the key or has no key left to send, Faro pauses it (an hour, then longer, up to a day), tells you
   once in the Logbook, and uses the Mac's model if you turned it on or searches by words meanwhile.
   Explicit authentication answers are excluded from learning and automatic memory or skill recall;
   original records remain available for owner administration.
3. **Every conversation**: what you and Faro said is indexed on this Mac as it was said. With each message Faro
   remembers what fits it from any conversation (the words, who said them, when and where) and opens the original when
   it needs the rest, so nothing has to be moved or repeated between them. What was read from outside, bank data and
   delicate topics keep their own limits, an incognito conversation tells the others nothing, and one you delete leaves
   no words behind in the rest.
4. **What you have in hand**: one ledger of what is still open between the two of you: what it is, how it stands, whose
   turn it is and for when. Only your own words open something; it moves on and closes wherever you next talk about it.
   A new conversation begins knowing it, and “what do we have pending?” is answered from it. The Logbook shows it under
   *In progress*: a tap takes you to where it was last talked about, and the circle beside it marks it done.
5. **Reflection**: a while after a conversation goes quiet, or at once when it moves on something in hand, a background
   pass turns what is new into memories, matters in hand, lessons for Faro's notebook and follow-ups. Only your own
   words are recorded as your statements; observations and inferences are distinguished from them.
6. **Skills**: Faro's own procedures, which it writes, improves, merges and archives as it works.
   Manage them in the conversation: “Show your archived skills”, “Restore X”, “Show what changed in X” or
   “Undo that change in X”. Faro uses retained history; incompatible later edits are preserved and explained. Faro
   keeps them short: past 8 KB a skill is advised to move its detail to `references/` (saving is never refused). The
   weekly pass that archived what nobody used, merged duplicates and trimmed repeated lines is off, because it could
   rewrite a skill you taught.
7. **Compaction** of long conversations into a running summary. Faro can look up retained tool results when needed,
   under the same privacy and forgetting rules. Action references identify attempts; success still needs evidence.
   Beside the summary, your latest words, the order of the scheduled task that ran there and the skills Faro had
   loaded are said again as they were: they do not depend on what the summary remembers.
8. **Forgetting, for real**: one list names every place that may repeat what Faro learned, and forgetting cleans them
   all. Your own messages stay yours to delete. Archiving keeps a skill for later; restoring or undoing a change
   does not reverse an explicit request to forget its contents.
