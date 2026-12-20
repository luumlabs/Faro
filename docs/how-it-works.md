<p align="right"><b>English</b> · <a href="how-it-works.es.md">Español</a></p>

# How it works

```mermaid
flowchart LR
  subgraph phone["iPhone, iPad or Android"]
    ios["Faro for iPhone, iPad and Android<br/>same interface, Capacitor shell"]
    enclave["Approval key<br/>Secure Enclave and Face ID,<br/>or Android Keystore"]
  end

  subgraph tunnel["Private tunnel, your tailnet"]
    tsnet["faro-tsnet<br/>embedded Tailscale node"]
  end

  subgraph mac["Your Mac, with the Mac app"]
    subgraph app["Faro.app, Electron"]
      ui["Window, menu bar, quick panel<br/>Logbook and Faro"]
      browser["Faro's own browser<br/>own Chromium, own cookies"]
      vault["Vault<br/>encrypted, key in the Keychain"]
    end
    server["Faro server, Node<br/>127.0.0.1 only"]
    gate["Permission gate<br/>tiers, rules, approvals"]
    db[("SQLite<br/>memory, chats, routines")]
    macctl["macctl and Cua Driver<br/>your apps, by accessibility"]
    box["Sandbox<br/>terminal, plugins, local MCP"]
  end

  subgraph other["Or Faro Server: Debian, a container or a Mac terminal"]
    fserver["The same server, Node<br/>secrets encrypted with a key file"]
    basewin["Faro Base window<br/>chat on a Debian desktop"]
    desk["Workspace desktop<br/>isolated, or a shared monitor"]
  end

  subgraph outside["Outside"]
    models["Model provider<br/>or a local model"]
    web["Websites and connected services"]
  end

  ios <--> tsnet
  enclave -.-> ios
  tsnet <--> server
  tsnet <--> fserver
  ui <--> server
  basewin <--> fserver
  fserver --> desk
  server <--> db
  server --> gate
  gate --> browser
  gate --> macctl
  gate --> box
  gate --> vault
  vault -- "fills the field" --> browser
  vault -- "fills the field" --> macctl
  server <--> models
  fserver <--> models
  browser --> web
```

The model proposes, the gate decides, and the Vault fills in what the model must not see. Faro is one assistant: one
loop with tools, the same server on every base.

Faro Server runs that same server without the Mac app, on Debian, in a container or from a Mac terminal. Faro's own
browser and your Mac's apps come with the Mac app; on Faro Server, Faro uses a workspace desktop for what needs a
screen. Its secrets are encrypted with a key kept in a file, and steps that need your proof are approved from a paired
phone or tablet.

<details>
<summary><b>The detailed map</b></summary>

```
iPhone, iPad (Capacitor + the same UI) ── TailscaleKit ─────┐
  Secure Enclave key, Face ID                               │
Android (Capacitor + the same UI) ── Go tunnel ─────────────┤
  Android Keystore key, biometrics                          ▼
Mac: Faro.app (Electron)                          faro-tsnet (tsnet: its own node, "faro-mac", in your tailnet)
 ├─ window (React; paper and ink), menu bar, ⌥Space panel   │  proxy that adds the tailnet identity of the device
 ├─ Touch ID or owner authentication (faro-auth)            ▼
 ├─ secrets: one encrypted file, its key in the Keychain
 ├─ Faro's own browser (Chromium, its own cookies, public internet only)
 └─ Faro server (Node, 127.0.0.1) ◄─────────────────────────┘
     ├─ Faro: one loop with tools
     ├─ providers: DeepSeek · Venice · Groq · Anthropic · OpenAI · ChatGPT · Google Gemini · xAI Grok · OpenRouter · Command Code · OpenCode Zen · local
     ├─ voice: dictation (Groq Whisper, Venice, OpenAI, a local server, on-device macOS, Parakeet on Mac or native Linux) and speech (Venice, OpenAI, Groq in English, a local server, the Mac's voices)
     ├─ images: Venice, OpenAI or a local server
     ├─ memory: profile + memories (FTS5 + embeddings) + reflection in the background + skills
     ├─ permission gate: risk tiers, rules, approvals with Face ID / Touch ID
     ├─ routines, planned checks and initiative (off / suggest / act), quiet hours
     ├─ vault: passwords and cards the model never sees
     ├─ macctl (Swift) + Cua Driver: using the Mac's apps through accessibility
     ├─ Apple apps (JXA): Mail, Contacts, Notes, Shortcuts, Reminders, Messages (reading, and sending iMessages)
     ├─ calendar: Faro's own, importing from Apple Calendar
     ├─ Proton Mail, through Proton Mail Bridge
     ├─ MCP: any server (stdio, HTTP or SSE) and a gallery of connectors (YNAB and PocketSmith for your budget)
     ├─ plugins: skills and JavaScript tools in a sandbox (Faro can write them)
     └─ sandbox (Seatbelt): the terminal, plugins and local MCP servers

Faro Server (Node; on Debian, in a container or from a Mac terminal): the same server, without Faro.app
 ├─ its own node in your tailnet: "faro-linux", or "faro-mac-server" from a Mac terminal
 ├─ secrets: encrypted, the key in a file (~/.config/faro/server.key)
 ├─ Faro Base (GTK, on a Debian desktop): local chat, pairing a device, sharing a monitor
 └─ workspace desktop: an isolated Linux desktop, or a monitor shared from a Linux PC
```

</details>
