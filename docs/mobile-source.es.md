<p align="right"><a href="mobile-source.md">English</a> · <b>Español</b></p>

# Compilar Faro para móviles y tabletas

Las apps de Android, iPhone y iPad se pueden compilar desde este repositorio. Para usarlas también necesitas una base tuya, en una
[Mac](building.es.md#la-app-de-la-mac) o en [Linux](plataformas.es.md).

## Preparar las dependencias

Necesitas Node 26.15.0, npm 11.21.3 y Go 1.27.3 o posterior en tu `PATH`.

```sh
git clone https://github.com/luumlabs/Faro.git
cd Faro
npm ci
```

## Android

Se puede compilar en una Mac o en un Linux con procesador x86-64. Instala JDK 21, Android SDK 36, Build Tools 36.0.0 y NDK
27.3.13750724, y define `JAVA_HOME` y `ANDROID_HOME`.

```sh
bash mobile/scripts/build-android.sh debug
```

La app es `mobile/android/app/build/outputs/apk/debug/app-debug.apk`, firmada con la clave de desarrollo de tu ordenador. Conserva esa
clave: Android solo instala una versión nueva encima de la que tienes si las dos llevan la misma.

Para instalarla, o para firmar una para otras personas, sigue
[Compilar y verificar Faro en Android](plataformas.es.md#compilar-y-verificar-faro-en-android).

## iPhone y iPad

Necesitas una Mac con Apple silicon y Xcode 26 o posterior.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/ios/build-tailscalekit.sh
bash mobile/scripts/build-ios.sh --sideload
```

Esto deja `mobile/build/Faro-Mobile-GitHub.ipa`, todavía sin firmar. [Fírmalo con tu cuenta](building.es.md#instalar-el-ipa-de-github)
para instalarlo. Si prefieres firmar e instalar desde Xcode, mira [Compilar con Xcode](building.es.md#compilar-con-xcode).

## Túnel de la base

Todas las bases traen ya su extremo del túnel privado. Compílalo solo si vas a cambiarlo. Necesitas además Python 3.

```sh
mkdir -p .toolchain
test -e .toolchain/go || ln -s "$(go env GOROOT)" .toolchain/go
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/amd64
GOPROXY=https://proxy.golang.org bash native/tsnet/build.sh linux/arm64
```

Quedan en `native/tsnet/bin/linux-amd64/faro-tsnet` y `native/tsnet/bin/linux-arm64/faro-tsnet`.

### Acceso

El iPhone recupera su emparejamiento del llavero, abre su nodo de Tailscale integrado y llega a un puerto de reenvío en su propio
loopback. Ese puerto exige un secreto por conexión. El conector de la Mac comprueba la identidad del par y que el servicio de destino
conoce la clave de la base. La API comprueba el token del dispositivo y los límites de cada operación. El router de casa puede mantener
su configuración de entrada habitual. Las reglas de la red privada siguen aplicándose, tanto en conexión directa como a través de un
repetidor.

## Comprobar los paquetes del móvil

La integración continua instala además los paquetes de las apps móviles por separado, tal como estaban en una fecha fija, y los compara con
una huella guardada. Para hacer lo mismo en una carpeta vacía:

```sh
project=$(mktemp -d)
for f in mobile/community-workspace.json mobile/scripts/prepare-community-lock.mjs ui/package.json mobile/package.json \
  mobile/plugins/faro-secure/package.json mobile/plugins/faro-tailscale/package.json; do
  mkdir -p "$project/$(dirname "$f")" && cp "$f" "$project/$f"
done
cp mobile/community-workspace.json "$project/package.json"
(cd "$project" && npm run setup)
```

## Si un móvil tarda en volver

Faro para Mac apunta cada regreso en `~/Library/Application Support/Faro/logs`.

- **`resumed`**, en `server.log`, dice cuánto estuvo fuera el móvil, cuánto tardó en estar listo y en cuántos intentos.
- **`tailnet websocket rtt`**, en el mismo archivo, es lo que tarda un mensaje en ir al móvil y volver, en milisegundos.
- **`route packets`**, en `tailnet.log`, aparece cuando ejecutas `pkill -USR1 faro-tsnet`. Cuenta los paquetes que viajaron directos, por
  los repetidores de Tailscale (`derp`) o por un repetidor tuyo (`peer_relay`). Toma una cuenta antes y otra después, y réstalas.
  [Tipos de conexión](https://tailscale.com/docs/reference/connection-types)
