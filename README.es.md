![Faro — el icono de la app y un faro que ilumina la costa](.github/media/preview/faro.gif)

<p align="center"><strong>Tu agente personal de IA, siempre activo. Gratis y de código abierto.</strong><br>Empieza una tarea en Mac o Linux. Retómala en iPhone, iPad o Android.</p>

<p align="center"><a href="#primeros-pasos"><strong>Descargar</strong></a> · <a href=".github/media/preview/faro-es.mp4?raw=1">Demo · 20 s</a> · <a href="docs/features.es.md">Funciones</a> · <a href="README.md" lang="en">English</a></p>

## Faro en pantalla · Mac 0.3.2

> Añade una bandeja de arándanos frescos por menos de seis dólares.

[![Ver cómo Faro compara precios en Safari y llena el carrito sin pasar por caja.](.github/media/preview/faro-on-screen.jpg)](https://luumlabs.github.io/Faro/Faro-by-Voice-1080p.mp4)

[**El desayuno por voz · 1 min 55 s · en inglés**](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-by-Voice-1080p.mp4) · Demo editada con ayuda manual en algunos pasos. Pasamos a DeepSeek las transcripciones de una voz sintética.

[Descarga Faro para Mac](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-0.3.2-mac.zip) y pulsa **Control + Espacio** sobre otra app. Usa **Guíame** para ver dónde pulsar o **Hazlo** para que Faro actúe.

<p align="center"><img src=".github/media/preview/faro-voice-panel.gif" width="238" height="48" alt="Faro hablando en el panel compacto de la Mac. El altavoz silencia las respuestas."></p>

**Habla y escucha.** Instala **Parakeet** en *Ajustes → Cómo trabajo → Voz* para dictar en directo en el chat y en el panel. **⌘D** enciende o apaga el micro. Faro responde en voz alta y vuelve a escuchar. **Esc dos veces** lo detiene. En la rama de desarrollo, el panel te oye desde la tecla y no tiene modos: pregunta dónde está algo y una luz va hasta ahí, pídelo y Faro lo hace. [Guía y permisos](docs/features.es.md#faro-en-pantalla)

## Mientras estás fuera

> Estate pendiente de mi vuelo. Si tengo que salir antes, avísame.

Faro revisa el correo y el calendario que conectes y respeta tu descanso. Ponte al día en **Bitácora**. En la rama de desarrollo, **Tareas** separa las vigilancias de tus chats.

![Hay obras de camino al aeropuerto. Faro sugiere salir a las 7:30, muestra la comparativa de seguros en curso y pasa a la agenda de mañana.](.github/media/preview/logbook-es.gif)

## Sigue hablando mientras Faro trabaja

Pregunta por hoteles mientras otros agentes comparan vuelos y trenes. Mira cómo van o cambia el plan. Si vuelves al viaje dentro de un mes, Faro recuerda en qué quedó y te lleva al mensaje donde lo hablasteis.

![Cuatro agentes preparan un viaje a Japón. Se ven las fuentes consultadas y una propuesta para abrir otra conversación.](.github/media/preview/helpers-es.webp)

**De una nota de voz a un itinerario.** Pasa las diapositivas y elige una ruta sin salir del chat.

![Plan de tres días en Tenerife. Al elegir el bosque de Anaga, la ruta se incorpora al viaje.](.github/media/preview/slides-es.gif)

**¿Qué mochila pesa menos? ¿Por qué subió la luz?** Selecciona productos para compararlos o convierte una hoja de cálculo en un gráfico.

![Mochilas con precios, dos de ellas seleccionadas, junto a un gráfico interactivo de consumo eléctrico mensual.](.github/media/preview/compare-es.webp)

**¿Dejaste el Mac en casa?** Desde el móvil, pide a Faro que consulte una web o busque una foto en tus archivos.

![El navegador muestra los horarios de un sendero. Al lado aparecen una foto del Teide y un vídeo del Mac.](.github/media/preview/field-es.webp)

## Tu modelo y tus aplicaciones

[Cambia de modelo en el chat](docs/models.es.md). Usa un modelo local, una clave API o una suscripción compatible. Algunos proveedores cobran por el uso.

![Selector de modelos de Faro con Qwen4 35B A3B. En local, Ollama, LM Studio y Splash. En la nube, OpenAI, Claude, Gemini y DeepSeek.](.github/media/preview/models-es.webp)

Elige entre [más de 50 conexiones](server/src/services/connectors.json). En Mac también puedes usar Mail, Mensajes, Notas y Atajos.

![Gmail, Google Calendar, Drive, Notion, GitHub, Slack, Outlook y Home Assistant](.github/media/preview/connections.webp)

[Voz, imágenes, habilidades y MCP](docs/features.es.md) · [Ver el recorrido completo en inglés](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4)

[![Ver el viaje en la Bitácora del Mac, el chat del iPhone y el itinerario del iPad.](.github/media/preview/devices-es.png)](https://luumlabs.github.io/Faro/Faro-Codex.mp4)

*Los ejemplos de viajes usan datos ficticios y muestran Qwen.*

## Primeros pasos

Mantén activa tu **base** en Mac o Linux. Elige un modelo y [empareja el móvil o la tableta](docs/building.es.md#emparejar-con-la-base) por tu red privada de Tailscale.

| Dispositivo | Descarga |
| --- | --- |
| Mac · Apple silicon, macOS 14+ | [Faro 0.3.2 · app firmada y notarizada](https://github.com/luumlabs/faro/releases/download/v0.3.2/Faro-0.3.2-mac.zip) |
| Linux · servidor | [x86-64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [ARM64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) · [Docker](docs/plataformas.es.md#iniciar-la-base-con-docker-compose) |
| iPhone y iPad · iOS/iPadOS 18.1+ | [IPA](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) · [Firma con tu cuenta](docs/building.es.md#instalar-el-ipa-de-github) · Sin avisos push |
| Android 7+ | [APK firmado](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) |

[Última versión](https://github.com/luumlabs/Faro/releases/latest) · [Verificar descargas](docs/security-model.es.md#verifica-una-descarga-de-faro) · [Código para móviles](docs/mobile-source.es.md) · [Ayuda](https://luumlabs.github.io/Faro/index.html) · [Política de privacidad](https://luumlabs.github.io/Faro/privacidad.html)

Faro empieza en modo **Autónomo** y puede enviar mensajes si se lo pides. Elige **Cuidadoso** para revisar acciones sensibles. Los pagos requieren autorización.

<details>
<summary><strong>Dónde van tus datos</strong></summary>

La base guarda tus chats, recuerdos y rutinas. Puedes revisar lo que Faro recuerda o abrir un chat efímero. Los modelos en la nube reciben el contexto de la petición. Las búsquedas y las aplicaciones conectadas pueden enviar datos a servicios externos aunque uses un modelo local.

[Privacidad por función](docs/privacy.es.md) · [Seguridad y Cofre](docs/security-model.es.md) · [Desinstalación y recuperación](docs/privacy.es.md#acceso-con-la-pantalla-bloqueada-y-desinstalación) · [Comunicar una vulnerabilidad en privado](SECURITY.md)

</details>

[Cuéntame qué falló](https://github.com/luumlabs/Faro/issues/new) con un ejemplo breve sin datos privados.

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

<a href="LICENSE.md">AGPL-3.0-only</a> · <a href="TRADEMARKS.md">Marcas</a> · <a href="NOTICE.md">Aviso</a> · <a href="THIRD_PARTY_NOTICES.md">Créditos</a>
