// El «modelo» del corto: un servidor compatible con OpenAI que responde con guion, para que lo que se ve en las
// capturas sea verosímil y siempre igual. No piensa nada ni llama a nadie.
//   FILM_LANG=es PORT=47993 PACE=5000 node scripts/film/demo/model.mjs
// Guiones (por una palabra del mensaje): «Teide» navega, «mañana … maleta»/«tomorrow … suitcase» pide la compra por
// adelantado y programa la búsqueda de mañana, «maleta»/«suitcase» pide una compra, «mañana»/«tomorrow» cuenta el día,
// «regalo»/«gift» recuerda, «facturas»/«invoices» cuenta lo que hizo en la Mac, «fotos»/«photos» le pasa una foto y un
// vídeo de la carpeta inventada de la Mac (FILM_MAC), «mesa»/«table» le pregunta en el chat cuántos serán, con
// respuestas para tocar, «Japón»/«Japan» cuenta los vuelos y, al hablar de «Kioto»/«Kyoto», propone darle al viaje
// su propia conversación; «luz … gastado»/«electricity … used» enseña el consumo del año en
// una gráfica; «mochila»/«daypack» le enseña tres con su foto y su precio, y «Alisio» (la que ella elige) la deja en la
// cesta (la tarjeta del pago la pide la costura /corto/pagar del Faro del rodaje, y con su sí Faro lo cuenta);
// «factura de la luz»/«electricity bill» entra en la web de la compañía, que pide un código (la costura /corto/codigo
// deja la tarjeta y el aviso), y con el código dentro dice lo que encontró. Los títulos cortos de los chats salen de
// la misma palabra. PACE: milisegundos entre paso y paso del navegador (para poder mirarlo).
import { createServer } from 'node:http'

const PORT = Number(process.env.PORT ?? 47993)
const PACE = Number(process.env.PACE ?? 5000)
const EN = process.env.FILM_LANG === 'en'
const L = (es, en) => (EN ? en : es)

const sse = (res, chunks, delay = Number(process.env.DELAY ?? 30)) => {
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' })
  let i = 0
  const tick = () => {
    if (i < chunks.length) {
      res.write(`data: ${JSON.stringify(chunks[i++])}\n\n`)
      setTimeout(tick, delay)
    } else {
      res.write('data: [DONE]\n\n')
      res.end()
    }
  }
  tick()
}
// El modelo se llama como el local que Faro conoce por su nombre (shared/model-policy.ts isQwen4): la app le pone su
// dibujo y «Qwen4 35B A3B» en el botón del modelo. Lo mismo que dice demo/server.ts al agente.
const MODEL_ID = 'Qwen4-35B-A3B'
const chunk = (delta, finish = null) => ({ id: 'cmpl-corto', object: 'chat.completion.chunk', model: MODEL_ID, choices: [{ index: 0, delta, finish_reason: finish }] })
const words = (text) => [...text.match(/\S+\s*/g).map((w) => chunk({ content: w })), chunk({}, 'stop')]
const call = (name, args) => [chunk({ role: 'assistant', tool_calls: [{ index: 0, id: `call_${Date.now()}`, type: 'function', function: { name, arguments: JSON.stringify(args) } }] }), chunk({}, 'tool_calls')]
const textOf = (m) => (typeof m?.content === 'string' ? m.content : Array.isArray(m?.content) ? m.content.map((p) => p.text ?? '').join(' ') : '')

