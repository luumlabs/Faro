<p align="right"><a href="ROADMAP.md">English</a> · <b>Español</b></p>

# Hoja de ruta de Faro

Faro está en acceso anticipado. Esta página cuenta lo que funciona hoy y lo que viene después, sin fechas.

## Funciona hoy

- **Bases.** La app de la Mac, en Apple silicon con macOS 14 o posterior. Faro Server, desde la terminal de una Mac,
  instalado en Debian (amd64 o arm64) o arrancado con Docker. En un escritorio Debian, la ventana **Base Faro** te deja
  conversar en el PC y emparejar un móvil.
- **Móviles y tabletas.** [Compila el cliente móvil](docs/mobile-source.es.md) para iPhone y iPad con iOS 18.1 o posterior o para Android 7.0 o posterior. Emparéjalo con tu base por Tailscale. Un emulador de Android 14 conservó el permiso de notificaciones al pasar de la compilación 66 a la 68.
- **Sesiones por tema.** Un ayudante revisa las preguntas recientes en segundo plano. Con Splash local y capacidad libre, empieza mientras Faro responde. La sugerencia llega al terminar. Si cambias de tema puede proponerte una sesión nueva, volver a Faro o retomar otra conversación. Busca también entre títulos antiguos, contrasta tus preguntas con el contenido del destino y te muestra el tema y la sesión antes de que decidas. Para recuperar el comienzo del tema, revisa hasta 64 preguntas de los últimos 128 registros de diálogo. Acorta los textos largos para dejar espacio a las aclaraciones y separa las preguntas intercaladas. Al aceptar, conserva los intercambios relacionados completos sin volver a ejecutar los encargos.
- **Trabajo en paralelo.** Faro puede encargar a sus ayudantes búsquedas, análisis o textos completos y revisar lo que le devuelven. Puedes seguir hablando en el mismo chat y corregir el encargo durante el trabajo.
- **Productos.** El plugin incluido reúne opciones en fichas pequeñas con la información que publica la tienda. Toca una ficha para ver detalles, adjúntala a tu pregunta o selecciona varias. Algunos comercios restringen la lectura y el precio puede quedar sin verificar.
- **Herramientas locales.** Los plugins de precio por unidad y de zonas horarias funcionan sin conexión en las bases que admiten la ejecución aislada de plugins.
- **Avances en el chat.** En encargos largos, una frase breve sobre el paso actual te cuenta qué está haciendo Faro o qué acaba de comprobar. Toca la línea de actividad para ver los pasos anteriores. Cuando llega la respuesta, el resumen se pliega.
- **Fotos.** Desliza para recorrer las fotos de una respuesta. Toca una para ampliarla, guardarla o compartirla. Las comparaciones y las guías paso a paso mantienen su propio formato.
- **Respuestas visuales.** Faro puede mostrar el intervalo de precios de cada opción, comparar el antes y el después en una misma escala o marcar el avance previsto hacia una meta. En el chat, Faro puede reconocer pares, intervalos, distribuciones, flujos y patrones diarios en las cifras que le das. Faro también puede mostrar hitos con fecha, parentescos y relaciones de supervisión. Cada gráfica numérica tiene una vista de datos y también puede usarse en una lámina. Las gráficas conservan los decimales al leer o copiar una medida, incluso en variaciones porcentuales pequeñas de un indicador.
  Al preparar una presentación de presupuestos, Faro puede reunir las ofertas en una lámina y reservar el cierre para la decisión.
