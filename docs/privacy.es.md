<p align="right"><a href="privacy.md">English</a> · <b>Español</b></p>

# Privacidad

Tus chats, tu memoria y tus rutinas viven en tu **base**, el ordenador donde instalaste Faro. Luum Labs no opera ningún servicio
que reciba tus conversaciones ni usa publicidad, telemetría o analíticas en Faro. Esta página dice qué puede salir de tu
ordenador y quién lo recibe.

## Lo que se queda contigo

| Tu base | Dónde guarda tus datos |
| --- | --- |
| Faro para Mac | `~/Library/Application Support/Faro` |
| Faro Server en una Mac | `~/Library/Application Support/Faro Server/data` |
| Linux | `~/.local/share/faro`, o `$XDG_DATA_HOME/faro` si la tienes puesta |
| Docker | Los volúmenes `data`, `keys` para su clave de cifrado y `desktop-home` para el escritorio opcional |

- **Tu móvil o tu tableta** llega a la base por tu red privada. Puede guardar hasta 50 mensajes a medio escribir, durante un
  máximo de 30 días. El iPhone y el iPad protegen las credenciales de emparejamiento en el Llavero. Android cifra el registro de
  emparejamiento con una clave de Android Keystore. Su app le dice a la base en qué zona horaria va su reloj, para que Faro siga
  tu día cuando viajas. No dice dónde estás.
- **Tus horas.** Para aprender cuándo duermes, la base apunta cuándo usas Faro o su Mac, y nunca lo que haces ahí. Guarda los
  últimos 30 días, con la zona horaria en la que estabas.
- **Los chats efímeros** se borran al empezar otro chat, al reiniciar Faro o tras 12 horas sin uso. Lo que dejas a medio escribir
  en ellos no se guarda. Si usas un modelo en la nube, su servicio sí los recibe.
- **Copias.** Faro guarda en la base unas pocas copias recientes de sus datos. Time Machine y otros programas de copias guardan las
  suyas, y esas Faro no puede borrarlas, ni siquiera con *Borrar todo*. En ese programa decides qué copia.

## Quién recibe qué

