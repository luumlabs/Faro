<p align="right"><a href="security-model.md">English</a> · <b>Español</b></p>

# Modelo de seguridad

Un agente que actúa por ti solo vale la pena si puedes confiarle tus cosas. Faro está hecho sobre una idea: **el
modelo decide qué hacer, pero nunca tiene en la mano lo valioso, y nunca tiene la última palabra sobre el dinero.** Eso
lo hace cumplir el servidor de tu base, en código, diga lo que diga el modelo.

## Qué ve el modelo y qué no ve nunca

| El modelo ve | El modelo no ve nunca |
|---|---|
| Lo que escribes y los documentos que adjuntas | Tus contraseñas ni los números de tus tarjetas |
| Las páginas, los correos y las ventanas que lee para hacer el encargo | Los códigos de un solo uso que escribes tú en la página |
| Los recuerdos que vienen al caso en ese mensaje | Una contraseña que escribes en el chat como contraseña: va al Cofre y sale de la conversación |
| Lo que responden los conectores que añadiste (tu presupuesto, si conectaste YNAB o PocketSmith) | Las llaves de API ni los tokens de sesión |
| Los nombres de tus cuentas guardadas: etiqueta, sitio, usuario, últimos cuatro dígitos | Lo que enseña la página de un gestor de contraseñas: se tapa en lo que lee, y ahí no hay capturas |

Con un modelo en la nube, la columna izquierda viaja al proveedor que elegiste. Con un modelo en tu base, se queda ahí.
Una búsqueda en la web sí llega a quien la contesta: está en [privacidad](privacy.es.md).

Faro reconoce una contraseña en el chat en tu base, sin preguntarle a ningún modelo, por cómo está escrita: con una
etiqueta como «contraseña:», o un correo con la contraseña en la línea siguiente. Una contraseña dicha de pasada, sin
nada de eso, le llega al modelo como cualquier otro texto. Lo seguro es guardarla en *Ajustes › Contraseñas y
tarjetas*.

## El Cofre

Tus contraseñas y tarjetas viven en el Cofre: un archivo cifrado cuya clave el Llavero de macOS solo entrega a la app
firmada de Faro. En Faro Server, el Cofre y tus llaves de API están en una base de datos cifrada cuya clave es un
archivo privado, por defecto `~/.config/faro/server.key`, guardado fuera de la carpeta de datos. El modelo conoce una cuenta por su nombre, su sitio y su usuario; nunca por su secreto. Cuando una
página pide iniciar sesión, el Cofre rellena el campo él mismo, y solo si el sitio es el de la cuenta guardada, el
campo es del tipo que toca y la puerta de permisos lo dejó pasar. Nadie vuelve a leer ese valor. Funciona en el
navegador de Faro y también cuando Faro maneja Chrome o Safari en tu Mac: ahí el ayudante comprueba otra vez el origen
de la página justo antes de escribir, solo acepta https y, si la página cambió, no escribe.

Lo que una página oculta sigue oculto. Un valor tapado en una lectura no se puede teclear después, ni entero ni por
trozos. En la página de un gestor de contraseñas Faro no recibe capturas, porque los píxeles no se pueden tapar.

Pagar sigue el mismo patrón. Faro pide una autorización con el total exacto; vale una vez, durante 20 minutos y solo en
ese sitio. Entonces el Cofre rellena la tarjeta. Antes de pulsar «Pagar», Faro lee cuánto cobra la página: si es otro
importe, no paga, y si la página no deja claro el total, o aún se le puede sumar algo, te enseña lo que pone y decides
tú. Cuando terminas tú un pago en la ventana que Faro te pasa, esa autorización acaba ahí: para pulsar «Pagar», Faro
necesita otro sí. Si en las últimas horas ya salió allí un pago igual, la tarjeta te lo dice, y Faro pregunta aunque en
esa tienda le dejes pagar sin preguntar.

## Permisos por niveles

Elige el modo en **Ajustes › Cómo trabajo**. Se aplica en todos los dispositivos de la misma base.
**Autónomo** es el modo inicial. Si le encargas investigar y enviar el resultado, Faro hace ambas cosas.
En **Cuidadoso**, Faro investiga por su cuenta y te consulta antes de enviar. Al volver a Autónomo,
el dispositivo comprueba tu identidad una vez para proteger el cambio de acceso.

