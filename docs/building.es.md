<p align="right"><a href="building.md">English</a> · <b>Español</b></p>

# Compilar desde el código

## Qué necesitas

- Una Mac con Apple silicon y **macOS 15.6 o posterior** para compilar (es lo que pide Xcode 26). El `Faro.app` que
  compiles funciona en macOS 14 o posterior.
- **Xcode 26 o posterior** (probado con Xcode 27; Xcode 26 debería bastar), elegido con
  `sudo xcode-select -s /Applications/Xcode.app`. Los componentes nativos necesitan Swift 6.2, y la app de iPhone y
  iPad necesita el propio Xcode.
- **Node 26** con su npm (`.nvmrc` fija 26.15.0), de [nodejs.org](https://nodejs.org) o con nvm o fnm. El servidor ejecuta
  su TypeScript directamente con Node y usa `node:sqlite`. Para empaquetar la app instala la versión de `.nvmrc`
  con las cabeceras de desarrollo. Comprueba la instalación con `zsh native/node-headers.sh` desde la raíz del proyecto.
- git y python3 (python3 viene con las herramientas de línea de comandos de Xcode).
- **Go 1.27.3 o posterior**, guardado dentro del proyecto en `.toolchain/go`, para el túnel privado (abajo).
- La primera compilación descarga los paquetes de npm, Electron y los módulos de Go. La compilación para iOS también descarga libtailscale de Tailscale y los paquetes Swift de Capacitor. Faro incluye la extensión de Proton Pass revisada en `desktop/third-party/proton-pass-1.43.0.zip`. La compilación verifica el archivo, la identidad de la extensión y todos los archivos extraídos. También puedes proporcionar el CRX original revisado con `FARO_PASS_CRX`. La licencia GPL se incluye con la extensión. [Código fuente de Proton](https://github.com/ProtonMail/WebClients/tree/proton-pass%401.43.0/applications/pass-extension)
- Elige [un modelo](models.es.md) en tu Mac, un plan de ChatGPT o una clave de API de un proveedor compatible.

## La app de la Mac

Ejecuta estos comandos desde la raíz de tu copia de Faro. El repositorio tiene todo aquello con lo que se compila la app de la Mac, incluidos `desktop/scripts/assemble-mac.sh` y `native/tsnet/build.sh`.

```bash
npm ci

# Go para el túnel privado, guardado dentro del proyecto (el archivo darwin-arm64 de https://go.dev/dl/)
mkdir -p .toolchain
tar -xzf ~/Downloads/go1.27.*.darwin-arm64.tar.gz -C .toolchain
# o, con un Go 1.27.3 o posterior ya instalado: ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY= native/tsnet/build.sh     # la primera vez: descarga los módulos de Go; después compila sin red

npm run app                        # compila la interfaz y abre Faro en Electron, para desarrollar
```

En desarrollo, Faro usa el Node que ejecutó npm (también con nvm/fnm). Para elegir otro Node 26 o posterior, ejecuta `FARO_NODE=/ruta/absoluta/a/node npm run app`. La app empaquetada siempre usa su propio Node.

La app instalada usa el puerto local 47820. Si Faro sigue abierto en otra cuenta de macOS, o si otro programa ocupa ese puerto, Faro explica el conflicto al arrancar. Cierra esa otra copia o libera el puerto antes de reintentar. Por ahora no se admiten copias simultáneas en distintas cuentas de macOS.

La primera vez, Faro te pregunta cómo llamarte y con qué modelo pensar. Se queda en la barra de menús.

`npm run app` es para desarrollar. Sus llaves y lo que guardes en el Cofre quedan en un archivo sin cifrar, y los
componentes nativos que aún no compilaste no están disponibles (Faro arranca sin ellos). Arráncalo con
`FARO_IMPORT_ENV_KEYS=1` para configurar los proveedores a los que aún les falta la llave. Faro la toma de
`DEEPSEEK_API_KEY`, `VENICE_API_KEY`, `OPENAI_API_KEY`, `OPENROUTER_API_KEY`, `GROQ_API_KEY`, `XAI_API_KEY`,
`OPENCODE_API_KEY`, `COMMAND_CODE_API_KEY` (para Command Code) o `FARO_ANTHROPIC_API_KEY`.

### Para el día a día

Para compilar la app, sigue estos pasos. La compilación hace los componentes
nativos que le falten, y la app lleva dentro su propio Node y npm, así que la Mac no necesita nada más instalado para
usarla:

```bash
npm run pack -w desktop            # → desktop/release/Faro.app
```

El empaquetador prepara y verifica la app en una carpeta temporal dentro del destino. Si falla,
conserva la compilación anterior. Al terminar sustituye solo `Faro.app` y mantiene los archivos que la acompañan.
Para elegir otro destino, usa `FARO_OUT_DIR="/ruta/absoluta" npm run pack -w desktop`.

Arrastra `desktop/release/Faro.app` a *Aplicaciones*. Con un certificado de firma de Apple en tu llavero (un
certificado Apple Development, que una cuenta gratuita de Apple consigue en *Xcode › Settings › Accounts*, o un
Developer ID), la app se firma con el *hardened runtime* y macOS recuerda sus permisos entre una compilación y otra. Sin
certificado se firma *ad hoc*: macOS vuelve a pedir sus permisos después de cada compilación, y queda fuera el trabajo
con la pantalla bloqueada (que necesita una firma de verdad). Las copias que compilas tú buscan versiones nuevas, pero
no pueden instalar las firmadas: trae los cambios y vuelve a compilar.

Cada compilación lleva su propio número de build: el minuto UTC en que se hizo (`scripts/build-number.sh`, por ejemplo
`2601011200`), así que una posterior siempre lleva el mayor. `FARO_BUILD` fija otro.

La primera vez, Faro te ofrece mantener la Mac despierta, para que tu iPhone siempre pueda llegar a ella.
`scripts/install-supervisor.sh` instala un LaunchAgent que vuelve a abrir Faro si se detiene. Vigila la copia de Faro
que le indiques (`scripts/install-supervisor.sh /ruta/a/Faro.app`, o `FARO_APP=/ruta/a/Faro.app`); si no, la que
compiló este checkout (`desktop/release/Faro.app`), después la de *Aplicaciones* y después la de `~/Applications`. Dice
cuál eligió; `--dry-run` enseña lo que haría sin tocar nada.

### Probar la base en App Sandbox

En una Mac con Apple silicon, con la cadena de compilación anterior y una identidad de firma local, ejecuta
`npm run test:store -w desktop`. Descarga el Electron para Mac App Store correspondiente al bloqueo de dependencias
y comprueba su SHA-256 antes de extraerlo. Para reutilizar la descarga, indica la ruta absoluta del ZIP con
`FARO_MAS_ZIP`. Deja libre el puerto de desarrollo 47822.

La prueba firma una aplicación temporal con un contenedor separado. Comprueba la integridad de los recursos desde
el proceso principal. Después, un proceso de prueba abre la bienvenida, intercambia un mensaje con la base y reinicia
el servidor para verificar que el chat persista. Tanto Electron como el servidor deben tener denegado el acceso a un
archivo de control externo. Usa credenciales en memoria y un proveedor local simulado. Para probar un modelo
ya disponible en el puerto local 8000, añade `FARO_MAS_MODEL` con su identificador.

Con el proveedor simulado, la prueba pasa de la bienvenida al chat, adjunta un archivo de texto del contenedor
y comprueba que su contenido llega al modelo y la respuesta aparece en el chat. El selector nativo de macOS y
los documentos externos requieren pruebas aparte. También se contrasta la lista de funciones con el entorno
de la tienda. El navegador y el calendario de Faro siguen disponibles. El control de otras apps, la búsqueda
en la carpeta personal, la terminal y las herramientas que necesitan ejecutar procesos en un segundo entorno
aislado quedan fuera de esta edición. La descarga directa conserva sus funciones.

Después, Faro arranca dos veces con su proceso principal, en un perfil de prueba. Comprueba la bienvenida, el
panel rápido, la conexión de la ventana con el servidor y los registros de cierre. El segundo arranque descifra
un valor aleatorio guardado en el primero mediante el Llavero. macOS puede conservar el contenedor y la clave
de almacenamiento de esta aplicación de prueba independiente. Las ventanas se mantienen ocultas.

Con Xcode, el entorno de Go y las dependencias de iOS preparados, puedes añadir
`FARO_MAS_SIMULATOR=<UDID>` al comando. El identificador solo elige el modelo de simulador. La prueba crea otro
temporal y conecta la base aislada y el cliente de iOS a una red local de prueba. Comprueba la vinculación,
las sesiones, la recuperación del borrador al volver, la entrega de un único mensaje y la revocación del acceso.
El proceso utiliza un proveedor simulado. Ejecuta las pruebas de dispositivos físicos por separado.

### Preparar el paquete de Mac App Store

Ejecuta `npm run pack:store -w desktop -- --preview` en una Mac con Apple silicon, Xcode, la identidad de firma
local y el entorno de Go configurados. La vista previa usa el punto de entrada de distribución en un contenedor
independiente. Verifica la firma y la integridad al arrancar, crea un paquete temporal, lo expande y compara
archivos, enlaces y permisos. Descarta el paquete al terminar. Para recorrer la interfaz usa también la prueba
anterior.

Para generar la versión de distribución necesitas un árbol limpio sincronizado con GitHub, el [perfil de distribución de macOS](https://developer.apple.com/help/account/provisioning-profiles/create-an-app-store-provisioning-profile/)
de `com.luumlabs.faro` y las identidades de firma de la app y del instalador del mismo equipo. Guarda el perfil y
el archivo de salida fuera del repositorio. Usa rutas absolutas y un nombre nuevo para el paquete.

```sh
npm run pack:store -w desktop -- --distribution "$PERFIL_FARO" "$PAQUETE_FARO"
```

El comando firma la aplicación y el [instalador de Apple](https://developer.apple.com/documentation/xcode/packaging-mac-software-for-distribution),
verifica su contenido y muestra el SHA-256. Quedan por hacer la validación en App Store Connect y el envío a
revisión. [Electron explica](https://www.electronjs.org/docs/latest/tutorial/mac-app-store-submission-guide)
por qué la aplicación firmada para distribución necesita pasar por Apple para ejecutarse. Conserva la descarga
directa para el uso diario.

### Antes de publicar para Mac

Ejecuta `desktop/scripts/release-mac.sh --check-release` desde la raíz del proyecto. Comprueba el código, las dependencias, la visibilidad del repositorio, la etiqueta de GitHub, la clave del actualizador, la identidad Developer ID y las herramientas de Apple. Este control consulta GitHub sin crear una versión, modificar claves ni compilar la app. Para revisar solo el código y las dependencias usa `--check-source`.

Si Faro ya incluye una clave pública, necesitas su clave privada original para que las instalaciones existentes acepten la actualización. Puedes indicar su ubicación con `FARO_RELEASE_KEY_FILE`. La identidad Developer ID firma la app y cumple una función distinta.

El perfil de notarización se comprueba durante el envío a Apple. `--dry-run` omite la publicación en GitHub y envía la compilación a Apple para notarizarla. Para ensayar sin ese envío usa `--dry-run --no-notarize`.

### Node para la distribución de Mac

Para incluir los créditos de OpenSSL y de las bibliotecas JavaScript en los avisos legales del paquete, compila Node en una Mac con Apple silicon. La receta usa Xcode, Python 3.12, Ninja y Rust 1.91.1 con Cargo. Descarga el archivo fuente indicado en `server/deploy/node-runtime/node-source.sha256` desde la distribución oficial de Node. La receta comprueba su SHA-256 antes de extraerlo. Ejecuta desde la raíz del proyecto con un directorio de salida nuevo.

```sh
mkdir -p .toolchain
runtime_dir="$PWD/.toolchain/faro-mac-node-26.15.0"
bash server/deploy/node-runtime/build-macos.sh "$HOME/Downloads/node-v26.15.0.tar.xz" "$runtime_dir"
FARO_MAC_NODE_RUNTIME="$runtime_dir" npm run pack -w desktop
```

El empaquetado comprueba el ejecutable, su ABI, SQLite, las firmas criptográficas, TLS y los avisos que se distribuirán con él. Esta selección también llega al servidor independiente que se exporte desde esa app.

### Cua Driver desde su fuente

El empaquetador de Mac puede recompilar Cua Driver 0.47.10 desde el commit de origen `630d27859141de96a74e2b3d986f77a536a6e348`. Añade Rust y Cargo 1.97.1 al PATH y asigna a `FARO_CUA_SOURCE` la ruta a una copia local del repositorio `trycua/cua`. Ejecuta el empaquetado de Mac con esa variable. Cargo descarga las dependencias del archivo de versiones de origen. Con la caché preparada también funciona `CARGO_NET_OFFLINE=true`.

La receta comprueba el archivo de fuentes, las versiones y la biblioteca criptográfica. Compara los siete objetos de ensamblador afectados antes de enlazar, conserva los créditos originales en `CUA-CRYPTO-NOTICE` y verifica la versión y la firma del controlador antes de empaquetar.

### Los componentes nativos

`npm run pack -w desktop` los compila cuando faltan; también puedes compilar cada uno por separado.

| Componente | Qué le da a Faro | Cómo se compila |
|---|---|---|
| `macctl` (Swift) | Usar las apps de la Mac por accesibilidad | `native/macctl/build.sh` |
| `faro-tsnet` (Go) | El extremo de la base del túnel privado que usan el iPhone, el iPad y Android | `native/tsnet/build.sh` |
| `faro-voice` (Swift) | Dictado en el propio equipo | `native/voice/build.sh` |
| `faro-auth` (Swift) | Autenticación del propietario en una Mac sin Touch ID | `native/auth/build.sh` |
| `faro-pdftext` (Swift) | El texto de un PDF adjunto | `native/pdftext/build.sh` |
| `faro_notices.node` | Saber si macOS deja a Faro avisar | `native/notices/build.sh` |
| Cua Driver (opcional) | Entregar clics y teclas a apps en segundo plano | `native/cua/prepare.sh` |

- Compila siempre `macctl` con `native/macctl/build.sh`: antes prepara el código de la pantalla bloqueada que enlaza
  (`native/locked-use/prepare.py`), así que un `swift build` a secas en `native/macctl` falla en un clon nuevo.
- `native/cua/prepare.sh` no descarga nada. Toma Cua Driver de un `CuaDriver.app` 0.47.10 que hayas instalado en
  *Aplicaciones* (de [trycua/cua](https://github.com/trycua/cua)), después de comprobar su firma y su hash. Sin él,
  `macctl` usa su propio motor de entrada.
- Los modelos de dictado no están en el repositorio: Faro los descarga dentro de la app cuando se lo pides (*Ajustes ›
  Cómo trabajo*).

## iPhone y iPad

El iPhone o iPad necesita iOS o iPadOS 18.1 o posterior y una base Faro propia encendida. Puedes usar una Mac, un PC Debian o Faro Server en un servidor o contenedor. Para un servidor sin pantalla, usa un ordenador de escritorio para instalar la app en el móvil.

### Instalar el IPA de GitHub

Para compilar desde una copia nueva del repositorio público, sigue la [guía comunitaria de Android e iOS](mobile-source.es.md).

1. En el ordenador, descarga `Faro-Mobile-GitHub.ipa` y `SHA256SUMS` de la misma versión. [Verifica el archivo con la suma publicada](security-model.es.md#verifica-una-descarga-de-faro) antes de firmarlo.
2. Una opción para Linux, macOS y Windows es **iloader**. Descarga la versión estable del sitio del proyecto. En Linux necesita `usbmuxd` para reconocer el móvil por USB. [Sitio oficial de iloader](https://iloader.app/)
3. Conecta el iPhone o iPad por USB, desbloquéalo y acepta **Confiar** si te lo pide. En iloader selecciona el dispositivo, inicia sesión con tu propia cuenta de Apple, pulsa **Importar IPA** y elige el archivo de Faro. La firma vincula esa instalación a tu cuenta.
4. Para abrir la compilación de desarrollo, activa **Ajustes › Privacidad y seguridad › Modo de desarrollador** y confirma el reinicio si iOS lo solicita. Si aparece «Desarrollador no fiable», autoriza tu propia cuenta en **Ajustes › General › VPN y gestión de dispositivos**.
5. Abre Faro. Obtén un código en tu base y escanéalo desde el móvil. [Emparejar con la base](#emparejar-con-la-base)

Con el equipo personal gratuito de Apple, la firma caduca a los siete días. Para renovarla, vuelve a instalar sobre la copia existente con la misma cuenta y el mismo identificador de app. La edición de GitHub sigue siendo gratuita después de cada renovación. [Condiciones del equipo personal de Apple](https://developer.apple.com/help/account/basics/about-your-developer-account)

### Compilar con Xcode

**Una vez: TailscaleKit.** El túnel de la app se compila a partir de `libtailscale`, el oficial de Tailscale, en un
commit fijado, con el Go del proyecto. Lánzalo después de que `native/tsnet/build.sh` haya corrido una vez:

```bash
GOPROXY= native/ios/build-tailscalekit.sh    # → native/ios/Frameworks/TailscaleKit.xcframework
```

Hasta entonces, `mobile/plugins/faro-tailscale/ios/Frameworks/TailscaleKit.xcframework`, un enlace a ese framework, no
apunta a nada y Xcode no puede compilar la app.

**En el simulador:**

```bash
mobile/scripts/build-ios.sh                  # interfaz → cap sync → compilación para el simulador de iOS
mobile/scripts/test-store-ios.sh <UDID>      # arranque, llavero y avisos en un simulador que crea y borra; el UDID da el modelo
```

**En tu propio iPhone o iPad** (iOS 18.1 o posterior):

```bash
cp mobile/ios/App/Signing.example.xcconfig mobile/ios/App/Signing.local.xcconfig
# edítalo: tu Team ID (Xcode › Settings › Accounts) y un identificador de app tuyo, p. ej. com.faro.mobile.tunombre
npm run build -w ui && (cd mobile && npx cap sync ios)
bash mobile/scripts/ios-licenses.sh          # los textos de licencia de las partes nativas, dentro de la app
xcodebuild build -project mobile/ios/App/App.xcodeproj -scheme App -configuration Release \
  -destination 'generic/platform=iOS' -derivedDataPath mobile/build \
  -xcconfig mobile/ios/App/Signing.local.xcconfig -allowProvisioningUpdates
xcrun devicectl device install app --device <tu dispositivo> mobile/build/Build/Products/Release-iphoneos/App.app
```

`Signing.local.xcconfig` no se sube nunca al repositorio. También puedes abrir el proyecto en Xcode
(`npm run open:ios -w mobile`, después de las líneas de `cap sync` y `ios-licenses.sh` de arriba), elegir tu equipo en
*Signing & Capabilities* y cambiar el identificador de la app; solo no mandes esos cambios en un pull request.

- La edición de GitHub recibe avisos de la base mientras está abierta. Con la app cerrada, iOS decide cuándo le permite consultar la base en segundo plano. Los avisos pendientes se recuperan al volver a conectarse.
- Los avisos al momento con la app cerrada necesitan una cuenta de pago de Apple Developer: tu propia llave de avisos
  (`.p8`), puesta en la Mac en *Ajustes › Dispositivos móviles › Avisos con el iPhone o iPad cerrado*, y una compilación
  con `mobile/scripts/build-ios-push.sh`. Ese guion da a cada compilación un número propio del mismo modo (`IOS_BUILD`
  fija otro), que TestFlight y la App Store necesitan que siga subiendo, y al terminar dice la versión y el número.
- Faro es gratis para siempre, tanto en GitHub como en la App Store. El iPhone y el iPad utilizan la misma base de Faro encendida. Antes de enviar la app a revisión, selecciona el precio gratuito en **App Store Connect › Monetización › Precios y disponibilidad**. Comprueba el precio de todos los territorios habilitados y de cualquier cambio programado. [Guía de precios de Apple](https://developer.apple.com/help/app-store-connect/manage-app-pricing/set-a-price)

- Para generar el paquete de distribución local desde un commit limpio, ejecuta `bash mobile/scripts/build-ios-push.sh --production`. Al terminar, la verificación abre la IPA exportada y comprueba las firmas, los identificadores, el canal de avisos, el grupo del Llavero y los manifiestos de privacidad. Revisa la vigencia y los permisos de los [perfiles de distribución](https://developer.apple.com/documentation/technotes/tn3125-inside-code-signing-provisioning-profiles) de la app y de la extensión de avisos. Verifica cada firma con el certificado de su perfil, incluidos los componentes integrados. Compara cada archivo de la interfaz con la compilación y la copia sincronizada por Capacitor. Solo después de pasar las comprobaciones coloca el paquete en `mobile/build/export/App.ipa`. Para firmar localmente, asigna a `IOS_APP_PROFILE` e `IOS_NOTICES_PROFILE` los UUID de los perfiles de App Store instalados para la app y la extensión de avisos. La revisión de Apple y la publicación se hacen por separado en App Store Connect.

### Emparejar con la base

Conecta la base a tu red privada de Tailscale. En Faro para Mac, abre **Ajustes › Dispositivos móviles › Conectar un dispositivo**. En el escritorio Debian, abre **Base Faro › Vincular un dispositivo**. Con Faro Server, consulta `faro-server status` y, cuando la red esté conectada, ejecuta `faro-server pair` en la base. [Guía de Faro Server](plataformas.es.md)

En el iPhone o iPad, configura Face ID o Touch ID, abre Faro e inicia sesión en la misma red de Tailscale cuando la app lo pida. Escanea el QR de la base o elige **Pegar el código**. Si caduca, genera otro desde la base.

## Desarrollar

| Carpeta | Qué es |
|---|---|
| `server/` | El servidor de Faro (Node; el TypeScript se ejecuta tal cual): el bucle de Faro, herramientas, la puerta de permisos, memoria, proveedores y servicios. `server/mcp/proton` es el conector de Proton; `server/plugins` guarda los seis plugins que vienen de serie. `server/deploy` empaqueta Faro Server: los paquetes Debian con la ventana **Base Faro**, las imágenes de contenedor y el archivo independiente para la Mac. |
| `ui/` | La interfaz (React, Vite), compartida por la app de la Mac, la ventana Base Faro de Linux, el iPhone, el iPad y Android: Bitácora, Faro y Ajustes. En `ui/src/art` están el faro y la acuarela. |
| `desktop/` | La app de la Mac (Electron): ventana, barra de menús, panel de <kbd>⌥</kbd> <kbd>Espacio</kbd>, el navegador propio de Faro, el almacén de secretos, el túnel y las actualizaciones. `desktop/scripts` arma `Faro.app`. |
| `mobile/` | La app de iPhone, iPad y Android: una envoltura de Capacitor alrededor de `ui/dist`, con dos plugins nativos, `faro-secure` (la llave de aprobación: Secure Enclave y Face ID en iOS, Android Keystore y biometría en Android) y `faro-tailscale` (el túnel). La parte de iOS está en `mobile/plugins` y `mobile/ios`, la de Android en `mobile/android`. |
| `native/` | Componentes nativos: `macctl`, `cua`, `tsnet`, `ios` (TailscaleKit), `voice`, `auth`, `pdftext`, `notices`, y `locked-use` con `protected-peer` (trabajar con la pantalla bloqueada). |
| `shared/` | Código que comparten servidor, interfaz y escritorio para que no se separen: las pruebas firmadas, las reglas de ampliación, el modelo del calendario, la vista en vivo. |
| `scripts/` | El supervisor que mantiene Faro encendido, el buscador de textos sin traducir, la muestra (`scripts/demo`) y las imágenes del README (`scripts/pictures`). |

**Trabajar en la interfaz desde un navegador**, contra un servidor de desarrollo con su propia carpeta de datos (los
tokens de aquí son valores de desarrollo local, nada más):

```bash
FARO_DATA_DIR=.faro-dev FARO_PORT=47821 FARO_ADMIN_TOKEN=devtoken FARO_STRONG_TOKEN=devstrong FARO_SECRETS=file node server/src/main.ts
npm run dev -w ui   # después abre http://localhost:5174/#server=http://127.0.0.1:47821&token=devtoken
```

Un servidor que corre sobre otra carpeta de datos que no sea la de Faro no maneja tu Mac: no puede leer tu calendario,
buscar en tu correo ni pulsar en tus apps. Para trabajar en la interfaz dentro de Electron, lanza
`npm run dev:ui` en una terminal y `npm run dev:desktop` en otra.

**Pruebas**

| Parte | Comando |
|---|---|
| Servidor, interfaz y escritorio, una tras otra | `npm test` |
| Servidor · interfaz · escritorio | `npm test -w server` · `npm test -w ui` · `npm test -w desktop` |
| El navegador propio de Faro, en un Electron de verdad | `npm run test:browser -w desktop` |
| Tipos | `npm run typecheck` |
| Textos sin traducir | `npm run i18n:check` |
| `macctl` (Swift) | `native/macctl/build.sh --test` |
| El túnel (Go) | `native/tsnet/build.sh test` |
| El servicio de pantalla bloqueada (Swift) | `python3 native/locked-use/prepare.py && swift test --package-path native/locked-use` |
| El núcleo de firmas del iPhone (Swift, contrastado con Node) | `npm run test:secure -w mobile` |

Las pruebas cubren servidor, interfaz y escritorio, además de Swift y Go. Algunas pruebas se
saltan hasta que compilas los componentes nativos que necesitan. Clona el repositorio en algún sitio de tu carpeta
personal, no bajo `/tmp`: algunas pruebas de la caja comprueban que se rechaza escribir junto al código, y la caja
siempre deja escribir en las carpetas temporales.

Con un modelo real: `FARO_EVAL_KEY_FILE=<archivo con la llave> node server/test/eval-conversada.ts` mide si pregunta en
el momento justo, obedece «enséñamelo antes» y pide el dinero por adelantado, sin tocar tu Mac ni tu correo. Usa
`deepseek-flash` de DeepSeek, salvo que le pongas detrás un proveedor y un modelo
(`… eval-conversada.ts openai <modelo>`); entonces el archivo lleva la llave de ese proveedor. Sin el archivo toma
`DEEPSEEK_API_KEY`.
`node server/test/smoke-providers.ts <proveedor> <modelo>` comprueba el adaptador de un proveedor y su caché con
`<PROVEEDOR>_API_KEY`.

Contra el servidor de desarrollo de arriba, con los mismos `FARO_ADMIN_TOKEN` y `FARO_STRONG_TOKEN` en el entorno:
`node server/test/e2e-security.ts` (los límites de la API), `node server/test/e2e-queue.ts` (la cola y «Detener») y
`node server/test/e2e-chat.ts "<mensaje>"`.

**Faro con una semana inventada.** `npm run demo es` abre el Faro de verdad en tu navegador, con una semana inventada, un
modelo de guion y una web inventada (`scripts/demo`). No necesita modelo ni clave, no pregunta nada a nadie de fuera de tu
ordenador, y sus datos son una carpeta temporal que se quita al cerrarla. La página se recarga cuando guardas un cambio,
así que también es un buen sitio para trabajar en la interfaz. `npm run demo en` la abre en inglés.

**Las imágenes del README** son esa misma muestra, fotografiada en ventanas ocultas por `npm run pictures`
(`scripts/pictures`): en los dos idiomas, de día y de noche, en `.github/media/`. Necesita una Mac y tarda unos minutos.
Para repetir una sola, di su álbum y su nombre: `npm run pictures es chat`. Mira lo que hizo antes de guardarlo.

Los pull requests son bienvenidos. Lee antes [`CONTRIBUTING.md`](../CONTRIBUTING.md).

## Agent Reach en la base

La app para Mac, el servidor independiente de macOS, la imagen Docker y el paquete Debian incluyen Agent Reach 1.6.1 en `server/agent-reach`, que encuentra los vídeos de YouTube y lee sus subtítulos. Los clientes móviles usan la base emparejada. Para preparar el mismo entorno en un checkout de desarrollo, ejecuta desde la raíz del repositorio:

```sh
python3 server/scripts/provision-agent-reach.py server/agent-reach
```

La compilación descarga CPython y las ruedas de Python fijadas para la arquitectura, comprueba cada SHA-256 y realiza la instalación sin red en un directorio que se puede mover. El ejecutable es `server/agent-reach/bin/agent-reach`. Le acompañan su intérprete, certificados de confianza, manifiesto de distribuciones y licencias. Las búsquedas ordinarias nunca instalan software. La variable `FARO_DISABLE_CLI_SEARCH=1` apaga la búsqueda en la web de la base. [Versión oficial](https://github.com/Panniantong/Agent-Reach/releases/tag/v1.6.1)
