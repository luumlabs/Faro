![Faro](.github/media/preview/faro.gif)

<p align="center"><strong>Un asistente personal con IA que sigue trabajando cuando sales de casa.</strong></p>
<p align="center">Se ejecuta en tu Mac o servidor Linux. Sigue la conversación desde el iPhone, el iPad o Android.</p>
<p align="center"><a href="#primeros-pasos"><b>Descargar Faro</b></a> &nbsp; · &nbsp; <a href="https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4">Ver el recorrido de un minuto</a> &nbsp; · &nbsp; <a href="docs/features.es.md">Todas las funciones</a> &nbsp; · &nbsp; <a href="README.md" lang="en">English</a></p>

Hice Faro para mí. Quería dejarle un encargo en la Mac y ver cómo iba desde el móvil. Que en mitad de los preparativos de un viaje pudiera decirle *«¿Sabes qué? Mejor vamos en tren»*. Y que cambiar de modelo fuera igual de fácil, sin perder el hilo de la conversación.

[![El tren a Valencia en el chat de la Mac y el mismo viaje en la Bitácora del móvil.](.github/media/preview/devices-es.png)](.github/media/preview/faro-es.mp4?raw=1)

<p align="center"><a href=".github/media/preview/faro-es.mp4?raw=1">Ver la demo de 20 segundos</a> &nbsp; · &nbsp; <a href="#qué-le-puedo-pedir">Ejemplos</a> &nbsp; · &nbsp; <a href="#modelos-y-conexiones">Modelos y apps</a> &nbsp; · &nbsp; <a href="#qué-se-queda-en-mi-equipo">Privacidad</a></p>

**Faro es gratis, de código abierto y aún está en sus primeras versiones.** Tú eliges el modelo. Puedes ejecutarlo en local, iniciar sesión con un plan compatible o usar una clave de API. Algunos proveedores cobran por el uso. Las demos muestran la interfaz real con datos de ejemplo. La selección de Qwen es ilustrativa.

## Un viaje empieza con una pregunta

> ¿Me buscas un vuelo a Japón para abril? ¿Y cuánto costaría pasar tres noches en Kioto?

**Un espacio para el viaje.** Cuando un tema empieza a ocupar el chat principal, Faro puede sugerirte una conversación nueva o encontrar una que ya tengas. Lee los mensajes de la posible coincidencia y te enseña qué se llevaría. Tú decides. Los originales se conservan.

**Puedes seguir hablando.** Mientras compara vuelos, Faro puede encargarle los hoteles a otro agente. Toca su actividad para ver qué ha consultado. Pídele otra cosa o dile *«Solo vuelos directos»*. Faro puede ajustar la búsqueda y reunir los resultados.

**Al día siguiente, abre la Bitácora.** Ahí ves qué necesita tu atención, qué sigue en marcha y qué tienes hoy en la agenda. Toca una cita vinculada para retomar la conversación. Puedes pedirle a Faro que vigile un precio o esté pendiente de una respuesta y decirle a qué horas prefieres que te deje tranquilo.

