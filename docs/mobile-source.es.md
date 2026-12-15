<p align="right"><a href="mobile-source.md">English</a> · <b>Español</b></p>

# Compilar Faro Mobile desde GitHub

Faro Mobile para Android, iPhone y iPad se puede compilar desde este repositorio. Para chatear hace falta emparejarlo con una base Faro propia en una Mac o en Linux.

## Preparar las dependencias

En una copia nueva del repositorio, usa Node 26.15.0 y npm 11.21.3. Desde la raíz ejecuta el siguiente comando.

```sh
npm ci
```

Para comprobar que las dependencias del móvil, por sí solas, se resuelven en el conjunto revisado, copia el espacio de trabajo móvil en una carpeta vacía y ejecuta allí su guion `setup`, como hace la integración continua. Resuelve los paquetes a una fecha fija del registro, comprueba la lista resultante contra una huella guardada y los instala sin ejecutar guiones de instalación. Se puede repetir.

```sh
project=$(mktemp -d)
for f in mobile/community-workspace.json mobile/scripts/prepare-community-lock.mjs ui/package.json mobile/package.json \
  mobile/plugins/faro-secure/package.json mobile/plugins/faro-tailscale/package.json; do
  mkdir -p "$project/$(dirname "$f")" && cp "$f" "$project/$f"
done
cp mobile/community-workspace.json "$project/package.json"
(cd "$project" && npm run setup)
```

## Android

La compilación se probó con JDK 21, Go 1.27.4, Android SDK 36, Build Tools 36.0.0 y NDK 27.3.13750724. Define `JAVA_HOME` y `ANDROID_HOME` y asegúrate de que `go` está en el `PATH`. En Linux o macOS ejecuta el siguiente comando.

```sh
bash mobile/scripts/build-android.sh debug
```

El APK queda en `mobile/android/app/build/outputs/apk/debug/app-debug.apk`. La primera compilación descarga las dependencias de Go y Gradle. Conserva la misma clave si quieres actualizar una instalación y mantener su emparejamiento. El APK de depuración lleva la clave de desarrollo local. Los paquetes oficiales de GitHub tienen una firma de distribución distinta. Hay más sobre Android, también la firma de las entregas, en [Compilar y verificar Faro en Android](plataformas.es.md#compilar-y-verificar-faro-en-android).

## iPhone y iPad

En una Mac con Apple silicon, usa Xcode con el SDK de iPhone y Go 1.27.4. En una copia nueva, enlaza tu instalación de Go y compila el framework desde su código fijado.

```sh
mkdir -p .toolchain
ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/ios/build-tailscalekit.sh
bash mobile/scripts/build-ios.sh --sideload
```

El resultado es `mobile/build/Faro-Mobile-GitHub.ipa`, para firmarlo con tu propia cuenta e instalarlo en un iPhone o iPad. La edición GitHub conserva el acceso gratuito. El archivo incluye los avisos de licencia de la interfaz y del túnel nativo.

## Túnel de la base

Si ya tienes una base Faro en una Mac o en Linux, puedes emparejar el móvil con ella. Para preparar una base nueva, mira cómo [compilar la app de la Mac](building.es.md#la-app-de-la-mac) o [Faro en Linux, servidores y móviles](plataformas.es.md). Los paquetes de Faro Server ya incluyen el túnel; compílalo tú solo si vas a trabajar en él.

En Linux o macOS, con Go 1.27.4 y Python 3, elige la arquitectura de la base. Estos comandos preparan el compilador y generan los dos ejecutables.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/amd64
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/arm64
```

Los archivos quedan en `native/tsnet/bin/linux-amd64/faro-tsnet` y `native/tsnet/bin/linux-arm64/faro-tsnet`.

## Medir la conexión de un iPhone emparejado

La sesión tiene tres pasos que se pueden observar: el nodo del móvil necesita una ruta a la base, el WebSocket de Faro tiene que autenticarse y el chat visible tiene que recibir el estado actual. Una pausa larga en el tercer paso puede dejar el aviso de reconexión en pantalla aunque el túnel funcione.

### Medidas locales

En una versión con diagnóstico de rutas, una señal `SIGUSR1` local enviada al conector integrado de la Mac, desde la cuenta que lo ejecuta, añade una muestra `route packets` a `logs/tailnet.log` en la carpeta de datos de Faro. Comprueba antes que la versión instalada admite la señal: las anteriores carecen de este manejador. La muestra lee los contadores y no abre conexiones.

Toma dos muestras del mismo proceso, justo antes y después de una operación, y resta los contadores de entrada y salida de cada clase. `direct` suma IPv4 e IPv6, `derp` cuenta el tráfico por los repetidores DERP y `peer_relay` el tráfico por repetidores de pares. Los contadores abarcan todos los pares de la base y vuelven a empezar cuando arranca el conector. Una lectura incompleta se registra como `unavailable`. Una región DERP disponible, por sí sola, no dice por dónde viajó una petición. [Tipos de conexión de Tailscale](https://tailscale.com/docs/reference/connection-types)

Para un dispositivo que Tailscale autenticó, el primer mantenimiento de cada WebSocket mide la ida y vuelta desde la Mac. El registro `tailnet websocket rtt` guarda solo milisegundos.

Los registros `resumed` del servidor miden el tiempo entre el regreso que detectó el cliente y la autenticación del WebSocket. Para medir cuándo puedes volver a escribir, comprueba también que el aviso desaparece y que el editor está listo, con un borrador de prueba. Los tiempos de lanzamiento medidos con XCTest pueden incluir el coste de activar la app y consultar la accesibilidad.

### Acceso

El iPhone recupera su emparejamiento del llavero, abre su nodo de Tailscale integrado y llega a un puerto de reenvío en su propio loopback. Ese puerto exige un secreto por conexión. El conector de la Mac comprueba la identidad del par y que el servicio de destino conoce la clave de la base. La API comprueba el token del dispositivo y los límites de cada operación. El router de casa puede mantener su configuración de entrada habitual. Las reglas de la red privada siguen aplicándose, tanto en conexión directa como a través de un repetidor.