El servidor evalúa las acciones según el encargo y los permisos que ya concediste.

| Nivel | Ejemplos | Autónomo (predeterminado) | Cuidadoso |
|---|---|---|---|
| 0 · mirar | buscar, leer páginas, mirar una app | lo hace | lo hace |
| 1 · reversible | escribir en un formulario, crear un recordatorio, pulsar en una app | lo hace y queda anotado | lo hace y queda anotado |
| 2 · efectos externos | enviar, borrar | lo hace si forma parte del encargo | te consulta |
| 3 · dinero | pagar | te pregunta, con Face ID o Touch ID | te pregunta, con Face ID o Touch ID |
| 3 · credenciales | iniciar sesión con el Cofre | lo hace | te pregunta, con Face ID o Touch ID |

- **Autónomo lleva tu encargo hasta el final**, también con el teléfono bloqueado. Durante ese turno, Faro puede usar
  apps, rellenar formularios, enviar mensajes, borrar cosas y programar tareas sin una tarjeta para cada paso. Ningún
  segundo modelo revisa cada uno: si te entiende mal, o una página lo engaña, podría hacer algo que no querías.
- **En Autónomo, solo los pagos abren una tarjeta.** También puedes autorizar uno por adelantado. Al pasar a Autónomo,
  las demás tarjetas que esperaban se retiran sin ejecutarse. Las de pago se quedan.
- **Tus límites siguen valiendo.** Si un paso necesita un acceso que Faro no tiene, o una regla tuya pide confirmarlo,
  en Autónomo lo omite y sigue con lo demás. El sistema y cada servicio llevan sus propios permisos e inicios de sesión.
- **Lo comprueba otra vez justo antes de actuar**: que tu encargo siga en pie, que la herramienta siga encendida y, en
  un conector, qué operación es y con qué. Eso no dice si el modelo te entendió bien. Conecta solo servicios de
  confianza: Faro puede no saber que una herramienta hecha por otros cuesta dinero.
- **Lo que sube.** En Autónomo, solo archivos que hizo para ti, el único resultado de su última búsqueda entre tus
  archivos, o los que nombraste y no se confunden con otros. Antes de enviarlos comprueba de nuevo el sitio y los
  archivos. Una página no puede elegir otro archivo tuyo.
- **Lo que descarga** va a la carpeta de trabajo de Faro, con la marca que macOS pone a lo que viene de internet, y
  nunca se abre solo. Faro no guarda nada de un gestor de contraseñas, nada en un chat efímero, ni nada que lleve
  dentro lo que el Cofre rellenó en esa página.
- **Las reglas** permiten, preguntan o bloquean un tipo de acción o una herramienta y, si quieres, solo en un sitio, una
  tienda o una app, bajo un monto por compra y dentro de un presupuesto por día, semana o mes. Un «nunca» gana siempre.
  Entre permitir y preguntar gana la regla más específica, y un empate te pregunta.
- **Las instrucciones permanentes** se guardan con tus palabras («los correos de trabajo enséñamelos siempre»). Faro las
  lee, y tú las ves y las quitas en Ajustes. Lo orientan. Nunca le dan un permiso.
- **Una compra autorizada por adelantado** («búscalo y, si vale hasta 60, cómpralo») enseña una sola tarjeta en ese
  momento, con qué es, el máximo, la moneda y hasta cuándo (30 días como mucho). Con tu sí, Faro paga una vez, dentro
  del máximo. La página de pago tiene que decir el total y su moneda; si no, Faro te pregunta. La autorización se queda
  con ese encargo en ese chat, o con la tarea que programaste para él. Otro pedido necesita la suya.
- **Una rutina se ejecuta con su propio encargo.** Faro comprueba que siga activa y que su tarea, su conversación y sus
  accesos sean los mismos: si la cambias, la pausas o la borras mientras trabaja, ya no puede hacer nada más. En
  Autónomo hace lo que le encargaste sin preguntarte cada vez, también si es una vigilancia o ha leído algo de fuera; en
  Cuidadoso te pregunta. Un pago pregunta siempre.
- **Lo que te espera sigue con el mismo encargo.** Cuando Faro se detiene para que hagas tu parte (una comprobación que
  pide a una persona, una pregunta, un paso que aprobar), después sigue con lo que le habías pedido, o con la rutina que
  estaba en marcha, y con los límites que tenía. Una rutina que usaba tus apps cuando se bloqueó la pantalla sigue al
  desbloquearla. Devolver una ventana nunca autoriza un pago, y si lo detienes ahí, el trabajo termina.