- **Buscar archivos.** Desde el chat puedes buscar por nombre en las carpetas accesibles de una base macOS o Linux. La búsqueda respeta los permisos de la base. En Linux recorre primero el trabajo del agente y tus carpetas de documentos, y deja fuera los montajes de red.
- **Volver al chat.** Cuando vuelves desde otra app, Faro comprueba la conexión con tu base antes de enviar lo que escribiste. Conserva el borrador durante la reconexión. A partir de la compilación 68 de Android, el chat guarda los borradores ordinarios mientras escribes. Probamos la actualización con el chat abierto y con Faro en segundo plano en un emulador de Android 14.
- **Vigilancias.** Puedes pedirle a Faro que te avise si cambia la hora o la sala de una cita de su calendario, o si se cancela. Elige si quieres el primer aviso o todos los cambios. La base comprueba el dato que te interesa antes de consultar al modelo. Desde el chat puedes ver qué está vigilando o cancelar un aviso.
- **Memoria.** Un solo Faro en todas las conversaciones. Recuerda lo que se habló en las demás, por palabras y por
  significado, con la fecha y el lugar, y puede volver a leerlo. Aprende cuando un chat queda en silencio, escribe sus
  propias habilidades y olvida de verdad.
- **Hace cosas por ti.** En la app de la Mac: su propio navegador, del que puedes tomar el control cuando quieras, las
  apps de tu Mac en segundo plano, las apps de Apple y Proton. En Linux: escritorios de trabajo, aislados en un
  contenedor o en un monitor que compartes desde tu PC. En KDE puedes elegir entre dos pantallas para compartir una y manejar su puntero. Conectores con más de 50 servicios, y cualquier servidor MCP.
