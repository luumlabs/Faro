# Changelog

All notable changes to Faro. Versions follow `MAJOR.MINOR.PATCH`. A signed copy of the Mac app looks for new versions
in this repository’s releases (`luumlabs/faro`). See the [build guide](docs/building.md) for installation from source.

## [0.4.9] - 2026-12-25 · Mac early access

Faro finishes the payments you approve, what you ask it to do later finds the web again, and work that stops to wait for
you goes on to its end. Faro can also click on your Mac while a notification is on screen. Your data keeps the format of
0.4.0. What leaves your Mac changes in one thing: the words of the searches you order for later.
[Privacy](docs/privacy.md)

- **It makes the payment you approved.** Before it pays, Faro checks the total that the page shows. It knew only a few
  ways of writing one, so on many shops and portals, those that say *Total payment* or *Estimated total* for instance,
  your yes was not enough and it left the payment undone. Now it reads a total as each shop writes it, also one that
  comes as a sum, such as *2 × $34.90*. If the page shows another amount, Faro stops and tells you which. If the page
  does not settle it, because it speaks of a fee or a delivery that the total may not include, for instance, the card
  quotes those words and you decide, once. When a payment just like it went out in the last hours, the card tells you.
  And when you take the window to pay by yourself, Faro does not pay after you.
- **What you ask for is searched as in the chat, also when Faro does it later.** With a model on your own computer, your
  routines searched only with DuckDuckGo, which has begun to turn programs away, so they found no pages. Now they search
  with Exa and the others, as your chat already did. What Faro looks up on its own initiative still goes only to
  DuckDuckGo. If that does not answer, Faro asks you once whether it may use the others too, and *Settings › How I work*
  has the switch. *Private search* and ephemeral chats stay as they were.
- **Work that waits for you goes on for the same order.** When a page asked whether you are a person, you did your part
  and gave it back, but the routine had forgotten that it was yours and left the rest undone. Now it goes on to the end,
  with the limits it had, also when that chat was busy with something else or when you were using the Mac from another
  one. So does work that waited for an answer, or for you to unlock the Mac. If Faro closes meanwhile, every chat that
  was waiting goes on by itself or tells you. *Stop* ends the wait wherever you press it. You hear once that it is done,
  when it is, however late you gave it back, and a task that stops to ask you says what it needs. A watch for a single
  time is over when its work is, not before.
- **Your yes is for what you read.** If the day, the amount, the person or a fee that the page names changes, Faro asks
  again, however alike the words. And when it takes several steps in a row on a page, it does not press a button whose
  amount has changed since it looked.
- **It clicks on your Mac with a notification on screen.** While one shows, macOS lays a clear window over the whole
  screen. Faro took it for something in front and refused almost every click. It asks macOS now which window a click
  would reach.
- **It types on your Mac after a quiet while.** The part of Faro that works in an app without bringing it to the front
  lost its session after five idle minutes and did not open another, so every key was refused from then on. Now it opens
  one by itself and goes on.
- **It goes through a menu in one go.** Opening it, choosing and accepting failed about four times in ten, because what
  the menu brings was not there yet when Faro checked it. It looks at each thing when its turn comes, and you read once
  what all of it is for.
- **It types ordinary texts again.** After looking at a password manager, Faro could take the state of a tab for a
  password, and from then on refuse any text with that number in it.
- **Night is darker on iPhone and iPad.** The page is now almost black, and the cards and the field you write in go down
  with it. What you read stands out as before, and the Mac stays as it was. Android gets it with its next package, and
  there *Automatic* will follow your phone's day and night: until now it was always night.
- **Fewer false starts.** A notice about a version or a price could be turned back once or twice before it reached you.
  Closing a question that you had already answered gave Faro an error, and now gives it your answer.
- **When you say yes to something Faro proposed by itself** and it is a step that needs your order, such as sending a
  message, Faro tells you that a word of yours in the chat is enough.

### En español · 0.4.9 · 2026-12-25

Faro termina los pagos que le apruebas, lo que le encargas para más tarde vuelve a encontrar la web, y el trabajo que se
para a esperarte llega hasta el final. Además, Faro puede hacer clic en tu Mac aunque haya una notificación en pantalla.
Tus datos siguen en el formato de la 0.4.0. Lo que sale de tu Mac cambia en una cosa: las palabras de las búsquedas que
le encargas para más tarde. [Privacidad](docs/privacy.es.md)

- **Hace el pago que le aprobaste.** Antes de pagar, Faro comprueba el total que muestra la página. Solo conocía unas
  pocas maneras de escribirlo, así que en muchas tiendas y portales, por ejemplo los que ponen *Total payment* o
  *Estimated total*, tu sí no bastaba y dejaba el pago sin hacer. Ahora lee el total como lo escribe cada tienda,
  también si es una cuenta, como *2 × 34,90 €*. Si la página muestra otra cantidad, Faro se para y te dice cuál. Si la
  página no lo deja claro, por ejemplo porque habla de un recargo o de un envío que quizá no estén en el total, la
  tarjeta te cita esas palabras y decides tú, una sola vez. Si en las últimas horas salió un pago igual, la tarjeta te
  lo dice. Y si tomas la ventana para pagar por tu cuenta, Faro no paga después de ti.
- **Lo que le encargas se busca como en el chat, también cuando Faro lo hace más tarde.** Con un modelo en tu propio
  ordenador, tus rutinas solo buscaban con DuckDuckGo, que ha empezado a rechazar a los programas, así que no
  encontraban páginas. Ahora buscan con Exa y los demás, como ya hacía tu chat. Lo que Faro mira por iniciativa propia
  sigue yendo solo a DuckDuckGo. Si no contesta, Faro te pregunta una vez si puede usar también los otros, y en *Ajustes
  › Cómo trabajo* está el interruptor. *Buscar en privado* y los chats efímeros siguen como estaban.
- **El trabajo que se para a esperarte sigue con el mismo encargo.** Cuando una página preguntaba si eres una persona,
  hacías tu parte y se la devolvías, pero la rutina había olvidado que era un encargo tuyo y dejaba el resto sin hacer.
  Ahora llega hasta el final, con los límites que tenía, también si ese chat estaba con otra cosa o si usabas la Mac
  desde otro. Y lo mismo el que esperaba una respuesta, o a que desbloquearas la Mac. Si Faro se cierra mientras tanto,
  cada chat que esperaba sigue solo o te lo dice. *Parar* termina la espera, lo pulses donde lo pulses. Te avisa una
  sola vez, cuando está hecho, por tarde que lo devuelvas, y una tarea que se para a preguntarte te dice qué necesita.
  Una vigilancia para una sola vez termina cuando acaba su trabajo, no antes.
- **Tu sí vale para lo que leíste.** Si cambia el día, la cantidad, la persona o un recargo que nombra la página, Faro
  te lo pregunta otra vez, aunque las palabras se parezcan. Y cuando da varios pasos seguidos en una página, no pulsa un
  botón cuya cantidad haya cambiado desde que lo miró.
- **Hace clic en tu Mac aunque haya una notificación en pantalla.** Mientras se ve una, macOS extiende una ventana
  transparente por toda la pantalla. Faro la tomaba por algo que estaba delante y rechazaba casi todos los clics. Ahora
  le pregunta a macOS a qué ventana llegaría cada uno.
- **Escribe en tu Mac aunque lleve un rato sin hacerlo.** La parte de Faro que trabaja en una app sin traerla al frente
  perdía su sesión tras cinco minutos sin uso y no abría otra, así que desde entonces rechazaba cada tecla. Ahora la
  abre sola y sigue.
- **Recorre un menú de una vez.** Abrirlo, elegir y aceptar fallaba unas cuatro veces de cada diez, porque lo que trae
  el menú aún no estaba cuando Faro lo comprobaba. Ahora mira cada cosa cuando le toca, y tú lees una sola vez para qué
  es todo.
- **Vuelve a escribir textos normales.** Después de mirar un gestor de contraseñas, Faro podía tomar el estado de una
  pestaña por una contraseña, y desde entonces negarse a escribir cualquier texto con ese número.
- **La noche es más oscura en el iPhone y el iPad.** La página es ahora casi negra, y las tarjetas y el campo de
  escribir bajan con ella. Lo que lees resalta como antes, y la Mac sigue igual. En Android llegará con su próximo
  paquete, y allí *Automática* seguirá el día y la noche de tu teléfono: hasta ahora era siempre de noche.
- **Menos intentos en falso.** Un aviso sobre una versión o un precio podía ser rechazado una o dos veces antes de
  llegarte. Cerrar una pregunta que ya habías contestado le daba un error a Faro, y ahora le da tu respuesta.
- **Cuando dices que sí a algo que Faro te propuso por su cuenta** y es un paso que necesita tu encargo, como enviar un
  mensaje, Faro te dice que basta con que se lo pidas en el chat.

## [0.4.8] - 2026-12-24 · Mac early access

Dictation has a new model on the Mac, Cohere Transcribe 2. With noise around it makes a small part of the mistakes it
used to, and it starts in an instant. The iPhone and iPad app is new too. Your data keeps the format of 0.4.0, and what
leaves your Mac has not changed. [Privacy](docs/privacy.md)

- **It understands you where there is noise.** In our test recordings, made with synthetic voices, one or two words in
  a hundred come out wrong with noise around, where it used to be thirteen; in short orders, less than half as many as
  before.
- **It is there at once, and needs far less memory.** It is ready in a fifth of a second instead of nearly one, and
  takes about 0.3 GB for itself instead of 2.5. On disk it takes 1.4 GB. Your words still appear as you speak.
- **No words that nobody said.** A beep, a fan or a knock could come out written as “Thank you”. None of the 416 sounds
  we tried does now.
- **Cleaner text.** It leaves out the “um” and “uh”, and tells fourteen languages apart by itself.
- **Everywhere you dictate:** in the chat, in Faro on Screen, and from your phone, which your Mac hears as before.
- **If you already dictated with Parakeet or SenseVoice on your Mac,** the new model comes by itself and the old one
  goes. You can see it arrive, or cancel it, in *Settings › How I work*, which is also where you install it if you had
  none. Meanwhile your Mac’s own dictation hears you, so your voice still never leaves it.
- **Faro on Screen understands short orders better.** It reads all of what you say once it hears a voice, instead of
  only the stretch it took for one.
- **Settings stays where you are.** On a slow connection, the page you had chosen could jump back to the first one.

Faro Server for Linux keeps Parakeet, the faster of the two without a Mac’s graphics chip.

### En español · 0.4.8 · 2026-12-24