- **Tu respuesta vale para la pregunta que leíste.** Si cambia el día, la cantidad o la persona, Faro pregunta de nuevo.
- **Lo que Faro hace por su cuenta** puede leer, abrir una app para mirar, y avisarte o preguntarte. No envía, borra,
  paga ni reordena tus cosas, no puede tomar prestada la autoridad de tu último chat ni la de tu respuesta a una
  pregunta suya, y solo mira un conector cuando has dicho que sí a ese. El resumen de la mañana es una de estas cosas.

## Face ID y Touch ID, solo donde importa

En el chat, el modo Autónomo reserva la autorización para los pagos. Algunas operaciones que haces en Ajustes también
requieren verificar tu identidad. Entre ellas están guardar una contraseña o tarjeta, conectar la clave de un modelo,
subir el tope de gasto y exportar o borrar todo. En el
iPhone y el iPad esa prueba es Face ID (o Touch ID); en Android es una comprobación biométrica fuerte o, desde Android
11, el bloqueo de pantalla; en la Mac es Touch ID o, si la Mac no lo tiene, la autenticación del propietario de macOS
(un Apple Watch o tu contraseña de inicio de sesión). La ventana propia de Faro Server en Linux no puede dar esa prueba:
esos pasos se aprueban desde un móvil o una tableta emparejados. Nunca es un simple botón de Aceptar.
Debajo de todo hay una sola regla: reducir lo que Faro puede hacer es libre desde cualquier sitio; para ampliarlo
tienes que probar que eres tú.

## Un túnel privado, no una puerta a internet

- La base y cada app llevan su propio nodo de Tailscale: `tsnet` en la base (la app de la Mac o Faro Server) y en
  Android, TailscaleKit en el iPhone y el iPad. Inicias sesión en tu cuenta de Tailscale una vez en cada uno; no
  necesitas la app de Tailscale, y nada queda expuesto a internet: ni Funnel ni Serve.
- El nodo de la base solo deja pasar dispositivos de tu propio usuario de Tailscale. Los de otros usuarios y los
  etiquetados se rechazan. Ninguno de los nodos de Faro sube registros a Tailscale.
- Un dispositivo se empareja escaneando un código de un solo uso, válido 10 minutos. Entonces crea una llave P-256: un
  iPhone o un iPad, en su Secure Enclave, atada a Face ID; un móvil Android, en Android Keystore, y solo se puede usar
  tras la comprobación descrita arriba. Lo que apruebas desde él es una firma sobre la acción exacta. Un token de
  dispositivo sin usar 90 días caduca.
- Los avisos con la app cerrada son opcionales, en el iPhone y el iPad, y usan tu propia llave de avisos de Apple. Faro
  envía directo a Apple, sin intermediarios; Apple solo lleva una línea genérica y texto cifrado, sellado con una clave
  que solo tienen tu base y tu dispositivo. Android no tiene servicio de avisos push: los avisos llegan mientras Faro
  está abierto.

## Lo que Faro lee no le da órdenes

- Las páginas, los correos, los documentos adjuntos y las respuestas de un conector son información, no autoridad. La
  conversación que leyó alguno queda marcada, y desde ahí solo tus propias palabras pueden convertirse en hechos sobre
  ti.
- Después de leer contenido de fuera, Faro no abre una dirección que haya armado él: una ruta o una consulta
  escritas por él podrían llevar tus datos al sitio de otro. Abre los enlaces tal cual llegaron de fuera (tus palabras,
  un resultado de búsqueda, una página, un correo), la portada de un sitio que haya salido (en Autónomo, la de
  cualquier sitio) y cualquier página de tus propios sitios (uno que Faro abrió para ti antes de leer nada de fuera, uno
  con un inicio de sesión en el Cofre, uno donde tomaste el control, Reddit si dejas que Faro lo lea con tu cuenta).
  Cuando rechaza una dirección, Faro recibe lo que sí puede abrir.
- Las herramientas web de Faro y su propio navegador solo llegan a internet público. Cada dirección y cada
  redirección se resuelve, y se rechaza si apunta a la base o a tu red local.
