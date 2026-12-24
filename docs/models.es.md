<p align="right"><a href="models.md">English</a> · <b>Español</b></p>

# Modelos

Faro piensa con el modelo que tú elijas. Lo eliges la primera vez que abres Faro y puedes cambiarlo cuando quieras, en
*Ajustes › Modelo de IA* o con el botón del modelo que hay junto al micrófono, también a mitad de una conversación.

## Un modelo en tu ordenador

Faro está pensado primero para esto. No hay contador, y el trabajo propio de Faro puede seguir todo el día. Si Ollama,
LM Studio, oMLX, Splash o llama.cpp está en marcha en el ordenador donde vive Faro, Faro lo encuentra solo.

- **Tu chat va primero.** El trabajo propio de Faro cede el paso cuando escribes y sigue cuando has terminado.
- **Lee mientras escribes.** Lo que el motor tiene que leer antes de contestarte lo lee cuando abres el chat o empiezas a
  escribir, no cuando ya has enviado el mensaje.
- **No lee dos veces.** Faro va añadiendo a la conversación y deja como está lo que el motor ya ha leído. Cuando se hace
  larga, resume su parte antigua y quita lo que ya no hace falta, todo de una vez y mientras el motor todavía la tiene
  presente. Con Splash y llama.cpp tampoco vuelve a empezar a medianoche ni para la última frase de un encargo, y cuando hay
  mucho que leer, las palabras «Leyendo la conversación» se van entintando según avanza.
- **Cada modelo, por su nombre.** Si tu motor pone un modelo nuevo bajo el nombre del que tenías, Faro enseña el nombre,
  el dibujo y los niveles del que te contesta.
- **Si su programa está cerrado**, en una Mac Faro abre Ollama o LM Studio y guarda tu mensaje hasta que conteste.
- **Si va más lento.** Cuando lee mucho más despacio que en los días anteriores, Faro te lo dice en la Bitácora y en Ajustes.
  Puede que otra cosa esté usando ese ordenador, o que haya que cerrar y volver a abrir su programa.

| Motor | Qué hace Faro con él |
| --- | --- |
| Ollama | Pide todo el contexto que admitan el modelo y la memoria de tu ordenador, hasta 128K, y mantiene el modelo cargado 30 minutos. |
| LM Studio | Vuelve a cargar un modelo si tiene poco contexto, y luego descarga lo que cargó el propio Faro. |
| llama.cpp | Lo encuentra en el puerto 8080 o en el 9931, y toma el contexto, las imágenes y el razonamiento de como lo hayas arrancado. |
| [oMLX](https://github.com/jundot/omlx) | Lo encuentra en el puerto 8000. |
| [Splash](https://github.com/incoai/splash) | También lo encuentra en el puerto 8000. Contesta varias peticiones a la vez, con tu chat por delante. Usa la versión 1.7.5 o una más nueva: las anteriores pueden dejar mucho rato esperando a la última de la cola. |

Faro conoce Qwen4-35B-A3B por su nombre. Si el motor no dice otra cosa, cuenta con 200K de contexto, imágenes,
herramientas y los cuatro niveles de razonamiento del modelo. Lo que piensa y lo que contesta comparten 16K de salida.
Con Splash y llama.cpp son 32K, sea cual sea el modelo.

## Un modelo en la nube

Se conecta en *Ajustes › Modelo de IA*.

- **Con una llave**: Anthropic, OpenAI, Google Gemini, DeepSeek, xAI Grok, Groq, Venice.ai, OpenRouter, Command Code y
  OpenCode Zen (experimental).
- **Con tu cuenta**: ChatGPT, que usa tu plan, y OpenRouter. También Google Gemini, si tienes un proyecto propio en Google
  Cloud. Entras en la página del propio servicio, desde el ordenador donde funciona Faro.
- **Claude** necesita una llave de API para conversar en Faro. Una suscripción de Claude sirve en Claude Code, que se abre
  por separado.

Si tu modelo se queda sin saldo o llega a su límite, Faro sigue con otro que ya te haya contestado antes, te lo dice en
una línea y vuelve a probar el tuyo al cabo de una hora. Un chat efímero nunca cambia de servicio por su cuenta.

## Cuánto piensa

Si el modelo permite elegirlo, el botón del modelo también dice cuánto piensa. El nivel que elijas vale en todas partes:
en los chats, en las tareas programadas y en los ayudantes. Con *Auto*, Faro usa el nivel habitual del modelo. Le pide
menos en Faro en pantalla y, con un modelo en tu ordenador, en lo que te contesta mientras sigue con un encargo, para que
no esperes. También cuando trabaja sin ti con un modelo en la nube, para gastar menos.

## OpenRouter

Entra con tu cuenta o pega una llave. Faro empieza con [`openrouter/free`](https://openrouter.ai/openrouter/free), que
manda cada petición a un modelo gratuito disponible en ese momento, así que el modelo puede cambiar de un mensaje a otro.
El uso gratuito tiene [límites](https://openrouter.ai/docs/api/reference/limits). Si llegas a ellos, espera o elige otro
modelo. Uno de pago gasta tu saldo de OpenRouter.

## Lo que queda

*Ajustes › Modelo de IA › Lo que gasto* enseña lo que Faro ha gastado este mes y te deja poner un **Tope al mes**. Al
llegar al tope, Faro deja de usar modelos de pago hasta que lo subas o empiece otro mes. Con un tope puesto, no usa modelos
cuyo precio no conoce.

Lo que Faro hace por su cuenta con un modelo de pago se detiene al llegar a 2 $ en un día. Si quieres otra cantidad, díselo en
el chat.

Esta es la cuenta que lleva Faro. El saldo que tienes está en la página de tu proveedor. Las conversaciones largas cuestan
menos de lo que parece, porque Faro las envía
[en un orden que los proveedores pueden reutilizar](how-it-works.es.md#el-camino-de-un-mensaje).
