<p align="right"><a href="plataformas.md">English</a> · <b>Español</b></p>

# Faro en Linux, servidores y móviles

Faro necesita una base: el ordenador que guarda tus conversaciones, archivos, ajustes, permisos y copias, y que hace el trabajo. Tu móvil o tu tableta se empareja con ella por tu propia red privada de Tailscale. Una base también puede ofrecer un **escritorio de trabajo**: una sesión gráfica donde Faro puede trabajar, en el mismo equipo o en un invitado aislado, incluso en una máquina sin monitor.

| Base | Dónde actúa Faro | Qué se empareja con ella |
| --- | --- | --- |
| La app de la Mac | Tu Mac: sus apps, en segundo plano, y el navegador propio de Faro. | iPhone, iPad y Android |
| Faro Server desde la terminal de una Mac | Un escritorio de trabajo Linux al que se llega por SSH, o un invitado macOS en una máquina virtual, que todavía se está probando. | iPhone, iPad y Android |
| Un PC Debian con escritorio | Un escritorio Linux aislado, o un monitor que compartes desde el PC. También puedes conversar en la ventana **Base Faro**. | iPhone, iPad y Android |
| Un servidor Debian o un contenedor | Un escritorio Linux aislado con pantalla virtual. | iPhone, iPad y Android |

Un iPhone, un iPad o un Android se empareja igual con cualquiera de estas bases: la base enseña un código y tú lo escaneas o lo pegas en la app. Faro para Android solo se ha probado en emuladores, por ahora: faltan las pruebas en móviles Android de verdad. Windows podría llegar más adelante como invitado de trabajo.

<a id="faro-server-desde-la-terminal-de-un-mac"></a>

## Faro Server desde la terminal de una Mac

En una Mac con Apple silicon, el paquete independiente incluye Node, SQLite y el túnel privado de Faro. Para crear el archivo a partir de un `Faro.app` que compilaste y firmaste, ejecuta `server/deploy/macos/package.sh /ruta/a/Faro.app Faro-Server-macOS-arm64.tar.gz`. Extrae la carpeta en `~/Applications`. Si dejas el ejecutable en Documentos, macOS puede impedir que `launchd` lo abra aunque funcione desde la terminal.

```sh
mkdir -p "$HOME/Applications"
tar -xzf Faro-Server-macOS-arm64.tar.gz -C "$HOME/Applications"
"$HOME/Applications/FaroServer/bin/faro-server" serve
```

En otra terminal ejecuta `"$HOME/Applications/FaroServer/bin/faro-server" status`. Abre el enlace de Tailscale que muestra y, tras iniciar sesión, ejecuta el mismo comando con `pair` para ver el QR. Un iPhone, iPad o Android de la misma red privada puede emparejarse. La base se anuncia como `faro-mac-server` y usa un puerto local disponible. Guarda su identidad y sus chats en `~/Library/Application Support/Faro Server/data`, su clave en `~/.config/faro/server.key` y los archivos de trabajo en `~/Faro Server/Work`. Guarda copias privadas de la clave y de los datos por separado. Faro.app puede seguir usando su propia base.

Faro Server recuerda el puerto local que recibió en su primer arranque. Si otra aplicación lo ocupa, la base sigue accesible en un puerto temporal y recupera el habitual al reiniciarse cuando ya esté libre. Si un proveedor exige una dirección OAuth fija también durante esos conflictos, puedes reservar un puerto para esta base. Por ejemplo, ejecuta `export FARO_PORT=47830` antes de `serve` o antes de generar el archivo de launchd que se muestra a continuación. El archivo guarda ese puerto para los siguientes arranques. Copia en el servicio la dirección que muestre Faro en **Ajustes › Conexiones**.

Para iniciar Faro al entrar en tu sesión, detén primero la ejecución en primer plano con Ctrl+C. Con la misma cuenta que usaste para emparejar el móvil, ejecuta lo siguiente.

```sh
cli="$HOME/Applications/FaroServer/bin/faro-server"
job="$HOME/Library/LaunchAgents/com.luumlabs.faro.server.plist"
mkdir -p "$HOME/Library/LaunchAgents"
"$cli" launchd-plist > "$job"
launchctl bootstrap "gui/$(id -u)" "$job"
"$cli" status
```