[¿Qué merece despertarte?](https://luumlabs.github.io/Faro/Faro-Codex.mp4) En 43 segundos, sigue un viaje de ejemplo en Faro y mira cómo [probamos las horas de silencio](server/test/proactividad-profundidad.test.ts#L270-L306).

![La Bitácora con un aviso para salir antes hacia el aeropuerto, una búsqueda de seguro de viaje en curso y la agenda de hoy.](.github/media/preview/logbook-es.gif)

[Cómo funcionan las sesiones](docs/features.es.md#sesiones-y-revisiones) · [Agentes y encargos largos](docs/features.es.md#encargos-largos-y-control) · [Vigilancias, horarios y límites](docs/features.es.md)

## ¿Qué le puedo pedir?

| Prueba a decirle | Qué puedes hacer |
| --- | --- |
| «¿En qué mes gastamos menos electricidad?» | Adjunta una hoja de cálculo. Explora la gráfica, pasa a la tabla y pregunta por un pico de consumo. |
| «Busca una mochila que quepa debajo del asiento». | Compara fichas con precios y enlaces. Selecciona dos mochilas y pregunta cuál pesa menos. |
| «Necesito 90 minutos seguidos antes de las cinco». | Prueba otro horario con Plan B sin modificar el calendario. Pide un aviso si estás a punto de perder el último hueco. |
| «Convierte estas notas en tres diapositivas». | Añade documentos, fotos o una nota de voz. Recorre las diapositivas, elige una opción en la propia lámina o dicta un cambio. |
| «Cuando conteste el hotel, prepárame un borrador». | Conecta tu correo y deja el seguimiento en marcha. Las revisiones dependen de la fuente, de los límites que elijas y de que la base esté activa. |
| «Busca las fotos de la semana pasada en mi Mac». | Desliza las fotos en el carrusel, amplía una y guárdala o compártela desde el móvil. |

![Una gráfica de consumo mensual con acceso a los datos y tres mochilas con sus precios y fichas seleccionables.](.github/media/preview/compare-es.webp)

## Modelos y conexiones

- **Cambia de modelo en el chat.** Usa Qwen u otro modelo compatible con Ollama, LM Studio, oMLX o Splash. Conecta OpenAI, Anthropic, DeepSeek, Gemini, Venice u OpenRouter o inicia sesión con un plan de ChatGPT compatible. Puedes limitar el gasto si se conoce la tarifa del modelo. [Modelos y costes](docs/models.es.md)
- **Busca y navega.** Faro puede consultar la web, Reddit y YouTube, mostrar sus fuentes y abrir páginas en su navegador. Toma el control cuando una página te necesite. Los buscadores, las herramientas y sus límites dependen de la instalación. [Búsquedas y privacidad](docs/privacy.es.md#escritura-local-y-fuentes-web)
- **Conecta tus aplicaciones.** Hay más de 50 opciones en el [catálogo](server/src/services/connectors.json), entre ellas Gmail, Google Calendar, Slack, Notion, GitHub y Home Assistant. En Mac también puedes trabajar con Mail, Mensajes, Notas, Atajos y archivos locales. Tú eliges qué conectar.
- **Enséñale cómo trabajas.** Guarda un procedimiento como habilidad, revisa los cambios y recupera versiones anteriores. Añade un servidor MCP o un plugin. Para dictar, escuchar las respuestas y generar imágenes hay opciones locales y en la nube. [Voz, imágenes e integraciones](docs/features.es.md#voz-imágenes-plugins-y-conexiones)

## Primeros pasos

Empieza con **una base**. Ahí se guardan tus conversaciones y se ejecutan los encargos. El móvil o la tableta se conecta a la base por tu red privada de Tailscale. Para usar Faro fuera de casa, deja la base encendida y activa.

| Dispositivo | Descarga | Primer paso |
| --- | --- | --- |
| Mac con Apple silicon · macOS 14+ | [App para Mac](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-0.2.0-mac.zip) | Descomprime el ZIP, mueve Faro a Aplicaciones y elige un modelo. La app está firmada y notarizada. |
| Linux · línea de comandos | [Servidor x86-64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [Servidor ARM64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) | Sigue la guía incluida o [usa Docker](docs/plataformas.es.md#iniciar-la-base-con-docker-compose). |
| Android 7+ | [APK firmado](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) | Instala el APK y empareja el móvil con una base encendida. |
| iPhone y iPad · iOS/iPadOS 18.1+ | [IPA de la comunidad](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) | [Firma el IPA con tu cuenta](docs/building.es.md#instalar-el-ipa-de-github) antes de instalarla. Esta edición no incluye avisos push. |

[Última versión](https://github.com/luumlabs/Faro/releases/latest) · [Verificar una descarga](docs/security-model.es.md#verifica-una-descarga-de-faro) · [Emparejar un dispositivo](docs/building.es.md#emparejar-con-la-base) · [Compilar para móvil](docs/mobile-source.es.md) · [Ayuda](https://luumlabs.github.io/Faro/index.html) · [Política de privacidad](https://luumlabs.github.io/Faro/privacidad.html)

## ¿Qué se queda en mi equipo?

La base guarda tus conversaciones, recuerdos y rutinas. Puedes revisar lo que Faro recuerda, pedirle que olvide algo o iniciar una sesión efímera. Los modelos externos reciben el contexto necesario para responder. Aunque uses un modelo local, las búsquedas y las aplicaciones conectadas pueden enviar datos a servicios externos.

**Faro empieza en modo Autónomo.** Si le pides que envíe un mensaje desde una cuenta conectada, puede hacerlo. Elige **Cuidadoso** para revisar antes las acciones sensibles. Los pagos requieren tu autorización. Se mantienen los permisos del sistema operativo y los inicios de sesión.

[Privacidad por función](docs/privacy.es.md) · [Seguridad y Cofre](docs/security-model.es.md) · [Desinstalación y recuperación](docs/privacy.es.md#acceso-con-la-pantalla-bloqueada-y-desinstalación) · [Comunicar una vulnerabilidad en privado](SECURITY.md)

## Ayúdame a mejorar Faro

Si algo falla, [cuéntamelo en GitHub](https://github.com/luumlabs/Faro/issues/new). Incluye el dispositivo, el modelo, qué le pediste y qué pasó. Un ejemplo breve con datos ficticios me ayuda a reproducir el problema. Deja fuera las conversaciones privadas y las credenciales.

<details>
<summary><strong>Ejecutar la versión de desarrollo en Mac</strong></summary>

Instala los [requisitos](docs/building.es.md#qué-necesitas) y [configura Go](docs/building.es.md#la-app-de-la-mac). Ejecuta estos comandos desde la raíz del repositorio.

```sh
npm ci
GOPROXY= native/tsnet/build.sh
npm run app
```

La versión de desarrollo guarda las claves en un archivo de texto. Usa credenciales de prueba. Para uso diario, sigue la [guía de empaquetado](docs/building.es.md#para-el-día-a-día).

</details>

[Contribuir](CONTRIBUTING.md) · [Arquitectura](docs/how-it-works.es.md) · [Hoja de ruta](ROADMAP.es.md) · [Cambios](CHANGELOG.md)

<sub><a href="LICENSE.md">AGPL-3.0-only</a> · <a href="TRADEMARKS.md">Marcas</a> · <a href="NOTICE.md">Aviso</a> · <a href="THIRD_PARTY_NOTICES.md">Créditos</a></sub>
