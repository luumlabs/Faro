![Faro](.github/media/preview/faro.gif)

<p align="center"><strong>Un asistente personal con IA que vive en tu Mac o servidor Linux.</strong></p>

<p align="center"><a href="README.md" lang="en">English</a> · <a href=".github/media/preview/faro-es.mp4?raw=1">Ver el vídeo · 20 s</a> · <a href="https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-launch.mp4">Recorrido en inglés · 60 s</a> · <a href="#primeros-pasos">Empezar</a></p>

Pregúntale a Faro a qué hora sale tu tren. Camino de la estación, abre el viaje en la Bitácora del móvil y toca **Retomar**. Puedes preguntarle si llegas a comer con Julia. Faro consulta las dos citas sin que tengas que volver a contarle el viaje.

[![El chat del tren a Valencia en Mac y el mismo viaje en la agenda del móvil.](.github/media/preview/devices-es.png)](.github/media/preview/faro-es.mp4?raw=1)

Háblale o escríbele. Tú eliges qué archivos, calendarios y apps puede usar. Faro puede estar pendiente de una respuesta, preparar un informe y seguir trabajando con el móvil en tu bolsillo. La base debe permanecer encendida.

[Funciones](docs/features.es.md) · [Cómo funciona](docs/how-it-works.es.md) · [Permisos](docs/security-model.es.md) · [Privacidad](docs/privacy.es.md)

## Primeros pasos

[**Descargar Faro**](https://github.com/luumlabs/Faro/releases/latest) · [Verifica tu descarga](docs/security-model.es.md#verifica-una-descarga-de-faro) · Gratis y de código abierto bajo la [AGPL](LICENSE.md). Los proveedores externos pueden cobrar por el uso de sus modelos.

| Dispositivo | Descarga | Primer paso |
| --- | --- | --- |
| Mac con Apple silicon · macOS 14+ | [App para Mac](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-0.2.0-mac.zip) | Descomprime el ZIP, mueve Faro a Aplicaciones y elige un modelo. |
| Linux · x86-64 o ARM64 | [Servidor x86-64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-amd64.tar.gz) · [Servidor ARM64](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Server-Linux-arm64.tar.gz) | Sigue la guía incluida o [usa Docker](docs/plataformas.es.md#iniciar-la-base-con-docker-compose). |
| Android 7+ | [APK para Android](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Android.apk) | Instala el APK y empareja el móvil con una base encendida. |
| iPhone y iPad · iOS 18.1+ | [IPA de la comunidad](https://github.com/luumlabs/faro/releases/download/v0.2.0/Faro-Mobile-GitHub.ipa) | [Firma la app](docs/mobile-source.es.md) antes de instalarla. Esta edición no incluye avisos push. |

**Cómo funciona**

1. **Elige dónde trabajará Faro.** Descarga la app de arriba, compila la [app de Mac](docs/building.es.md#la-app-de-la-mac), ejecuta el [servidor Linux](docs/plataformas.es.md#ejecutar-faro-server-desde-el-código) o usa [Docker Compose](docs/plataformas.es.md#iniciar-la-base-con-docker-compose).
2. **Elige un modelo.** Conecta Ollama, LM Studio u oMLX en local o usa un proveedor como OpenAI, DeepSeek u OpenRouter. [Modelos y costes](docs/models.es.md)
3. **Empareja el móvil o la tableta.** Descarga o compila el [cliente de iPhone, iPad o Android](docs/mobile-source.es.md) y conéctalo a tu base por tu red privada de Tailscale. [Guía de conexión](docs/mobile-source.es.md#medir-la-conexión-de-un-iphone-emparejado)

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

## Tus datos

Puedes usar Faro sin registrarte. Tu base guarda las conversaciones y la memoria. Puedes revisar los recuerdos, pedirle que olvide algo o abrir una sesión efímera. Los modelos externos reciben el contexto que necesitan para responder. Las búsquedas web se envían al servicio que elijas. Si activaste el acceso con la pantalla bloqueada, desactívalo antes de desinstalar.

[Privacidad por función](docs/privacy.es.md) · [Desinstalación y recuperación](docs/privacy.es.md#acceso-con-la-pantalla-bloqueada-y-desinstalación) · [Comunicar una vulnerabilidad](SECURITY.md)

<sub>La demo usa la interfaz de Faro y datos ficticios. La selección de Qwen es ilustrativa.</sub>

---

[Hoja de ruta](ROADMAP.es.md) · [Cambios](CHANGELOG.md) · [Contribuir](CONTRIBUTING.md) · [AGPL-3.0-only](LICENSE.md) · [Marcas](TRADEMARKS.md) · [Aviso](NOTICE.md) · [Créditos](THIRD_PARTY_NOTICES.md)
