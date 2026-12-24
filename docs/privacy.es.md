<p align="right"><a href="privacy.md">English</a> · <b>Español</b></p>

# Privacidad

- Tu base guarda las conversaciones, la memoria y las rutinas en SQLite y conserva copias locales que rotan. Faro.app usa
  `~/Library/Application Support/Faro`. Faro Server independiente en macOS usa `~/Library/Application Support/Faro Server/data`.
  En Linux la ruta predeterminada es `~/.local/share/faro`, o `$XDG_DATA_HOME/faro` si has configurado esa variable.
  Docker Compose guarda los datos de la base en el volumen `data` y su clave de cifrado en `keys`. El escritorio aislado
  opcional guarda sus archivos en un volumen propio, `desktop-home`.
- El servicio HTTP de la base escucha en la interfaz local. Los dispositivos emparejados llegan a él por el túnel privado.
  El iPhone y el iPad protegen las credenciales de emparejamiento en el Llavero. Android cifra el registro de emparejamiento
  con una clave de Android Keystore. El cliente también puede guardar localmente lo que estás escribiendo para recuperar
  el borrador al volver. Conserva hasta 50 borradores durante un máximo de 30 días y excluye los chats de incógnito.
  En Android, al enviar o borrar un borrador, o cuando vence, Faro lo retira de la aplicación. El registro interno de
  la base de datos del dispositivo puede conservar durante un tiempo fragmentos de un borrador ordinario. Faro nunca
  escribe en este almacenamiento los borradores de incógnito.
- Time Machine, las instantáneas APFS y otros programas de copias pueden conservar versiones anteriores de esa carpeta,
  incluso un chat de incógnito copiado mientras estaba abierto. Olvidar, terminar un chat de incógnito y *Borrar todo*
  limpian los datos de trabajo y las copias que gestiona Faro; no pueden borrar las copias que ya guardan esos otros
  programas. Faro no excluye tus datos de Time Machine. Tú eliges las exclusiones y cuánto guarda tu programa de copias.
- Luum Labs no opera ningún servicio que reciba tus conversaciones ni usa publicidad, telemetría o analíticas en Faro.
  La app de iPhone y iPad declara que su editor no rastrea ni recoge datos.