El dictado tiene un modelo nuevo en la Mac, Cohere Transcribe 2. Con ruido alrededor comete una pequeña parte de los
errores de antes, y arranca al instante. La app de iPhone y iPad también es nueva. Tus datos siguen en el formato de la
0.4.0, y lo que sale de tu Mac no cambia. [Privacidad](docs/privacy.es.md)

- **Te entiende donde hay ruido.** En nuestras grabaciones de prueba, hechas con voces sintéticas, salen mal una o dos
  palabras de cada cien con ruido alrededor, donde antes eran trece; en las órdenes cortas, menos de la mitad que antes.
- **Está listo al momento y necesita mucha menos memoria.** Tarda la quinta parte de un segundo, en vez de casi uno, y
  ocupa unos 0,3 GB para él en vez de 2,5. En el disco son 1,4 GB. Tus palabras siguen apareciendo mientras hablas.
- **Ninguna palabra que nadie dijo.** Un pitido, un ventilador o un golpe podían salir escritos como «Thank you». Ahora
  no pasa con ninguno de los 416 sonidos que probamos.
- **Texto más limpio.** Deja fuera los «eh» y «um», y distingue solo catorce idiomas.
- **En todos los sitios donde dictas:** en el chat, en Faro en pantalla y desde el móvil, al que escucha tu Mac como
  siempre.
- **Si ya dictabas con Parakeet o SenseVoice en tu Mac,** el modelo nuevo llega solo y el viejo se va. Puedes verlo
  llegar, o cancelarlo, en *Ajustes › Cómo trabajo*, que es también donde se instala si no tenías ninguno. Mientras tanto
  te escucha el dictado de la propia Mac, así que tu voz sigue sin salir de ella.
- **Faro en pantalla entiende mejor las órdenes cortas.** Cuando oye una voz lee todo lo que dices, en vez de solo el
  trozo que tomaba por voz.
- **Los Ajustes se quedan donde estás.** Con una conexión lenta, la página que habías elegido podía volver a la primera.

Faro Server para Linux sigue con Parakeet, el más rápido de los dos sin el chip gráfico de una Mac.

## [0.4.7] - 2026-12-24 · Mac early access

Dictation with Parakeet makes far fewer mistakes, and away from home you hardly wait for it. The iPhone and iPad app is
new too. Your data keeps the format of 0.4.0, and what leaves your Mac has not changed. [Privacy](docs/privacy.md)

- **Your sentences are heard whole.** Faro took every pause of half a second for the end of a phrase and read each
  piece by itself, so a moment to think cost you wrong words and a full stop in the middle. Now it reads all you have
  said as one text, and corrects it as you go on. In our test recordings, made with synthetic voices, that leaves a
  third of the mistakes, and less than half with noise around.
- **Short orders too.** With only a couple of words to go by, the model could take Spanish for another language:
  “Llama a mi mamá” came out as “Yame me me”. On a Mac, what it is in doubt about is now read a second time, after a short
  sentence in Spanish, and the surer reading stays. In our tests that halves the mistakes in short Spanish orders; those
  in English come out as well as before, and what it hears well takes no longer.
- **Nothing is dropped for being faint.** Before the model heard you, a detector decided what was a voice, and in a
  noisy place it could skip whole sentences. When you press to dictate, all of it is now read.
- **Away from home, hardly a wait at the end.** On a slow connection your phone fell behind, and when you let go it
  had to send the whole recording again: two or three seconds. Now it sends all that has gathered at once, and your
  words are there in less than one.
- **A lost connection does not hold up the next one.** If the link goes in the middle of a dictation, you can start
  another at once and see it written as you speak.
- **On a slower computer,** Faro reads in shorter stretches, so that you do not wait for a long one when you finish.

### En español · 0.4.7 · 2026-12-24

El dictado con Parakeet se equivoca mucho menos, y fuera de casa apenas lo esperas. La app de iPhone y iPad también es
nueva. Tus datos siguen en el formato de la 0.4.0, y lo que sale de tu Mac no cambia. [Privacidad](docs/privacy.es.md)

- **Escucha tus frases enteras.** Faro tomaba cada pausa de medio segundo por el final de la frase y leía cada trozo
  por separado, así que pararte a pensar te costaba palabras equivocadas y un punto en medio. Ahora lee todo lo que
  has dicho como un solo texto, y lo corrige según sigues. En nuestras grabaciones de prueba, hechas con voces
  sintéticas, queda un tercio de los errores, y menos de la mitad con ruido alrededor.
- **También las órdenes cortas.** Con solo un par de palabras, el modelo podía tomar el español por otro idioma:
  «Llama a mi mamá» salía como «Yame me me». En una Mac, lo que no le queda claro se lee otra vez, detrás de una frase
  corta en español, y se queda la lectura más segura. En nuestras pruebas, los errores en las órdenes cortas en
  español bajan a la mitad, las que dices en inglés salen igual de bien que antes, y lo que oye bien no tarda más.
- **Nada se pierde por decirlo bajito.** Antes de que el modelo te oyera, un detector decidía qué era voz, y en un
  sitio con ruido podía saltarse frases enteras. Cuando pulsas para dictar, ahora se lee todo.
- **Fuera de casa, casi sin espera al final.** Con una conexión lenta, el móvil se quedaba atrás y al soltar tenía que
  mandar otra vez la grabación entera: dos o tres segundos. Ahora manda de una vez todo lo que se ha juntado, y tus
  palabras están ahí en menos de uno.
- **Una conexión que se corta no retrasa el dictado siguiente.** Si se va a mitad de uno, puedes empezar otro al
  momento y verlo escrito según hablas.
- **En un ordenador más lento,** Faro lee en trozos más cortos, para que no esperes por uno largo al terminar.

## [0.4.6] - 2026-12-24 · Mac early access

What Faro answers you while it works is now always what it has really done. And with a model on your own computer, long
work has fewer waits in the middle of an answer, and shorter ones. The iPhone and iPad app is new too. Your data keeps the
format of 0.4.0, and what leaves your Mac has not changed. [Privacy](docs/privacy.md)

- **One voice.** If you wrote while Faro worked, a separate reply answered you: it could read the talk, but not what Faro
  had done. Asked “did you send it?”, it could say no when it had. Now the one doing the work answers you, with every step
  it has taken in front of it, and then goes on.
- **You read its whole answer.** It stays in the chat as Faro wrote it, instead of cut to one line above the next step,
  and what Faro does next goes under it.
- **It answers before it waits.** Faro does not begin a wait with a message of yours unanswered, and your words end a wait
  on a page too. What you ask along the way does not leave the work half done.
- **A notice if you have gone.** If you wrote as it worked and put the phone away, what it answers comes to you then, and
  not only when the work ends.
- **Comparing pages no longer makes it start over.** As Faro went from page to page, it took out of the conversation the
  list of what could be pressed on the ones it had left. A model on your own computer then had to read nearly all of it
  again before it went on, up to a minute and a half. Now that goes only when the conversation is about to be read again
  anyway.
- **One summary instead of two.** When a long piece of work filled the conversation, Faro summed up what came before and
  kept the whole of that work, so a second summary soon followed. Now the first one leaves room to go on.
- **Many screenshots leave together.** Once a conversation held more pictures than fit in a request, each new one pushed
  out another, and your model read it all again at every step. Now the oldest leave in one go, and the rest stay.

With the sizes of five weeks of real conversations, what changes about pages and summaries cuts that waiting by about half.

### En español · 0.4.6 · 2026-12-24

Lo que Faro te contesta mientras trabaja es ahora siempre lo que ha hecho de verdad. Y con un modelo en tu propio
ordenador, el trabajo largo tiene menos esperas a mitad de una respuesta, y más cortas. La app de iPhone y iPad también es
nueva. Tus datos siguen en el formato de la 0.4.0, y lo que sale de tu Mac no cambia. [Privacidad](docs/privacy.es.md)

- **Una sola voz.** Si escribías mientras Faro trabajaba, te contestaba una respuesta aparte, que leía la conversación pero
  no lo que Faro había hecho. A «¿lo mandaste?» podía decirte que no, y sí lo había mandado. Ahora te contesta quien hace el
  trabajo, con cada paso que ha dado delante, y luego sigue.
- **Lees su respuesta entera.** Se queda en el chat como Faro la escribió, en vez de cortada en una línea sobre el paso
  siguiente, y lo que hace después va debajo.
- **Contesta antes de esperar.** Faro no empieza una espera con un mensaje tuyo sin contestar, y tus palabras acaban también
  la espera en una página. Lo que preguntas por el camino no deja el trabajo a medias.
- **Un aviso si te has ido.** Si escribiste mientras trabajaba y guardaste el móvil, lo que te contesta te llega entonces, y
  no solo cuando acaba el trabajo.
- **Comparar páginas ya no le hace volver a empezar.** Según pasaba de una página a otra, Faro quitaba de la conversación
  la lista de lo que se podía pulsar en las que dejaba. Un modelo en tu propio ordenador tenía entonces que volver a
  leerla casi entera antes de seguir, hasta un minuto y medio. Ahora eso solo se quita cuando la conversación se va a leer
  otra vez de todos modos.
- **Un resumen en lugar de dos.** Cuando un trabajo largo llenaba la conversación, Faro resumía lo de antes y dejaba
  entero ese trabajo, así que al poco hacía falta otro resumen. Ahora el primero deja sitio para seguir.
- **Muchas capturas salen juntas.** Cuando una conversación tenía más imágenes de las que caben en una petición, cada una
  nueva echaba a otra, y tu modelo lo leía todo de nuevo en cada paso. Ahora las más antiguas salen de una vez, y el resto
  se queda.

Con los tamaños de cinco semanas de conversaciones reales, lo de las páginas y lo del resumen dejan esa espera más o menos en la mitad.

## [0.4.5] - 2026-12-24 · Mac early access

A small one, for whoever changes model or Mac. Your data keeps the format of 0.4.0, and what leaves your Mac has not changed.
[Privacy](docs/privacy.md)

- **A new model is judged by its own days.** Faro tells you when a model on your own computer reads much more slowly than
  before. If you had put another one behind the same name, it compared the new model with the old one, and told you to close
  its program. Now only what came after the change counts.
- **Waiting is only waiting.** When Faro waited on a page and nothing there moved, the chat marked that step as not confirmed,
  and your model read that it might not have worked. Now it says that it waited, and goes on.