Para descargar el servicio de la sesión usa `launchctl bootout "gui/$(id -u)/com.luumlabs.faro.server"`. Para quitar también el inicio en sesiones posteriores, retira su plist de `~/Library/LaunchAgents`. En una Mac dedicada, `launchd-plist --system` genera un LaunchDaemon con el usuario actual como propietario del proceso. Un administrador puede instalar el paquete en una ruta estable accesible al arrancar, generar el plist como la cuenta de servicio desde esa ruta, instalarlo como `root:wheel` con modo `0644` en `/Library/LaunchDaemons` y cargarlo con `sudo launchctl bootstrap system /Library/LaunchDaemons/com.luumlabs.faro.server.plist`. Usa una sola modalidad por base. [Servicios de launchd](https://developer.apple.com/library/archive/documentation/MacOSX/Conceptual/BPSystemStartup/Chapters/CreatingLaunchdJobs.html)

En el invitado Linux, sigue los pasos de [Añadir el escritorio al paquete Debian](#añadir-el-escritorio-al-paquete-debian) hasta el comando que inicia `desktop.host.yaml`. Así el socket queda disponible en el invitado en `$FARO_DESKTOP_DIR/control/control.sock`. En la terminal de la Mac, abre un túnel SSH hasta ese socket. Sustituye el alias y la ruta absoluta de ejemplo por los de la cuenta que inició el escritorio. El directorio local debe ser privado y el socket debe tener un nombre nuevo en él.

```sh
install -d -m 700 "$HOME/.faro-sockets"
ssh -N -o ExitOnForwardFailure=yes -L "$HOME/.faro-sockets/linux.sock:/home/usuario/.local/share/faro-desktop/control/control.sock" mi-vm-linux
```

En otra terminal exporta `FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/linux.sock"` antes de `serve` o de generar el plist. Verifica la sesión con `faro-server desktop status` usando la ruta del ejecutable anterior. El túnel tiene que seguir activo mientras usas el escritorio. El invitado recibe las acciones que autorizas desde el móvil o el chat.

### Un escritorio macOS dentro de una VM

Esta configuración todavía se está probando. En Apple silicon, Faro Server puede conectarse a una Mac virtual de **terminal-mac** mediante un socket Unix privado en el anfitrión. Prepara un invitado dedicado con el asistente del proyecto. Dentro de la VM, abre TerminalMacGuest y concédele grabación de pantalla y accesibilidad. Si cierras sesión o retiras el permiso, Faro deja de recibir imágenes y libera el control. Para iniciar el puente se necesita Python 3 y la ruta al ejecutable de terminal-mac. [Preparación del invitado](https://github.com/govijr/terminal-mac#one-time-guest-setup)

```sh
# En la Mac anfitriona. Sustituye las dos rutas por las de tu instalación.
FARO_RUNTIME="$HOME/Applications/FaroServer"
VM_CLI="$HOME/.local/bin/terminal-mac"
install -d -m 700 "$HOME/.faro-sockets"
"$VM_CLI" up faro --no-view
python3 "$FARO_RUNTIME/faro-guest/macos_guest.py" --terminal-mac "$VM_CLI" \
  --machine faro --socket "$HOME/.faro-sockets/mac.sock"
```

Con el puente en marcha, exporta `FARO_DESKTOP_SOCKET="$HOME/.faro-sockets/mac.sock"` antes de arrancar Faro Server o generar su servicio launchd. Si ya está en ejecución, reinícialo con esa configuración. Desde el móvil emparejado, abre **Escritorio de trabajo**, toma el control y pulsa **Buscar una app** para abrir Spotlight en el invitado. **Guardar** envía ⌘S. Puedes devolverle el control a Faro desde el mismo chat. Para cerrar el escritorio, termina el puente y ejecuta `terminal-mac stop faro`.

Mientras faltan los permisos del invitado, Faro muestra un mensaje de configuración y ninguna imagen. Ver el invitado, escribir en él y ceder el control desde un móvil emparejado, una vez que el invitado tiene sus permisos, está aún por comprobar. `python3 server/scripts/test-macos-guest.py` ejecuta las pruebas de protocolo de la cesión, los reintentos y las capturas antiguas.

### Comprobar el paquete para la Mac

Para comprobar el paquete, ejecuta `python3 server/scripts/test-macos-server.py "$HOME/Applications/FaroServer"`. Inicia un servicio temporal de launchd, devuelve un inicio de sesión de ChatGPT cancelado al puerto local desde el que Faro lo empezó, interrumpe la creación de la clave, fuerza el cierre del proceso y comprueba que la base recupera su identidad, su clave y la vuelta desde el navegador.

## Instalar Faro Server en Debian

Ejecuta `dpkg --print-architecture` en el servidor para saber si es `amd64` o `arm64`. Descarga `faro-server` para esa arquitectura de la [última versión](https://github.com/luumlabs/Faro/releases/latest), con `faro-base-desktop` si el equipo tiene escritorio, y [comprueba los archivos](security-model.es.md#verifica-una-descarga-de-faro). También puedes [compilar los paquetes desde el código fuente](#compilar-los-paquetes-desde-el-código-fuente). Abre una terminal en una carpeta que contenga solo paquetes de una misma versión. Ejecuta estos comandos desde la cuenta que será dueña de la base. El paquete incluye Node y el túnel privado.

```sh
arch=$(dpkg --print-architecture)
sudo apt install ./faro-server_*_"$arch".deb
sudo usermod -aG faro-sandbox "$(id -un)"
```

El paquete habilita un socket del sistema accesible solo para el grupo. En Ubuntu crea un espacio de nombres privado para cada ejecución en la caja. El servicio Faro Server sigue ejecutándose con tu cuenta. Concede el grupo solo a la cuenta que ejecuta Faro. Cualquier miembro puede obtener cuando quiera un espacio de nombres de usuario con todas las capacidades dentro de él, así que en la práctica su cuenta queda exenta de la restricción de Ubuntu sobre los espacios de nombres de usuario sin privilegios. Cierra todas las sesiones y vuelve a entrar para que el gestor de usuario de systemd reciba el grupo. Si el gestor permanece activo entre sesiones, ejecuta primero `sudo systemctl restart "user@$(id -u).service"`. Esto reinicia todos los servicios de esa cuenta. Inicia Faro desde la nueva sesión.

```sh
systemctl --user daemon-reload
systemctl --user enable --now faro-server.service
faro-server status
```

En Debian 13 arm64, la caja de seguridad de Faro necesita que AppArmor comunique la etiqueta de seguridad del cliente mediante `SO_PEERSEC` en un socket Unix de flujo. El kernel de nube de la distribución, `6.12.121+deb13-cloud-arm64`, devolvió `ENOPROTOOPT` incluso con la cuenta en el grupo y los cuatro perfiles de Faro en modo de cumplimiento. La base sigue funcionando. Los plugins, los conectores stdio locales y el lector de vídeos de YouTube quedan inactivos. Comprueba la base con `faro-server health` y el proveedor con `sudo journalctl -b -u 'faro-sandbox@*'`. Si el proveedor no puede comprobar la etiqueta, registra `unrecognized sandbox namespace client`.

En una VM arm64, arrancar el kernel oficial `7.3.4+deb13-cloud-arm64` de `trixie-backports` permitió completar la prueba interna de la caja con el mismo paquete de Faro y los cuatro perfiles en modo de cumplimiento. Un conector local alcanzó el servicio de prueba permitido y una cuenta ajena al grupo siguió sin acceso. En ese kernel, `sudo cat /sys/kernel/security/apparmor/features/network_v9/af_unix` devolvió `yes`. Si administras el equipo, elige el paquete de kernel de Debian Backports correspondiente al hardware y planifica un reinicio. La VM usó `linux-image-cloud-arm64`. [Instrucciones de Debian Backports](https://backports.debian.org/Instructions/) · [Kernel de nube para Debian arm64](https://packages.debian.org/trixie-backports/linux-image-cloud-arm64)

Si la red aparece como `starting`, vuelve a ejecutar `faro-server status` cuando haya arrancado el túnel. Abre en un navegador el enlace `authURL` cuando te pida iniciar sesión. Cuando el estado de la red sea `running`, ejecuta `faro-server pair` en la terminal y escanea el QR desde Faro Mobile. El comando también muestra un código que puedes pegar en la app. Para que la base arranque antes de que alguien inicie sesión, un administrador puede ejecutar `sudo loginctl enable-linger "$USER"`. Tras actualizar, ejecuta `systemctl --user daemon-reload` y `systemctl --user restart faro-server.service`. Antes de desinstalar, usa `systemctl --user disable --now faro-server.service`. Si la base deja de responder a tres comprobaciones seguidas (una por minuto), se reinicia sola. Los datos y la clave se guardan en el directorio personal del propietario.

Si el puerto local (47820 por defecto) está ocupado, el servicio permanece detenido. Consulta el número de puerto con `journalctl --user -u faro-server.service`. Libera ese puerto o ejecuta `systemctl --user edit faro-server.service` y añade `Environment=FARO_PORT=47830` bajo `[Service]` para elegir otro. Ejecuta `systemctl --user restart faro-server.service`. Si cambiaste el puerto, actualiza las direcciones de redirección OAuth que registraste con el puerto anterior.

Con **Ajustes › Tú › Idioma › Automático**, la base usa los idiomas de su entorno Linux y, para fechas y números, la región de la primera variable que tenga valor entre `LC_ALL`, `LC_TIME` y `LANG`. Si eliges español o inglés en Faro, esa elección se aplica también al móvil emparejado. La configuración de Compose incluida toma el idioma y la región del entorno desde el que la ejecutas. Para aplicar un cambio de entorno, reinicia el servicio de usuario en Debian o vuelve a ejecutar `docker compose up -d` con tu archivo de Compose.

### Compilar los paquetes desde el código fuente

Desde la raíz del repositorio, en Debian 12 o posterior con Docker Buildx, este comando genera los dos paquetes en `server/build/deb`.

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target deb --output type=local,dest=server/build/deb -f server/deploy/Dockerfile .
```

Para un paquete que vayas a publicar, usa el objetivo `release-deb`. Compila Node 26.15.0 desde la fuente verificada para esa arquitectura, comprueba el ABI de SQLite e instala las atribuciones de OpenSSL en `/opt/faro/OPENSSL-NOTICE`, junto a `Node-LICENSE`. El objetivo `deb` produce un paquete de desarrollo con el binario oficial de Node.js verificado mediante el SHA-256 de la distribución. Las dos variantes tienen versiones de Debian distintas. Ambas instalan el conversor de imágenes de Debian para que el chat pueda leer las fotos HEIC y HEIF de un móvil. El `Node-LICENSE` que las acompaña conserva la licencia original de Node y los avisos de sus módulos JavaScript. Al empaquetar se comprueba que las direcciones trasladadas solo aparezcan en los avisos.

```sh
arch=$(dpkg --print-architecture)
docker buildx build --platform "linux/$arch" --target release-deb \
  --output type=local,dest=server/build/release -f server/deploy/Dockerfile .
```

La primera compilación de Node usa tres trabajos en paralelo. `--build-arg FARO_NODE_JOBS=2` reduce el uso de memoria. Para reutilizar el mismo runtime entre versiones de Faro, exporta el objetivo `release-node` con `--output type=local,dest=server/build/runtime-$arch` y pasa `--build-context release-node=server/build/runtime-$arch` al construir `release-deb`. El empaquetador vuelve a comprobar la arquitectura, la versión y los avisos.

### Compilar y verificar los paquetes Debian de distribución en GitHub

La persona que prepara la entrega puede iniciar CI en la rama que contiene los cambios. Los trabajos nativos de Linux AMD64 y ARM64 compilan Node con `release-deb` desde la fuente con hash fijado. Cada uno comprueba los recursos disponibles, instala los paquetes de servidor y escritorio, verifica el runtime instalado y prueba la recuperación con systemd y el chat GTK/WebKit. Cuando pasan ambas arquitecturas, un trabajo separado firma la atestación de los cuatro paquetes.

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

Si una versión anterior ya publicó el paquete de servidor atestado, puedes indicar su etiqueta con `-f runtime_tag=vX.Y.Z` en ese mismo comando. El trabajo compara la receta y comprueba el SHA-256, la atestación del flujo oficial de la rama `main` y su commit antes de recuperar únicamente Node y sus dos avisos. Los paquetes de Faro se vuelven a compilar, instalar, probar y atestar para el commit nuevo en ambas arquitecturas. Un fallo detiene esa compilación. Omite `runtime_tag` para compilar Node desde la fuente.

Ejecuta los comandos desde el checkout en el commit que quieres entregar y sustituye `BRANCH` y `RUN_ID` por la rama y la ejecución elegidas. GitHub conserva estas descargas durante siete días. La publicación en GitHub Releases requiere una acción posterior de quien prepara la entrega.

## Emparejar desde el escritorio Debian

En un PC con escritorio puedes instalar la ventana **Base Faro** junto al servidor. Desde la carpeta que contiene los paquetes de esta versión, ejecuta:

```sh
sudo apt install ./faro-server_*_"$(dpkg --print-architecture)".deb ./faro-base-desktop_*_"$(dpkg --print-architecture)".deb
```

Antes de abrir Faro Base por primera vez, completa los pasos del grupo de la caja y del nuevo inicio de sesión en [Instalar Faro Server en Debian](#instalar-faro-server-en-debian).

1. Abre **Base Faro** en el menú de aplicaciones y pulsa **Iniciar Faro al abrir sesión**. El servicio de tu cuenta mantiene la base encendida aunque cierres la ventana.
2. Para conversar en el PC, pulsa **Abrir Faro**. La primera vez, elige el modelo que usará tu base. El chat local funciona antes de iniciar sesión en Tailscale. Para usar Faro desde un móvil, pulsa **Conectar con Tailscale** e inicia sesión con la misma cuenta que en tu iPhone, iPad o Android. La ventana detecta cuándo está lista la red.
3. Pulsa **Vincular un dispositivo** y escanea el QR desde Faro Mobile. También puedes copiar el código y pegarlo en el móvil. La ventana oculta el QR cuando caduca o detecta un dispositivo recién vinculado.
4. Para retirar el acceso, pulsa **Quitar** junto al nombre del dispositivo y confirma. El chat sigue en tu PC.

La ventana de chat carga la misma interfaz que el móvil, desde los archivos instalados en el PC, y conserva tu borrador mientras se reinicia su base. Los pasos que necesitan comprobar que eres tú se aprueban desde un móvil o una tableta emparejados.

La ventana local funciona en X11 y Wayland. En un escritorio Wayland, instala los dos paquetes Debian. En Ubuntu con AppArmor 4, el paquete de escritorio incluye un perfil para `/usr/bin/faro-base`, que WebKit usa para aislar el chat. Si actualizas una base en marcha, termina el turno actual y ejecuta `systemctl --user daemon-reload` y después `systemctl --user restart faro-server`.

### Compartir un monitor del PC Linux

Para compartir el monitor del PC, abre Base Faro en una sesión Wayland. En X11, la ventana oculta **Compartir esta pantalla**. Puedes seguir conversando y vinculando dispositivos.

1. Abre **Base Faro** en el PC y pulsa **Compartir esta pantalla**. Autoriza el control remoto en el diálogo del sistema. En GNOME, elige allí el monitor. En Plasma con varios monitores, Faro muestra una vista previa local de cada uno. Pulsa la pantalla que quieres compartir. Si el escritorio ofrece permiso para pegar texto, al usarlo se sustituye el contenido del portapapeles del PC.
2. En el móvil, abre **Escritorio de trabajo** desde un chat. Elige **Tomar el control** para interactuar tú o **Dar el control a Faro** para cedérselo en ese chat. Los atajos y el texto se envían a la aplicación que tiene el foco. Marca **Pegar en una terminal** si esa aplicación usa Ctrl+Mayús+V.
3. Pulsa **Dejar de compartir** en el PC o cierra Base Faro para terminar. Si cambias la configuración del monitor, vuelve a compartirlo. Un escritorio aislado configurado con `FARO_DESKTOP_SOCKET` tiene prioridad. Las bases sin pantalla pueden usar el escritorio dedicado que se describe más abajo.

Faro comprueba dónde está de verdad el puntero antes de pulsar un botón o desplazar. Para pegar hace falta un portal del escritorio que ofrezca el portapapeles. [Portal de escritorio remoto](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.RemoteDesktop.html) · [Portal del portapapeles](https://flatpak.github.io/xdg-desktop-portal/docs/doc-org.freedesktop.portal.Clipboard.html)

## Ejecutar Faro Server desde el código

Faro Server puede arrancar sin entorno gráfico. En Linux (`amd64` o `arm64`), usa la versión de Node de `.nvmrc` y la de Go de `native/tsnet/go.mod`. El guion que compila el túnel busca Go en `.toolchain/go`. Si falta ese directorio y tienes Go en tu PATH, ejecuta `mkdir -p .toolchain && ln -s "$(go env GOROOT)" .toolchain/go` en la raíz del repositorio. Ejecuta los siguientes comandos desde esa misma raíz.

```sh
npm ci
npm run build -w server
GOPROXY= native/tsnet/build.sh     # la primera vez: descarga los módulos de Go; después compila sin red
arch=$(.toolchain/go/bin/go env GOHOSTARCH)
export FARO_TSNET_BIN="$PWD/native/tsnet/bin/linux-$arch/faro-tsnet"
node server/dist/faro-server.js serve
```

Desde una segunda terminal de la misma cuenta, ejecuta `node server/dist/faro-server.js status` para ver el estado y el enlace de acceso a la red privada. Una vez conectada, `pair` genera el código temporal para el móvil. `devices` muestra los equipos emparejados y `revoke <id>` revoca uno. Estos comandos usan un socket Unix privado. La API HTTP escucha en la dirección de bucle local.

Los datos se guardan en `$XDG_DATA_HOME/faro` (por defecto `~/.local/share/faro`). La clave de las credenciales cifradas se guarda en `$XDG_CONFIG_HOME/faro/server.key` (por defecto `~/.config/faro/server.key`). Guarda una copia privada de la clave separada de la copia de los datos. Puedes suministrar una clave existente de 32 bytes mediante `FARO_SERVER_KEY_FILE`. Si ya usabas el servidor de desarrollo con credenciales en texto plano, elige otro `FARO_DATA_DIR` para este servicio.

### Iniciar la base con Docker Compose

En la imagen estándar de Docker funcionan las búsquedas en la web y en Reddit. Los vídeos de YouTube, los plugins y los conectores stdio locales necesitan la caja de seguridad local del paquete Debian, en un anfitrión compatible o una máquina virtual.

Desde la raíz del repositorio, construye e inicia la imagen con Docker Compose en tu motor de contenedores Linux. Dos volúmenes con nombre guardan por separado los datos del servicio y la clave de las credenciales.

Compose monta `/etc/localtime` del anfitrión Linux en modo de solo lectura y transmite `TZ` si está definida. Las horas de silencio, las rutinas diarias y el comienzo de cada día siguen la zona horaria del anfitrión. Si el motor no dispone de ese archivo, omite ese montaje y pasa la zona del anfitrión mediante `TZ`, por ejemplo `Europe/Madrid`.

```sh
docker compose -f server/deploy/compose.yaml up --build -d
docker compose -f server/deploy/compose.yaml exec faro faro-server status
docker compose -f server/deploy/compose.yaml exec faro faro-server pair
```

El enlace de acceso a la red privada se consulta con `status`. Completa ese paso antes de pedir el código con `pair`. La comprobación de salud indica que el servicio local responde, incluso mientras espera ese inicio de sesión. Para detenerlo conservando los dos volúmenes, usa `docker compose -f server/deploy/compose.yaml down`.

### Usar los modelos del anfitrión de Docker

En el contenedor, Faro busca Ollama (puerto 11434), LM Studio (1234) y oMLX (8000) en el ordenador que ejecuta el contenedor, en `host.docker.internal`. Compose asigna ese nombre al anfitrión con `extra_hosts: host.docker.internal:host-gateway`. Los modelos que encuentra aparecen en *Ajustes › Modelo de IA*, y al elegir uno se guarda esa dirección. Ejecuta esta comprobación con el servidor de modelos en marcha en el anfitrión.

```sh
docker compose -f server/deploy/compose.yaml exec faro node -e "fetch('http://host.docker.internal:11434/api/tags').then(r => console.log(r.status), e => console.log(e.cause?.code ?? e.message))"
```

`200` significa que la base llega a Ollama. Para LM Studio, comprueba `1234/v1/models`. Docker Desktop resuelve `host.docker.internal` hacia el anfitrión por sí solo. Repite la comprobación si cambias la dirección en la que escucha el servidor de modelos.

En Linux con Docker Engine, `host-gateway` es la dirección del puente predeterminado de Docker, `docker0`, a menudo `172.17.0.1`. Si definiste `host-gateway-ip` en la configuración del daemon de Docker, es esa otra dirección. Ollama y LM Studio solo escuchan en `127.0.0.1` por defecto, y el contenedor no llega al `127.0.0.1` del anfitrión. Haz que el servidor escuche en la dirección del puente. Consúltala con `ip -4 addr show docker0`.

Si Ollama está instalado como servicio de systemd, ejecuta `sudo systemctl edit ollama.service` y añade estas líneas con la dirección de tu puente. `After=docker.service` arranca Ollama cuando Docker ya ha creado el puente, así la dirección existe cuando Ollama empieza a escuchar.

```ini
[Unit]
After=docker.service

[Service]
Environment="OLLAMA_HOST=172.17.0.1:11434"
```

Después ejecuta `sudo systemctl daemon-reload` y `sudo systemctl restart ollama`. Los comandos de Ollama en el anfitrión buscan el servidor con la misma variable, así que ejecútalos como `OLLAMA_HOST=http://172.17.0.1:11434 ollama list`. Para LM Studio, inicia su servidor en la dirección del puente y en el puerto 1234, donde Faro lo busca: `lms server start --bind 172.17.0.1 --port 1234`.

Escuchar en la dirección del puente limita las interfaces en las que el servidor acepta conexiones. La detección local de Faro se conecta sin clave de API. Comprueba qué contenedores y otras redes tienen acceso a esa dirección. Si habilitas el acceso en el cortafuegos del anfitrión, limita la regla a la red del contenedor de Faro y al puerto del servidor de modelos.

[Docker: `--add-host` y `host-gateway`](https://docs.docker.com/reference/cli/docker/container/run/#add-host) · [Docker: dirección de la pasarela al anfitrión](https://docs.docker.com/reference/cli/dockerd/#configure-host-gateway-ip) · [Docker Desktop: conectar con un servicio del anfitrión](https://docs.docker.com/desktop/features/networking/networking-how-tos/#connect-a-container-to-a-service-on-the-host) · [Preguntas frecuentes de Ollama: `OLLAMA_HOST`](https://docs.ollama.com/faq) · [Ollama: su cliente lee `OLLAMA_HOST`](https://pkg.go.dev/github.com/ollama/ollama/api#ClientFromEnvironment) · [LM Studio: `lms server start`](https://lmstudio.ai/docs/cli/serve/server-start)

## Usar el escritorio Linux desde el móvil o la terminal

Desde la raíz del repositorio, inicia los dos servicios en un motor de contenedores Linux. En una Mac, usa un motor que ejecute contenedores Linux. El invitado incluye un editor, un gestor de archivos y una terminal. Su carpeta personal, las conversaciones de la base y las claves de la base tienen volúmenes independientes.

```sh
desktop_compose() { docker compose -f server/deploy/compose.yaml -f server/deploy/compose.desktop.yaml "$@"; }
desktop_compose up --build -d
desktop_compose exec faro faro-server status
desktop_compose exec faro faro-server desktop status
```

Completa el acceso a la red privada de la base y empareja el móvil. En un chat, abre **Escritorio de trabajo**. **Tomar el control** te deja pulsar en la imagen y escribir en la ventana activa. **Dar el control a Faro** deja que Faro use el escritorio en ese chat. Puedes ver cómo trabaja y recuperar el control. Los demás chats ven que el escritorio está ocupado. Si el móvil pasa 15 minutos sin ver el escritorio ni enviar acciones, el control vuelve al propietario de la base. Desde la terminal, el propietario también puede recuperarlo con `desktop_compose exec faro faro-server desktop take`.

A `desktop observe` puedes pasarle la ruta de un archivo nuevo dentro del contenedor. Con `exec -T` y sin ruta, envía un JSON con el JPEG en el campo `image`. Ejecuta este comando con Python 3 en la máquina donde usas Docker para guardar un archivo nuevo llamado `desktop.jpg` y ver la sesión y el identificador de captura.

```sh
desktop_compose exec -T faro faro-server desktop observe | python3 -c '
import base64, json, os, sys
frame = json.load(sys.stdin)
picture = base64.b64decode(frame.pop("image"))
os.umask(0o077)
with open("desktop.jpg", "xb") as out:
    out.write(picture)
print(json.dumps(frame))
'
```

Para enviar una acción con `desktop act`, pasa un JSON por la entrada estándar con `session`, `frame`, un `id` único y `action`, por ejemplo `{"kind":"open","app":"editor"}`. Vuelve a observar después de cada acción. Una captura anterior deja de valer cuando cambia el control o se reinicia el invitado.

Para detener los dos servicios y conservar los volúmenes, ejecuta `desktop_compose down`. El escritorio usa una pantalla virtual sin puerto VNC publicado. Los procesos gráficos se ejecutan con un usuario propio, sin red, y la base recibe acceso al socket de control. Los archivos del anfitrión y las claves de la base quedan fuera del invitado. Quien tenga el control en cada momento, tú o Faro, trabaja con las mismas ventanas y los mismos archivos de ese invitado.

### Añadir el escritorio al paquete Debian

Usa la misma cuenta Linux que ejecuta el servicio de Faro. Desde la raíz del repositorio, ejecuta lo siguiente.

```sh
export FARO_DESKTOP_UID="$(id -u)" FARO_DESKTOP_GID="$(id -g)"
export FARO_DESKTOP_DIR="$HOME/.local/share/faro-desktop"
install -d -m 700 "$FARO_DESKTOP_DIR" "$FARO_DESKTOP_DIR/control" "$FARO_DESKTOP_DIR/home"
docker compose -f server/deploy/desktop.host.yaml up --build -d
systemctl --user edit faro-server.service
```

Añade lo siguiente al servicio. Si elegiste otro directorio, ajusta la ruta. Después ejecuta `systemctl --user restart faro-server.service` y `faro-server desktop status`.

```ini
[Service]
Environment=FARO_DESKTOP_SOCKET=%h/.local/share/faro-desktop/control/control.sock
```

## Compilar y verificar Faro en Android

Faro para Android es la edición gratuita de GitHub, compilada desde este repositorio. Necesita una base Faro encendida. Mantén la base en marcha, abre Faro y escanea o pega el código de la base. En Linux, ejecuta `faro-server status` para iniciar sesión en la red privada y `faro-server pair` para obtener el código. Usa la misma cuenta de Tailscale en los dos dispositivos.

Probamos los emuladores con Faro Server en Debian y macOS. En Android 14, al pasar de Wi-Fi a datos móviles tras un intervalo sin conexión, Faro recuperó la sesión emparejada y entregó el mensaje pendiente una sola vez. Quedan por verificar los móviles Android físicos, los avisos con la app cerrada y las actualizaciones firmadas con la llave de distribución.

Para compilar en macOS o en Linux x86_64, instala la versión de Node de `.nvmrc`, JDK 21, la versión de Go de `native/tsnet/go.mod`, la plataforma 36 del SDK de Android, las herramientas de compilación 36.0.0 y NDK 27.3.13750724. Configura `JAVA_HOME` y `ANDROID_HOME`. Para compilar e instalar un APK de pruebas sin la llave de distribución, ejecuta lo siguiente desde la raíz del repositorio.

```sh
npm ci
npm run build:android -w mobile -- debug
adb install -r mobile/android/app/build/outputs/apk/debug/app-debug.apk
```

El APK de pruebas se instala como `com.faro.mobile.debug`. La edición de distribución usa `com.faro.mobile`. Las compilaciones de distribución incluyen arm64-v8a, armeabi-v7a y x86_64. Requiere Android 7.0 (API 24) o posterior. En Android 7–10 hace falta registrar una biometría fuerte para firmar las aprobaciones. Desde Android 11 también se puede usar el bloqueo de pantalla. Android Keystore custodia la llave de aprobación y cifra el registro de emparejamiento.

En Android, cada pregunta conserva sus propios botones aunque llegue otra con opciones parecidas. Las preguntas privadas se abren dentro de Faro. Los avisos inmediatos usan el permiso normal de notificaciones. Si la base sincroniza un recordatorio sin permiso para alarmas exactas, Android puede ajustar la hora de entrega.

Antes de firmar una nueva entrega, incrementa `faroVersionCode` en `mobile/android/gradle.properties`. El nombre de versión viene de `mobile/package.json`. El guion de distribución requiere las cuatro variables de entorno `FARO_ANDROID_KEYSTORE`, `FARO_ANDROID_KEY_ALIAS`, `FARO_ANDROID_STORE_PASSWORD` y `FARO_ANDROID_KEY_PASSWORD`. Guarda la llave de firma y su copia de recuperación en privado. [Versionado en Android](https://developer.android.com/studio/publish/versioning) · [Firma de aplicaciones](https://developer.android.com/studio/publish/app-signing)

```sh
npm run build:android -w mobile -- release
python3 mobile/scripts/package-android.py mobile/android/app/build/outputs/apk/release/app-release.apk \
  dist/android --previous /ruta/al/ultimo/Faro-Android.apk
```

Usa como referencia el APK que ya tienen instalado tus usuarios. Para la primera entrega, sustituye `--previous …` por `--first-certificate HUELLA_SHA256`, con la huella de tu certificado público de distribución. El preparador comprueba el identificador de la app, la firma, el incremento de versión, la alineación y las tres arquitecturas. Escribe el APK, `SHA256SUMS` y unas notas de versión bilingües (`RELEASE.md`) en un directorio nuevo. Las notas explican qué base hace falta y cómo actualizar sobre la instalación que guarda las claves del usuario.

Para ensayar una actualización, deja sin definir las cuatro variables de firma. Desde la raíz del repositorio, compila con Gradle los dos APK de distribución sin firmar y ejecuta la prueba.

```sh
(
  set -e
  npm run build -w ui
  npm run sync:android -w mobile
  cd mobile/android
  apk=app/build/outputs/apk/release/app-release-unsigned.apk
  ./gradlew :app:assembleRelease -PfaroVersionCode=1
  cp "$apk" app/build/previous.apk
  ./gradlew :app:assembleRelease -PfaroVersionCode=2
  python3 ../scripts/test-android-release.py app/build/previous.apk "$apk"
)
```

La prueba firma copias con llaves desechables. Añade `--serial emulator-PUERTO` al comando de Python para comprobar que Android mantiene el permiso de cámara y rechaza una firma distinta y un retroceso de versión.

Para comprobar el emparejamiento en un emulador desechable contra una base Linux de prueba, instala un APK de pruebas sin emparejar y ejecuta `python3 mobile/scripts/test-android-linux.py HOST emulator-PUERTO --ssh-config CONFIG_SSH --check-approval`. Proporciona el PIN del emulador mediante `FARO_QA_EMULATOR_PIN`. Con `--base-window --restart-base`, la prueba lee el QR de la ventana de Debian, reinicia el servidor mientras Android está en Ajustes y retira el acceso desde la ventana. Añade `--check-notices` para comprobar los botones del sistema en preguntas y recordatorios.
