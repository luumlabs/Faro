<p align="right"><a href="how-it-works.md">English</a> · <b>Español</b></p>

# Cómo funciona

```mermaid
flowchart LR
  subgraph phone["iPhone, iPad o Android"]
    ios["Faro para iPhone, iPad y Android<br/>la misma interfaz, envoltura de Capacitor"]
    enclave["Llave de aprobación<br/>Secure Enclave y Face ID,<br/>o Android Keystore"]
  end

  subgraph tunnel["Túnel privado, tu tailnet"]
    tsnet["faro-tsnet<br/>nodo de Tailscale integrado"]
  end

  subgraph mac["Tu Mac, con la app de la Mac"]
    subgraph app["Faro.app, Electron"]
      ui["Ventana, barra de menús, panel rápido<br/>Bitácora y Faro"]
      browser["Navegador propio de Faro<br/>Chromium propio, cookies propias"]
      vault["Cofre<br/>cifrado, clave en el Llavero"]
    end
    server["Servidor de Faro, Node<br/>solo 127.0.0.1"]
    gate["Puerta de permisos<br/>niveles, reglas, aprobaciones"]
    db[("SQLite<br/>memoria, chats, rutinas")]
    macctl["macctl y Cua Driver<br/>tus apps, por accesibilidad"]
    box["Caja de seguridad<br/>terminal, plugins, MCP local"]
  end

  subgraph other["O Faro Server: Debian, un contenedor o la terminal de una Mac"]
    fserver["El mismo servidor, Node<br/>secretos cifrados con un archivo de clave"]
    basewin["Ventana Base Faro<br/>chat en un escritorio Debian"]
    desk["Escritorio de trabajo<br/>aislado, o un monitor compartido"]
  end

  subgraph outside["Fuera"]
    models["Proveedor del modelo<br/>o un modelo local"]
    web["Sitios web y servicios conectados"]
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
  vault -- "rellena el campo" --> browser
  vault -- "rellena el campo" --> macctl
  server <--> models
  fserver <--> models
  browser --> web
```

El modelo propone, la puerta decide y el Cofre rellena lo que el modelo no debe ver. Faro es un solo asistente: un
solo bucle con herramientas, el mismo servidor en todas las bases.

Faro Server ejecuta ese mismo servidor sin la app de la Mac, en Debian, en un contenedor o desde la terminal de una Mac.
El navegador propio de Faro y las apps de tu Mac vienen con la app de la Mac; en Faro Server, Faro usa un escritorio de
trabajo para lo que necesita una pantalla. Sus secretos se cifran con una clave guardada en un archivo, y los pasos que
necesitan tu prueba se aprueban desde un móvil o una tableta emparejados.

<details>
<summary><b>El mapa detallado</b></summary>

```
iPhone, iPad (Capacitor + la misma interfaz) ── TailscaleKit ───────────┐
  llave en el Secure Enclave, Face ID                                   │
Android (Capacitor + la misma interfaz) ── túnel en Go ─────────────────┤
  llave en Android Keystore, biometría                                  ▼
Mac: Faro.app (Electron)                          faro-tsnet (tsnet: nodo propio, «faro-mac», en tu tailnet)
 ├─ ventana (React; papel y tinta), barra de menús, panel de ⌥Espacio   │  proxy que añade la identidad del dispositivo en el tailnet
 ├─ Touch ID o autenticación del propietario (faro-auth)                ▼
 ├─ secretos: un archivo cifrado, con su clave en el Llavero
 ├─ navegador propio de Faro (Chromium, cookies propias, solo internet público)
 └─ servidor de Faro (Node, 127.0.0.1) ◄────────────────────────────────┘
     ├─ Faro: un solo bucle con herramientas
     ├─ proveedores: DeepSeek · Venice · Groq · Anthropic · OpenAI · ChatGPT · Google Gemini · xAI Grok · OpenRouter · Command Code · OpenCode Zen · local
     ├─ voz: dictado (Groq Whisper, Venice, OpenAI, un servidor local, el reconocimiento de macOS, Parakeet en la Mac o Linux nativo) y voz (Venice, OpenAI, Groq en inglés, un servidor local, las voces de la Mac)
     ├─ imágenes: Venice, OpenAI o un servidor local
     ├─ memoria: perfil + recuerdos (FTS5 + embeddings) + reflexión en segundo plano + habilidades
     ├─ puerta de permisos: niveles de riesgo, reglas, aprobaciones con Face ID / Touch ID
     ├─ rutinas, revisiones planeadas e iniciativa (nada / te propongo / actúo), horas de silencio
     ├─ cofre: contraseñas y tarjetas que el modelo nunca ve
     ├─ macctl (Swift) + Cua Driver: usar las apps de la Mac por accesibilidad
     ├─ apps de Apple (JXA): Mail, Contactos, Notas, Atajos, Recordatorios, Mensajes (leer, y enviar iMessages)
     ├─ calendario: el propio de Faro, que importa del de Apple
     ├─ Proton Mail, a través de Proton Mail Bridge
     ├─ MCP: cualquier servidor (stdio, HTTP o SSE) y una galería de conectores (YNAB y PocketSmith para tu presupuesto)
     ├─ plugins: habilidades y herramientas en JavaScript dentro de una caja (Faro puede crearlos)
     └─ caja de seguridad (Seatbelt): la terminal, los plugins y los servidores MCP locales

Faro Server (Node; en Debian, en un contenedor o desde la terminal de una Mac): el mismo servidor, sin Faro.app
 ├─ su propio nodo en tu tailnet: «faro-linux», o «faro-mac-server» desde la terminal de una Mac
 ├─ secretos: cifrados, con la clave en un archivo (~/.config/faro/server.key)
 ├─ Base Faro (GTK, en un escritorio Debian): chat local, vincular un dispositivo, compartir un monitor
 └─ escritorio de trabajo: un escritorio Linux aislado, o un monitor compartido desde un PC Linux
```

</details>
