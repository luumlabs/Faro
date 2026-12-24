<p align="right"><a href="ROADMAP.md">English</a> · <b>Español</b></p>

# Hacia dónde va Faro

Faro está en acceso anticipado. Esta página cuenta lo que viene, sin fechas. Lo que hace hoy está en la
[guía de sus funciones](docs/features.es.md), y lo que cambió en cada versión, en el [historial](CHANGELOG.md).

Faro es gratis y lo seguirá siendo.

## Lo próximo

- **Una app de Mac más ligera.** Dibujar su ventana con la vista web que ya trae macOS y arrancar Chromium solo cuando
  Faro navega. Hoy la app lleva un navegador entero para su propia ventana, y es casi todo lo que ocupa en memoria.
- **Cada motor, medido.** Faro sigue lo que Ollama, LM Studio, oMLX, Splash y llama.cpp cuentan de sí mismos. Falta
  cronometrar cada uno con un modelo pequeño y otro grande, durante horas de trabajo, y decir qué se puede esperar.
- **La búsqueda, comparada.** Hacer las mismas preguntas en el chat y en `faro-research` con un modelo local, y comparar
  qué encuentra cada uno, cuánto acierta y cuánto tarda.
- **Más voces.** Probar el dictado en directo con otros acentos del español, más lejos del micrófono y con ruido de
  casa. En 24 grabaciones de español de América Latina (670 palabras, de
  [FLEURS, de Google](https://huggingface.co/datasets/google/fleurs)), subir la voz baja redujo los errores de 32 a 26,
  y de 53 a 43 con ruido añadido. A volumen normal se quedaron en 26.
- **Equipos de verdad.** Móviles Android, PC con varios monitores, y Faro con VoiceOver y con movimiento reducido en un
  iPhone físico. Los dos pasaron en el simulador, en español y en inglés.
- **Escritorios de trabajo.** Un macOS invitado en una máquina virtual y, más adelante, Windows.

## Antes del lanzamiento general

- **Cada pareja.** Cada base (la app de la Mac, la terminal de la Mac, Debian y Docker) con iPhone, iPad y Android:
  emparejar, conversar, dar permisos, perder la conexión, volver y retirar un dispositivo.
- **Cada descarga.** Todas instaladas desde fuera del proyecto, con la firma y el origen comprobados.
- **La App Store.** Faro para iPhone, iPad y Mac. La
  [prueba en App Sandbox](docs/building.es.md#probar-la-base-en-app-sandbox) y el
  [paquete para la Mac](docs/building.es.md#preparar-el-paquete-de-mac-app-store) ya están. Quedan el enlace con equipos
  físicos, una base para quienes revisan, las fichas de privacidad y las comprobaciones de Apple.
- **Una película.** Faro en movimiento, con datos inventados y subtítulos en los dos idiomas.

## Límites conocidos

- Una IPA firmada con una cuenta gratuita de Apple dura siete días. Vuelve a firmarla e instálala encima de la que tienes.
- Los avisos con la app cerrada necesitan una cuenta de desarrollador de Apple de pago y una clave de push tuya en
  iPhone y iPad. En Android llegan mientras Faro está abierto.
- Una app de Mac que compilas tú ve las versiones nuevas, pero no puede instalar las firmadas.
- Una sola app de Faro por Mac: dos cuentas de macOS no pueden tenerla abierta a la vez.

## Para seguirlo

Las versiones nuevas están en [Releases](https://github.com/luumlabs/Faro/releases).
En [Issues](https://github.com/luumlabs/Faro/issues) puedes contar qué falló o qué echas de menos.
