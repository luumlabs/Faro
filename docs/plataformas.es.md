<p align="right"><a href="plataformas.md">English</a> · <b>Español</b></p>

# Faro en Linux, servidores y móviles

Faro vive en un ordenador tuyo, su base. Allí se quedan tus conversaciones, tus archivos y tus ajustes, y allí trabaja. Tu móvil o tu tableta
se empareja con la base por tu propia red privada de Tailscale: la base enseña un código y tú lo escaneas o lo pegas.

| Base | Dónde puede trabajar Faro |
| --- | --- |
| [La app de la Mac](../README.es.md#empieza) | Las apps de tu Mac y el navegador propio de Faro |
| [Un ordenador con Debian o Ubuntu](#instalar-faro-server-en-debian) | [Un escritorio propio](#un-escritorio-para-faro) o [un monitor que compartes](#compartir-un-monitor) |
| [Un contenedor](#iniciar-la-base-con-docker-compose) | Un escritorio propio |
| [Una Mac sin la app](#faro-server-desde-la-terminal-de-una-mac) | Un escritorio en otro ordenador |

## Instalar Faro Server en Debian

Funciona en Debian 12, en Ubuntu 24.04 y en versiones posteriores, con monitor o sin él. El paquete trae su propio Node y el túnel privado.

1. Descarga `faro-server` de la [última versión](https://github.com/luumlabs/Faro/releases/latest) y
   [comprueba el archivo](security-model.es.md#verifica-una-descarga-de-faro). `dpkg --print-architecture` te dice cuál es el tuyo, `amd64` o
   `arm64`.
2. Abre una terminal en la carpeta donde lo guardaste, con la cuenta que será dueña de Faro. Instálalo y entra en el grupo de su caja de
   seguridad:

   ```sh
   sudo apt install ./faro-server_*_"$(dpkg --print-architecture)".deb
   sudo usermod -aG faro-sandbox "$(id -un)"
   ```

3. Cierra todas tus sesiones y vuelve a entrar, para que tu cuenta reciba el grupo. Si sus servicios siguen en marcha cuando no estás, ejecuta
   antes `sudo systemctl restart "user@$(id -u).service"`, que los reinicia todos.
4. Inicia Faro:

   ```sh
   systemctl --user daemon-reload
   systemctl --user enable --now faro-server.service
   faro-server status
   ```

5. Abre en un navegador el `authURL` que aparece y entra en Tailscale. Cuando `faro-server status` diga `running`, ejecuta
   `faro-server pair` y escanea el código con el móvil. Si el ordenador tiene monitor, también puedes hacerlo desde
   [una ventana](#la-ventana-base-faro).

Los plugins, los conectores que se ejecutan en la base y los vídeos de YouTube necesitan esa caja. Mete en el grupo solo a la cuenta que ejecuta
Faro: quien está en él puede crear los espacios de nombres de usuario que Ubuntu restringe.

### Después

- **Que arranque con el ordenador**, antes de que nadie entre: `sudo loginctl enable-linger "$USER"`.
- **El puerto 47820 está ocupado.** Faro se queda parado. Libéralo, o ejecuta `systemctl --user edit faro-server.service` y añade
  `Environment=FARO_PORT=47830` debajo de `[Service]` para usar otro. Después reinícialo. Si registraste en algún servicio una dirección de
  acceso con el puerto de antes, cámbiala también allí.
- **Reiniciarlo**: `systemctl --user restart faro-server.service`. También se reinicia solo si falla tres comprobaciones seguidas, una por
  minuto. `journalctl --user -u faro-server.service` cuenta qué ha pasado.
- **Actualizar.** Instala el paquete nuevo, ejecuta `systemctl --user daemon-reload` y reinícialo.
- **Desinstalar.** Ejecuta antes `systemctl --user disable --now faro-server.service`. Tus datos se quedan en tu carpeta personal.
- **Idioma y región.** Con *Ajustes › Tú › Idioma* en *Automático*, Faro los toma del sistema. Si los cambias allí, reinícialo.
- **Tus datos y su clave.** Los datos se guardan en `$XDG_DATA_HOME/faro` (por defecto `~/.local/share/faro`). La clave de las credenciales
  cifradas se guarda en `$XDG_CONFIG_HOME/faro/server.key` (por defecto `~/.config/faro/server.key`). Guarda una copia privada de la clave
  separada de la copia de los datos. Puedes suministrar una clave existente de 32 bytes mediante `FARO_SERVER_KEY_FILE`.
- **Debian 13 en ARM64.** La caja no arranca con su kernel de nube, `6.12.121+deb13-cloud-arm64`. Faro funciona, pero sin lo que necesita la
  caja. Sí arranca con `7.3.4+deb13-cloud-arm64`, del paquete `linux-image-cloud-arm64` de
  [Debian Backports](https://backports.debian.org/Instructions/).

## La ventana Base Faro

Si el ordenador tiene monitor, puedes chatear en él y emparejar tus dispositivos sin una terminal. Descarga también `faro-base-desktop`, de la
misma versión que `faro-server`, e instala los dos:

```sh
arch=$(dpkg --print-architecture)
sudo apt install ./faro-server_*_"$arch".deb ./faro-base-desktop_*_"$arch".deb
```

Entra en el grupo y vuelve a iniciar sesión, como [más arriba](#instalar-faro-server-en-debian), y después:

1. Abre **Base Faro** en el menú de aplicaciones y elige **Iniciar Faro al abrir sesión**. Faro sigue en marcha cuando cierras la ventana.
2. **Abrir Faro** abre el chat. La primera vez eliges con qué modelo piensa. Para esto no necesitas Tailscale.
3. Para usar Faro desde el móvil, elige **Conectar con Tailscale** y entra con la misma cuenta que en el móvil. Después elige
   **Conectar un dispositivo** y escanea el código.
4. **Quitar**, junto al nombre de un dispositivo, le retira el acceso.

Los pasos que necesitan comprobar que eres tú se aprueban desde un móvil o una tableta emparejados.

### Compartir un monitor

En una sesión Wayland, Faro puede trabajar en un monitor del ordenador.

1. En **Base Faro**, elige **Compartir esta pantalla** y permite el control remoto en el diálogo del sistema. Si tienes varios monitores, elige
   uno: GNOME te lo pregunta en ese diálogo, y Plasma, en una ventana de Faro.
2. En el móvil, abre **Escritorio de trabajo** en un chat. Con **Tomar el control** usas tú el monitor, y con **Dar el control a Faro** lo usa
   Faro en ese chat.
3. Para terminar, elige **Dejar de compartir** o cierra Base Faro. Si cambias tus monitores, comparte otra vez.

Para pegar texto, Faro usa el portapapeles del ordenador y sustituye lo que hubiera en él. Marca **Pegar en una terminal** si la app pega con
Ctrl+Mayús+V.

## Iniciar la base con Docker Compose

Desde la raíz del repositorio:

```sh
docker compose -f server/deploy/compose.yaml up --build -d
docker compose -f server/deploy/compose.yaml exec faro faro-server status
docker compose -f server/deploy/compose.yaml exec faro faro-server pair
```

`status` enseña el enlace para entrar en Tailscale. Ábrelo antes de pedir un código con `pair`.

- **Detenerla**: `docker compose -f server/deploy/compose.yaml down`. Tus datos y la clave de sus credenciales se quedan en dos volúmenes, por
  separado.
- **Lo que no puede hacer.** Los plugins, los conectores que se ejecutan en la base, los vídeos de YouTube y el dictado en la propia base
  necesitan el [paquete de Debian](#instalar-faro-server-en-debian).
- **Zona horaria.** Es la de tu ordenador, o la de tu teléfono cuando su app va en otra hora. Si tu motor no tiene `/etc/localtime`, quita
  ese montaje del archivo y pon la zona en `TZ`, por ejemplo `Europe/Madrid`.
- **Idioma y región.** Vienen de la terminal donde ejecutas Compose. Si los cambias, ejecuta otra vez `up -d`.

### Modelos en el ordenador que ejecuta Docker

Faro busca allí Ollama (puerto 11434), LM Studio (1234), oMLX o Splash (8000) y llama.cpp (8080 o 9931). Lo que encuentra aparece en
*Ajustes › Modelo de IA*. Con el servidor de modelos en marcha, esto comprueba que Faro llega a Ollama:

```sh
docker compose -f server/deploy/compose.yaml exec faro node -e "fetch('http://host.docker.internal:11434/api/tags').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
```

`200` quiere decir que sí. Para LM Studio, escribe `1234/v1/models` en lugar de `11434/api/tags`.

En Linux con Docker Engine, si no les dices otra cosa, estos servidores solo escuchan en `127.0.0.1`, y el contenedor no puede llegar a ellos
allí. Haz que escuchen en la dirección del puente de Docker, a menudo `172.17.0.1`. `ip -4 addr show docker0` te dice la tuya.

- **LM Studio**: `lms server start --bind 172.17.0.1 --port 1234`.
- **llama.cpp**: inicia `llama-server` con `--host 172.17.0.1`.
- **Ollama**, instalado como servicio: ejecuta `sudo systemctl edit ollama.service`, añade las líneas de abajo con tu dirección y después
  ejecuta `sudo systemctl daemon-reload` y `sudo systemctl restart ollama`. Desde entonces, sus comandos también necesitan la dirección:
  `OLLAMA_HOST=http://172.17.0.1:11434 ollama list`.

```ini
[Unit]
After=docker.service

[Service]
Environment="OLLAMA_HOST=172.17.0.1:11434"
```

Faro se conecta a ellos sin clave, y cualquier otro contenedor también puede. Si abres el puerto en tu cortafuegos, ábrelo solo para la red de
Faro.

## Un escritorio para Faro

Una base puede tener un **escritorio de trabajo**, aunque no tenga monitor: un escritorio Linux con editor, gestor de archivos y terminal. Está
aislado: no tiene red ni ve tus archivos o las claves de Faro. Sus propios archivos se conservan cuando lo detienes. La base que lo tiene lo usa
en lugar de un monitor que compartas.

**Si la base está en un contenedor**, inicia los dos juntos:

```sh
desktop_compose() { docker compose -f server/deploy/compose.yaml -f server/deploy/compose.desktop.yaml "$@"; }
desktop_compose up --build -d
desktop_compose exec faro faro-server status
desktop_compose exec faro faro-server desktop status
```

**Si instalaste el paquete de Debian**, inicia el escritorio con Docker desde la raíz del repositorio, con la cuenta que ejecuta Faro:

```sh
export FARO_DESKTOP_UID="$(id -u)" FARO_DESKTOP_GID="$(id -g)"
export FARO_DESKTOP_DIR="$HOME/.local/share/faro-desktop"
install -d -m 700 "$FARO_DESKTOP_DIR" "$FARO_DESKTOP_DIR/control" "$FARO_DESKTOP_DIR/home"
docker compose -f server/deploy/desktop.host.yaml up --build -d
systemctl --user edit faro-server.service
```

Añade estas líneas al servicio y después ejecuta `systemctl --user restart faro-server.service` y `faro-server desktop status`:

```ini
[Service]
Environment=FARO_DESKTOP_SOCKET=%h/.local/share/faro-desktop/control/control.sock
```

**Para usarlo**, abre **Escritorio de trabajo** en un chat desde el móvil. Con **Tomar el control** tocas y escribes tú, y con
**Dar el control a Faro** trabaja él mientras miras. Solo lo tiene un chat a la vez. Si tienes el control y lo dejas 15 minutos, vuelve a quedar
libre.

**Desde una terminal**, `faro-server desktop take` recupera el control. Un programa tuyo también puede usar el escritorio:

- `faro-server desktop observe imagen.jpg` guarda lo que hay en la pantalla y te da su `session` y su `frame`.
- `faro-server desktop act` lee una acción en JSON, con ese `session`, ese `frame`, un `id` que no hayas usado y un `action` como
  `{"kind":"open","app":"editor"}`. Vuelve a observar después de cada una.
- En un contenedor, escribe antes `desktop_compose exec -T faro`. Sin el nombre de un archivo, la imagen viene en la respuesta, en `image`.

<a id="faro-server-desde-la-terminal-de-un-mac"></a>

## Faro Server desde la terminal de una Mac

Es la base para una Mac con Apple silicon donde no quieres la app. No usa las apps de la Mac ni un navegador. Haz el paquete a partir de un
`Faro.app`, descargado o [compilado por ti](building.es.md#para-el-día-a-día):

```sh
server/deploy/macos/package.sh /Applications/Faro.app Faro-Server-macOS-arm64.tar.gz
mkdir -p "$HOME/Applications"
tar -xzf Faro-Server-macOS-arm64.tar.gz -C "$HOME/Applications"
"$HOME/Applications/FaroServer/bin/faro-server" serve
```

En otra terminal, ejecuta `"$HOME/Applications/FaroServer/bin/faro-server" status`, abre el enlace de Tailscale y entra. El mismo comando con
`pair` enseña el código.

- **Tus datos** están en `~/Library/Application Support/Faro Server/data`, su clave en `~/.config/faro/server.key` y su trabajo en
  `~/Faro Server/Work`, aparte de los de la app. Guarda copias privadas de la clave y de los datos por separado.
- **El puerto** es siempre el que recibió la primera vez. Si lo tiene otra app, Faro usa uno temporal hasta que vuelva a arrancar. Para elegirlo
  tú, ejecuta `export FARO_PORT=47830` antes de `serve` y antes de las líneas de abajo.

**Para que arranque cuando inicias sesión**, detenlo con Ctrl+C y ejecuta:

```sh
cli="$HOME/Applications/FaroServer/bin/faro-server"
job="$HOME/Library/LaunchAgents/com.luumlabs.faro.server.plist"
mkdir -p "$HOME/Library/LaunchAgents"
"$cli" launchd-plist > "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
"$cli" status
```

Deja la carpeta en `~/Applications`: desde Documentos, puede que macOS no la deje arrancar sola. Para quitarlo, ejecuta
`launchctl bootout "gui/$(id -u)/com.luumlabs.faro.server"` y retira ese archivo.

**Para que arranque antes de que nadie entre**, en una Mac solo para Faro, pon la carpeta donde se pueda leer cuando la Mac arranca y ejecuta su
`launchd-plist --system` con la cuenta que será dueña de Faro. Guarda el resultado como `/Library/LaunchDaemons/com.luumlabs.faro.server.plist`, con
`root:wheel` como dueño y modo `0644`, y cárgalo con `sudo launchctl bootstrap system` y esa ruta. Usa una de las dos formas, no las dos.

### Darle un escritorio Linux

En el ordenador con Linux, inicia [el escritorio](#un-escritorio-para-faro) como para el paquete de Debian, hasta la línea de
`desktop.host.yaml`. Desde la Mac, abre un túnel SSH hasta él, con tu cuenta, tu ruta y tu ordenador:

```sh
install -d -m 700 "$HOME/.faro-sockets"
ssh -N -o ExitOnForwardFailure=yes -L "$HOME/.faro-sockets/linux.sock:/home/usuario/.local/share/faro-desktop/control/control.sock" mi-vm-linux
```

Déjalo abierto. En otra terminal, ejecuta `export FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/linux.sock"` antes de `serve` o antes de
`launchd-plist`. `faro-server desktop status` te dice si se ven.

### Darle una Mac virtual

Esto todavía se está probando. Prepara una Mac virtual solo para Faro con
[terminal-mac](https://github.com/govijr/terminal-mac#one-time-guest-setup), y dentro de ella permite a TerminalMacGuest la grabación de pantalla y
la accesibilidad. Después, con Python 3 y tus dos rutas:

```sh
FARO_RUNTIME="$HOME/Applications/FaroServer"
VM_CLI="$HOME/.local/bin/terminal-mac"
install -d -m 700 "$HOME/.faro-sockets"
"$VM_CLI" up faro --no-view
python3 "$FARO_RUNTIME/faro-guest/macos_guest.py" --terminal-mac "$VM_CLI" \
  --machine faro --socket "$HOME/.faro-sockets/mac.sock"
```

Déjalo en marcha e inicia Faro con `export FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/mac.sock"`. En **Escritorio de trabajo**,
**Buscar una app** abre Spotlight y **Guardar** pulsa ⌘S. Para terminar, detén el puente y ejecuta `terminal-mac stop faro`.

## Ejecutar Faro Server desde el código

En Linux, con la versión de Node de `.nvmrc` y Go 1.27.3 o posterior, desde la raíz del repositorio:

```sh
npm ci
npm run build -w server
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY= native/tsnet/build.sh     # GOPROXY= solo la primera vez, para descargar sus módulos
arch=$(.toolchain/go/bin/go env GOHOSTARCH)
export FARO_TSNET_BIN="$PWD/native/tsnet/bin/linux-$arch/faro-tsnet"
node server/dist/faro-server.js serve
```

Desde otra terminal, `node server/dist/faro-server.js` acepta las mismas palabras que el paquete: `status`, `pair`, `devices` para ver lo que está
emparejado y `revoke <id>` para quitar un dispositivo. Si ya usabas el servidor de desarrollo con credenciales en texto plano, elige otro
`FARO_DATA_DIR` para este servicio.

## Compilar los paquetes

En Debian 12 o posterior, con Docker Buildx. Esto deja el servidor y la ventana en `server/build/deb`:

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target deb --output type=local,dest=server/build/deb -f server/deploy/Dockerfile .
```

Los paquetes que se publican se hacen con `release-deb`. Compila Node 26.15.0 desde su código y añade los avisos legales de lo que contiene:

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target release-deb \
  --output type=local,dest=server/build/release -f server/deploy/Dockerfile .
```

- **Si se queda sin memoria**, añade `--build-arg FARO_NODE_JOBS=2`. Si no dices nada, usa tres trabajos.
- **Para compilar Node una sola vez**, expórtalo con `--target release-node` y `dest=server/build/runtime-$arch`. En las versiones siguientes,
  añade `--build-context release-node=server/build/runtime-$arch` al comando de arriba.
- **Para probar el paquete de la Mac**, ejecuta `python3 server/scripts/test-macos-server.py "$HOME/Applications/FaroServer"`.

### En GitHub

La integración continua compila, instala y prueba los paquetes en las dos arquitecturas, y certifica de dónde salen. Ejecuta esto desde el commit
que quieres publicar, con tu `BRANCH` y tu `RUN_ID`:

```sh
gh workflow run ci.yml --repo luumlabs/faro --ref BRANCH -f release_debian=true
gh run list --repo luumlabs/faro --workflow ci.yml --branch BRANCH --event workflow_dispatch --limit 5
gh run watch RUN_ID --repo luumlabs/faro --exit-status
sha=$(gh run view RUN_ID --repo luumlabs/faro --json headSha --jq .headSha)
test "$sha" = "$(git rev-parse HEAD)" || exit 1
gh run download RUN_ID --repo luumlabs/faro --pattern "Faro-Debian-*-${sha}-release" --dir faro-debian
for arch in amd64 arm64; do
  (
    cd "faro-debian/Faro-Debian-${arch}-${sha}-release" || exit 1
    sha256sum -c SHA256SUMS || exit 1
    for file in ./*.deb; do
      gh attestation verify "$file" --repo luumlabs/faro --source-digest "$sha" \
        --signer-workflow luumlabs/Faro/.github/workflows/ci.yml || exit 1
    done
  ) || exit 1
done
```

GitHub los guarda siete días. Para tomar Node de una versión ya publicada en lugar de compilarlo, añade `-f runtime_tag=vX.Y.Z` a la primera línea.
Publicarlos en una versión es un paso aparte.

## Compilar y verificar Faro en Android

Faro para Android funciona en Android 7.0 o posterior. Por ahora solo se ha probado en emuladores.
[Prepara las herramientas](mobile-source.es.md#android) y, desde la raíz del repositorio:

```sh
npm ci
npm run build:android -w mobile -- debug
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

Abre Faro, entra en Tailscale con la cuenta de tu base y escanea o pega su código. Esta app es `com.faro.mobile.debug` y convive con la publicada,
`com.faro.mobile`.

En Android 7–10 hace falta registrar una biometría fuerte para firmar las aprobaciones. Desde Android 11 también se puede usar el bloqueo de
pantalla. Android Keystore custodia la llave de aprobación y cifra el registro de emparejamiento.

### Firmar una versión

Sube `faroVersionCode` en `mobile/android/gradle.properties` y da tu llave en `FARO_ANDROID_KEYSTORE`, `FARO_ANDROID_KEY_ALIAS`,
`FARO_ANDROID_STORE_PASSWORD` y `FARO_ANDROID_KEY_PASSWORD`. Después:

```sh
npm run build:android -w mobile -- release
python3 mobile/scripts/package-android.py mobile/android/app/build/outputs/apk/release/app-release.apk \
  dist/android --previous /ruta/al/ultimo/Faro-Android.apk
```

- `--previous` es el APK que la gente tiene instalado. Para la primera versión, escribe en su lugar `--first-certificate HUELLA_SHA256`, con la
  huella de tu certificado.
- El script comprueba la firma, la versión y las tres arquitecturas. Deja en una carpeta nueva el APK, `SHA256SUMS` y `RELEASE.md`, con notas en
  los dos idiomas.
- Guarda la llave y una copia de ella en privado. Sin ella no puedes actualizar lo que la gente tiene instalado.

### Probarlo con una base Linux

Con un APK de pruebas instalado y sin emparejar en un emulador desechable, y una base de prueba a la que llegues por SSH:

```sh
python3 mobile/scripts/test-android-linux.py HOST emulator-PUERTO --ssh-config CONFIG_SSH --check-approval
```

Los empareja y aprueba un paso, con el PIN del emulador en `FARO_QA_EMULATOR_PIN`. Con `--base-window --restart-base` usa la ventana Base Faro y
reinicia el servidor a la mitad. Con `--check-notices` prueba también los botones de los avisos.
