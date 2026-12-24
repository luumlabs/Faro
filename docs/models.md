<p align="right"><b>English</b> · <a href="models.es.md">Español</a></p>

# Models

Faro thinks with the model you choose. You choose it the first time you open Faro and can change it whenever you like, in
*Settings › AI model* or with the model button beside the microphone, also in the middle of a chat.

## A model on your computer

Faro is made first for this. There is no meter, and Faro’s own work can go on all day. If Ollama, LM Studio, oMLX, Splash
or llama.cpp is running on the computer where Faro lives, Faro finds it by itself.

- **Your chat goes first.** Faro’s own work gives way when you write, and goes on once you are done.
- **It reads while you write.** What the engine has to read before it can answer you, it reads when you open the chat or
  begin to write, not once you have sent the message.
- **It does not read twice.** Faro adds to a conversation and leaves what the engine has already read as it is. When it
  grows long, Faro sums up its older part and drops what is no longer needed, all in one go and while the engine still has
  it in mind. With Splash and llama.cpp it does not start over at midnight either, nor for the last sentence of a task, and
  when there is a lot to read, the words “Reading the conversation” fill with ink as it goes.
- **Each model by its name.** If your engine puts a new model under the name of the one you had, Faro shows the name, the
  drawing and the levels of the one that answers you.
- **If its program is closed**, on a Mac Faro opens Ollama or LM Studio and keeps your message until it answers.
- **If it slows down.** When it reads much slower than in the days before, Faro says so in your Logbook and in Settings.
  Something else may be using that computer, or its program may need to be opened again.

| Engine | What Faro does with it |
| --- | --- |
| Ollama | Asks for as much context as the model and your computer’s memory allow, up to 128K, and keeps the model loaded for 30 minutes. |
| LM Studio | Loads a model again when it has too little context, and later unloads what Faro itself loaded. |
| llama.cpp | Finds it on port 8080 or 9931, and takes its context, images and thinking from the way you started it. |
| [oMLX](https://github.com/jundot/omlx) | Finds it on port 8000. |
| [Splash](https://github.com/incoai/splash) | Finds it on port 8000 too. It answers several requests at once, with your chat first. Use 1.7.5 or newer: older ones can leave the last in line waiting for a long time. |

Faro knows Qwen4-35B-A3B by name. If the engine does not say otherwise, it counts on 200K of context, images, tools and
the model’s four thinking levels. Its thinking and its answer share 16K of output. With Splash and llama.cpp it is 32K,
whatever the model.

## A model in the cloud

You connect it in *Settings › AI model*.

- **With a key**: Anthropic, OpenAI, Google Gemini, DeepSeek, xAI Grok, Groq, Venice.ai, OpenRouter, Command Code and
  OpenCode Zen (experimental).
- **With your account**: ChatGPT, which uses your plan, and OpenRouter. Google Gemini too, if you have a project of your
  own in Google Cloud. You sign in on the service’s own page, from the computer where Faro runs.
- **Claude** needs an API key to chat in Faro. A Claude subscription works in Claude Code, which opens separately.

If your model runs out of credit or reaches its limit, Faro goes on with another one that has answered you before, tells
you in one line, and tries yours again an hour later. An ephemeral chat never changes service on its own.

## How much it thinks

If the model lets you choose, the model button also says how much it thinks. A level you pick holds everywhere: in chats,
in scheduled work and in helpers. With *Auto* Faro uses the model’s usual level. It asks for less in Faro on Screen and,
with a model on your computer, in what it answers you while it goes on with a task, so that you do not wait. Also when it
works without you with a model in the cloud, to spend less.

## OpenRouter

Sign in with your account or paste a key. Faro starts with [`openrouter/free`](https://openrouter.ai/openrouter/free),
which sends each request to a free model that is available then, so the model can change from one message to the next.
Free use has [limits](https://openrouter.ai/docs/api/reference/limits). When you reach them, wait or choose another
model. A paid one spends your OpenRouter balance.

## What is left

*Settings › AI model › What I spend* shows what Faro has spent this month and lets you set a **Monthly cap**. At the cap,
Faro stops using paid models until you raise it or a new month starts. With a cap set, it does not use models whose price
it does not know.

What Faro does by itself with a paid model stops at US$2 a day. Tell it in the chat if you want another amount.

This is Faro’s own count. The balance of your account is on your provider’s page. Long chats cost less than they seem,
because Faro sends them [in an order that providers can reuse](how-it-works.md#the-way-of-one-message).