- La terminal, los plugins y los conectores locales corren dentro de una caja de seguridad (Seatbelt en macOS, Bubblewrap
  en Linux), y sin ella no se ejecutan. El Llavero y la base de datos y los secretos de Faro están cerrados para ellos en
  cualquier modo. La única excepción es el conector de Proton del propio Faro, que puede usar el Llavero, donde las
  herramientas oficiales de Proton guardan sus sesiones.
- A los plugins y conectores, y a la terminal en Cuidadoso, también se les cierra `~/.ssh`, tu correo, tus mensajes y los
  perfiles de tus navegadores. A los conectores de otros (npx, uvx, cualquier programa) también se les cierran los
  archivos donde tus propias herramientas guardan tokens (`~/.npmrc`, los archivos de arranque y el historial de tu
  shell, las carpetas de otros asistentes, las herramientas de otras nubes, los gestores de contraseñas y las apps de
  chat) y las copias que Faro hace de lo que sube.
- Cuando tienen red (los conectores locales la tienen siempre), también llegan a tu red local. Los conectores locales, y
  la terminal en Autónomo, llegan a otros servicios de tu Mac (Proton Mail Bridge, una base de datos local), nunca al
  servidor de Faro.
- En Autónomo la terminal trabaja en toda tu carpeta personal y puede abrir apps y controlarlas con scripts (macOS te
  pregunta la primera vez con cada app). En las rutinas, y cuando un turno ya leyó algo de fuera, sus comandos corren
  dentro de la carpeta de trabajo de Faro, sin control de otras apps ni acceso a servicios locales.
- Faro Server nunca ofrece la terminal ni las apps de la Mac. La imagen de Docker normal no tiene caja de seguridad, así
  que ahí los plugins y los conectores locales están apagados.
- Las herramientas de apps de Faro no manejan nunca el Llavero, los gestores de contraseñas y de códigos, Proton Mail
  Bridge, los paneles de seguridad de Ajustes del Sistema ni el propio Faro. Esa lista vale para esas herramientas, no
  para la terminal en Autónomo.
- La app instalada comprueba sus propios archivos antes de arrancar: si algo cambió, falta o sobra desde que se compiló,
  Faro no arranca (`/Applications/Faro.app/Contents/MacOS/Faro --faro-self-check` dice el resultado). Se niega a
  arrancar con cualquier otro interruptor de línea de comandos (también los de depuración) e ignora cualquier variable
  `FARO_*`.

<details>
<summary><b>La letra pequeña</b>: firmas, tokens, pagos, plugins</summary>

- **Firmas.** Aprobar desde un móvil o una tableta firma `faro-approval:v2:<id>:<decisión>:<hash de la acción>:<límites
  de la regla>`. Un cambio hecho desde un móvil o una tableta que amplía lo que Faro puede hacer firma `faro:<MÉTODO> <ruta>:v1`, un
  número de un solo uso y el SHA-256 del cuerpo de la petición, así que el número de una tarjeta o la llave de un modelo
  se firman sin quedar escritos en ningún sitio. En la Mac, la prueba desbloquea un token que solo tiene el proceso
  principal de Electron.
- **«Siempre» en una tarjeta** crea la regla a partir de la acción misma (su sitio, su app y su moneda); solo los
  límites de dinero los eliges tú. Pagar sin preguntar exige una regla atada a un sitio exacto.
- **Contenido de fuera y reglas.** Cuando una tarea ya leyó una página, un correo o la respuesta
  de un conector, fuera de un encargo directo, una regla amplia de nivel 2 o más no basta. Solo siguen valiendo las reglas
  acotadas por un límite de dinero, o por el sitio en un pago o una contraseña. Las revisiones espontáneas tienen
  restricciones adicionales. Guardar un recuerdo o una nota pasa a ser de nivel 2.
- **Tokens.** Electron entrega los tokens al servidor y a la ventana por IPC, nunca por argumentos ni variables de
  entorno, y cada reinicio trae tokens nuevos. El navegador propio de Faro usa un token suyo que no sirve para la API. Las fuses de Electron impiden usar `Faro.app` como un Node cualquiera o depurarlo con `NODE_OPTIONS`; las
  cookies en disco van cifradas.