- Estas funciones contactan con servicios externos cuando las utilizas.
  - El proveedor de modelo que eliges recibe la petición. Un modelo instalado en tu propia base puede procesarla allí.
  - Cuando un cliente solicita el consumo a la base (`GET /api/model-usage`), la base puede consultar el saldo
    con tu clave en OpenRouter (`/key` y, si hace falta, `/credits`) o DeepSeek (`/user/balance`).
    La consulta no incluye mensajes ni recuerdos. La base guarda la respuesta unos 90 segundos, salvo que
    el cliente solicite actualizarla. Abrir el chat de Faro no provoca esa consulta.
  - En un chat ordinario, Faro puede buscar en la web pública, en Reddit y otros foros, o en YouTube. Los términos van a Exa, que encuentra las páginas y los foros, y a DuckDuckGo, que encuentra los hilos de Reddit salvo que Faro lea Reddit con tu cuenta (más abajo). También van las otras formas de preguntar lo mismo que añade el modelo. Las búsquedas de vídeos los envían a YouTube. Esto también se aplica cuando le pides a un modelo local que busque en un chat ordinario.
    Si Exa llega a su límite o no contesta, la base puede enviar esos términos a Mwmbl y, cuando buscas un producto,
    a DuckDuckGo. Es igual en un chat, en el trabajo que delegas y en el programado. Con un modelo en tu propio
    ordenador, lo que Faro busca por su cuenta, fuera de tus chats, sólo llega a DuckDuckGo, y a Reddit si le
    dijiste que sí (más abajo).
    Para buscar los hilos de Reddit en una instancia propia en lugar de DuckDuckGo, configura
    `FARO_REDDIT_BACKUP=searxng` y `SEARXNG_URL` en la base y habilita las respuestas JSON en esa instancia.
    Guardar una dirección para el comando `/searxng` por sí solo no cambia dónde se buscan.
    Una búsqueda abre por su cuenta las mejores páginas que encuentra y se las pide directamente al sitio que las publica. Si una página necesita un navegador para mostrarse, o no contesta, el navegador de Faro en la Mac la abre aparte, en un perfil sin tus sesiones que no guarda nada, y sólo lo sabe el sitio que la publica. Una base sin la app de Mac puede enviar la dirección a Jina Reader. Si el sitio la niega, Faro no la pide por otro lado. Los enlaces que pegas y que esa búsqueda no encontró se abren sólo en el sitio de origen. La base conserva una semana los artículos leídos para abrirlos desde la respuesta, salvo en incógnito.
    Reddit sólo enseña sus hilos a quien ha entrado con su cuenta. Sin la tuya, la base le pide el hilo a Arctic Shift, un archivo público de Reddit, por su número público y sin tus palabras.
    Si dices que sí, Faro lee Reddit con la sesión que tengas en el navegador de Faro en la Mac. Te lo pregunta una vez, y *Leer Reddit con tu cuenta*, en Ajustes, lo apaga. Entonces Reddit recibe los términos de la búsqueda y los hilos que Faro abre, y los ve como tuyos. Faro sólo lee: allí nunca vota, escribe ni pulsa nada. Abre unas pocas páginas por pregunta, como mucho 90 en una hora, y se detiene cuando Reddit pregunta quién es. Si Reddit no contesta, la búsqueda sigue con DuckDuckGo y Arctic Shift. Al abrir un comentario, Faro dice de cuál de los dos salió. Tu cuenta nunca se usa en incógnito ni con *Buscar en privado*.
    YouTube recibe el identificador del vídeo cuando Faro consulta su descripción o sus subtítulos públicos.
    Salvo Reddit con tu sí, estos lectores funcionan sin tus sesiones del navegador ni tus cuentas. La descripción procede de quien publica el vídeo. Los subtítulos, cuando están disponibles, permiten comprobar lo que se dijo.
    Para mostrar el icono propio de una fuente bajo una respuesta, la base se lo pide al sitio que la publica cuando la fuente aparece en pantalla. Los iconos de seis sitios habituales vienen con Faro y no necesitan petición. Faro no pide iconos en incógnito ni con *Buscar en privado*.
    En incógnito, los términos de búsqueda sólo llegan a DuckDuckGo. Puedes elegir *Buscar en privado* en Ajustes para aplicar lo mismo a los chats ordinarios. Los sitios de las páginas y los hilos que Faro abre reciben la petición de la página, no tus términos, y nadie más la recibe: ni Exa, ni Mwmbl, ni Jina Reader, ni Arctic Shift. Si configuras SearXNG, `/searxng términos` envía esa búsqueda a tu instancia.
  - tus recuerdos (para indexarlos) y las búsquedas en la memoria, por Venice u OpenAI **solo cuando ese es el
    proveedor del propio modelo de Faro** (nunca por otro proveedor que no elegiste para Faro, nunca en los chats de
    incógnito y nunca cuando usas un modelo en tu Mac o activas *Buscar por significado en esta Mac*);
  - **Faro en pantalla en la edición de descarga directa para Mac**. El atajo muestra el panel y enciende el micrófono. Sin el panel a la vista, el micrófono está apagado. Parakeet o el reconocimiento de Apple convierten tu voz en palabras en tu Mac, o lo hace tu motor de dictado si no hay ninguno de los dos, y tus palabras llegan a tu modelo como un mensaje. También el texto y los controles de la ventana que tienes delante. Tu modelo puede recibir además imágenes de las ventanas de la pantalla en la que está el panel, o el texto que la Mac lee en ellas: Faro pregunta antes de que cada proveedor las vea por primera vez, y el ojo del panel cierra esa vista. Otras apps y notificaciones pueden quedar visibles. Las páginas con contraseñas, los gestores de contraseñas y las ventanas privadas quedan fuera. Al cerrar el panel terminan el micrófono y la vista, y también al bloquear la Mac. Lo que dices y lo que Faro contesta se queda en una conversación como las demás, también en tus dispositivos vinculados y en tus copias. Lo que Faro vio de tu pantalla no: solo qué ventana era. El proveedor aplica sus propias condiciones de conservación.
  - **Dictado en directo con Parakeet.** Al iniciar una grabación en un dispositivo vinculado, el audio llega
    a tu base por la conexión privada en fragmentos pequeños. La base devuelve el texto mientras hablas.
    Al abrir la app, Faro puede preparar el modelo hasta 30 segundos sin acceder al micrófono. Cada grabación
    usa un proceso independiente. Solo el texto definitivo que envíes entra en la conversación.
  - tu voz cuando dictas en el chat habitual, por Groq, Venice u OpenAI si conectaste uno, salvo que el dictado esté en Parakeet
    (instalarlo lo deja así) o en el reconocimiento de la propia Mac; y el texto que Faro lee en voz alta, por Venice u
    OpenAI si conectaste uno, salvo que hayas elegido las voces de la Mac, o por Groq si elegiste su voz (solo lee en
    inglés). Nunca en los chats de incógnito ni cuando Faro usa un modelo en tu Mac: entonces Faro usa el dictado y las
    voces de la Mac;
  - la descripción de una imagen que le pides crear a Faro, por Venice u OpenAI (o un servidor local que montes tú);
  - los sitios y servicios que le pides usar, y los conectores que añades;
  - Tailscale coordina la conexión privada entre tu iPhone, iPad o dispositivo Android y la base. Si activas los avisos
    push de Apple, la base envía a Apple el token de avisos del dispositivo, un aviso genérico y un contenido cifrado. El
    iPhone o el iPad emparejado puede descifrar el aviso para mostrarlo en la pantalla de bloqueo.
  - las descargas que pides: los modelos de dictado y de búsqueda por significado en la Mac (`bge-m3`) desde Hugging Face, Proton Mail Bridge y, si dices que sí, las
    herramientas de línea de comandos de Proton Pass y Drive, `uv` para los conectores en Python;
  - la búsqueda de una versión nueva en GitHub que hace la app instalada, cuya firma se comprueba con una clave que la
    app lleva dentro.
