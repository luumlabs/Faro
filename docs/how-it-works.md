<p align="right"><b>English</b> · <a href="how-it-works.es.md">Español</a></p>

# How it works

The model proposes, the gate decides, and the Vault fills in what the model must not see. There is one Faro, with one loop
and its tools, on a server that runs on a computer of yours.

```mermaid
flowchart LR
  phone["iPhone, iPad or Android<br/>approval key in the Secure Enclave<br/>or Android Keystore"]
  window["Window, quick panel<br/>and Faro on Screen"]
  server["Faro server<br/>Node, 127.0.0.1 only"]
  db[("SQLite<br/>chats, memory")]
  model["Your model<br/>at home or in the cloud"]
  gate{"Gate"}
  vault["Vault<br/>encrypted, key in the Keychain"]
  browser["Faro’s own browser"]
  apps["Your Mac’s apps"]
  box["Sandbox<br/>terminal, plugins, local MCP"]

  phone <-->|"your tailnet"| server
  window <--> server
  server <--> db
  server <--> model
  server --> gate
  gate --> browser & apps & box
  vault -- "fills the field" --> browser & apps
```

## The way of one message

On the phone you write “move my dentist to Thursday”.

1. **It arrives.** The phone and the base are two machines of the same private network. `faro-tsnet`, a Tailscale node
   inside Faro, takes the message to a server that listens only on `127.0.0.1`. The server writes it down in SQLite before
   it does anything else.
2. **The request is put together** from what changes least to what changes most: who Faro is, what it remembered of you when
   the chat began, its tools, the chat and, at the very end, the time and the memories this message brings to mind. What was
   read before stays the same, so an engine at home starts sooner and a provider charges its cached price.
3. **The model asks for a tool.** It does not get to say what the step means: the server works that out, and the gate weighs
   it. Looking goes ahead. What can be undone goes ahead and is noted. What goes out or cannot be undone depends on your
   mode, your rules and what you asked for. Money always needs your yes.
4. **The tool runs in its own place**: Faro’s browser, your Mac’s apps through accessibility, or the sandbox. If the clinic
   wants a password, the Vault writes it straight into the field.
5. **The result goes back to the model**, and round it goes until there is nothing left to do. The words appear on all your
   devices as they are written.

## What it does by itself

While you are awake, some code, with no model, looks at your mail and your calendar every five minutes. If there is something
new, a short question to the model says whether it deserves a proper look.

That look is a turn like the others with nobody in front of it, so it may read, and tell you or ask you, but not act. It
starts on a clean page. What it needs to know is in a folder, with the notes of the last look, and it leaves its own for the
next. That is how Faro keeps at something for weeks without dragging weeks of conversation behind it.

The rest of the time it takes up what you have in hand, one thing after another, day and night. Before anything rings, Faro
weighs whether it can wait for the Logbook or for the summary when you wake up.

## The same server elsewhere

Faro Server runs that same server without the Mac app, on Debian, in a container or from a Mac terminal. It has neither Faro’s
browser nor your Mac’s apps: what needs a screen happens in a workspace desktop. Its secrets are encrypted with a key kept in a
file, and steps that need your proof are approved from a paired phone or tablet. [Set it up](plataformas.md)

## Where to look

| Folder | What is in it |
| --- | --- |
| `server/src/agents` | The loop and the request to the model |
| `server/src/gate` | The gate, your rules and your approvals |
| `server/src/memory` | What Faro remembers, its folders and its searches |
| `server/src/providers` | Each model, and how its cache is used |
| `server/src/services` | What it does by itself, notices, the Vault, connections |
| `server/src/tools` | Everything it can do |

The other folders, and how to run it all, are in [Build from source](building.md#develop).