// Lo que Faro abre: en español, Wikipedia; en inglés, Wikivoyage (la Wikipedia en inglés va estos días con sus avisos
// de recaudación tapando la página, y eso no es Faro).
const PAGES = EN ? ['https://en.wikivoyage.org/wiki/Teide_National_Park', 'https://en.wikivoyage.org/wiki/Tenerife'] : ['https://es.wikipedia.org/wiki/Teide', 'https://es.wikipedia.org/wiki/Parque_nacional_del_Teide']
const BROWSE = [
  ['browser_open', { url: PAGES[0] }],
  ['browser_scroll', { direction: 'down', pages: 1 }],
  ['browser_scroll', { direction: 'down', pages: 1 }],
  ['browser_open', { url: PAGES[1] }],
  ['browser_scroll', { direction: 'down', pages: 1 }],
  ['browser_scroll', { direction: 'down', pages: 1 }],
]
/** Mañana a las 9:00 en la hora de la Mac, en ISO 8601 con su zona (lo que pide task_schedule). */
function tomorrowAtNine() {
  const d = new Date()
  d.setDate(d.getDate() + 1)
  d.setHours(9, 0, 0, 0)
  const off = -d.getTimezoneOffset()
  const pad = (n) => String(Math.abs(n)).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T09:00:00${off >= 0 ? '+' : '-'}${pad(Math.trunc(off / 60))}:${pad(off % 60)}`
}
// La carpeta de la Mac del rodaje (shots.ts la llena con lo que pinta el corto: una acuarela del Teide y el haz en vídeo).
const MAC = process.env.FILM_MAC ?? ''
const MEDIA = { photo: L('Teide al amanecer.heic', 'Teide at dawn.heic'), video: L('Subida al Teide.mp4', 'Teide climb.mp4') }
const FILES = { title: L('Del Teide', 'From the Teide'), charts: [{ type: 'files', items: [{ path: `${MAC}/${MEDIA.photo}` }, { path: `${MAC}/${MEDIA.video}` }] }] }
const ARTICLES = {
  charts: [
    {
      type: 'links',
      items: [
        {
          url: 'https://cuaderno.example/senderos-anaga',
          note: L('Crónica · El sendero circular de Cruz del Carmen y la mejor hora antes de la bruma.', 'Feature · The circular trail from Cruz del Carmen and the best hour before the mist.'),
          quote: L('Conviene salir de Cruz del Carmen antes de las nueve, cuando el alisio aún deja ver toda la cresta hasta el mar.', 'Set out from Cruz del Carmen before nine, while the trade wind still leaves the whole ridge clear down to the sea.'),
          highlights: [
            L('Tres horas a paso tranquilo entre helechos y laurisilva.', 'Three easy hours through ferns and laurel forest.'),
            L('Lleva una capa ligera para bajar hacia Taganana.', 'Bring a light layer for the descent toward Taganana.'),
          ],
        },
        {
          url: 'https://alisios.example/cielo-de-izana',
          note: L('Cumbres · Mirar las estrellas sobre el mar de nubes.', 'High ridge · Stargazing above the sea of clouds.'),
        },
        {
          url: 'https://mirador.example/mesas-del-norte',
          note: L('Mesa · Tres comedores tranquilos junto al muelle.', 'Dining · Three unhurried spots near the harbour.'),
        },
        {
          url: 'https://cumbre.example/mochila-de-altura',
          note: L('Guía · Agua, abrigo y calzado para piedra volcánica.', 'Guide · Water, layers and grippy soles for volcanic rock.'),
        },
      ],
    },
  ],
}
/** El consumo de luz del año: tres indicadores y las barras de cada mes, con su media y el mes en que cambió la tarifa. */
const MONTHS = L('Ene Feb Mar Abr May Jun Jul Ago Sep Oct Nov', 'Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov').split(' ')
const KWH = [312, 298, 265, 231, 204, 226, 268, 281, 244, 247, 212]
const POWER = {
  title: L('Luz de casa · 2026', 'Home electricity · 2026'),
  charts: [
    {
      type: 'kpi',
      unit: 'kWh',
      format: 'integer',
      items: [
        { label: L('Noviembre', 'November'), value: 212, delta: -14, deltaFormat: 'percent', deltaLabel: L('frente a octubre', 'vs October'), goodWhen: 'down' },
        { label: L('Media al mes', 'Monthly average'), value: 253 },
        { label: L('En lo que va de año', 'Year to date'), value: 2788, trend: KWH },
      ],
    },
    {
      type: 'bar',
      title: L('Consumo por mes', 'Use by month'),
      unit: 'kWh',
      format: 'integer',
      labels: MONTHS,
      series: [{ name: L('Consumo', 'Use'), values: KWH }],
      highlight: MONTHS.at(-1),
      target: { value: 253, label: L('Tu media', 'Your average') },
      marks: [{ at: MONTHS[8], label: L('Tarifa nueva', 'New tariff') }],
    },
  ],
}
/** Tres mochilas de tiendas inventadas (demo/server.ts las sirve, con las acuarelas que pinta el corto). */
const PACKS = {
  charts: [
    {
      type: 'things',
      items: [
        { url: 'https://deportescumbre.example/mochila-alisio', title: L('Alisio 20 L', 'Alisio 20 L'), price: L('64,90 €', '€64.90'), image: 'https://deportescumbre.example/mochila-alisio.png', note: L('540 g, con funda de lluvia. Entra en cabina.', '540 g, with a rain cover. Fits in the cabin.') },
        { url: 'https://monteverde.example/mochila-brezo', title: L('Brezo 24 L', 'Brezo 24 L'), price: L('79,00 €', '€79.00'), image: 'https://monteverde.example/mochila-brezo.png', note: L('Espalda ventilada y bolsillo para el agua.', 'Vented back and a pocket for water.') },
        { url: 'https://almacenesdelsur.example/mochila-roque', title: L('Roque 18 L', 'Roque 18 L'), price: L('42,50 €', '€42.50'), image: 'https://almacenesdelsur.example/mochila-roque.png', note: L('Sencilla y plegable, para llevar lo justo.', 'Simple and packable, for the bare minimum.') },
      ],
    },
  ],
}
const SLIDES = {
  title: L('Tres días en Tenerife', 'Three days in Tenerife'),
  subtitle: L('Sin prisas, entre el bosque húmedo y la cumbre', 'Unhurried days between cloud forest and summit'),
  slides: [
    {
      layout: 'cards',
      title: L('Tres días a buen ritmo', 'Three unhurried days'),
      subtitle: L('Mañanas al aire libre y tardes tranquilas junto al mar', 'Mornings outdoors and calm afternoons by the sea'),
      items: [
        {
          badge: L('Jueves', 'Thursday'),
          title: L('La Laguna y Anaga', 'La Laguna & Anaga'),
          detail: L('Paseo temprano entre laurisilva y almuerzo frente a la costa norte.', 'Early walk through laurel forest and lunch by the north coast.'),
          tone: 'good',
        },
        {
          badge: L('Viernes', 'Friday'),
          title: L('Las Cañadas y el Teide', 'Cañadas & Mount Teide'),
          detail: L('Teleférico a media mañana y mirador de Izaña al caer la tarde.', 'Mid-morning cable car and Izaña viewpoint at dusk.'),
          tone: 'accent',
        },
        {
          badge: L('Sábado', 'Saturday'),
          title: L('Garachico y regreso', 'Garachico & flight home'),
          detail: L('Charcos naturales por la mañana antes de volver al aeropuerto.', 'Natural sea pools in the morning before heading to the airport.'),
        },
      ],
    },
    {
      layout: 'choice',
      title: L('¿Qué ruta dejamos lista para el jueves?', 'Which route shall we set up for Thursday?'),
      subtitle: L('Las dos salen temprano antes de la bruma y vuelven a la hora de comer.', 'Both set off early before the mist and finish in time for lunch.'),
      asunto: 'ruta-jueves',
      options: [
        {
          label: L('Bosque de Anaga', 'Anaga cloud forest'),
          detail: L('Circular suave de 3 h desde Cruz del Carmen con vistas al mar.', 'Gentle 3 h loop from Cruz del Carmen with sea views.'),
          recommended: true,
          entonces: L('Apuntar la ruta de Anaga para el jueves a las 8:30', 'Schedule the Anaga route for Thursday at 8:30'),
        },
        {
          label: L('Roques de García', 'Roques de García'),
          detail: L('Sendero volcánico llano de 2 h al pie del Teide.', 'Flat 2 h volcanic trail at the foot of Mount Teide.'),
          entonces: L('Apuntar Roques de García para el jueves a las 9:00', 'Schedule Roques de García for Thursday at 9:00'),
        },
      ],
    },
    {
      layout: 'callout',
      kicker: L('Todo en orden', 'All in place'),
      title: L('Vuelo mañana a las 9:40 desde la T4', 'Flight tomorrow at 9:40 from Terminal 4'),
      body: L('Sal de casa hacia las 7:30 por las obras en la M-40.', 'Leave home around 7:30 to clear the M-40 roadworks.'),
      tone: 'good',
    },
  ],
}
const PROOF = {
  mode: 'proof',
  title: L('Pase del sendero confirmado', 'Trail pass confirmed'),
  images: [
    {
      image: 'https://senderosdeanaga.example/paso-1.png',
      label: L('Paso 1', 'Step 1'),
      caption: L('Cupo del jueves a las 9:00', 'Thursday 9:00 am slot'),
      detail: L('Elegí el turno temprano con plazas libres.', 'Picked the early slot with open spaces.'),
    },
    {
      image: 'https://senderosdeanaga.example/paso-2.png',
      label: L('Paso 2', 'Step 2'),
      caption: L('Resguardo #AT-418 guardado', 'Pass #AT-418 saved'),
      detail: L('A nombre de Marta Ríos, sin coste.', 'In Marta Ríos’s name, free of charge.'),
    },
  ],
}
const ERRAND = {
  what: L('la maleta de cabina', 'the cabin suitcase'),
  title: L('Buscar la maleta de cabina', 'Look for the cabin suitcase'),
  instructions: L(
    'Busca la maleta de cabina que vio Marta. Si en alguna tienda cuesta menos de 60 € con envío, cómprala con la autorización que dio; si no, cuéntale lo que encontraste.',
    'Look for the cabin suitcase Marta saw. If a store has it for under €60 with delivery, buy it under the yes she gave; if not, tell her what you found.'
  ),
}
/** El título corto de un chat, por lo que se habló (agents/titles.ts lo pide sin herramientas). */
const TITLES = [
  [/teide.*(fotos|photos)|(fotos|photos).*teide/, L('Fotos del Teide', 'Teide photos')],
  [/lecturas|reads/, L('Lecturas de la isla', 'Island reads')],
  [/láminas|laminas|slides/, L('Tres días en Tenerife', 'Three days in Tenerife')],
  [/pase.*sendero|trail pass/, L('Pase de Anaga', 'Anaga trail pass')],
  // antes que «Teide»: la mochila es para subir a él
  [/mochila|daypack/, L('Mochila para el Teide', 'A daypack for Teide')],
  [/teide/, L('Subir al Teide', 'Climbing Mount Teide')],
  [/(mañana|tomorrow).*(maleta|suitcase)/, L('Maleta de cabina', 'Cabin suitcase')],
  [/maleta|suitcase/, L('Maleta de cabina', 'Cabin suitcase')],
  [/regal|gift/, L('Regalo para mamá', 'A gift for Mum')],
  [/facturas|invoices/, L('Facturas de octubre', 'October invoices')],
  [/lucía|lucia/, L('Comida con Lucía', 'Lunch with Lucía')],
  [/japón|japon|japan|kioto|kyoto/, L('Viaje a Japón', 'Trip to Japan')],
  [/factura de la luz|electricity bill/, L('Factura de la luz', 'Electricity bill')],
  [/seguros de viaje|travel insurance/, L('Seguro de viaje', 'Travel insurance')],
  [/luz.*gastado|electricity.*used/, L('Luz de casa', 'Home electricity')],
  [/\b(mesa|table)\b/, L('Cena del sábado', 'Saturday dinner')],
]
const SAY = {
  browse: L(
    'Ya lo he mirado. Para subir al pico hace falta un permiso gratuito del parque, y se agota con semanas de antelación; el teleférico te deja a 3.555 metros sin él. ¿Te lo pido para el jueves?',
    'I had a look. The summit needs a free permit from the park, and it books out weeks ahead; the cable car takes you to 3,555 metres without one. Shall I request it for Thursday?'
  ),
  tomorrow: L(
    'Mañana a las 9:40 sale tu vuelo a Tenerife desde Barajas, T4. Sal de casa hacia las 7:30: hay obras en la M-40. Por la noche cenas con Ana y Pablo.',
    'Tomorrow at 9:40 your flight to Tenerife leaves from Barajas, T4. Leave home around 7:30: there are roadworks on the M-40. In the evening, dinner with Ana and Pablo.'
  ),
  buy: L('Te lo pregunto aquí abajo. En cuanto digas que sí, la compro.', 'I am asking you just below. Say yes and I will buy it.'),
  gift: L('Peonías. Cumple el lunes, y le gustan desde siempre. ¿Te encargo un ramo para que llegue ese día?', 'Peonies. Her birthday is on Monday, and she has always loved them. Shall I order a bunch to arrive that day?'),
  errand: L(
    'Dame la autorización desde ahora: mañana a las 9 la busco y, si está por menos de 60 €, la compro.',
    "Give me your yes now, and I'll look tomorrow at 9. Under €60, I buy it."
  ),
  errandYes: L('Hecho. Mañana a las 9 me pongo con ella.', "Done. I'll get on it tomorrow at 9."),
  mail: L(
    'Hola, Lucía.\n\n¿Te va bien comer el jueves a las 14:00 en La Lonja? Vuelvo de Tenerife el miércoles por la noche y tengo libre el jueves.\n\nUn abrazo,\nMarta',
    'Hi Lucía,\n\nWould you like to meet for lunch on Thursday at 2 pm at La Lonja? I get back from Tenerife on Wednesday evening and I have Thursday off.\n\nLove,\nMarta'
  ),
  payGo: L('Ya está en la cesta de Deportes Cumbre. Te pido el sí aquí abajo.', 'It is in the basket at Deportes Cumbre. I am asking for your yes just below.'),
  paid: L('Pagada. La recoges hoy en su tienda de Fuencarral, hasta las 21:00.', 'Paid. You can pick it up today at their Fuencarral shop, until 9 pm.'),
  invoices: L('Hecho: 7 facturas en la hoja Gastos 2026, pestaña Octubre.', 'Done: 7 invoices in the Expenses 2026 sheet, October tab.'),
  files: L('Aquí las tienes: la foto del amanecer y el vídeo de la subida.', 'Here they are: the sunrise photo and the video of the climb.'),
  articles: L('Te he reunido cuatro lecturas tranquilas; toca cualquiera para leerla aquí al lado.', 'I gathered four quiet reads for you; tap any card to read it right beside the chat.'),
  slides: L('Te lo he armado en tres láminas; en la segunda puedes elegir la ruta del jueves.', 'Here it is in three slides; on the second one you can pick Thursday’s route.'),
  slideChosen: L('Perfecto, dejo apuntado el bosque de Anaga para el jueves a las 8:30.', 'Great — I have set the Anaga cloud forest for Thursday at 8:30.'),
  proof: L('Listo: ya tienes el pase gratuito del jueves a las 9:00 (#AT-418).', 'All set: your free pass for Thursday at 9:00 (#AT-418) is confirmed.'),
  japan: L(
    'Hay vuelos desde 760 € con escala en Doha, y directos desde 1.100 €. ¿Miro también dónde dormir?',
    'There are flights from €760 with a stop in Doha, and direct ones from €1,100. Shall I look for places to stay too?'
  ),
  kyoto: L(
    'Tres noches en Kioto, cerca de la estación: el Granvia desde 210 € la noche, o un ryokan en Gion desde 180 €. ¿Te aparto alguno?',
    'Three nights in Kyoto, near the station: the Granvia from €210 a night, or a ryokan in Gion from €180. Shall I hold one for you?'
  ),
  power: L(
    'Noviembre ha sido tu mes más bajo desde mayo: 212 kWh, un 14 % menos que octubre. Desde que cambiaste la tarifa en septiembre vas por debajo de tu media.',
    'November was your lowest month since May: 212 kWh, 14% less than October. Since you changed tariff in September you have stayed below your average.'
  ),
  packs: L(
    'Tres que te sirven para la subida y puedes recoger hoy. La Alisio pesa la mitad que las otras y entra en cabina. ¿Te la pido?',
    'Three that would do for the climb, all for pick-up today. The Alisio weighs half as much as the others and fits in the cabin. Shall I order it?'
  ),
  insurance: L('Comparé tres. El de Alisios Viaje cubre cancelación y equipaje por 48 €. ¿Lo contrato?', 'I compared three. Alisios Travel covers cancellation and luggage for €48. Shall I take it out?'),
  billGo: L('Entro en Luz del Estrecho con tu usuario del Cofre.', 'I am signing in to Luz del Estrecho with your login from the Vault.'),
  billDone: L(
    'Ya estoy dentro. La factura de noviembre son 46,30 €, y la pasan al cobro el día 5. Te la dejé en Documentos › Facturas.',
    'I am in. November’s bill is €46.30, due on the 5th. I left it in Documents › Bills.'
  ),
  hello: L('Aquí estoy. Dime.', 'I am here. Tell me.'),
  done: L('Hecho.', 'Done.'),
  tableRoom: L('Tienen sitio el sábado a las 21:00.', 'They have room on Saturday at 9 pm.'),
  tableAsk: L('¿Cuántos seréis? La última vez, con Ana y Pablo, fuisteis cuatro.', 'How many of you? Last time, with Ana and Pablo, you were four.'),
  /** `n`: lo que eligió, como lo dijo el botón («para cuatro», «for four»). */
  tableBooked: (n) => L(`Hecho: mesa ${n} el sábado a las 21:00, junto a la ventana.`, `Done: a table ${n} on Saturday at 9 pm, by the window.`),
}
// Imitamos la revisión de tema de session-guide.ts. La interfaz y la decisión son las reales.
function review(text) {
  const { principal, conversacion } = JSON.parse(text)
  const turns = conversacion?.slice(-2) ?? []
  if (principal && turns.length === 2 && /japón|japan/i.test(turns[0].persona) && /kioto|kyoto/i.test(turns[1].persona)) {
    return { contexto: 'Viaje', destino: 'nueva', titulo: L('Viaje a Japón', 'Trip to Japan'), turnos: turns.map(t => t.turno) }
  }
  return { destino: 'aqui' }
}
/** La pregunta de la mesa, con sus respuestas para tocar (la recomendada primero; Faro añade «Otra cosa» y «Más tarde»). */
const TABLE = { pregunta: SAY.tableAsk, opciones: [{ etiqueta: L('Para cuatro', 'For four') }, { etiqueta: L('Para dos', 'For two') }, { etiqueta: L('Para seis', 'For six') }], recomendada: 1 }

const server = createServer((req, res) => {
  if (req.url.endsWith('/models')) {
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ object: 'list', data: [{ id: MODEL_ID, object: 'model' }] }))
  }
  if (req.url.endsWith('/embeddings')) {
    let embRaw = ''
    req.on('data', (d) => (embRaw += d))
    req.on('end', () => {
      const inp = JSON.parse(embRaw || '{}').input
      const list = Array.isArray(inp) ? inp : [inp ?? '']
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ object: 'list', data: list.map((_, index) => ({ object: 'embedding', index, embedding: Array.from({ length: 64 }, (__, k) => (k === 0 ? 1 : 0)) })) }))
    })
    return
  }
  let raw = ''
  req.on('data', (d) => (raw += d))
  req.on('end', () => {
    const body = JSON.parse(raw || '{}')
    const msgs = body.messages ?? []
    const last = msgs.at(-1)
    const sys = textOf(msgs.find((m) => m.role === 'system'))
    const lastUserAt = msgs.map((m) => m.role).lastIndexOf('user')
    const t = textOf(msgs[lastUserAt]).split('<contexto>')[0].split('<context>')[0].toLowerCase()
    const ran = msgs.slice(lastUserAt).filter((m) => m.role === 'tool').length
    console.log(`[corto] ${req.url} last=${last?.role} tools=${(body.tools ?? []).length} ran=${ran} «${t.slice(0, 70).replace(/\n/g, ' ')}»`)
    // Quien interpreta la confianza de compras espera JSON y nada más.
    if (sys.includes('confianza de compras')) return sse(res, [chunk({ role: 'assistant', content: JSON.stringify({ decision: 'none', reply: SAY.done }) }), chunk({}, 'stop')])
    if (sys.includes('Propones a la persona dónde le resultaría más útil continuar')) {
      const result = review(textOf(msgs[lastUserAt]))
      return sse(res, [chunk({ role: 'assistant', content: JSON.stringify(result) }), chunk({}, 'stop')])
    }
    if (sys.includes('Busca dónde podría continuar el trabajo actual')) return sse(res, words('{"candidatas":[]}'))
    // El título corto de un chat: de dos a cinco palabras de lo que se habló.
    if (sys.includes('títulos cortos')) {
      const all = msgs.filter((m) => m.role === 'user').map(textOf).join(' ').toLowerCase()
      return sse(res, words(TITLES.find(([re]) => re.test(all))?.[1] ?? '-'))
    }
    // Sin herramientas preguntan los de dentro (memoria, títulos): un JSON vacío y válido, o una palabra.
    if (!(body.tools ?? []).length) return sys.includes('JSON') ? sse(res, [chunk({ role: 'assistant', content: JSON.stringify({ facts: [], episode: { title: L('Charla', 'Chat'), summary: '- ' + L('Conversación breve.', 'A short chat.'), open_loops: [] }, used_memories: [], agent_notes: [], followups: [] }) }), chunk({}, 'stop')]) : sse(res, words(SAY.done))
    // la mesa del sábado: lo que ella tocó vuelve como un mensaje de su parte y Faro reserva con eso; antes, una frase
    // y la pregunta en su chat (después de preguntar, su turno termina sin más)
    if (/^\[respuesta a tu pregunta/.test(t) && t.includes(SAY.tableAsk.slice(0, 14).toLowerCase())) return sse(res, words(SAY.tableBooked(/\[tu persona eligió: «([^»]+)»/.exec(t)?.[1] ?? L('para cuatro', 'for four'))), 45)
    if (/\b(mesa|table)\b/.test(t)) return ran ? sse(res, [chunk({ role: 'assistant', content: '' }), chunk({}, 'stop')]) : sse(res, [...words(SAY.tableRoom).slice(0, -1), ...call('ask_person', TABLE)], 45)
    // su sí a una tarjeta o su elección en una lámina vuelve como un mensaje de su parte: Faro solo lo confirma
    if (/^\[respuesta a tu pregunta/.test(t)) return sse(res, words(SAY.slideChosen), 45)
    // el pago que ella aprobó ya está hecho (demo/server.ts, costura «pagar»): antes que el «sí» de los encargos
    if (t.includes('el pago está hecho')) return sse(res, words(SAY.paid), 55)
    if (/^\[(tu persona|your person) (aprobó|approved)/.test(t)) return sse(res, words(ran ? SAY.done : SAY.errandYes), 55)
    // la factura de la luz: entra en la web (la tarjeta del código la deja /corto/codigo) y, con el código puesto, lo
    // que encontró
    // lo que la Bitácora enseña «en marcha»: su respuesta no llega mientras dura el rodaje
    if (t.includes('seguros de viaje') || t.includes('travel insurance')) return setTimeout(() => sse(res, words(SAY.insurance), 55), 30 * 60_000)
    if (t.includes('ya estás dentro')) return sse(res, words(SAY.billDone), 55)
    if (t.includes('factura de la luz') || t.includes('electricity bill')) return sse(res, words(SAY.billGo), 55)
    // la mochila que eligió: Faro la deja en la cesta (la tarjeta del pago la deja /corto/pagar) y, con su sí, lo cuenta
    if (t.includes('alisio')) return sse(res, words(SAY.payGo), 55)
    if (/luz.*gastado|electricity.*used/.test(t)) return ran ? sse(res, words(SAY.power), 55) : sse(res, call('show_chart', POWER))
    if (t.includes('mochila') || t.includes('daypack')) return ran ? sse(res, words(SAY.packs), 55) : sse(res, call('show_chart', PACKS))
    if (t.includes('lecturas') || t.includes('reads')) return ran ? sse(res, words(SAY.articles), 55) : sse(res, call('show_chart', ARTICLES))
    if (t.includes('láminas') || t.includes('laminas') || t.includes('slides')) return ran ? sse(res, words(SAY.slides), 55) : sse(res, call('show_slides', SLIDES))
    if (t.includes('pase') || t.includes('trail pass')) return ran ? sse(res, words(SAY.proof), 55) : sse(res, call('show_image', PROOF))
    // pasarle sus fotos lleva un momento (el Faro del rodaje las copia y las convierte)
    if (t.includes('fotos') || t.includes('photos')) return ran ? sse(res, words(SAY.files), 55) : setTimeout(() => sse(res, call('show_chart', FILES)), 2600)
    if (t.includes('teide')) {
      if (ran >= BROWSE.length) return sse(res, words(SAY.browse), 55)
      return setTimeout(() => sse(res, call(...BROWSE[ran])), ran === 0 ? 600 : PACE)
    }
    if (/(mañana|tomorrow).*(maleta|suitcase)/.test(t)) {
      if (ran === 0) return sse(res, call('purchase_authorize', { what: ERRAND.what, max_amount: 60, currency: 'EUR' }))
      if (ran === 1) return sse(res, call('task_schedule', { title: ERRAND.title, instructions: ERRAND.instructions, when: tomorrowAtNine(), en_esta_conversacion: true }))
      // con su sí ya dado (la tarjeta respondida vuelve como un resultado más), solo lo confirma
      return sse(res, words(ran === 2 ? SAY.errand : SAY.errandYes), 55)
    }
    if (t.includes('kioto') || t.includes('kyoto')) return sse(res, words(SAY.kyoto), 55)
    if (t.includes('japón') || t.includes('japon') || t.includes('japan')) return sse(res, words(SAY.japan), 55)
    if (t.includes('lucía') || t.includes('lucia')) return sse(res, words(SAY.mail), 55)
    // pasar siete facturas a la hoja lleva su rato (el corto lo pinta en la Mac): antes, solo lo que pidió y Faro trabajando
    if (t.includes('facturas') || t.includes('invoices')) return setTimeout(() => sse(res, words(SAY.invoices), 55), 2600)
    if (t.includes('maleta') || t.includes('suitcase')) return ran ? sse(res, words(SAY.buy), 55) : sse(res, call('purchase_authorize', { what: L('una maleta de cabina', 'a cabin suitcase'), max_amount: 60, currency: 'EUR' }))
    if (t.includes('mañana') || t.includes('tomorrow')) return sse(res, words(SAY.tomorrow), 55)
    if (t.includes('regal') || t.includes('gift')) return sse(res, words(SAY.gift), 55)
    return sse(res, words(last?.role === 'tool' ? SAY.done : SAY.hello))
  })
})
server.listen(PORT, '127.0.0.1', () => {
  const { port } = server.address()
  console.log(`[corto] modelo con guion en http://127.0.0.1:${port}/v1 · ${EN ? 'en' : 'es'}`)
  process.send?.({ port })
})