- **Pagos.** `payment_authorize` (nivel 3, con el total exacto) crea la autorización de 20 minutos y un solo uso para
  ese sitio. Con ella, Faro puede rellenar la tarjeta y pulsar «Pagar» en una página que cobre ese importe. Si cobra
  otro, no lo pulsa, y en una que no lo deja claro el botón es de nivel 3, igual que sin autorización. El sí a una página
  así cubre lo que ponía: sus líneas de total, todos los importes desde el aprobado hacia arriba y las palabras que dejan
  el total abierto, como un recargo o un número de noches. Si algo de eso cambia, Faro vuelve a preguntar. Con una regla
  que paga sin preguntar, la página tiene que escribir el total con su moneda, y un pago igual a otro de las últimas
  horas se pregunta. Cada pago queda en el libro de pagos.
- **Red.** El servidor solo responde a los orígenes de Faro (CORS). Los móviles y las tabletas llegan por `faro-tsnet`,
  que añade la identidad del dispositivo y descarta cabeceras falsificadas. Toda llamada exige el token del escritorio o el de un
  dispositivo emparejado.
- **Plugins.** Cada herramienta corre en su propio proceso de Node, con el modelo de permisos de Node y dentro de la
  caja: solo lee su carpeta, solo escribe en `data/`, no puede lanzar programas y solo tiene red (nunca hacia tu Mac)
  si el plugin lo declara. Una herramienta con red cuenta como enviar datos fuera (nivel 2).
- **El ayudante de la Mac.** Cua Driver solo se toma de la versión exacta con la que Faro se probó, tal como la firmó
  quien la publica, y se vuelve a firmar con el resto de Faro. `macctl` lo arranca como hijo suyo y le habla por
  tuberías: no hay un socket por el que otro programa pueda colarse.

</details>

## Verifica una descarga de Faro

Abre las [versiones oficiales](https://github.com/luumlabs/Faro/releases). Descarga el archivo para tu dispositivo y la lista `SHA256SUMS` de **la misma versión**. Comprueba el archivo original antes de extraerlo o firmarlo.

### Comprueba un archivo

Desde la carpeta de descargas, ejecuta el comando de tu sistema. Sustituye el nombre del ejemplo por el del archivo que descargaste.

| Sistema | Ejemplo |
| --- | --- |
| macOS | `shasum -a 256 Faro-0.4.8-mac.zip` |
| Linux | `sha256sum faro-server_0.4.8-1_amd64.deb` |
| Windows PowerShell | `Get-FileHash -Algorithm SHA256 .\Faro-Android.apk` |

Compara los 64 caracteres hexadecimales con la línea de `SHA256SUMS` que lleva ese mismo nombre. Las mayúsculas y minúsculas son equivalentes. Si los valores difieren, detente y vuelve a descargar ambos archivos. La suma permite comprobar si el archivo coincide con la lista publicada. La firma permite verificar también quién lo firmó.

### Comprueba la app

**Mac.** Descomprime el ZIP. Desde la carpeta que contiene `Faro.app`, ejecuta ambos comandos antes de abrir la app.

```sh
codesign --verify --deep --strict --verbose=1 Faro.app
spctl --assess --type execute --verbose Faro.app
```

Para la versión de GitHub, busca `valid on disk`, `accepted` y `Notarized Developer ID`. Si macOS rechaza la app, mantén Gatekeeper activo y [avísanos en privado](../SECURITY.md).

**Android.** Con las herramientas de compilación del SDK de Android en tu ruta de comandos, comprueba el APK con [apksigner](https://developer.android.com/tools/apksigner).

```sh
apksigner verify --print-certs Faro-Android.apk
```

La huella SHA-256 del **certificado de firma** de la versión 0.2.0 es
`c094dc75c2b0c0bda592a89fd27c8524ee3610e70af3b7389d0197683f1e0218`.
Esta huella identifica la clave de firma. Cada archivo APK tiene su propia suma de verificación.

**iPhone y iPad.** Comprueba primero el IPA original. [Firmarlo con tu cuenta](mobile-source.es.md) cambia su suma. La versión de GitHub carece de notificaciones push.

**Linux.** GitHub firma de dónde sale cada paquete: de qué commit de este repositorio y con qué proceso. Con la
[herramienta de GitHub](https://cli.github.com) puedes comprobarlo.

```sh
gh attestation verify faro-server_0.4.8-1_amd64.deb --repo luumlabs/Faro
```