- **Autonomía.** En Ajustes puedes elegir entre Autónomo, el modo predeterminado, y Cuidadoso. En Autónomo, Faro sigue tu encargo sin detenerse en cada paso. Cuidadoso añade confirmaciones para acciones sensibles. Los pagos necesitan tu autorización biométrica, que puedes dar por adelantado para una compra concreta.
- **Seguridad.** El Cofre mantiene las contraseñas y los números de tarjeta fuera de los mensajes al modelo. En modo Autónomo, solo los pagos y las autorizaciones de compra por adelantado abren tarjetas de aprobación en el chat. Algunas acciones de Ajustes, como guardar una contraseña o exportar todos los datos, requieren verificar tu identidad. [Cómo funciona la verificación](docs/security-model.es.md)
- **Modelos y voz.** Anthropic, OpenAI, Google Gemini, DeepSeek, Venice, Groq, xAI Grok, OpenRouter y más, o un modelo
  local con Ollama, LM Studio, llama.cpp, oMLX o Splash. Topes de gasto por día y por mes. Claude Code, instalado y
  abierto en tu base. Desde Docker también puedes elegir un modelo servido por el anfitrión. En la Mac, Parakeet reconoce español en el propio equipo y ajusta las tomas grabadas a bajo volumen.
  En 24 grabaciones en español de América Latina (670 palabras), el ajuste redujo los errores de transcripción de 32 a 26 a volumen bajo y de 53 a 43 al añadir ruido a ese mismo volumen, mientras que al volumen original se mantuvieron en 26. [Corpus de voz FLEURS de Google](https://huggingface.co/datasets/google/fleurs)

## Límites conocidos

- Si firmas tú la IPA comunitaria con una cuenta gratuita de Apple, el certificado de esa instalación dura siete días. Volver a firmarla e instalarla sobre la copia anterior renueva el certificado.
- Con la app cerrada, los avisos al momento necesitan una cuenta de desarrollador de Apple de pago y tu propia clave de
  push en el iPhone y el iPad. Android no tiene servicio de push: los avisos nuevos llegan mientras Faro está abierto.
- Las copias de la app de la Mac que compilas tú buscan versiones nuevas, pero no pueden instalar las firmadas.
- Una sola app de Faro por Mac: no se admiten copias abiertas a la vez en dos cuentas de macOS.

## Lo próximo

### Revisión de las conversaciones y el trabajo en paralelo

- **Sesiones.** Probar conversaciones que superan la ventana de 128 registros y cambios de tema sin palabras compartidas entre idiomas. Repetir en dispositivos físicos la prueba de aceptación cuando el destino cambia antes de tocar la sugerencia.
- **Delegación.** Medir el tiempo de respuesta durante trabajos largos con modelos locales pequeños y proveedores remotos. Comprobar qué ajustes sobreviven a una reconexión.
- **Productos.** Ampliar las pruebas con tiendas de distintos países, variantes y monedas. Revisar la cobertura cuando se agotan los índices de búsqueda.
- **Plugins.** Comprobar las actualizaciones en bases Linux con y sin aislamiento, conservando las preferencias previas.
- **Presentación.** Revisar Bitácora, los mensajes de progreso, el teclado, el contraste y la navegación con movimiento reducido en móvil y escritorio.

### Distribución y plataformas

- **App Store.** Publicar Faro gratis para iPhone, iPad y Mac. Comprobar el acceso de los revisores con una base aislada, las fichas de privacidad y el precio en cada territorio. La [prueba de App Sandbox](docs/building.es.md#probar-la-base-en-app-sandbox) cubre el aislamiento, el arranque, el panel rápido, la bienvenida, los adjuntos de texto del contenedor y la recuperación de un valor cifrado tras el cierre. El [empaquetado de Mac](docs/building.es.md#preparar-el-paquete-de-mac-app-store) compara el contenido antes y después de crear el instalador. Quedan el enlace con equipos físicos, las herramientas compatibles y la validación de los paquetes en Apple.
- **Distribución.** Preparar las descargas firmadas y las instrucciones de instalación para cada plataforma. Para las actualizaciones automáticas de la Mac queda por recuperar la clave original del actualizador.
- **Pruebas en equipos reales.** Probar móviles Android y repetir los recorridos de VoiceOver y Reducir movimiento en un iPhone físico. Ambos recorridos de accesibilidad pasaron en español e inglés en el simulador de iPhone.
- **Dictado en español.** Probar el dictado en vivo en Faro con hablantes de distintos acentos, a varias distancias del micrófono y con ruido de fondo cotidiano.
- **Modo oscuro.** Oscurecer ligeramente los fondos y paneles de Faro. El tono debe quedar más cerca del actual que del original, que era demasiado oscuro. Mantener la legibilidad del texto y dejar intacto el modo claro.
- **Escritorios de trabajo:** un invitado macOS en una máquina virtual, y pruebas en PCs Linux con varios monitores físicos.

## Plan de lanzamiento

La preliminar manual es el primer hito de distribución. El lanzamiento general y la promoción siguen este orden. Una fase se cierra cuando se ha comprobado el resultado que figura en su fila.

| Fase | Qué se comprueba |
| --- | --- |
| 0 · Cimientos | El repositorio público se puede compilar desde cero y la CI identifica qué revisión probó. |
| 1 · Auditoría | Cruzar cada base (app Mac, terminal Mac, Debian y Docker) con iPhone, iPad y Android. Probar emparejamiento, chat, permisos, desconexión, reanudación y revocación. Distinguir equipos físicos y simuladores en los resultados. |
| 2 · Privacidad | Revisar código, historial público, paquetes, registros y cada fotograma que se publique. Usar datos inventados en las demostraciones y comprobar que cada edición cumple la guía de privacidad. |
| 3 · Web, YouTube y Reddit | Probar preguntas naturales que necesiten una o varias de estas fuentes. Las búsquedas web generales consultan también Reddit. Faro elige qué páginas, hilos o subtítulos leer. Comprobar la cita y su enlace, también cuando falten subtítulos o el sitio restrinja la lectura. Comparar cobertura, precisión y tiempo en el chat y en `faro-research` con las mismas preguntas y un modelo local. |
| 4 · Aprender en el tiempo libre | Revisar resúmenes de varias conversaciones desde el último repaso, incluidas las cortas. Excluir incógnito y páginas web leídas. Consolidar solo las habilidades autoaprendidas y conservar las enseñadas por la persona. Respetar pausa y presupuesto, y pedir aprobación para un plugin nuevo. |
| 5 · Ayudantes y trabajo largo | Probar durante horas con modelos rápidos y lentos. En el chat ya puedes seguir a cada ayudante temporal y cambiar el encargo. Medir cuánto aportan a la respuesta, cuánto cuestan y cuánto tarda Faro en incorporar una corrección cuando el modelo está ocupado. Cada 40 pasos comprueba si avanza. El botón de parar sigue disponible. Tras suspensión o reinicio, reanuda lo pendiente y pide confirmación si una acción externa quedó en un estado incierto. |
| 6 · Descargas | Comprobar la instalación, las firmas y la procedencia en cada plataforma. Verificar por separado la notarización y las actualizaciones de la Mac, ambas arquitecturas de Debian, las actualizaciones de Android y la distribución gratuita para iPhone y iPad. |
| 7 · Página de GitHub | Abrir ambos README con el icono de la app. Grabar demos nuevas de la versión disponible y revisar en tres pasadas los textos, la descripción, los temas, los enlaces y la página pública. Cada enlace debe llegar al paquete y a las instrucciones de su plataforma. |
| 8 · Vídeo para Reddit | Revisar primero el guion y las viñetas. Preparar una apertura animada en 2D y escenas de la app con datos ficticios, en 16:9 y 4:5, con subtítulos en inglés y español. Verificar derechos de sonido, privacidad y las normas de cada comunidad antes de publicar. |
| 9 · Revisión completa | Retirar duplicados y código muerto, revisar las dependencias y repetir instalaciones, pruebas y revisión independiente sobre la misma candidata. |
| 10 · Lanzamiento | Publicar la versión aprobada, verificar desde fuera las descargas y sus sumas, y coordinar la promoción cuando estén listos la página y el vídeo. |

**Cómo instalar Faro hoy.** Consulta la [guía de compilación](docs/building.es.md) o las [instrucciones para móviles](docs/mobile-source.es.md). Cuando haya paquetes disponibles, los encontrarás en [Releases](https://github.com/luumlabs/faro/releases).

**Cambios de esta versión.** Al responder a una pregunta en el chat, Faro conserva la fila de actividad y su contenido visual. El código actual usa Agent Reach para investigar la web pública, Reddit y YouTube desde el chat y `faro-research`. Una fuente puede devolver resultados de búsqueda, el texto de una página, la descripción de un vídeo o sus subtítulos públicos. La fila de fuentes muestra los iconos de los sitios. Tócala para ver los títulos y enlaces. En búsquedas ordinarias, la base puede obtener el icono público del sitio. En reposo, Faro puede contrastar resúmenes de varios chats para revisar una habilidad autoaprendida. El chat puede delegar la lectura de hasta cuatro fragmentos que pegues y contrastar las citas con su fuente. Al paso 40 de una tarea larga también cuenta las llamadas repetidas y las acciones con efectos externos.

**Antes de publicar.** Abrir los README en español e inglés sin iniciar sesión. Comprobar que se vean las imágenes y los vídeos y que cada descarga anunciada esté disponible. Revisar los subtítulos y los derechos de la música antes de compartir un vídeo.

El plan del 8 de diciembre agrupa 15 decisiones en cuatro áreas. Faro seguirá siendo gratuito.

- **Instalación y distribución (1–6, 8).** Laboratorios Linux y Android, canales públicos para iPhone y iPad, alta en App Store Connect, notarización de Mac, avisos con la app cerrada, custodia de la firma Android y precio de Faro. TestFlight puede servir para pruebas antes de la App Store gratuita.
- **Privacidad (7, 13, 14).** Comparación de solo lectura con datos locales, revisión de nombres de modelos en ejemplos públicos y confirmación de que los datos de muestra son ficticios.
- **Publicación (9–11).** Derechos de la música, revisión de ramas antiguas antes de archivarlas y alcance de cada publicación. La preliminar y el anuncio para Reddit tienen revisiones independientes.
- **Uso de la base (12, 15).** Dónde consultar el saldo o límite de un proveedor y cómo configurar y recuperar una base sin pantalla.

## Más adelante

- Windows como invitado de trabajo.

## Cómo seguirlo

- El [CHANGELOG](CHANGELOG.md) cuenta qué cambió en cada versión.
- En [Releases](https://github.com/luumlabs/faro/releases) se publican las versiones nuevas.
- En [Issues](https://github.com/luumlabs/faro/issues) puedes avisar de un error o proponer una idea.
