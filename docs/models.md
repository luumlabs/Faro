<p align="right"><b>English</b> · <a href="models.es.md">Español</a></p>

# Models

Faro thinks with the model you choose. You choose it the first time you open Faro (if Ollama, LM Studio, oMLX or
Splash is already running on the Mac, Faro offers it). To connect a provider, open *Settings › AI model*.
Use the model button next to the microphone to switch between connected models and adjust reasoning effort
when the model supports it.

A level you select also applies to quick replies, scheduled work and helpers. Choose *Auto* to let Faro use
lighter settings for short steps. The small things it does inside, like naming a chat or summarizing it, never
reason. If you switch to a model with different levels, the picker shows the compatible level Faro requests. The
model determines how many reasoning tokens to use and whether it reports them.

Faro uses the provider's official program to sign in. If you set a daily or monthly spending cap,
Faro reserves each call's maximum known cost before starting it to account for calls still in progress.

## A model on your computer

Faro is made first for this. Nothing is counted or capped, and Faro’s own work goes on all day.

- **Your chat goes first.** Faro’s own work gives way when you write, and goes on once you are done.
- **It reads while you write.** What the engine has to read before it can answer you is read when you open the chat or
  begin to write, and not once you have sent your message.
- **It does not read twice.** A long conversation is lightened in one go now and then, and its older part is summed up
  where the engine still has it in mind. When a lot has to be read, the words “Reading the conversation” fill with ink as
  it goes, with Splash and llama.cpp.
- **If its program is closed**, Faro opens Ollama or LM Studio and keeps your message until it answers.

| Engine | What Faro does with it |
| --- | --- |
| Ollama | Asks for as much context as the model and your computer can hold, and keeps the model loaded for 30 minutes. |
| LM Studio | Loads a model again when it has too little context, and later unloads what Faro itself loaded. |
| llama.cpp | Takes its context, images and thinking from the way you started it, on port 8080 or 9931. |
| oMLX | Finds it on port 8000. |
| Splash | Finds it on port 8000 too. Splash answers several requests at once, with your chat first. Use 1.7.5 or newer: older ones can leave the last in line waiting for a long time, and Faro has to ask again. |

Qwen4-35B-A3B has a card of its own on [oMLX](https://github.com/jundot/omlx) and
[Splash](https://github.com/incoai/splash): 200K of context, images, tools, the model’s four thinking levels sent as
`reasoning_effort`, and a 16K output cap shared by thinking and answer.

## OpenRouter

Sign in with your OpenRouter account or enter your own key. New connections start with
[`openrouter/free`](https://openrouter.ai/openrouter/free), which routes requests to available free models.
The model may change between requests. Free usage has [limits](https://openrouter.ai/docs/api/reference/limits).
If capacity runs out, wait or choose another model. Selecting a paid model may use your OpenRouter balance.

## What is left

In *Settings › AI model › What I spend*, you can review the costs Faro tracks and edit your monthly cap.
If a model's price is unknown, the total may be incomplete. Check your provider's dashboard for your account
balance. The [privacy guide](privacy.md) explains when the base requests that balance.

## Prompt caching

The prompt is laid out for the cache. First what is stable: constitution, persona, a snapshot of memory frozen per
conversation, and the tools in a fixed order. Then the history, which only grows, but for what is lightened of it now and
then in one go. Each turn's context (the time,
recalled memories) goes at the end of the newest message and is stored with it, so it repeats identically on later
turns.

- **DeepSeek**: automatic disk cache by prefix, isolated with `user_id`. In thinking mode with tools, each turn's
  `reasoning_content` is sent back (the API requires it).
- **Venice**: Venice's own system prompt is switched off, Faro sends `prompt_cache_key`, and a model's capabilities are
  checked before sending tools or reasoning.
- **Anthropic**: explicit `cache_control` breakpoints on the tools, the system prompt and the newest message. They last
  an hour, so a chat you go back to after a while is not paid for in full again; only the newest message of the work
  nobody is waiting for lasts five minutes. Thinking blocks are replayed with their signatures in tool loops.
- **Command Code**: Claude models go through `/messages` with the same `cache_control` breakpoints as Anthropic, which
  last five minutes there; the rest go through `/chat/completions` with a stable prefix and `prompt_cache_key`.
- **OpenRouter**: most models cache by themselves; for Claude and Qwen Faro marks `cache_control`, and `session_id`
  keeps Faro on the same upstream. `reasoning_details` are sent back.
- **OpenAI**: `prompt_cache_key`. **xAI**: `x-grok-conv-id`, so Faro returns to the server that holds its cache.
  **Gemini**: implicit prefix cache. **Groq** and **OpenCode Zen**: a stable prefix. **Local**: the server reuses its
  KV cache while the prefix does not change.
