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

## OpenRouter

Entra con tu cuenta de OpenRouter o introduce tu propia clave. Al empezar, Faro usa
[`openrouter/free`](https://openrouter.ai/openrouter/free). OpenRouter elige un modelo gratuito disponible
para cada solicitud y puede cambiarlo entre mensajes. Si alcanzas los [límites de uso](https://openrouter.ai/docs/api/reference/limits),
puedes esperar o elegir otro modelo. Elegir uno de pago puede consumir tu saldo de OpenRouter.

## Qwen4 sobre oMLX

Qwen4-35B-A3B servido por [oMLX](https://github.com/jundot/omlx) en el puerto 8000 es una configuración local con
apoyo oficial: Faro lo encuentra en *Ajustes › Modelo de IA › En tu Mac* y le da la ficha que necesita: 200K de
contexto, imágenes, herramientas, los cuatro niveles de pensamiento del modelo enviados como `reasoning_effort` y un
tope de salida de 16K compartido por pensamiento y respuesta.

## Lo que queda

En *Ajustes › Modelo de IA › Lo que gasto* puedes consultar el gasto que registra Faro y editar tu tope mensual.
Las respuestas sin precio conocido pueden hacer que el total sea incompleto. Para ver el saldo de tu cuenta,
consulta el panel de tu proveedor. La [guía de privacidad](privacy.es.md) explica cuándo la base consulta ese saldo.

## La caché del prompt

El prompt se arma para la caché. Primero va lo estable: constitución, personalidad, una copia de la memoria congelada
por conversación y las herramientas en orden fijo. Después el historial, que solo crece. El contexto de cada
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
