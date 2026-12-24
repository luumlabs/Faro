<p align="right"><a href="how-it-works.md">English</a> · <b>Español</b></p>

# Cómo funciona

El modelo propone, la puerta decide y el Cofre rellena lo que el modelo no debe ver. Hay un solo Faro, con un solo bucle y
sus herramientas, en un servidor que funciona en un ordenador tuyo.

```mermaid
flowchart LR
  phone["iPhone, iPad o Android<br/>llave de aprobación en el Secure Enclave<br/>o en Android Keystore"]
  window["Ventana, panel rápido<br/>y Faro en pantalla"]
  server["Servidor de Faro<br/>Node, solo 127.0.0.1"]
  db[("SQLite<br/>chats, memoria")]
  model["Tu modelo<br/>en casa o en la nube"]
  gate{"Puerta"}
  vault["Cofre<br/>cifrado, clave en el Llavero"]
  browser["Navegador propio de Faro"]
  apps["Las apps de tu Mac"]
  box["Caja de seguridad<br/>terminal, plugins, MCP local"]

  phone <-->|"tu tailnet"| server
  window <--> server
  server <--> db
  server <--> model
  server --> gate
  gate --> browser & apps & box
  vault -- "rellena el campo" --> browser & apps
```

## El camino de un mensaje

Desde el móvil escribes «pásame el dentista al jueves».

1. **Llega.** El móvil y la base son dos equipos de la misma red privada. `faro-tsnet`, un nodo de Tailscale que vive
   dentro de Faro, entrega el mensaje a un servidor que solo escucha en `127.0.0.1`. El servidor lo apunta en SQLite antes
   de hacer nada más.
2. **Se arma la petición**, de lo que menos cambia a lo que más: quién es Faro, lo que recordaba de ti al empezar el chat,
   sus herramientas, la conversación y, al final del todo, la hora y los recuerdos que trae este mensaje. Lo que ya se leyó
   sigue igual, así que un motor en casa empieza antes y un proveedor cobra el precio de lo que tiene en caché.
3. **El modelo pide una herramienta.** Lo que significa ese paso no lo dice él: lo averigua el servidor, y la puerta lo
   sopesa. Mirar pasa. Lo que se puede deshacer pasa y queda apuntado. Lo que sale fuera o no tiene vuelta atrás depende de
   tu modo, de tus reglas y de lo que hayas pedido. El dinero siempre necesita tu sí.
4. **La herramienta trabaja en su sitio**: el navegador de Faro, las apps de tu Mac por accesibilidad o la caja de
   seguridad. Si la clínica pide una contraseña, el Cofre la escribe directamente en el campo.
5. **El resultado vuelve al modelo**, y así otra vuelta tras otra hasta que no queda nada por hacer. Las palabras aparecen
   en todos tus dispositivos según se escriben.

## Lo que hace por su cuenta

De día y de noche, un poco de código, sin ningún modelo, mira tu correo y tu calendario cada cinco minutos. Si hay algo
nuevo, una pregunta corta al modelo dice si merece un vistazo de verdad.

Ese vistazo es un turno como los demás con nadie delante, así que puede leer, contarte o preguntarte, pero no actuar.
Empieza en una página en blanco. Lo que necesita saber está en una carpeta con las notas que dejó el vistazo anterior, y él
deja las suyas para el siguiente. Así puede Faro seguir algo durante semanas sin arrastrar semanas de conversación.

El resto del tiempo va tomando lo que tienes entre manos, una cosa detrás de otra, de día y de noche. Antes de que suene
nada, Faro sopesa si puede esperar en la Bitácora o al resumen de cuando te despiertas.

## El mismo servidor en otro sitio

Faro Server ejecuta ese mismo servidor sin la app de la Mac, en Debian, en un contenedor o desde la terminal de una Mac. No tiene
ni el navegador de Faro ni las apps de tu Mac: lo que necesita una pantalla se hace en un escritorio de trabajo. Sus secretos se
cifran con una clave guardada en un archivo, y los pasos que necesitan tu prueba se aprueban desde un móvil o una tableta
emparejados. [Cómo prepararlo](plataformas.es.md)

## Dónde mirar

| Carpeta | Qué hay dentro |
| --- | --- |
| `server/src/agents` | El bucle y la petición al modelo |
| `server/src/gate` | La puerta, tus reglas y tus aprobaciones |
| `server/src/memory` | Lo que Faro recuerda, sus carpetas y sus búsquedas |
| `server/src/providers` | Cada modelo y cómo se usa su caché |
| `server/src/services` | Lo que hace por su cuenta, los avisos, el Cofre, las conexiones |
| `server/src/tools` | Todo lo que sabe hacer |

Las demás carpetas, y cómo ponerlo todo en marcha, están en [Compilar desde el código](building.es.md#desarrollar).
