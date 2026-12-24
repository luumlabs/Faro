<p align="right"><a href="building.md">English</a> · <b>Español</b></p>

# Compilar desde el código

Para usar Faro, [descárgalo](../README.es.md#empieza). Esta página es para abrirlo desde su código, firmarlo para tu iPhone o tu iPad
y cambiarlo.

## Qué necesitas

Para mirar [la muestra](#desarrollar) basta con **Node 26**. Para la app de la Mac necesitas:

- **Una Mac con Apple silicon** y macOS 15.6 o posterior. La app que compiles funciona en macOS 14 o posterior.
- **Xcode 26 o posterior**, que ya trae git y python3. Elígelo con
  `sudo xcode-select -s /Applications/Xcode.app`.
- **Node 26** con su npm, de [nodejs.org](https://nodejs.org), nvm o fnm. Para empaquetar la app, instala la versión de `.nvmrc`, la
  26.15.0. El Node de Homebrew no puede ir dentro de ella.
- **Go 1.27.3 o posterior**, para el túnel privado con tu móvil.
- [Un modelo](models.es.md) con el que Faro piense.

La primera compilación tarda más, porque descarga paquetes de npm, Electron, módulos de Go y un Python que lee YouTube.

## La app de la Mac

```bash
git clone https://github.com/luumlabs/Faro.git
cd Faro
npm ci
```

Pon Go dentro del proyecto y compila el túnel. Solo hace falta para llegar a Faro desde el móvil: sin él, Faro se abre igual.

```bash
mkdir -p .toolchain
tar -xzf ~/Downloads/go1.27.*.darwin-arm64.tar.gz -C .toolchain   # de https://go.dev/dl/
GOPROXY= native/tsnet/build.sh                                    # GOPROXY= solo la primera vez, para descargar sus módulos
```

Si ya tienes Go 1.27.3 o posterior, cambia la segunda línea por `ln -s "$(go env GOROOT)" .toolchain/go`. Después abre Faro:

```bash
npm run app
```

Te pregunta cómo llamarte y con qué modelo pensar, y se queda en la barra de menús. Esta es la versión de desarrollo. Sus datos están
en `~/Library/Application Support/Faro Dev`, aparte del Faro que tengas instalado, y guarda las llaves en un archivo sin cifrar, así
que usa llaves de prueba.

- **Para que Faro use las apps de tu Mac**, compila antes `macctl` con `native/macctl/build.sh`. Sin los
  [componentes nativos](#los-componentes-nativos), Faro se abre, pero no puede hacer lo que le da cada uno.
- **Para usar otro Node 26**, ejecuta `FARO_NODE=/ruta/absoluta/a/node npm run app`.
- **Para traer tus llaves del entorno**, ejecuta `FARO_IMPORT_ENV_KEYS=1 npm run app`. Faro toma `OPENAI_API_KEY`,
  `DEEPSEEK_API_KEY`, `VENICE_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`, `OPENCODE_API_KEY`,
  `COMMAND_CODE_API_KEY` y `FARO_ANTHROPIC_API_KEY`.

### Para el día a día

```bash
npm run pack -w desktop            # → desktop/release/Faro.app
```

Arrastra `Faro.app` a *Aplicaciones*. Lleva dentro su propio Node, así que la Mac que la abra no necesita nada más. Si una compilación
falla, la app que tenías se queda donde estaba.

- **Tu certificado.** Con un certificado de firma de Apple en tu llavero, macOS recuerda lo que permitiste de una compilación a otra.
  Una cuenta gratuita de Apple consigue uno en *Xcode › Settings › Accounts*. Sin él, macOS vuelve a preguntar tras cada compilación y
  Faro no puede trabajar con la pantalla bloqueada.
- **Versiones nuevas.** Una copia compilada por ti te avisa cuando hay una, pero no puede instalarla. Trae los cambios y vuelve a
  compilar.
- **Otra carpeta.** `FARO_OUT_DIR=/ruta/absoluta npm run pack -w desktop`.
- **Si Faro se cierra**, macOS puede volver a abrirlo. `scripts/install-supervisor.sh /Applications/Faro.app` se lo pide, `--dry-run`
  enseña lo que haría y `scripts/uninstall-supervisor.sh` lo deshace.
- **Si el puerto 47820 está ocupado** por otro programa, o por Faro en otra cuenta de la Mac, Faro te lo dice al abrirse. Cierra el otro
  y vuelve a intentarlo.

## iPhone y iPad

Necesitas iOS o iPadOS 18.1 o posterior y una base tuya en marcha.

### Instalar el IPA de GitHub

Firmas la app con tu propia cuenta de Apple, desde un ordenador con macOS, Windows o Linux.

1. Descarga `Faro-Mobile-GitHub.ipa` y `SHA256SUMS` de la [última versión](https://github.com/luumlabs/Faro/releases/latest) y
   [comprueba el archivo](security-model.es.md#verifica-una-descarga-de-faro).
2. Instala [iloader](https://iloader.app/), que es una forma de firmarla. En Windows necesita iTunes, y en Linux, `usbmuxd`.
3. Conecta el iPhone o el iPad por USB, desbloquéalo y toca **Confiar**. En iloader, entra con tu cuenta de Apple e importa el IPA.
4. En el dispositivo, activa **Ajustes › Privacidad y seguridad › Modo de desarrollador** y reinicia si te lo pide. Si iOS dice que el
   desarrollador no es de confianza, confía en tu cuenta en **Ajustes › General › VPN y gestión de dispositivos**.
5. Abre Faro y [emparéjalo con tu base](#emparejar-con-la-base).

Con una cuenta gratuita de Apple, la firma dura siete días. Para renovarla, instala otra vez Faro encima de la copia que tienes, con la
misma cuenta. Esta edición no tiene avisos inmediatos: con la app cerrada, iOS decide cuándo puede Faro mirar si hay alguno.

### Compilar con Xcode

Compila antes el túnel, una sola vez. Necesita [Go dentro del proyecto](#la-app-de-la-mac).

```bash
GOPROXY= native/ios/build-tailscalekit.sh    # → native/ios/Frameworks/TailscaleKit.xcframework
```

**Para el simulador**, ejecuta `mobile/scripts/build-ios.sh`.

**Para tu iPhone o tu iPad**, escribe tu equipo y un identificador tuyo en un archivo que git no mira, y después compila e instala:

```bash
cp mobile/ios/App/Signing.example.xcconfig mobile/ios/App/Signing.local.xcconfig
# edítalo: tu Team ID (Xcode › Settings › Accounts) y un identificador, como com.faro.mobile.tunombre
npm run build -w ui && (cd mobile && npx cap sync ios)
bash mobile/scripts/ios-licenses.sh
xcodebuild build -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath mobile/build \
  -xcconfig mobile/ios/App/Signing.local.xcconfig -allowProvisioningUpdates
xcrun devicectl device install app --device <tu dispositivo> mobile/build/Build/Products/Release-iphoneos/App.app
```

También puedes abrir el proyecto en Xcode con `npm run open:ios -w mobile`, después de las líneas de `cap sync` y de las licencias, y
elegir allí tu equipo. Deja esos cambios fuera de un pull request.

**Para recibir avisos con la app cerrada** necesitas una cuenta de pago de Apple Developer. Compila con
`mobile/scripts/build-ios-push.sh` y dale a tu base tu llave de avisos (`.p8`) en *Ajustes › Dispositivos móviles › Avisos con el iPhone
o iPad cerrado*.

### Emparejar con la base

La base y el móvil se encuentran en tu propia red privada de Tailscale, así que los dos entran con la misma cuenta. No necesitas la app
de Tailscale.

1. **Consigue un código.** En Faro para Mac, abre **Ajustes › Dispositivos móviles › Conectar un dispositivo**. En la ventana de un PC con
   Debian, elige **Base Faro › Conectar un dispositivo**. Con [Faro Server](plataformas.es.md), ejecuta `faro-server pair`.
2. **En el iPhone o iPad**, configura Face ID o Touch ID, abre Faro e inicia sesión en la misma red de Tailscale cuando la app lo pida.
   [Android](plataformas.es.md#compilar-y-verificar-faro-en-android) se empareja igual.
3. **Escanea el código** o elige **Pegar el código**. Si ha caducado, pide otro a la base.

## Desarrollar

```bash
npm run demo        # el Faro de verdad con una semana inventada, en tu navegador
```

No necesita modelo ni llave, no envía nada a ningún sitio y todo desaparece al cerrarlo. La página se recarga cuando guardas, así que es
la forma más rápida de trabajar en la interfaz. `npm run demo es` la abre en español.

| Carpeta | Qué hay dentro |
|---|---|
| `server/` | El servidor: el bucle de Faro, sus herramientas, los permisos, la memoria y los proveedores. En `server/plugins` están los plugins que trae, y en `server/deploy`, los paquetes para Linux y contenedores |
| `ui/` | La interfaz, en React. La usan la Mac, Linux, el iPhone, el iPad y Android |
| `desktop/` | La app de la Mac, en Electron: las ventanas, el navegador propio de Faro, las llaves, las actualizaciones y el empaquetador |
| `mobile/` | Las apps de iPhone, iPad y Android, en Capacitor, con un plugin para la llave de aprobación y otro para el túnel |
| `native/` | Los componentes en Swift y Go |
| `shared/` | Lo que comparten el servidor, la interfaz y la app de la Mac |
| `scripts/` | La muestra, las imágenes del README y las comprobaciones |

**Con un servidor tuyo**, para lo que la muestra no tiene. Cada línea va en su terminal, y los tokens solo sirven para desarrollar:

```bash
FARO_DATA_DIR=.faro-dev FARO_PORT=47821 FARO_ADMIN_TOKEN=devtoken FARO_STRONG_TOKEN=devstrong FARO_SECRETS=file node server/src/main.ts
npm run dev -w ui   # después abre http://localhost:5174/#server=http://127.0.0.1:47821&token=devtoken
```

Este servidor no toca tu calendario, tu correo ni tus apps. Para trabajar dentro de Electron, ejecuta `npm run dev:ui` en una terminal y
`npm run dev:desktop` en otra.

### Pruebas

`npm run check` ejecuta todo lo de abajo y dice qué se saltó por falta de alguna herramienta. Clona el proyecto dentro de tu carpeta
personal y no en `/tmp`, donde fallan algunas pruebas de la caja de seguridad.

| Parte | Comando |
|---|---|
| Servidor, interfaz y app de la Mac | `npm test`, o uno solo con `npm test -w server`, `-w ui` o `-w desktop` |
| Tipos | `npm run typecheck` |
| Textos sin traducir | `npm run i18n:check` |
| El navegador propio de Faro, en Electron | `npm run test:browser -w desktop` |
| `macctl` | `native/macctl/build.sh --test` |
| El túnel | `native/tsnet/build.sh test` |
| El trabajo con la pantalla bloqueada | `python3 native/locked-use/prepare.py && swift test --package-path native/locked-use` |
| La firma en el iPhone | `npm run test:secure -w mobile` |

- **Con un modelo de verdad**, `FARO_EVAL_KEY_FILE=<archivo con la llave> node server/test/eval-conversada.ts` comprueba que pregunta
  cuando debe. Usa DeepSeek si no añades un proveedor y un modelo.
- **Un proveedor y su caché**: `node server/test/smoke-providers.ts <proveedor> <modelo>`, con `<PROVEEDOR>_API_KEY`.
- **Contra el servidor de arriba**, con sus dos tokens en el entorno: `node server/test/e2e-security.ts`, `e2e-queue.ts` y
  `e2e-chat.ts "<mensaje>"`.

### Las imágenes del README

`npm run pictures` fotografía la muestra en una Mac, en los dos idiomas, de día y de noche, y deja las imágenes en `.github/media/`. Para
repetir una, di su álbum y su nombre: `npm run pictures es chat`. Míralas antes de hacer el commit.

### Los componentes nativos

`npm run pack -w desktop` compila los que falten. Cada uno tiene también su propio script:

| Componente | Qué le da a Faro | Compilar |
|---|---|---|
| `macctl` | Usar las apps de tu Mac | `native/macctl/build.sh` |
| `faro-tsnet` | El túnel privado | `native/tsnet/build.sh` |
| `faro-voice` | El dictado en la Mac | `native/voice/build.sh` |
| `faro-auth` | La prueba de que eres tú, en una Mac sin Touch ID | `native/auth/build.sh` |
| `faro-pdftext` | El texto de un PDF | `native/pdftext/build.sh` |
| `faro_notices.node` | Saber si macOS deja que Faro te avise | `native/notices/build.sh` |
| Cua Driver, opcional | Clics y teclas en apps que siguen en segundo plano | `native/cua/prepare.sh` |

- Compila `macctl` con su script. A un `swift build` a secas le faltan las fuentes que el script prepara.
- `native/cua/prepare.sh` toma Cua Driver 0.47.10 del `CuaDriver.app` que tengas en *Aplicaciones*
  ([trycua/cua](https://github.com/trycua/cua)). Sin él, `macctl` hace clic y escribe a su manera.
- `npm run app` no trae Agent Reach 1.6.1, que encuentra vídeos de YouTube y lee sus subtítulos. Añádelo con
  `python3 server/scripts/provision-agent-reach.py server/agent-reach`.

Los pull requests son bienvenidos. Lee antes [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## La edición de la Mac App Store

### Probar la base en App Sandbox

```bash
npm run test:store -w desktop
```

Compila una app de prueba dentro de App Sandbox y la usa como lo haría una persona: la bienvenida, un mensaje, un adjunto, un reinicio y
un valor guardado en el Llavero. También comprueba que no puede leer nada de fuera de la app. Necesitas una identidad de firma y el puerto
47822 libre. Las ventanas no se ven.

- `FARO_MAS_ZIP` es la ruta de un Electron para la App Store que ya hayas descargado.
- `FARO_MAS_MODEL` es el nombre de un modelo en el puerto 8000, para usarlo en lugar del simulado.
- `FARO_MAS_SIMULATOR=<UDID>` empareja además un iPhone o un iPad. Crea un simulador desechable como el que tiene ese UDID, y necesita el
  [túnel de iOS](#compilar-con-xcode).

### Preparar el paquete de Mac App Store

```sh
npm run pack:store -w desktop -- --preview
npm run pack:store -w desktop -- --distribution "$PERFIL_FARO" "$PAQUETE_FARO"
```

La primera línea compila el paquete, lo comprueba y lo tira. La segunda firma el que vas a subir y muestra su SHA-256. Necesita una copia
limpia del código que ya esté en GitHub, el
[perfil de distribución](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/) de
`com.luumlabs.faro` y las identidades de la app y del instalador del mismo equipo. Da las dos rutas completas, fuera del proyecto, y un
nombre nuevo para el paquete.

## Publicar una versión

### Antes de publicar para Mac

`desktop/scripts/release-mac.sh --check-release` comprueba el código, los paquetes, GitHub, la llave de las actualizaciones y las
herramientas de firma, y no compila nada. `--check-source` se queda en el código y los paquetes.

- `--dry-run` lo hace todo menos subirlo a GitHub. Apple recibe la compilación para notarizarla, salvo que añadas `--no-notarize`.
- Las copias instaladas solo aceptan actualizaciones firmadas con la misma llave. Si la tuya no está en su sitio de siempre, pon su ruta en
  `FARO_RELEASE_KEY_FILE`.
- Cada compilación lleva como número el minuto, en UTC, en que se hizo. `FARO_BUILD` pone otro en la Mac, e `IOS_BUILD`, en el iPhone y el
  iPad.

**Para el iPhone y el iPad**, `bash mobile/scripts/build-ios-push.sh --production` deja `mobile/build/export/App.ipa` después de comprobar
sus firmas, sus perfiles y su contenido. Parte de un commit limpio. Para firmar con un certificado que tengas en la Mac, da los UUID de sus
dos perfiles en `IOS_APP_PROFILE` e `IOS_NOTICES_PROFILE`.

### Node para la distribución de Mac

La app que se publica lleva un Node compilado desde su código, con los avisos legales de las bibliotecas que contiene. Necesitas Xcode,
Python 3.12, Ninja y Rust 1.91.1. Descarga de nodejs.org el archivo que nombra `server/deploy/node-runtime/node-source.sha256`.

```sh
runtime_dir="$PWD/.toolchain/faro-mac-node-26.15.0"
bash server/deploy/node-runtime/build-macos.sh "$HOME/Downloads/node-v26.15.0.tar.xz" "$runtime_dir"
FARO_MAC_NODE_RUNTIME="$runtime_dir" npm run pack -w desktop
```

### Cua Driver desde el código

El empaquetador también puede compilar Cua Driver 0.47.10, a partir del commit `630d27859141de96a74e2b3d986f77a536a6e348` de
[trycua/cua](https://github.com/trycua/cua). Pon Rust y Cargo 1.97.1 en tu PATH y ejecuta
`FARO_CUA_SOURCE=/ruta/a/cua npm run pack -w desktop`.