- Faro Server independiente cifra las credenciales que guarda. En macOS y Linux, la ruta predeterminada de su clave es
  `~/.config/faro/server.key`. Guarda una copia privada de la clave separada de los datos de la base. [Almacenamiento y recuperación del servidor](plataformas.es.md)
- En la app de escritorio instalada en la Mac, tus llaves de API, contraseñas y tarjetas están en un archivo cifrado cuya clave el Llavero de
  macOS solo entrega a la app firmada de Faro. Mientras desarrollas (`npm run app`) están en un archivo
  `secrets.dev.json` sin cifrar (solo legible por ti) en `~/Library/Application Support/Faro Dev`, separado de la app instalada, con el puerto 47822 por defecto. La app instalada traslada un archivo de secretos de desarrollo que haya quedado en su propia carpeta al almacén cifrado, comprueba la escritura y después elimina el archivo sin cifrar. Para el día a día,
  [compila la app instalable](building.es.md#para-el-día-a-día).
- *Ajustes › Tus datos* exporta una copia de lo que Faro guarda de ti (tus conversaciones, la memoria, las rutinas, las
  instrucciones permanentes, la Bitácora, los pagos, lo que aprobaste y los nombres de tu Cofre; nunca una contraseña
  ni un número de tarjeta), o lo borra. Borrar también vacía las carpetas de datos de los plugins; tus contraseñas y
  tarjetas, el modelo y tus dispositivos vinculados se quedan.

## Acceso con la pantalla bloqueada y desinstalación

*Ajustes › Esta Mac › Usar la Mac con la pantalla bloqueada* es opcional y pide autorización administrativa. Instala
un servicio raíz, su instalador, una protección y su vigilante en `/Library/Application Support/Faro/LockedUse`, un
LaunchDaemon y un complemento de autorización. Guarda y amplía la regla `system.login.screensaver`; no cambia el
inicio de FileVault al arrancar. Quita el acceso protegido desde ese mismo panel antes de borrar Faro.app.
Tirar la app a la Papelera no retira esos componentes. Si ya borraste la app, ejecuta:

```bash
sudo "/Library/Application Support/Faro/LockedUse/FaroLockInstaller" recover
```

Restaura la regla guardada y retira los componentes instalados. Si falla, conserva la instalación y reinstala la
misma versión firmada de Faro para usar su panel de recuperación. No borres el complemento ni reinicies la base de
autorización a mano. [Rutas exactas y recuperación](../native/locked-use/README.md#removal-and-recovery).

La carpeta de datos, el elemento **Faro Safe Storage** del Llavero, el ítem de inicio y el supervisor opcional quedan
aparte de Faro.app. [Cómo quitarlos y qué copias se conservan](../SECURITY.md#uninstalling-faro).

## Escritura local y fuentes web

Elige «Usar Faro sin cuenta» en las ediciones de la App Store para iPhone, iPad y Mac. Las notas, el texto que abras, las listas y las conversaciones se mantienen en la memoria del dispositivo. La búsqueda se limita a la nota abierta. En equipos compatibles, Apple Intelligence puede responder usando esa nota y los mensajes recientes de la conversación actual. Estas sesiones no se sincronizan con la base. Al cerrar este espacio se borran, y los archivos originales se conservan.

La base de Mac App Store y una base actualizada vinculada con iOS de la App Store comparten la misma política de acceso web en las conversaciones y las tareas. Una búsqueda pública en el chat activo consulta la API de Mwmbl para obtener enlaces. Una búsqueda privada nunca cambia a otro índice. El comando de SearXNG configurado por el usuario permanece independiente. El lector automático omite fuentes restringidas como YouTube, Reddit y Apple. Puedes abrir sus enlaces en tu navegador. Las iniciales que identifican las fuentes se generan localmente.