- **To another Mac.** The privacy guide says [how to move Faro to another Mac](docs/privacy.md#moving-faro-to-another-mac) with
  your passwords, and there it opens at login if it did on the old one.

### En español · 0.4.5 · 2026-12-24

Una pequeña, para quien cambia de modelo o de Mac. Tus datos siguen en el formato de la 0.4.0, y lo que sale de tu Mac no
cambia. [Privacidad](docs/privacy.es.md)

- **Un modelo nuevo se mide con sus propios días.** Faro te dice cuándo un modelo en tu propio ordenador lee mucho más despacio
  que antes. Si habías puesto otro con el mismo nombre, comparaba el nuevo con el anterior y te decía que cerraras su programa.
  Ahora solo cuenta lo que vino después del cambio.
- **Esperar es solo esperar.** Cuando Faro esperaba en una página y allí no se movía nada, el chat marcaba ese paso como sin
  confirmar, y tu modelo leía que quizá no había funcionado. Ahora dice que esperó, y sigue.
- **A otra Mac.** La guía de privacidad explica [cómo pasar Faro a otra Mac](docs/privacy.es.md#pasar-faro-a-otra-mac) con tus
  contraseñas, y allí se abre al iniciar sesión si lo hacía en la de antes.

## [0.4.4] - 2026-12-24 · Mac early access

With a model on your own computer, Faro goes on from what it has already read, and calls it by its name. It also knows when you
get up. Your data keeps the format of 0.4.0, and what leaves your Mac has not changed. [Privacy](docs/privacy.md)

- **It goes on from what it has read.** With Splash or llama.cpp, some models on your own computer read the whole conversation
  again at midnight, and all of them for the last words of a task. Now they read only what is new, and what Faro answers while
  it works comes sooner.
- **Your model by its name.** An engine can serve one model under several names, old ones too, and Faro showed one of those. Now
  the button and the list say which model answers, with the levels of reasoning it really has.
- **What it types on a page comes out in order.** In the middle of a hashtag, some pages send the cursor back to the start,
  and the rest of the text went in before its beginning. Others drop what was there. Now Faro notices, and types it again.
- **Your morning begins when you get up.** On the Mac, Faro’s window comes to the front by itself after a restart, or when another
  one over it closes, and that counted as you being there. Faro could miss that you had got up, and your summary waited for its
  usual hour. Now only you using Faro or the Mac counts.
- **It says so before the disk is full.** Faro spoke of the disk only when it could no longer save anything. Now, with little
  room left, it tells you once, without a sound, and the Logbook says how much there is and what to do.
- **Copies of other days stay.** An update makes two copies of your data, one before and one after, and together they pushed out
  those of the days before. Now those stay where they are.
- **What you no longer use stops showing as broken.** The last failure of a provider you had left stayed in the Logbook for
  good. Now it leaves within a week.

### En español · 0.4.4 · 2026-12-24

Con un modelo en tu propio ordenador, Faro sigue desde lo que ya ha leído y lo llama por su nombre. Además sabe cuándo te
levantas. Tus datos siguen en el formato de la 0.4.0, y lo que sale de tu Mac no cambia. [Privacidad](docs/privacy.es.md)

- **Sigue desde lo que ya ha leído.** Con Splash o llama.cpp, algunos modelos en tu propio ordenador volvían a leer toda la
  conversación a medianoche, y todos para las últimas palabras de una tarea. Ahora solo leen lo nuevo, y lo que Faro te contesta
  mientras trabaja llega antes.
- **Tu modelo, por su nombre.** Un motor puede servir un mismo modelo con varios nombres, también antiguos, y Faro enseñaba uno
  de esos. Ahora el botón y la lista dicen qué modelo contesta, con los niveles de razonamiento que tiene de verdad.
- **Lo que escribe en una página sale en su orden.** En mitad de un hashtag, algunas páginas devuelven el cursor al principio,
  y el resto del texto entraba delante del comienzo. Otras sueltan lo que había. Ahora Faro lo nota y lo escribe otra vez.
- **Tu mañana empieza cuando te levantas.** En la Mac, la ventana de Faro se pone delante sola tras un reinicio, o al cerrarse otra
  que la tapaba, y eso contaba como que estabas ahí. Faro podía no enterarse de que te habías levantado, y tu resumen esperaba a su
  hora. Ahora solo cuenta que uses Faro o la Mac.
- **Avisa antes de que se llene el disco.** Faro solo hablaba del disco cuando ya no podía guardar nada. Ahora, si queda poco
  sitio, te lo dice una vez y sin sonido, y la Bitácora dice cuánto hay y qué puedes hacer.
- **Las copias de otros días se quedan.** Una actualización hace dos copias de tus datos, una antes y otra después, y entre las
  dos echaban a las de los días anteriores. Ahora esas se quedan donde están.
- **Lo que ya no usas deja de salir como estropeado.** El último fallo de un proveedor que habías dejado se quedaba en la
  Bitácora para siempre. Ahora se va en una semana.

## [0.4.3] - 2026-12-24 · Mac early access

What you ask Faro to watch never goes quiet. Your data keeps the format of 0.4.0, and what leaves your Mac has not changed.
[Privacy](docs/privacy.md)

- **A watch never goes quiet.** If what you asked Faro to watch brought something new at every look, such as a project’s stars
  and downloads, Faro took it for broken and stopped reading it. Now it goes on looking, less often if it has to, and tells you
  what is worth telling.

### En español · 0.4.3 · 2026-12-24

Lo que le pides vigilar nunca se queda callado. Tus datos siguen en el formato de la 0.4.0, y lo que sale de tu Mac no cambia.
[Privacidad](docs/privacy.es.md)

- **Una vigilancia nunca se queda callada.** Si lo que le pediste vigilar traía algo nuevo en cada mirada, como las estrellas y
  las descargas de un proyecto, Faro lo daba por estropeado y dejaba de leerlo. Ahora sigue mirando, más espaciado si hace
  falta, y te cuenta lo que merece la pena.

## [0.4.2] - 2026-12-24 · Mac early access

Faro keeps an eye on your things at night too, goes by your hour when you travel, and has room to learn again. Your data keeps
the format of 0.4.0.

- **At night too.** While you slept, Faro went on with what you had in hand, but nobody looked at what came in. Now it checks
  your calendar all night, and your mail too if you leave Mail open. Only what can’t wait for you to get up gets a proper look
  right away, and the rest is in your morning, which begins when you get up, also before your usual hour. What may wake you has
  not changed: a password that somebody changed, or money that left without you.
- **On your hour when you travel.** If your Mac stays at home, Faro goes by the hour of your phone. Your quiet hours, the
  morning summary, what comes back each day and the reminders it adds to your Mac all follow it, and nothing is skipped or done
  twice on the day of the trip. An all-day event written at home rings on the morning of its day where you are. It needs the new
  phone app, which tells your base its time zone and never where you are. [Privacy](docs/privacy.md)
- **Room to learn.** With its fifty skills taken, Faro could go weeks without learning a new one. Now a new one takes the place
  of what nobody has used in two weeks, or in a month and a half if it was used more than once. What you taught it and what a
  routine uses stay, and everything can be brought back.
- **It says when your model slows down.** Nothing told you why a model on your own computer had begun to answer late. Now, if
  it reads three times slower than in the days before, Faro says so in your Logbook and in Settings, with what to look at.
- **A yes counts only for what you answer.** If Faro had asked about a setting and you wrote “yes, send it” about something
  else, that yes could change the setting. Now it has to be an answer to that question.
- **Slides with room.** On the Mac and on a wide iPad, a full month, a long agenda or a chart with many bars could be drawn over
  the title of its slide. Now the slide grows to fit it.
- **Charts, one by one.** We looked at every kind on a phone, by day and by night. Today’s number can be read at night in a
  calendar, and a percentage is no longer said twice.
- **Nothing left to check by mistake.** When Faro handed you its browser and you did not get to it, that step stayed in the list
  as something to check, though Faro had done nothing there.

Early access: the hour of your phone has been tried with simulated trips, not on a real one.
[Tell us what fails](https://github.com/luumlabs/Faro/issues/new).

### En español · 0.4.2 · 2026-12-24

Faro cuida de tus cosas también de noche, sigue tu hora cuando viajas y vuelve a tener sitio para aprender. Tus datos siguen en
el formato de la 0.4.0.

- **También de noche.** Mientras dormías, Faro seguía con lo que teníais entre manos, pero nadie miraba lo que entraba. Ahora
  comprueba tu calendario toda la noche, y también tu correo si dejas Mail abierta. Solo lo que no puede esperar a que te
  levantes se mira a fondo en el momento, y lo demás está en tu mañana, que empieza cuando te levantas, también antes de tu
  hora. Lo que puede despertarte no cambia: una contraseña que alguien cambió o dinero que salió sin ti.
- **A tu hora cuando viajas.** Si tu Mac se queda en casa, Faro sigue la hora de tu móvil. Con ella van tus horas de silencio,
  el resumen de la mañana, lo que vuelve cada día y los recordatorios que añade a tu Mac, y el día del viaje no se salta ni se
  repite nada. Un evento de todo el día escrito en casa suena la mañana de su día allí donde estés. Necesita la app nueva del
  móvil, que le dice a tu base su zona horaria y nunca dónde estás. [Privacidad](docs/privacy.es.md)
- **Sitio para aprender.** Con sus cincuenta habilidades ocupadas, Faro podía pasar semanas sin aprender una nueva. Ahora una
  nueva ocupa el sitio de lo que nadie usó en dos semanas, o en mes y medio si se usó más de una vez. Lo que tú le enseñaste y
  lo que usa una rutina se queda, y todo se puede recuperar.
- **Te dice si tu modelo va lento.** Nada te explicaba por qué un modelo en tu propio ordenador empezaba a contestar tarde.
  Ahora, si lee tres veces más despacio que en los días anteriores, Faro te lo dice en la Bitácora y en Ajustes, con lo que
  conviene mirar.
- **Un sí cuenta solo para lo que contestas.** Si Faro te había preguntado por un ajuste y escribías «sí, mándalo» sobre otra
  cosa, ese sí podía cambiar el ajuste. Ahora tiene que ser la respuesta a esa pregunta.
- **Láminas con sitio.** En la Mac y en un iPad ancho, un mes lleno, una agenda larga o una gráfica con muchas barras podía
  dibujarse encima del título de su lámina. Ahora la lámina crece hasta que cabe.
- **Las gráficas, una a una.** Las miramos todas en un móvil, de día y de noche. El número de hoy se lee de noche en un
  calendario, y un porcentaje ya no se dice dos veces.
- **Nada pendiente de comprobar por error.** Cuando Faro te pasaba su navegador y no llegabas a tomarlo, ese paso se quedaba en
  la lista como algo por comprobar, aunque Faro no había hecho nada ahí.

Acceso anticipado: la hora de tu móvil se ha probado con viajes simulados, no en uno de verdad.
[Cuéntanos qué falla](https://github.com/luumlabs/Faro/issues/new).

## [0.4.1] - 2026-12-24 · Mac early access

A darker night, a quicker chat with a model on your own computer, and Faro in one language from end to end. Your data keeps
the format of 0.4.0.

- **A darker night.** In dark mode the paper, the cards and the writing field go a step down, to a deep charcoal that is not
  black. On iPhone and iPad it comes with their new app.
- **A model on your computer answers sooner.** Faro no longer makes it read a long conversation again each time a page or a
  step changes. It lightens the chat in one go, and sums it up between two answers. When there is a lot to read, the words
  “Reading the conversation” fill with ink as it goes, with Splash and llama.cpp.
- **Faro’s own work does not get stuck in the line.** If your engine keeps leaving it for last, Faro asks again beside the
  rest, one thing at a time. Your chat still goes first.
- **It goes on learning.** With fifty skills Faro had no room for another. Now, once a week and while you are away, it puts in
  order what it learned by itself: it joins what repeats and archives what it has not used in a month. What you taught it
  stays as it is, and everything can be brought back.
- **One language.** With Faro in English, some permission cards came out in Spanish, and so did your spending cap, a
  connection that failed, when a task runs and part of what Faro knows about you. Now they are all in yours.
- **One name for each thing.** The two modes, the ephemeral chat and every page of Settings are called the same wherever Faro
  names them.
- **On the phone**, the switch of your Mac’s calendar only turns it off. macOS asks for that permission on the Mac, so turning
  it on from afar always failed.
- **Providers with their own prices.** With OpenRouter, Faro looks after your things as often as with the others. When a
  provider says until when there is no more, Faro waits until then.
- **Look around first.** `npm run demo` opens the real Faro in your browser with an invented week. It needs no model and no
  key, and sends nothing anywhere.
- **Guides read again against the code**, and a third shorter. The [privacy page](docs/privacy.md) used to say that a private
  window of your browser stays out of what Faro sees of your screen. It never did, and now the page says so.
- **Gone.** What was left of the team of agents, a lookup of your balance at OpenRouter and DeepSeek that no screen showed,
  and other pieces that nobody could reach.

Early access: the local engines and Reddit have been tried against stand-ins, not in every version of the real thing.
[Tell us what fails](https://github.com/luumlabs/Faro/issues/new).

### En español · 0.4.1 · 2026-12-24

Una noche más oscura, un chat más ágil con un modelo en tu propio ordenador, y Faro en un solo idioma de principio a fin. Tus
datos siguen en el formato de la 0.4.0.

- **Una noche más oscura.** En modo oscuro, el papel, las tarjetas y el campo de escribir bajan un tono, hasta un carbón
  profundo que no llega a negro. En el iPhone y el iPad viene con su app nueva.
- **Un modelo en tu ordenador contesta antes.** Faro ya no le hace releer una conversación larga cada vez que cambia una
  página o un paso. Aligera el chat de una sola vez y lo resume entre dos respuestas. Cuando hay mucho que leer, las palabras
  «Leyendo la conversación» se llenan de tinta a medida que avanza, con Splash y llama.cpp.
- **Lo que Faro hace por su cuenta no se queda atascado en la cola.** Si tu motor lo deja siempre para el final, Faro vuelve a
  pedirlo a la par de lo demás, una cosa cada vez. Tu chat sigue yendo primero.
- **Sigue aprendiendo.** Con cincuenta habilidades, a Faro ya no le cabía otra. Ahora, una vez por semana y mientras no estás,
  pone en orden lo que aprendió por su cuenta: junta lo que se repite y archiva lo que no usó en un mes. Lo que le enseñaste
  tú se queda como está, y todo se puede recuperar.
- **Un solo idioma.** Con Faro en inglés, algunas tarjetas de permiso salían en español, y también el tope de gasto, una
  conexión que fallaba, cuándo corre una tarea y parte de lo que Faro sabe de ti. Ahora sale todo en el tuyo.
- **Un nombre para cada cosa.** Los dos modos, el chat efímero y cada página de Ajustes se llaman igual en todas partes donde
  Faro los nombra.
- **En el móvil**, el interruptor del calendario de tu Mac solo lo apaga. macOS pide ese permiso en la Mac, así que encenderlo
  desde lejos fallaba siempre.
- **Proveedores con precios propios.** Con OpenRouter, Faro cuida de tus cosas tan a menudo como con los demás. Cuando un
  proveedor dice hasta cuándo no hay más, Faro espera hasta entonces.
- **Echar un vistazo antes.** `npm run demo` abre el Faro de verdad en tu navegador, con una semana inventada. No necesita
  modelo ni llave, y no envía nada a ningún sitio.
- **Guías releídas frente al código**, y un tercio más cortas. La [página de privacidad](docs/privacy.es.md) decía que una
  ventana privada de tu navegador queda fuera de lo que Faro ve de tu pantalla. Nunca fue así, y ahora la página lo dice.
- **Lo que se va.** Lo que quedaba del equipo de agentes, una consulta de tu saldo en OpenRouter y DeepSeek que ninguna
  pantalla enseñaba, y otras piezas a las que nadie podía llegar.

Acceso anticipado: los motores locales y Reddit se han probado con imitaciones, no con todas las versiones de los de
verdad. [Cuéntanos qué falla](https://github.com/luumlabs/Faro/issues/new).

## [0.4.0] - 2026-12-23 · Mac early access

Faro looks after your things all day by itself, and it is made first for a model on your own computer. The panel over
your screen, the search, the memory and what the chat shows have been made again.

**Before you update.** Faro moves your data to a new format and copies it first. With no room on the disk for that copy,
it changes nothing and tells you. There is no way back to 0.3.x afterwards. Paired phones go on working with the new
base. Build their app again too: all that is new comes with it, and until then a small thing or two, like the preview
inside a search of your chats, does not open.

- **All day long.** Faro goes through what you have in hand, writes what it finds in a notebook and comes back to each
  thing when it may have changed. Open the notebook from the Logbook. New mail in Apple Mail and changes in your calendar
  are seen within minutes, and only what cannot wait rings. With your yes, it looks in your connectors too.
- **It tells you when it cannot look**, and when it can again. A look it promised is kept, or you hear why not.
- **It asks you less.** What you asked for already has your yes, sending and publishing included. Faro finds or chooses
  what is missing, and tells you what it chose. Once a date has passed it looks at how that went and closes it, instead
  of asking you. Payments still wait for you.
- **Models on your computer.** Faro knows how much your model holds in Ollama, LM Studio, llama.cpp, oMLX and Splash, and
  sends it what fits. Your chat goes ahead of Faro’s own work. If the program is closed, Faro opens Ollama or LM Studio
  and keeps your message until it answers. If the model fails, Faro says why at once. A model without tools can still
  talk with you. Nothing is counted: caps are for models you pay for.
- **One memory.** What you said in one conversation, Faro remembers in the rest, with a link to the moment. Search a
  few words and go to that message, and back. What you ask it to forget leaves every place it was kept in.
- **Work goes on.** A job cut by a quit, an update or a crash continues by itself, without doing a finished step again. A
  permission that was waiting still waits. A task that repeats goes on in a conversation of its own, and the chat where
  you asked for it says where.
- **Deep search.** Faro looks in several ways at once, reads the best pages whole and quotes them at their place. Reddit
  closed its public doors in November: with your yes, Faro reads its threads in its own browser with your account. It
  only reads, and a switch in Settings turns it off.
- **Faro on Screen has no modes.** It hears you from the key and answers from its first sentence. Ask where something is
  and a light goes to it and stays on it; ask for it done and Faro does it. Out loud, only a clear yes approves a step.
  The conversation is one of your chats, and what was waiting for you when the panel went reaches you as a notice.
- **Its hands.** Faro presses the control it read, in its own window and once, goes through several steps in one go and
  brings home the files a page gives. **Esc twice** stops it on your Mac; one Esc is yours.
- **In the chat.** You see Faro’s browser through one window that becomes the picture of how it was left. Charts turn and
  answer to the touch, slides share one sheet, and products come with their picture, their price and what is out of the
  ordinary. Faro asks for a permission with a question, and under it the very thing it is about to do.
- **Shopping.** Faro says it paid only once the shop has said so, and keeps the order number. An order that takes two
  presses is one payment.
- **Phones, from source.** A chat comes back in a fraction of the bytes, the first sign-in is asked once, and notices ring
  where nobody saw them.
- **Your data.** What you delete leaves the older copies too. A damaged base is made again from all that can be read.
  What leaves your Mac, and when, is on the [privacy page](docs/privacy.md).
- **Gone.** The team of agents, Gemini Live in the panel, two settings that changed nothing.

Early access: the local engines and Reddit have been tried against stand-ins, not in every version of the real thing.
[Tell us what fails](https://github.com/luumlabs/Faro/issues/new).

### En español · 0.4.0 · 2026-12-23

Faro cuida de tus cosas todo el día por su cuenta, y está pensado primero para un modelo en tu propio ordenador. Se han
rehecho el panel sobre la pantalla, la búsqueda, la memoria y todo lo que enseña el chat.

**Antes de actualizar.** Faro pasa tus datos a un formato nuevo y antes guarda una copia. Si esa copia no cabe en el
disco, no cambia nada y te lo dice. Después no se puede volver a la 0.3.x. Los móviles vinculados siguen funcionando con
la base nueva. Vuelve a compilar también su app: trae todo lo nuevo y, hasta entonces, alguna cosa pequeña no se abre,
como la vista previa al buscar en tus chats.

- **Todo el día.** Faro repasa lo que tienes entre manos, apunta lo que encuentra en un cuaderno y vuelve a cada cosa
  cuando puede haber cambiado. El cuaderno se abre desde la Bitácora. El correo nuevo de Apple Mail y los cambios del
  calendario se ven en minutos, y solo suena lo que no puede esperar. Con tu sí, mira también en tus conectores.
- **Te dice cuándo no puede mirar**, y cuándo vuelve a poder. Si prometió mirar algo, lo hace o te cuenta por qué no.
- **Te pregunta menos.** Lo que pediste ya tiene tu sí, también enviarlo o publicarlo. Faro averigua o elige lo que falta
  y te dice qué eligió. Cuando pasa una fecha, mira cómo fue y lo cierra, en vez de preguntártelo. Los pagos siguen
  esperando por ti.
- **Modelos en tu ordenador.** Faro sabe cuánto le cabe a tu modelo en Ollama, LM Studio, llama.cpp, oMLX y Splash, y le
  manda lo que entra. Tu chat va por delante de lo que Faro hace solo. Si el programa está cerrado, Faro abre Ollama o
  LM Studio y guarda tu mensaje hasta que conteste. Si el modelo falla, Faro te dice por qué en el momento. Un modelo sin
  herramientas también puede conversar contigo. No se cuenta nada: los topes son para los modelos de pago.
- **Una sola memoria.** Lo que dijiste en una conversación, Faro lo recuerda en las demás, con un enlace al momento. Busca
  unas palabras, ve a ese mensaje y vuelve. Lo que le pides olvidar sale de todos los sitios donde estaba.
- **El trabajo sigue.** Lo que corta un cierre, una actualización o un fallo continúa solo, sin repetir un paso acabado.
  Un permiso que estaba esperando sigue ahí. Una tarea que se repite continúa en su propia conversación, y el chat donde
  la pediste dice dónde.
- **Búsqueda a fondo.** Faro busca de varias maneras a la vez, lee enteras las mejores páginas y las cita en su sitio.
  Reddit cerró en noviembre sus puertas públicas: con tu sí, Faro lee sus hilos en su propio navegador y con tu cuenta.
  Solo lee, y un interruptor en Ajustes lo apaga.
- **Faro en pantalla no tiene modos.** Te oye desde la tecla y contesta desde la primera frase. Pregunta dónde está algo y
  una luz va hasta ahí y se queda; pídelo hecho y Faro lo hace. En voz alta, solo un sí claro aprueba un paso. La
  conversación es una más de tus chats, y lo que te esperaba al irse el panel te llega como aviso.
- **Sus manos.** Faro pulsa el control que leyó, en su ventana y una sola vez, da varios pasos de una vez y trae los
  archivos que da una página. **Esc dos veces** lo detiene en tu Mac; un solo Esc es tuyo.
- **En el chat.** El navegador de Faro se ve por una ventana que acaba siendo la foto de cómo quedó. Las gráficas giran y
  responden al tacto, las diapositivas comparten una misma lámina, y los productos traen su foto, su precio y lo que se
  sale de lo normal. Faro pide permiso con una pregunta y, debajo, justo lo que va a hacer.
- **Compras.** Faro dice que ha pagado solo cuando la tienda lo ha dicho, y guarda el número de pedido. Un pedido que se
  confirma en dos pasos es un solo pago.
- **Móviles, desde el código.** Un chat vuelve con muchos menos datos, la primera vez se entra una sola vez, y los avisos
  suenan donde nadie los vio.
- **Tus datos.** Lo que borras sale también de las copias anteriores. Una base dañada se rehace con todo lo que se pueda
  leer. Qué sale de tu Mac, y cuándo, está en la [página de privacidad](docs/privacy.es.md).
- **Lo que se va.** El equipo de agentes, Gemini Live en el panel y dos ajustes que no cambiaban nada.

Acceso anticipado: los motores locales y Reddit se han probado con imitaciones, no con todas las versiones de los de
verdad. [Cuéntanos qué falla](https://github.com/luumlabs/Faro/issues/new).

## [0.3.2] - 2026-12-20 · Mac early access

- **Spoken replies.** Faro ties each reading to the voice message you sent. Switching chats or stopping playback cancels pending speech.
- **Faro on Screen.** Reopening the panel discards stale model suggestions. If you need a different model, options with screen vision appear first within each connection.
- **Model connections.** Chat and helpers share one catalog request. Changing a connection keeps an older response from replacing your settings.
- **Chat history.** Messages stay in order when another device sends the same words or an older page arrives late.
- **Sessions.** Editing a question invalidates suggestions based on the previous conversation.
- **Delegation.** Similar requests in separate conversations stay separate. A paused helper keeps instructions that it has yet to start.
- **Reminders.** Changing your morning routine no longer repeats an all-day reminder. A failed digest can retry without rerunning the briefing.
- **Search.** Cancelling a queued search releases the chat immediately. Private results respect site filters even when the index ignores them.
- **Updates.** The menu and Settings share one download when you start an update from both places.
- **Privacy.** A late response from a previous Mac cannot replace notification settings after you switch bases. See [Privacy](docs/privacy.md).

### En español · 0.3.2 · 2026-12-20

- **Respuestas en voz alta.** Faro vincula la lectura al mensaje que dictaste. Cambiar de chat o detener la reproducción cancela la voz pendiente.
- **Faro en pantalla.** Al reabrir el panel se descartan las sugerencias antiguas. Si necesitas otro modelo, verás primero los que admiten imágenes dentro de cada conexión.
- **Conexiones.** El chat y los ayudantes comparten una consulta al catálogo. Al cambiar una conexión, una respuesta anterior ya no puede sobrescribir tus ajustes.
- **Historial.** Los mensajes mantienen el orden aunque otro dispositivo envíe las mismas palabras o una página anterior llegue tarde.
- **Sesiones.** Editar una pregunta invalida las sugerencias basadas en la conversación anterior.
- **Delegación.** Los encargos similares de chats distintos se mantienen separados. Al pausar un ayudante, se conservan las instrucciones que tiene pendientes de iniciar.
- **Recordatorios.** Cambiar tu horario matinal ya no repite el aviso de un evento de día completo. Si falla la entrega del resumen, Faro puede reintentarlo sin prepararlo de nuevo.
- **Búsquedas.** Cancelar una búsqueda en espera libera el chat de inmediato. Las búsquedas privadas respetan los filtros de sitio aunque el índice los ignore.
- **Actualizaciones.** Si inicias la actualización desde el menú y desde Ajustes, Faro realiza una sola descarga.
- **Privacidad.** Al cambiar de base, las respuestas pendientes de la Mac anterior ya no pueden sustituir la configuración de avisos. Consulta [Privacidad](docs/privacy.es.md).

## [0.3.1] - 2026-12-20 · Mac early access

- **Live dictation.** Install Parakeet (670 MB) once in Settings → How I work. Mac chat and Faro on Screen share the local recognizer.
- **Automatic selection.** Installed Parakeet comes first on Mac. Explicit dictation choices still win.
- **Chat previews.** See words as you speak. Only the final transcript enters the draft or the message you chose to send.
- **Short commands.** Releasing the mic flushes the last audio instead of waiting for another pause.
- **Spoken replies.** Press **⌘D** in Faro on Screen to talk. Your Mac reads the answer after the model finishes.
- **Quiet mode.** Tap the speaker to silence replies. Press **⌘D** during playback to interrupt and resume listening.
- **Model choice.** If your connection is unavailable or the model reports no tool support, choose a compatible connection for the panel alone.
- **Capture.** Minimize a voice-only session to continue talking. Minimizing with Live on ends sharing and audio. Close the panel to stop both. See [Privacy](docs/privacy.md).

### En español · 0.3.1 · 2026-12-20

- **Dictado en directo.** Instala Parakeet (670 MB) una vez en Ajustes → Cómo trabajo. El chat de la Mac y Faro en pantalla comparten el reconocimiento local.
- **Selección automática.** La Mac da prioridad a Parakeet instalado y respeta cualquier motor que tú elijas.
- **Vista previa.** Ves las palabras mientras hablas. Solo la transcripción final llega al borrador o al mensaje que elegiste enviar.
- **Órdenes cortas.** Al soltar el micrófono se procesa el final del audio sin esperar otra pausa.
- **Respuestas en voz alta.** Pulsa **⌘D** en Faro en pantalla para hablar. Cuando el modelo termina, la Mac lee la respuesta.
- **Silencio.** Toca el altavoz para silenciar las respuestas. Pulsa **⌘D** durante la lectura para interrumpir y volver a hablar.
- **Modelo del panel.** Si tu conexión no está disponible o el modelo declara que no admite herramientas, puedes elegir otra conexión compatible solo para el panel.
- **Captura.** Recoge el panel para seguir hablando en una sesión de solo voz. Si compartes pantalla, recogerlo detiene el vídeo y el audio. Cerrarlo siempre detiene ambos. Consulta [Privacidad](docs/privacy.es.md).

## [0.3.0] - 2026-12-20 · Mac early access

**[Faro on Screen](docs/features.md#faro-on-screen)** opens over the app you’re using in the direct Mac download.
Press **Control + Space** or choose **File → Faro on Screen**. With the panel focused, press **Command + D** to speak.
Press **Esc** twice to stop the task and end capture.

- **Guide me.** Ask where a control is and Faro can point to it, circle it or leave a note.
- **Take action.** Switch modes to let Faro operate the window. You can correct the task while it runs.
- **Live.** Choose the display you want to share. If you opt into Gemini Live with a compatible Google setup,
  Google receives streaming audio and images while the mic is on. See [Privacy](docs/privacy.md).
- **Sessions.** Search in context, preview how many questions will move and choose whether to move a topic.
  Queued replies and side questions follow the original exchange. Links between chats follow renames and disappear
  on deletion. Each chat has its own Stop control. Incognito chats stay separate.
- **Helpers.** Split research across temporary helpers, draft from several short messages and check progress
  without leaving the conversation. Sources appear together at the end.
- **Models and dictation.** Faro detects Splash and oMLX and lists a local model once across aliases.
  `Qwen4-35B-A3B` supports images, tools, 4 thinking levels, 200K context and 16K output. Automatic dictation
  stays on the Mac. Choosing Groq, Venice or OpenAI for dictation sends audio there even with a local chat model.
- **Routines.** Ask Faro to check something regularly. Review routines in Settings and lower your daily spending
  limit in chat. Raising or removing it requires your confirmation.
- **Browsing.** Open the original browser window on Mac or zoom the live view on iPhone and iPad.
  Agent Reach remains the primary search tool. If Exa reaches its limit, public searches can use other indexes.
- **Chat and Logbook.** Hand-drawn controls, a coastal opening animation and a single progress line make steps
  easier to follow. Pick an item from a row of product cards, open an article at its headline or answer a
  question with a tap. Internal tool calls stay out of session previews and search.
- **Reports.** Timelines preserve the dates you supply. Faro can draw family trees and organization charts,
  compare quotes on a slide and show annotated figures at full width.
- **Recovery.** A stopped reply keeps its visible text. Summaries preserve your words first. Reconnecting refreshes
  stale chats and badges, retries stay with the original base and slow transfers retain attachments and voice notes.
- **Privacy and reliability.** Forgetting a memory clears related notices. Paused providers stop receiving memories
  for indexing. Installed builds reject pages from the Vite development port. Unresponsive Linux bases restart,
  and Mac builds check startup before replacing the app.

#### Before upgrading

- **Finances.** The first launch removes stored bank connections, accounts, transactions and Actual Budget data.
  Revoke access separately at your bank provider. YNAB and PocketSmith remain available through their own sign-ins.
- **Specialists.** Faro archives permanent specialists and takes over their chats, tasks, skills and memories.
  Open specialist suggestions and unfinished team jobs are cancelled.

The Mac app, server, interface and mobile clients share the free, public `luumlabs/faro` repository.
See the [roadmap](ROADMAP.md) for the planned iPhone and iPad App Store edition.

### En español

**0.3.0 · 2026-12-20 · Acceso anticipado para Mac**

**[Faro en pantalla](docs/features.es.md#faro-en-pantalla)** se abre sobre la aplicación que estás usando en la
edición de Mac de descarga directa. Pulsa **Control + Espacio** o elige **Archivo → Faro en pantalla**.
Con el panel activo, pulsa **Comando + D** para hablar y **Esc** dos veces para detener la tarea y la captura.

- **Guíame.** Pregunta dónde está un control y Faro puede señalarlo, rodearlo o dejarte una nota.
- **Hazlo.** Cambia de modo para que Faro maneje la ventana. Puedes darle indicaciones mientras trabaja.
- **En vivo.** Elige qué pantalla compartir. Si activas Gemini Live con una configuración de Google compatible,
  Google recibe audio e imágenes en directo mientras el micrófono está activo. Consulta [Privacidad](docs/privacy.es.md).
- **Sesiones.** Lee los resultados en contexto, comprueba cuántas preguntas se trasladarán y decide si quieres
  mover el tema. Las respuestas en cola y los incisos acompañan al intercambio original. Los enlaces entre chats
  se actualizan al renombrarlos y desaparecen al borrarlos. Cada chat tiene su propio botón para detener la tarea.
  Las conversaciones de incógnito siguen separadas.
- **Ayudantes.** Reparte una investigación entre ayudantes temporales, prepara un borrador a partir de varios
  mensajes y consulta el progreso sin salir del chat. Las fuentes aparecen juntas al final.
- **Modelos y dictado.** Faro detecta Splash y oMLX y muestra cada modelo local una sola vez aunque tenga varios
  nombres. `Qwen4-35B-A3B` admite imágenes, herramientas, 4 niveles de razonamiento, 200K de contexto y 16K de salida.
  El dictado automático permanece en la Mac. Si eliges Groq, Venice u OpenAI para dictar, ese proveedor recibe
  el audio aunque uses un modelo local en el chat.
- **Rutinas.** Pide a Faro que revise algo periódicamente. Consulta las rutinas en Ajustes y baja el límite de
  gasto diario desde el chat. Subirlo o quitarlo requiere tu confirmación.
- **Navegación.** Abre la ventana original del navegador en Mac o amplía la vista en vivo desde el iPhone o
  el iPad. Agent Reach sigue siendo la herramienta principal. Si Exa alcanza su límite, las búsquedas públicas
  pueden recurrir a otros índices.
- **Chat y Bitácora.** Los controles dibujados a mano, la animación costera de inicio y una línea de progreso
  permiten seguir cada paso. Elige productos en una fila de tarjetas, abre un artículo por el titular o responde
  con un toque. Las búsquedas y vistas previas de sesiones omiten las llamadas internas a herramientas.
- **Informes.** Las cronologías conservan las fechas que indiques. Faro puede dibujar árboles familiares y
  organigramas, comparar ofertas en una diapositiva y mostrar cifras con notas a todo el ancho.
- **Recuperación.** Al detener una respuesta se conserva el texto visible. Los resúmenes dan prioridad a tus
  palabras. Al reconectar se actualizan chats y avisos, los reintentos permanecen en la base original y las
  conexiones lentas conservan los adjuntos y las notas de voz.
- **Privacidad y estabilidad.** Al olvidar un recuerdo se eliminan los avisos relacionados. Los proveedores en pausa
  dejan de recibir recuerdos para indexarlos. Las instalaciones rechazan páginas del puerto de desarrollo de Vite.
  Las bases Linux que dejan de responder se reinician y el instalador de Mac comprueba el arranque antes de sustituir la app.

#### Antes de actualizar

- **Finanzas.** En el primer arranque se borran las conexiones bancarias, las cuentas, los movimientos y los datos
  de Actual Budget guardados. Revoca los permisos por separado en tu proveedor bancario. YNAB y PocketSmith siguen
  disponibles con sus propios inicios de sesión.
- **Especialistas.** Faro archiva los especialistas permanentes y recibe sus chats, tareas, habilidades y recuerdos.
  Se cancelan las sugerencias abiertas de especialistas y los encargos de equipo pendientes.

La app de Mac, el servidor, la interfaz y los clientes móviles comparten el repositorio público y gratuito
`luumlabs/faro`. Consulta la [hoja de ruta](ROADMAP.es.md) para la futura edición de la App Store para iPhone y iPad.

## [0.2.0] - early access

The first signed version of Faro for Mac. Money and the chat's charts are now painted by hand and read with the lighthouse's
light, Faro makes slides, and articles open in a reader inside Faro. Still early access: what is here is tested and
works, but it may have bugs. The Mac app is version 0.2.0; the iPhone and iPad app that goes with it is still version
1.0.

### Get it
- **Mac** (Apple silicon, macOS 14 or later): signed with a Developer ID and notarized by Apple, with the notarization
  ticket stapled. A signed copy looks for new versions in this repository's releases, checks their signature, and
  installs one when you press *Update* in *Settings › This Mac*.
- **iPhone and iPad** (iOS 18.1 or later): built from source with your own Apple account, as in 0.1.0. The App Store
  comes later, with no date yet.

### New
- **Money you can explore.** At the top, the tide of your net balance day by day and this month's spending against
  last month's; below, your months (a column each, with a mark for what came in), the month's calendar with a spot per
  day, and what your AIs cost this month (a thin bar per day under your daily cap, a line per provider and, apart,
  what they charged to your bank). Run the lighthouse's light over any of them, with the pointer, a finger or the keys,
  to read it. Tap a day, a month, a stretch or a line of *Where it went* and the whole page answers: the list, the
  chart and the figure add up to the same cent, and every figure says which time it is about.
- **Charts in the chat, painted by hand**: watercolor washes with an exact ink edge on each value, the full pie and the
  ring with its total, the gauge as a dial, each line's name where it ends. You explore them the same way: the slip
  reads each value, two picks give their difference, a stretch its sum or change, the legend leaves one series alone,
  a long series zooms in (pinch, ⌘ and the wheel, a double tap, + − 0), and the numbers sort and copy. Two new kinds:
  flows between columns of names, and milestones on the axis.
- **Slides.** Each cover has its watercolor or a full-bleed photo, each section a brush stroke of light, each figure its
  ink line. Seen large, every slide is a 16:9 sheet, with its speaker notes (N) and full screen (F).
- **Articles you read in Faro.** The articles Faro shows you are cards, laid out by how many there are, that open in a
  reader beside the chat, in a centered sheet, or from below on the iPhone, with the sentence Faro quoted lit. The
  sources under an answer carry each site's drawn mark and open in the same reader.
- **Point at what you mean.** Pick up to 8 cards, or select words in an answer or in the reader, to ask about them,
  compare or summarize. What you point at goes as pills in the field and in your bubble, and reaches the model as
  content from outside, never as your instructions.
- **Verification codes, with your permission.** Turn on *Use the codes you receive* in *Settings › Passwords and cards*
  (off by default), say so in a chat, or use *Automatic*: Faro looks for the newest code from that site or app in your
  Messages and in Mail and puts it in that field without the model seeing it. Or type it in the box under *Your turn*
  or on its card, or in the chat while one is awaited, and it goes straight there. No code is kept, and nothing Faro
  read (a page, a mail) can give that permission.
- **Deleting from the Vault.** Ask Faro to delete an entry and its card shows exactly which (name, account, sites and
  when it was saved; never a secret), or the look-alikes, oldest first, for you to pick one. Only your button deletes
  it, with its secret and its permissions; from the iPhone or iPad, with Face ID. From Proton Pass only the local entry
  goes, and the card says so.
- **Files in the chat.** Faro finds files on your Mac with Spotlight, by words, type and date, also in your Photos
  library, and passes you photos, videos, audio and documents: a photo shows as itself, several as a gallery, a video
  plays and opens large, and you save or share them, on the iPhone and iPad too. A zip is not passed.
- **A specialist agent, suggested.** When you keep bringing Faro the same theme (travel, cooking, a hobby of yours), it
  offers you once a specialist agent for it: a card in the Logbook with its hand-drawn emblem (which then goes with it
  in your team), what it would use and its instructions. *Create* makes exactly that agent and opens its chat; *No,
  thanks* is never asked again for that theme. Faro looks once a day while you are away, only at what you wrote in your
  chats with it (never an incognito chat, nor what a page or a mail said), and its one small model call counts in what
  it spends by itself.
- **Short chat titles.** Each chat gets a short title after the first answer; it changes only when the topic really
  does, and stays once you rename the chat from the sessions sheet (on the Mac, iPhone and iPad). Nothing you asked
  Faro to forget and nothing from an incognito chat reaches a title. A new agent's chat is called "Meet …".
- **See what is left for the model you are using.** A small drawn lamp in the chat's header; tap it for a sheet. It
  shows what is left of your balance or quota where the provider says so (Faro asks OpenRouter and DeepSeek for it;
  Venice sends it with its answers), what is left of your own caps, or just what Faro has spent today and this month.
  When nothing says how much there is, the lamp is simply lit: no figure is made up. What is asked, and when, is in
  [docs/privacy.md](docs/privacy.md).
- **Pictures that show the work.** Faro can put a picture in the chat to show how it did a step, to compare two (before
  and after) or to explain something: one it saw (what its browser or your Mac showed, or one already in the chat) or
  one from a safe link or file. Several open as a gallery in the same viewer, where you zoom, save or share.
- **More charts and slides.** Four new kinds of chart (a hierarchy or mind map, a calendar by month, week or agenda, a
  2×2 matrix, and a flow or architecture diagram), explored like the others. Seven new slide layouts (a picture with
  points, cards, steps, before and after, a callout, a gallery and links). A slide that asks you to choose lets you tap
  an option or write your own answer right there, and a deck has a progress bar and an index of its slides.
- **Articles with their reason.** An article card keeps why Faro picked it, a description, a quote and its key points,
  with one tap to read it here (and how long it takes) or open it outside, to ask about it, or to copy it.
- **It shows where it is.** While Faro works on something long, the chat says which step it is on and what is done and
  left, and that summary survives long chats and restarts. A message you write meanwhile reaches it at its next step, and
  several in a row are answered together, attachments included.
- **A forgotten hold does not freeze Faro.** While you hold the browser or the Mac, a quiet strip with *Return control*
  shows, and after 10 minutes without activity it says you have held it for a while. A browser you forget is given back
  by itself after 30 minutes without activity; your Mac, after 15 minutes without activity and a minute without
  touching its keyboard or mouse (never while you may be using it). Faro never says the job was done.
- **The Vault: search and edit.** Find an entry by name or kind, and change one (a new password, the user, the sites,
  which agents may use it) without the saved secret ever being shown. On the iPhone and iPad, Face ID signs the change,
  and a phone cannot widen which agents may use an entry.

### Changed and fixed since 0.1.0
- More of the English interface reads in English: the local model ("Local model" in *Settings › AI model*), every row
  of a permission card (a purchase approved ahead, trust in a store, where a code comes from), the title of a mail
  card ("Send an email to …", "Draft for …"), and what the Logbook says Faro did, a payment included ("I paid €54.90
  at …").
- A tool call that the model writes as text is really made, and its markup never reaches your chat; a call that an
  answer only quotes is not run.
- Saving or removing a standing instruction shows the line itself in your chat, so none is saved without you seeing
  it.
- The Vault's form for a new account comes with the site Faro proposes, filled in for you to change, and says when you
  didn't write it or when the site is new to you.
- Working with the screen locked: a step refused while the Mac is unlocked says why, a locked-screen service that
  doesn't answer shows in *Settings › This Mac*, and the apps Faro opened are closed or hidden again at the end of the
  turn.
- Four audits of the whole code base, with their fixes and tests. Among them: uploading a file to a page goes through
  the same checks as a click, so it cannot press a button such as *Pay* without them; a purchase asks for your approval
  however its button is pressed, and an approved payment only goes through on a page that charges that total; a
  sandboxed process can no longer replace its own folder with a link that sends the next one elsewhere.
- The Mac signs in to Tailscale in your own browser, where signing in with Google works.
- Memory retrieval now respects facts corrected, forgotten or restricted while an embedding request is pending.
- Reprocessing the same source no longer counts as new evidence. Recoverable legacy reflection sources retain their
  identity across upgrades; missing or ambiguous history is not guessed.
- Correcting or retiring a fact updates its generated profile line immediately while preserving human-written
  sections and other still-valid facts.
- Short meaningful English preferences reach reflection, and exact memory deduplication no longer depends on the
  first five full-text search results.
- Skills can be listed while archived, restored, inspected through retained history and undone from the conversation.
  Merging preserves supporting files, relative references, procedural headings and historical access scopes.
- Skill updates preserve concurrent edits; interleaved reads count once per run. English teaching signals reach the
  learning loop, and changes pending across an incognito transition do not persist.
- Memory tools distinguish human statements, observations and inferences. Unsupported inference and repeated reads
  of the same observed source do not corroborate themselves; invented literal citations are discarded.
- Long tool results remain recoverable after compaction. Relevant sealed human decisions accompany later work;
  deleting their source chat removes derived context and summaries, including during active work.
- Explicit authentication answers are excluded from automatic memory and skill learning and from model-facing
  recovery of legacy material. Original records remain available for owner administration; refusals and changes
  of task remain usable, including answers to question cards.
- Deleting a chat uses partial indexes to find derived context in other chats, preserving deduplication and cleanup
  without scanning every ordinary message.
- When Faro reviews your movements and cannot settle one, it waits longer each time before trying that one again, stops
  after three tries that settle nothing and says the review needs attention, and starts again when a new movement
  arrives, you answer or you press *Review now*. It no longer asks the model the same thing again and again.
- Skills stay short. One past 8 KB is advised to keep its rules and move the detail to `references/` (saving is never
  refused). The weekly pass that archived skills nobody used, merged duplicates and trimmed repeated lines is off: it
  could rewrite a skill you taught, so Faro no longer runs it by itself.
- When Venice or OpenAI, which index your memories by meaning, answers «no balance», refuses your key or has no key
  left to send, Faro stops asking it for a while (an hour, then longer, up to a day), uses the other one if you have
  connected it, and tells you once in the Logbook that search by meaning is paused. It used to send hundreds of failed
  requests an hour.
- A notice about something that is failing (a provider out of credit, say) can be put aside from the top of Settings,
  and comes back only if something different fails.
- Steps on the web and on your Mac fail less: typing into formatted fields and fields that change as you type,
  password fields that switch between hidden and visible, and a text field that loses focus are handled; a click that
  cannot be placed safely in the background says why; and ordinary typing is no longer mistaken for a password being
  echoed. A checkbox that says «Pay» is no longer taken for a purchase button.
- The terminal Faro runs in its sandbox can check HTTPS certificates (the system's roots, never your Keychains), and
  Faro can list and stop the processes it started.
- Selecting text in a long answer no longer pushes the chat out of view on the iPhone, iPad and Mac.
- Faro decides when a notice sounds, and says why in its own words. Naming a password, a key or a token in a message no
  longer takes the whole message out of the conversation (only the one that carries the value stays out), your
  verification code is no longer taken for part of a date, and what Faro learns in a chat that read your bank is kept
  from agents you have not let read it.

### Known rough edges
- A few labels, notices and error messages still show in Spanish in the English interface.
- Copies of the Mac app you build yourself check for new versions but cannot install the signed ones: pull and build
  again.

### En español

La primera versión firmada de Faro para Mac. Finanzas y las gráficas del chat ya se pintan a mano y se leen con la luz del
faro, Faro hace láminas y los artículos se abren en un lector dentro de Faro. Sigue en acceso anticipado: lo que
hay está probado y funciona, pero puede tener errores. La app de la Mac es la versión 0.2.0; la de iPhone y iPad que la
acompaña sigue siendo la 1.0.

- **Mac** (Apple silicon, macOS 14 o posterior): firmada con un Developer ID y notarizada por Apple, con el recibo de
  notarización grapado. Una copia firmada busca las versiones nuevas en las releases de este repositorio, comprueba su
  firma e instala una cuando pulsas *Actualizar* en *Ajustes › Esta Mac*.
- **iPhone y iPad** (iOS 18.1 o posterior): se compila desde el código con tu propia cuenta de Apple, como en la 0.1.0.
  La App Store llegará más adelante, todavía sin fecha.

Lo nuevo:

- **Finanzas se recorre.** Arriba, la marea de tu neto día a día y el gasto del mes frente al anterior; debajo, tus
  meses (una columna cada uno, con la raya de lo que entró), el calendario del mes con una mancha por día y lo que
  cuestan tus IAs este mes. Pasa la luz del faro por cualquiera, con el puntero, el dedo o el teclado, para leerlo.
  Toca un día, un mes, un tramo o una línea de *En qué se fue* y toda la página responde: la lista, la gráfica y la
  cifra suman lo mismo, al céntimo.
- **Las gráficas del chat, pintadas a mano**, se recorren igual: la ficha dice cada dato, dos elegidas dan su
  diferencia, un tramo su suma o su cambio, la leyenda deja una serie sola, una serie larga se acerca y los números se
  ordenan y se copian. Dos clases nuevas: flujos entre columnas de nombres e hitos sobre su eje.
- **Láminas** con su acuarela o su foto a sangre; en grande, cada una es una hoja 16:9 con las notas del orador (N) y
  la pantalla entera (F).
- **Artículos que se leen en Faro**: tarjetas que abren su lector al lado del chat, en una hoja centrada o desde abajo
  en el iPhone, con la frase que citó Faro alumbrada. Las fuentes bajo una respuesta llevan la marca dibujada de cada
  sitio y se abren en el mismo lector.
- **Señalar lo que quieres decir**: elige hasta 8 tarjetas o selecciona palabras de una respuesta o del lector para
  preguntar por ellas, compararlas o resumirlas. Lo señalado llega al modelo como contenido de fuera, nunca como
  órdenes tuyas.
- **Códigos de verificación, con tu permiso**: *Usar los códigos que te lleguen* en *Ajustes › Contraseñas y tarjetas*
  (apagado de entrada), dicho por ti en un chat o en *Automático*. Faro busca el código más nuevo de ese sitio o esa
  app en tus Mensajes y en Mail y lo pone en su campo sin que el modelo lo vea; o lo escribes en la casilla bajo *Te
  toca*, en su tarjeta o en el chat mientras se espera, y va derecho allí. Ningún código se guarda, y nada que Faro leyó
  (una página, un correo) da ese permiso.
- **Borrar del Cofre**: pídeselo y su tarjeta te enseña exactamente qué ficha (nombre, cuenta, sitios y cuándo se
  guardó; nunca un secreto), o las que se le parecen para que elijas. Solo tu botón la borra, con su secreto y sus
  permisos; desde el iPhone o el iPad, con Face ID. De Proton Pass solo se va la ficha local, y la tarjeta lo dice.
- **Archivos en el chat**: Faro busca en tu Mac con Spotlight, por palabras, tipo y fecha, también en tu fototeca de
  Fotos, y te pasa fotos, videos, audios y documentos para verlos, guardarlos o compartirlos, también en el iPhone y el
  iPad. Un zip no se pasa.
- **Un agente especialista, propuesto**: cuando le llevas a Faro una y otra vez el mismo tema (viajes, cocina, una
  afición tuya), te propone una sola vez un agente para él, con una tarjeta en la Bitácora con su emblema dibujado a
  mano, lo que podrá usar y sus instrucciones. *Crear* hace exactamente ese agente y abre su chat; *No, gracias* no se
  vuelve a preguntar para ese tema. Faro mira una vez al día mientras no estás, solo lo que escribiste en tus chats con
  él (nunca un chat de incógnito ni lo que decía una página o un correo), y su única llamada al modelo cuenta en lo que
  gasta por su cuenta.
- **Títulos cortos para los chats**: cada chat recibe uno después de la primera respuesta, que cambia solo cuando cambia
  el tema de verdad y se queda cuando tú le cambias el nombre desde la hoja de sesiones. Nada de lo que le pediste
  olvidar ni de un chat de incógnito llega a un título.
- **Ver lo que queda del modelo que usas.** Una lamparita dibujada en la cabecera del chat; púlsala y se abre una hoja.
  Dice lo que queda de tu saldo o tu cupo donde el proveedor lo dice (Faro se lo pregunta a OpenRouter y a DeepSeek;
  Venice lo manda con sus respuestas), lo que te queda de tus topes, o solo lo que Faro ha gastado hoy y este mes. Si
  nada dice cuánto hay, la lámpara simplemente está encendida: ninguna cifra se inventa. Qué se pregunta y cuándo está
  en [docs/privacy.es.md](docs/privacy.es.md).
- **Imágenes que enseñan el trabajo.** Faro puede poner una imagen en el chat para enseñar cómo hizo un paso, comparar
  dos (antes y después) o explicar algo: una que vio (lo que mostró su navegador o tu Mac, o una que ya estaba en el
  chat) o una de un enlace o un archivo seguros. Varias se abren como galería en el mismo visor, donde acercas, guardas
  o compartes.
- **Más gráficas y más láminas.** Cuatro clases nuevas de gráfica (una jerarquía o mapa mental, un calendario por mes,
  semana o agenda, una matriz 2×2, y un diagrama de flujo o de arquitectura), que se recorren como las demás. Siete
  diseños nuevos de lámina (una imagen con puntos, fichas, pasos, antes y después, un destacado, una galería y
  enlaces). Una lámina que te pide elegir te deja tocar una opción o escribir tu propia respuesta ahí mismo, y el mazo
  tiene barra de progreso y un índice de sus láminas.
- **Artículos con su motivo.** La tarjeta de un artículo guarda por qué lo eligió Faro, una descripción, una cita y sus
  ideas clave, con un toque para leerlo aquí (y cuánto tarda) o abrirlo fuera, preguntar por él o copiarlo.
- **Enseña dónde va.** Mientras Faro trabaja en algo largo, el chat dice en qué paso está y qué está hecho y qué falta, y
  ese resumen sobrevive a los chats largos y a los reinicios. Lo que escribes mientras tanto le llega en su siguiente
  paso, y varios mensajes seguidos se contestan juntos, con sus adjuntos.
- **Un control olvidado no paraliza a Faro.** Mientras tienes el navegador o la Mac, se ve una franja discreta con
  *Devolver control*, y a los 10 minutos sin actividad dice que llevas un rato con él. El navegador que olvidas se
  devuelve solo a los 30 minutos sin actividad; la Mac, a los 15 minutos sin actividad y un minuto sin tocar su teclado
  ni su ratón (nunca mientras puedas estar usándola). Faro nunca dice que el encargo está hecho.
- **El Cofre: buscar y editar.** Encuentra una ficha por nombre o clase y cambia una (una contraseña nueva, el usuario,
  los sitios, qué agentes pueden usarla) sin que nunca se muestre el secreto guardado. En el iPhone y el iPad lo firma
  Face ID, y un teléfono no puede ampliar qué agentes usan una ficha.

Cambios y arreglos:

- Más de la interfaz en inglés se lee en inglés: el modelo local, cada fila de una tarjeta de permiso, el título de una
  tarjeta de correo y lo que la Bitácora cuenta que hizo Faro, también un pago.
- Una llamada que el modelo escribe como texto se hace de verdad, y su marcado nunca llega a tu chat; la que una
  respuesta solo cita no se ejecuta.
- Guardar o quitar una instrucción permanente enseña en tu chat la línea misma, así ninguna se guarda sin que la veas.
- El formulario de una cuenta nueva del Cofre trae el sitio que propone Faro, relleno y para cambiarlo, y avisa cuando
  no lo escribiste tú o es nuevo para ti.
- Con la pantalla bloqueada: un paso rechazado con la Mac desbloqueada dice por qué, un servicio de pantalla bloqueada
  que no responde se ve en *Ajustes › Esta Mac*, y las apps que Faro abrió se vuelven a cerrar u ocultar al acabar el
  turno.
- Cuatro auditorías de todo el código, con sus arreglos y sus pruebas. Entre ellos: subir un archivo a una página pasa
  por los mismos controles que un clic, así que no puede pulsar un botón como *Pagar* sin ellos; una compra pide tu
  aprobación la pulse como la pulse, y un pago aprobado solo sale en una página que cobra ese total; un proceso dentro
  de la caja ya no puede cambiar su propia carpeta por un enlace que lleve al siguiente a otra.
- La Mac inicia sesión en Tailscale en tu propio navegador, donde entrar con Google funciona.
- Memoria y habilidades: la búsqueda respeta lo corregido u olvidado mientras está en curso, la misma fuente ya no
  cuenta como evidencia nueva, el perfil se corrige al momento, Faro aprende también de preferencias breves en inglés,
  y las habilidades se pueden archivar, recuperar, revisar y deshacer desde la conversación sin perder cambios.
- Las respuestas de autenticación explícitas quedan fuera del aprendizaje automático y de la recuperación de memoria.
- Cuando Faro revisa tus movimientos y no consigue dejar uno resuelto, espera más cada vez antes de volver a intentarlo
  con ese, se detiene tras tres intentos que no resuelven nada y dice que la revisión necesita atención, y vuelve a
  empezar cuando llega un movimiento nuevo, respondes o pulsas *Revisar ahora*. Ya no le pregunta lo mismo al modelo
  una y otra vez.
- Las habilidades se mantienen cortas. A una de más de 8 KB se le aconseja dejar las reglas y pasar el detalle a
  `references/` (guardarla nunca se rechaza). La pasada semanal que archivaba las que nadie usó, juntaba las duplicadas
  y recortaba las líneas repetidas está apagada: podía reescribir una que tú le enseñaste, y Faro ya no la hace por su
  cuenta.
- Cuando Venice u OpenAI, que indexan tus recuerdos por significado, contestan «sin saldo», rechazan tu clave o se
  quedan sin clave que mandar, Faro deja de preguntarles un rato (una hora, luego más, hasta un día), usa el otro si lo
  tienes conectado y te dice una sola vez en la Bitácora que la búsqueda por significado está en pausa. Antes mandaba
  cientos de peticiones fallidas por hora.
- El aviso de algo que falla (un proveedor sin saldo, por ejemplo) se puede apartar desde arriba en Ajustes, y solo
  vuelve si falla otra cosa.
- Los pasos en la web y en tu Mac fallan menos: escribir en campos con formato o que cambian al teclear, campos de
  contraseña que alternan entre oculta y visible, y un campo de texto que pierde el foco se resuelven; un clic que no se
  puede colocar con seguridad en segundo plano dice por qué; y escribir con normalidad ya no se confunde con una
  contraseña repetida. Una casilla que dice «Pagar» ya no se toma por un botón de compra.
- La terminal que Faro usa en su caja puede comprobar los certificados HTTPS (las raíces del sistema, nunca tus
  Llaveros), y Faro puede listar y detener los procesos que arrancó.
- Seleccionar texto en una respuesta larga ya no saca el chat de la vista en el iPhone, el iPad y la Mac.
- Faro decide cuándo suena un aviso y dice por qué con sus palabras. Nombrar una contraseña, una clave o un token en un
  mensaje ya no saca el mensaje entero de la conversación (solo el que lleva el valor), tu código de verificación ya
  no se toma por parte de una fecha, y lo que Faro aprende en un chat que leyó tu banco no llega a los agentes a los
  que no has dejado leerlo.

Asperezas conocidas:

- Algunas etiquetas, avisos y mensajes de error todavía salen en español en la interfaz en inglés.
- Las copias de la app de la Mac que compilas tú buscan versiones nuevas pero no pueden instalar las firmadas: trae los
  cambios y vuelve a compilar.

## [0.1.0] - early access

First public version, as source code under the AGPL-3.0. Faro is a small team of AI agents that lives on your Mac,
with a companion app for iPhone and iPad. Early access: what is here is tested and works, but it may have bugs. The Mac
app is version 0.1.0; the iPhone and iPad app that goes with it is version 1.0.

### The Mac app (Apple silicon, macOS 14 or later; building it needs macOS 15.6 and Xcode 26, tested with Xcode 27)
- Three places and a gear: the Logbook (what Faro asks you, what it did, what is coming), the conversation, and Money;
  Settings behind the gear. English and Spanish.
- Its own browser, with its own sign-ins, shown live in the chat, with *Take control* and back.
- Using the apps on your Mac through accessibility, in the background, with a banner while it does and Esc to stop it.
  When a step can't be done in the background, the app comes to the front for a moment, usually when you have been
  away from the Mac for a while.
- Mail, calendar, reminders, contacts, notes, Shortcuts and Messages (reading, and sending iMessages) through Apple's
  apps, and Proton Mail through Proton Mail Bridge.
- Memory: a profile, memories with your own words as evidence, reflection when a conversation goes quiet, skills each
  agent writes for itself, and forgetting for real. Incognito conversations are never kept.
- Routines, follow-ups and a choice of initiative (nothing unasked, suggest, act), quiet hours and a budget of
  interruptions.
- Money, read-only: bank feeds through SimpleFIN, Enable Banking, GoCardless (accounts that already exist only), Pluggy
  or Akahu, and Actual Budget installed for you.
- Attachments (PDF, Word, spreadsheets, photos), hold to talk, answers read aloud if you want them, dictation on the
  Mac with Parakeet (SenseVoice keeps working where it was already installed), and the <kbd>⌥</kbd> <kbd>Space</kbd>
  quick panel.
- Models: DeepSeek, Venice, Groq, Anthropic, OpenAI, your ChatGPT plan, Google Gemini, xAI Grok, OpenRouter, OpenCode
  Zen, or a model on your Mac through Ollama, LM Studio or llama.cpp. More than 50 services through MCP.
- The security model: a permission gate with risk tiers and rules, the Vault for passwords and cards that the model
  never sees, Face ID and Touch ID for money and secrets, a sandbox for the terminal, plugins and local connectors, and
  an installed app that checks its own files.

### The iPhone and iPad app, version 1.0 (iOS 18.1 or later)
- The same three places, the live view of what Faro is doing, and approvals with Face ID, over a private Tailscale
  tunnel built into the app.
- Free to build from source with your own Apple developer account, and it always will be.

### Known rough edges
- A few labels still show in Spanish in the English interface: the local model's name in *Settings › AI model*, the
  fields of a purchase's permission card, the titles of the mail cards ("Borrador para…", "Enviar correo a…"), the
  card that hands you a CAPTCHA, and the on-screen banner while Faro uses your Mac, with its buttons.
- Three kinds of notices on the iPhone and iPad still arrive in Spanish when Faro speaks English: a permission waiting
  on the lock screen, the morning brief and reminders.
- Some error messages from the Mac, such as pairing with an expired code, still arrive in Spanish.
- There is no Mac download yet.