| Lo que usas | Quién lo recibe | Qué recibe |
| --- | --- | --- |
| Un modelo en tu ordenador | Nadie | Nada |
| Un modelo en la nube | El servicio que elegiste | Tus mensajes y adjuntos, y lo que Faro lee para contestar: recuerdos, archivos, correo, páginas. También cuando trabaja por su cuenta |
| Búsquedas | Exa, DuckDuckGo y otros | [Las palabras que buscas](#cuando-faro-busca), también con un modelo en tu ordenador |
| Dictado y lectura en voz alta | Groq, Venice u OpenAI, si conectaste uno | [Tu voz, o el texto](#tu-voz) |
| Crear una imagen | Venice, OpenAI o un servidor tuyo | Su descripción |
| El tiempo que hará | Open-Meteo | El nombre de la ciudad |
| Tus conexiones y los sitios a los que mandas a Faro | Cada uno de ellos | Lo que haga falta para el encargo |
| Un móvil o una tableta emparejados | Tailscale | Coordina la conexión privada |
| Los avisos de Apple, si los activas | Apple | El token de avisos del dispositivo, un aviso genérico y un contenido cifrado |
| Versiones nuevas de la app de la Mac | GitHub | Una consulta cada 6 horas. La app comprueba la firma de lo que descarga |
| Modelos, programas y conectores que pides instalar | Hugging Face, GitHub, Proton, npm o PyPI | La descarga |

## Cuando Faro busca

- **Exa** recibe tus palabras, y las otras formas de preguntar lo mismo que añade el modelo. Encuentra páginas y foros.
- **DuckDuckGo** las recibe para encontrar hilos de Reddit, salvo que Faro lea Reddit con tu cuenta.
- **Mwmbl** las recibe si Exa no contesta. Cuando buscas un producto, también pueden llegar a DuckDuckGo.
- **YouTube** las recibe cuando buscas vídeos, y ve cuál abre Faro para leer su descripción o sus subtítulos.
- **Los sitios que Faro abre** reciben una visita de tu base, no tus palabras. Si una página necesita un navegador, el de Faro la
  abre aparte, sin tus sesiones, y no guarda nada. Una base sin la app de la Mac puede mandar la dirección a Jina Reader. Faro
  guarda una semana los artículos que lee.
- **Lo que Faro busca por iniciativa propia con un modelo en tu ordenador**, también para el resumen de la mañana, solo llega a
  DuckDuckGo, y a Reddit si le dijiste que sí. Si DuckDuckGo no contesta, te pregunta una vez si puede usar también Exa y los demás.
  Lo que le encargas, aunque lo haga más tarde o cada día, se busca como en el chat.

**Reddit** solo enseña sus hilos a quien ha entrado con su cuenta. Faro te pregunta una vez si puede leerlos con la sesión que
tengas en su navegador de la Mac. Si dices que sí, Reddit recibe tus palabras y los hilos que Faro abre, y los ve como tuyos. Faro
allí solo lee. Nunca vota ni escribe, abre como mucho 90 páginas por hora y se detiene si Reddit pregunta quién es. Puedes apagarlo
en Ajustes, en *Leer Reddit con tu cuenta*. Sin tu cuenta, o cuando Reddit no contesta, Faro le pide cada hilo por su número a
Arctic Shift, un archivo público.

**Para buscar en privado**, usa un chat efímero o activa *Buscar en privado* en Ajustes para todos los chats. Entonces tus palabras
solo llegan a DuckDuckGo, cada página se pide solo a su propio sitio y tu cuenta de Reddit no se usa.

**Si tienes un SearXNG propio**, pon `SEARXNG_URL` en la base. `/searxng palabras` manda esa búsqueda solo a él, y con
`FARO_REDDIT_BACKUP=searxng` también encuentra los hilos de Reddit en lugar de DuckDuckGo. Tiene que contestar en JSON.

## Tu memoria

Si Faro piensa con Venice u OpenAI, puede buscar en tu memoria por lo que significan las cosas. Para eso, ese mismo servicio recibe
tus recuerdos, lo que preguntas y tus chats del último año. Nunca recibe los chats efímeros, lo que haya enseñado la conexión con tu
banco ni lo que contestó un modelo en tu ordenador.

Con cualquier otro modelo, Faro busca por palabras. Activa *Buscar por significado en esta Mac* y un modelo en tu Mac buscará por
significado, sin que nada salga de ella.

## Tu voz

- **El dictado** usa el modelo de Faro si lo instalas en la base. Si no, usa Groq, Venice u OpenAI cuando has conectado uno, y si
  no hay ninguno, el reconocimiento de tu Mac. Si quieres otro, díselo a Faro en el chat.
- **La lectura en voz alta** usa Venice u OpenAI cuando has conectado uno, y si no, las voces de tu Mac. Groq solo lee si lo eliges
  tú, y solo en inglés.
- **Con un modelo en tu Mac, o en un chat efímero**, tu voz y el texto se quedan en tu Mac. Hay una excepción: si elegiste tú un
  servicio en la nube para dictar, se usa ese, aunque nunca en un chat efímero.
- **Desde el móvil**, tu voz viaja a la base por la red privada. Con el modelo de Faro, las palabras vuelven según hablas.

## Faro en pantalla

Está en la app de Mac que se descarga de GitHub. El atajo muestra el panel y enciende el micrófono. Sin el panel a la vista, está
apagado.

- **Tu voz** se convierte en palabras en tu Mac, con el modelo de Faro o con el reconocimiento de Apple. Si no está ninguno de los
  dos, lo hace tu servicio de dictado.
- **Tu modelo recibe** esas palabras, y el texto y los controles de la ventana que tienes delante.
- **También puede ver** las ventanas de la pantalla donde está el panel, o el texto que tu Mac lee en ellas. Con un modelo en la
  nube, Faro te pregunta antes, y vuelve a preguntarte si cambias a otro. El ojo del panel cierra esa vista.
- **Los gestores de contraseñas, los Ajustes del Sistema, las terminales y los avisos que saltan quedan fuera de esa imagen.** Las
  demás apps pueden verse, y también una ventana privada de tu navegador. Si no es para Faro, ciérrala o cierra el panel.
- **Cerrar el panel o bloquear la Mac** termina el micrófono y la vista.
- **Lo que dices y lo que Faro contesta** se queda en un chat como los demás. De tu pantalla, Faro solo guarda qué ventana era.

## Contraseñas y llaves

- Faro Server independiente cifra las credenciales que guarda. En macOS y Linux, la ruta predeterminada de su clave es
  `~/.config/faro/server.key`. Guarda una copia privada de la clave separada de los datos de la base. [Almacenamiento y recuperación del servidor](plataformas.es.md)
- En la app de escritorio instalada en la Mac, tus llaves de API, contraseñas y tarjetas están en un archivo cifrado cuya clave el Llavero de
  macOS solo entrega a la app firmada de Faro. Mientras desarrollas (`npm run app`) están en un archivo
  `secrets.dev.json` sin cifrar (solo legible por ti) en `~/Library/Application Support/Faro Dev`, separado de la app instalada, con el puerto 47822 por defecto. La app instalada traslada un archivo de secretos de desarrollo que haya quedado en su propia carpeta al almacén cifrado, comprueba la escritura y después elimina el archivo sin cifrar. Para el día a día,
  [compila la app instalable](building.es.md#para-el-día-a-día).

## Llevarte tus datos, o borrarlos

Las dos cosas están en *Ajustes › Tus datos*. **Exportar** te da una copia de lo que Faro guarda de ti: chats, memoria, rutinas,
instrucciones permanentes, la Bitácora, los pagos, lo que aprobaste y los nombres de tu Cofre. Nunca incluye una contraseña ni un
número de tarjeta.

**Borrar todo** elimina todo eso, las copias de la base, los datos de tus plugins y la carpeta de trabajo de Faro, y cierra todas
las sesiones de su navegador. Tus contraseñas y tarjetas, el modelo y tus dispositivos emparejados se quedan.

## Pasar Faro a otra Mac

Lo que Faro tiene está en tu cuenta de la Mac, en dos sitios que se necesitan: su carpeta,
`~/Library/Application Support/Faro`, y el elemento **Faro Safe Storage** de tu llavero de inicio de sesión, la única llave de las
contraseñas, las llaves de API y las sesiones de esa carpeta. Una copia de la carpeta sola se abre con tus chats y tu memoria, y con
el Cofre vacío.

1. En la Mac de antes, actualiza Faro. Si le diste acceso con la pantalla bloqueada, quítalo en *Ajustes › Esta Mac*. Después, sal de Faro.
2. Pasa tu cuenta con [el asistente de Apple](https://support.apple.com/es-es/102613) mientras estrenas la Mac nueva: es entonces
   cuando [viajan tus llaveros](https://support.apple.com/es-es/guide/keychain-access/kyca1121/mac). También puede leer una copia de
   Time Machine de la de antes. Si la nueva ya está en uso, lleva a mano la carpeta de Faro, al mismo sitio, y el llavero, como
   explica esa página, **antes de abrir Faro allí**: sin su llave crea otra. macOS te pedirá la contraseña que tenía ese llavero.
3. No vuelvas a abrir Faro en la de antes. Las dos harían el mismo trabajo, y tu móvil encontraría dos bases que dicen ser la misma.
4. Abre Faro en la nueva y dale otra vez sus permisos en *Ajustes › Esta Mac*. Desde entonces se abre sola, como en la de antes.
5. Antes de borrar la de antes, comprueba en la nueva que se abre una contraseña de tu Cofre y que tu móvil se conecta.

Si Faro dice que no pudo abrir tus secretos, la llave no viajó. Están apartados, no perdidos: cuando esa llave esté en el llavero,
en lugar de la que Faro creó, los recupera al abrirse. Por eso la Mac de antes se borra al final.

## Acceso con la pantalla bloqueada y desinstalación

*Ajustes › Esta Mac › Usar la Mac con la pantalla bloqueada* es opcional y pide autorización de administrador. Instala un servicio,
su instalador, una protección y un vigilante en `/Library/Application Support/Faro/LockedUse`, un LaunchDaemon y un complemento de
autorización. Guarda y amplía la regla `system.login.screensaver`. El inicio de FileVault al arrancar no cambia.

Quítalo en ese mismo sitio antes de borrar Faro.app. Si tiras la app a la Papelera, esos componentes siguen en la Mac. Si la app ya
no está, ejecuta

```bash
sudo "/Library/Application Support/Faro/LockedUse/FaroLockInstaller" recover
```

Restaura la regla guardada y retira lo instalado. Si da un error, déjalo todo como está y reinstala la misma versión firmada de Faro
para usar su panel de recuperación. No borres el complemento ni reinicies la base de autorización a mano.
[Rutas exactas y recuperación](../native/locked-use/README.md#removal-and-recovery)

Tu carpeta de datos, el elemento **Faro Safe Storage** del Llavero, el ítem de inicio y el supervisor opcional están aparte de
Faro.app. [Cómo quitarlos](../SECURITY.md#uninstalling-faro)

## Las ediciones de la App Store

**Usar Faro sin cuenta** abre un cuaderno que solo vive en la memoria de ese iPhone, iPad o Mac. Nada de lo que hay en él llega a una
base, y al cerrarlo se borra. Los archivos que abriste siguen donde estaban. En equipos compatibles, Apple Intelligence puede contestar
sobre la nota que tienes abierta.

Una base de la Mac App Store, o una emparejada con una app de la App Store, busca menos en la web. En un chat contigo delante pide
enlaces a Mwmbl, y en privado no busca. No lee por su cuenta páginas de YouTube, Reddit ni Apple. Esas las abres tú en tu navegador.
