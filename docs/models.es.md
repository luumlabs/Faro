<p align="right"><a href="models.md">English</a> · <b>Español</b></p>

# Modelos

Faro piensa con el modelo que tú elijas. Lo eliges la primera vez que abres Faro (si Ollama, LM Studio, oMLX o Splash
ya están en marcha en la Mac, Faro te lo ofrece). Para conectar otro proveedor, abre *Ajustes › Modelo de IA*.
Si ya tienes varios modelos conectados, toca el botón del modelo junto al micrófono para elegir uno y ajustar
cuánto razona, si admite esa opción.

El nivel que elijas también se aplica a respuestas breves, tareas programadas y ayudantes. En *Automático*,
Faro puede reducir el esfuerzo en pasos cortos. Lo pequeño que hace por dentro, como poner título a un chat o
resumirlo, no razona. Si cambias a un modelo con otros niveles, el selector muestra el nivel compatible que
Faro solicita. El modelo decide cuánto razona y si lo comunica.

Faro usa el programa oficial del proveedor para iniciar sesión. Si configuras un tope diario o mensual,
Faro reserva el coste máximo conocido de cada llamada antes de iniciarla para tener en cuenta las que siguen en curso.

## Un modelo en tu ordenador

Faro está pensado antes que nada para esto. No se cuenta ni se limita nada, y el trabajo propio de Faro sigue todo el día.

- **Tu chat va primero.** El trabajo propio de Faro cede el paso cuando escribes y sigue cuando has terminado.
- **Lee mientras escribes.** Lo que el motor tiene que leer antes de poder contestarte lo lee cuando abres el chat o
  empiezas a escribir, y no cuando ya has enviado el mensaje.
- **No lee dos veces.** Una conversación larga se aligera de una vez, cada cierto tiempo, y su parte antigua se resume
  donde el motor todavía la tiene presente. Cuando hay mucho que leer, las palabras «Leyendo la conversación» se van
  entintando según avanza, con Splash y llama.cpp.
- **Si su programa está cerrado**, Faro abre Ollama o LM Studio y guarda tu mensaje hasta que conteste.

| Motor | Qué hace Faro con él |
| --- | --- |
| Ollama | Pide todo el contexto que admitan el modelo y tu ordenador, y mantiene el modelo cargado 30 minutos. |
| LM Studio | Vuelve a cargar un modelo si tiene poco contexto, y luego descarga lo que cargó el propio Faro. |
| llama.cpp | Toma el contexto, las imágenes y el razonamiento de como lo hayas arrancado, en el puerto 8080 o el 9931. |
| oMLX | Lo encuentra en el puerto 8000. |
| Splash | También lo encuentra en el puerto 8000. Splash contesta varias peticiones a la vez, con tu chat por delante. Usa la 1.7.5 o una más nueva: las anteriores pueden dejar mucho rato esperando a lo último de la cola, y Faro tiene que volver a pedirlo. |

Qwen4-35B-A3B tiene su propia ficha en [oMLX](https://github.com/jundot/omlx) y
[Splash](https://github.com/incoai/splash): 200K de contexto, imágenes, herramientas, los cuatro niveles de pensamiento
del modelo enviados como `reasoning_effort` y un tope de salida de 16K compartido por pensamiento y respuesta.

## OpenRouter

Entra con tu cuenta de OpenRouter o introduce tu propia clave. Al empezar, Faro usa
[`openrouter/free`](https://openrouter.ai/openrouter/free). OpenRouter elige un modelo gratuito disponible
para cada solicitud y puede cambiarlo entre mensajes. Si alcanzas los [límites de uso](https://openrouter.ai/docs/api/reference/limits),
puedes esperar o elegir otro modelo. Elegir uno de pago puede consumir tu saldo de OpenRouter.

## Lo que queda

En *Ajustes › Modelo de IA › Lo que gasto* puedes consultar el gasto que registra Faro y editar tu tope mensual.
Las respuestas sin precio conocido pueden hacer que el total sea incompleto. Para ver el saldo de tu cuenta,
consulta el panel de tu proveedor. La [guía de privacidad](privacy.es.md) explica cuándo la base consulta ese saldo.

## La caché del prompt

El prompt se arma para la caché. Primero va lo estable: constitución, personalidad, una copia de la memoria congelada
por conversación y las herramientas en orden fijo. Después el historial, que solo crece, salvo lo que se aligera de una
vez cada cierto tiempo. El contexto de cada
turno (la hora, los recuerdos recuperados) va al final del mensaje nuevo y se guarda con él, para que se repita
idéntico en los turnos siguientes.

- **DeepSeek**: caché de disco automática por prefijo, aislada con `user_id`. En modo *thinking* con herramientas se
  devuelve el `reasoning_content` de cada turno (la API lo exige).
- **Venice**: sin el system prompt de Venice, con `prompt_cache_key` y las capacidades del modelo consultadas antes de
  enviar herramientas o razonamiento.
- **Anthropic**: marcas `cache_control` explícitas en las herramientas, el system prompt y el mensaje más nuevo. Duran
  una hora, para que un chat al que vuelves al rato no se pague entero otra vez; solo la del mensaje más nuevo de los
  trabajos que nadie espera dura cinco minutos. Los bloques de *thinking* se reenvían con su firma en los bucles de
  herramientas.
- **Command Code**: los modelos Claude van por `/messages` con las mismas marcas `cache_control` que Anthropic, que ahí
  duran cinco minutos; los demás van por `/chat/completions` con un prefijo estable y `prompt_cache_key`.
- **OpenRouter**: la mayoría de los modelos cachean solos; para Claude y Qwen Faro marca `cache_control`, y
  `session_id` mantiene a Faro en el mismo proveedor de destino. Los `reasoning_details` se reenvían.
- **OpenAI**: `prompt_cache_key`. **xAI**: `x-grok-conv-id`, para que Faro vuelva al servidor que guarda su caché.
  **Gemini**: caché implícita por prefijo. **Groq** y **OpenCode Zen**: un prefijo estable. **Local**: el servidor
  reutiliza su caché KV mientras el prefijo no cambie.
