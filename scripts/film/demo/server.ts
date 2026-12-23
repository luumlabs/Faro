// Un Faro de mentira para rodar el corto: una persona inventada («Marta», Madrid), su semana, un Cofre con secretos de
// pega y un modelo con guion (demo/model.mjs). Nunca toca el Faro de nadie: datos en una carpeta temporal que se borra
// al salir, secretos en un archivo (no hay llavero), la carpeta de trabajo de los agentes también temporal (nunca
// ~/Faro/Trabajo) y SIN manos sobre la Mac.
//   shots.ts le da credenciales de un solo uso y recibe el puerto cuando la semana ya está lista.
//   FILM_HOST=server films a Faro Server base (App.host 'server') instead of the Mac app.
//
// Costuras del rodaje (solo aquí, con el token del rodaje y en 127.0.0.1; ningún camino del producto las usa). Cada una
// pide o deja lo mismo que haría Faro, con datos inventados, para que la tarjeta que se ve sea la de verdad:
//   POST /corto/pagar    la tarjeta de «pagar ahora» de payment_authorize, hecha por su propio describe() con una página
//                        de pago inventada (el navegador de los agentes solo llega a internet, y ahí habría una marca
//                        real); con su sí, el pago queda en la Bitácora y Faro lo cuenta en ese chat
//   POST /corto/codigo   una página pide un código que solo ella puede dar: la espera con su tarjeta «Te toca» y el aviso
//                        en sus dispositivos, como los deja browser_code (tools/code-finder.ts awaitCode); con el código
//                        puesto, Faro sigue en ese chat
//   POST /corto/manana   lo que deja en la Bitácora el encargo de comprar «mañana»: la tarea hecha y el pago, a las 9
//   POST /corto/leidas   los avisos de «Faro ha terminado» de la víspera, ya vistos (ninguna ventana del rodaje está
//                        delante, así que el Faro del rodaje los da por no vistos)
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const { FILM_TOKEN: filmToken, FILM_STRONG: filmStrong, FILM_BRIDGE: filmBridge } = process.env
if (!filmToken || !filmStrong || !filmBridge) throw new Error('Inicia el rodaje con scripts/film/shots.ts')
process.env.FARO_SECRETS = 'file'
// Fechas, horas y cifras con una sola región, la de las ventanas del rodaje (shots/capture.mjs): sin ella el servidor
// diría «en-US» y el iPhone, que la toma de aquí al volver a cargar, mezclaría «November 17, 11:20 AM» con el
// «17 November, 11:20» de la Mac.
process.env.FARO_SYSTEM_LOCALE = process.env.FILM_LANG === 'en' ? 'en-GB' : 'es-ES'
// La carpeta de trabajo de los agentes, también de usar y tirar.
const workDir = mkdtempSync(join(tmpdir(), 'faro-corto-trabajo-'))
process.env.FARO_WORK_DIR = workDir
const R = resolve(dirname(fileURLToPath(import.meta.url)), '../../../server/src')
const { App } = await import(`${R}/app.ts`)
const { Auth } = await import(`${R}/api/auth.ts`)
const { createApi } = await import(`${R}/api/http.ts`)
const { attachSockets } = await import(`${R}/api/ws.ts`)
const { LinkPreviews } = await import(`${R}/services/link-preview.ts`)
const { safeFetch } = await import(`${R}/tools/netguard.ts`)
const { BGE_M3, localEmbeddings } = await import(`${R}/services/local-embeddings.ts`)
const { say: sayServer, setLanguage } = await import(`${R}/i18n/index.ts`)
const { browserTools } = await import(`${R}/tools/browser.ts`)
const { openCodeWait } = await import(`${R}/services/codes.ts`)

const EN = process.env.FILM_LANG === 'en'
const PORT = Number(process.env.PORT ?? 47831)
const MODEL = Number(process.env.MODEL_PORT ?? 47993)
/** El modelo que dice tener el del guion (demo/model.mjs): el local que Faro conoce por su nombre, con su dibujo. */
const MODEL_ID = 'Qwen4-35B-A3B'
const L = (es: string, en: string): string => (EN ? en : es)

const dataDir = mkdtempSync(join(tmpdir(), 'faro-corto-'))
const wipe = () => { for (const d of [dataDir, workDir]) try { rmSync(d, { recursive: true, force: true }) } catch {} }
process.on('exit', wipe)
for (const sig of ['SIGINT', 'SIGTERM'] as const) process.on(sig, () => process.exit(0))
// Sin `realMac`: este Faro no puede abrir, leer ni pulsar nada de la Mac en la que se rueda.
const app = new App({ dataDir, host: process.env.FILM_HOST === 'server' ? 'server' : 'app' })
// Un idioma para todo este Faro (lo que escribe el servidor y lo que enseña la interfaz).
app.db.setSetting('ui.language', EN ? 'en' : 'es')
setLanguage(EN ? 'en' : 'es')
// «Buscar por significado en esta Mac» aparece listo y en uso en Ajustes › Modelo de IA sin descargar 635 MB durante el rodaje.
const demoLocal = localEmbeddings(app, { supported: true })
;(demoLocal as any).status = () => ({ supported: true, on: true, installed: true, state: 'ready', bytes: BGE_M3.bytes, inUse: true })
;(demoLocal as any).key = () => 'ready'
;(demoLocal as any).choice = () => ({
  supported: true,
  on: true,
  size: '635 MB',
  embedder: { model: 'mac/bge-m3-q8_0', onDevice: true, embed: async (texts: string[]) => texts.map(() => Array.from({ length: 64 }, (_, k) => (k === 0 ? 1 : 0))) },
})

// Cuatro artículos inventados (.example) con las acuarelas del propio corto, para enseñar el mosaico de lecturas y el Lector.
const MEDIA_DIR = process.env.FILM_MEDIA ?? ''
const painted = (name: string) => () => ({ mime: 'image/png', bytes: existsSync(join(MEDIA_DIR, name)) ? readFileSync(join(MEDIA_DIR, name)) : Buffer.alloc(0) })
/**
 * Tres mochilas de tres tiendas inventadas, cada una con su página: el precio de una cosa lo lee Faro de la página de
 * la tienda (services/article.ts, el JSON-LD de Product), nunca de lo que diga el modelo. `PACK` es la que ella pide.
 */
const PACKS = [
  { shop: 'Deportes Cumbre', site: 'deportescumbre.example', slug: 'mochila-alisio', name: L('Mochila Alisio 20 L', 'Alisio 20 L daypack'), price: 64.9 },
  { shop: 'Monteverde', site: 'monteverde.example', slug: 'mochila-brezo', name: L('Mochila Brezo 24 L', 'Brezo 24 L daypack'), price: 79 },
  { shop: 'Almacenes del Sur', site: 'almacenesdelsur.example', slug: 'mochila-roque', name: L('Mochila Roque 18 L', 'Roque 18 L daypack'), price: 42.5 },
]
const PACK = PACKS[0]
const packHtml = (o: (typeof PACKS)[number]) => {
  const image = `https://${o.site}/${o.slug}.png`
  const product = { '@context': 'https://schema.org', '@type': 'Product', name: o.name, image, offers: { '@type': 'Offer', price: o.price.toFixed(2), priceCurrency: 'EUR', availability: 'https://schema.org/InStock', seller: { '@type': 'Organization', name: o.shop } } }
  return `<!doctype html><html lang="${EN ? 'en' : 'es'}"><head><meta charset="utf-8"><title>${o.name} · ${o.shop}</title><meta property="og:image" content="${image}"><script type="application/ld+json">${JSON.stringify(product)}</script></head><body><h1>${o.name}</h1><p>${o.shop}</p></body></html>`
}
const articleHtml = (o: { title: string; desc: string; by: string; date: string; img?: string; paras: string[]; h2: string }) => `<!doctype html><html lang="${EN ? 'en' : 'es'}"><head><meta charset="utf-8"><title>${o.title}</title><meta name="description" content="${o.desc}"><meta name="author" content="${o.by}"><meta property="article:published_time" content="${o.date}T08:30:00Z">${o.img ? `<meta property="og:image" content="${o.img}">` : ''}</head><body><article><h1>${o.title}</h1><p class="byline">${o.by}</p><p>${o.paras[0]}</p><p>${o.paras[1]}</p><h2>${o.h2}</h2><p>${o.paras[2]}</p><p>${o.paras[3]}</p><p>${o.paras[4]}</p><p>${o.paras[5]}</p></article></body></html>`
const DEMO_ARTICLES: Record<string, () => { mime: string; bytes: Buffer }> = {
  ...Object.fromEntries(PACKS.flatMap((o) => [
    [`https://${o.site}/${o.slug}`, () => ({ mime: 'text/html; charset=utf-8', bytes: Buffer.from(packHtml(o)) })],
    [`https://${o.site}/${o.slug}.png`, painted(`${o.slug}.png`)],
  ])),
  'https://cuaderno.example/anaga.png': () => ({ mime: 'image/png', bytes: existsSync(join(MEDIA_DIR, 'anaga.png')) ? readFileSync(join(MEDIA_DIR, 'anaga.png')) : Buffer.alloc(0) }),
  'https://alisios.example/teide.png': () => ({ mime: 'image/png', bytes: existsSync(join(MEDIA_DIR, 'teide.png')) ? readFileSync(join(MEDIA_DIR, 'teide.png')) : Buffer.alloc(0) }),
  'https://senderosdeanaga.example/paso-1.png': () => {
    const f = join(MEDIA_DIR, `paso-1-${EN ? 'en' : 'es'}.png`)
    return { mime: 'image/png', bytes: existsSync(f) ? readFileSync(f) : Buffer.alloc(0) }
  },
  'https://senderosdeanaga.example/paso-2.png': () => {
    const f = join(MEDIA_DIR, `paso-2-${EN ? 'en' : 'es'}.png`)
    return { mime: 'image/png', bytes: existsSync(f) ? readFileSync(f) : Buffer.alloc(0) }
  },
  'https://cuaderno.example/senderos-anaga': () => ({
    mime: 'text/html; charset=utf-8',
    bytes: Buffer.from(
      articleHtml({
        title: L('Por los bosques de laurisilva de Anaga antes de que suba la bruma', 'Through Anaga’s laurel forest before the morning mist rises'),
        desc: L('El sendero circular de Cruz del Carmen, los miradores hacia Taganana y la mejor hora para caminar en calma.', 'The circular trail from Cruz del Carmen, viewpoints toward Taganana and the quietest hour to set off.'),
        by: 'Clara Mendoza',
        date: '2026-11-12',
        img: 'https://cuaderno.example/anaga.png',
        h2: L('Cuándo salir y qué mirar', 'When to set off and where to look'),
        paras: [
          L('Arriba, en el macizo de Anaga, el bosque terciario guarda la humedad del Atlántico entre helechos altos, brezos retorcidos y troncos antiguos cubiertos de musgo.', 'High on the Anaga massif, the tertiary cloud forest holds the Atlantic moisture among tall ferns, twisted heather and ancient moss-covered trunks.'),
          L('Conviene salir de Cruz del Carmen antes de las nueve, cuando el alisio aún deja ver toda la cresta hasta el mar.', 'Set out from Cruz del Carmen before nine, while the trade wind still leaves the whole ridge clear down to the sea.'),
          L('El tramo circular tarda unas tres horas a paso tranquilo y enlaza dos miradores naturales abiertos sobre los barrancos verdes del norte.', 'The circular loop takes around three easy hours at an unhurried pace and links two natural viewpoints high above the green northern ravines.'),
          L('Al bajar hacia el caserío conviene llevar una prenda ligera de abrigo en la mochila, porque la temperatura cambia en pocos minutos entre los claros de sol y la bóveda cerrada.', 'Bring a light layer in your daypack for the descent toward the hamlet, since the air shifts quickly between sunny clearings and deep canopy shade.'),
          L('Quien prefiera alargar la mañana puede desviarse veinte minutos por la pista forestal del Llano de los Loros, donde casi nunca se cruza nadie entre semana.', 'Anyone wishing to stretch the morning can detour twenty minutes along the Llano de los Loros track, which stays nearly empty on weekdays.'),
          L('De regreso en La Laguna todavía queda tiempo de sobra para almorzar sin prisa antes de que la bruma de la tarde cierre el puerto.', 'Back in La Laguna there is still plenty of time for an unhurried lunch before the afternoon mist settles over the mountain pass.'),
        ],
      }),
    ),
  }),
  'https://alisios.example/cielo-de-izana': () => ({
    mime: 'text/html; charset=utf-8',
    bytes: Buffer.from(
      articleHtml({
        title: L('Mirar el cielo limpio desde las cumbres de Izaña', 'Stargazing from the clear ridges of Izaña'),
        desc: L('Por qué el mar de nubes deja a oscuras la costa y despeja la alta montaña al anochecer.', 'How the sea of clouds dims the coast below and leaves the high ridge crystal clear at dusk.'),
        by: 'Tomás Vega',
        date: '2026-11-08',
        img: 'https://alisios.example/teide.png',
        h2: L('Por encima de las nubes', 'Above the cloud layer'),
        paras: [
          L('A más de dos mil metros de altitud, la capa estable de estratocúmulos actúa como una manta espesa que apaga por completo las luces de las ciudades costeras.', 'Above two thousand metres, the steady stratocumulus layer acts like a thick blanket that dims all coastal town lights below.'),
          L('Basta detenerse en cualquiera de los apartaderos orientados al sur media hora después de ponerse el sol para distinguir la Vía Láctea de horizonte a horizonte.', 'Stop at any south-facing pull-out half an hour after sunset and the Milky Way stands out cleanly from horizon to horizon.'),
          L('Incluso en otoño la noche cae fría en la dorsal, así que un termo caliente, guantes finos y calzado cerrado marcan toda la diferencia.', 'Even in autumn the ridge turns crisp after dusk, so a warm flask, thin gloves and closed shoes make all the difference.'),
          L('El cielo despejado de esta semana deja cuatro horas sin resplandor antes de la medianoche para observar a simple vista o con prismáticos.', 'This week’s clear sky leaves four full hours without glare before midnight for naked-eye or binocular stargazing.'),
          L('Conviene apagar las luces del coche nada más aparcar para no deslumbrar a quienes ya llevan rato adaptando la vista a la penumbra.', 'Switch off your headlights as soon as you park so you do not dazzle others whose eyes have already adjusted to the dark.'),
          L('El regreso hacia el norte baja entre pinos silenciosos con el mar de nubes iluminado apenas por las estrellas.', 'The drive back north winds down through quiet pines with the cloud sea faintly lit by starlight.'),
        ],
      }),
    ),
  }),
  'https://mirador.example/mesas-del-norte': () => ({
    mime: 'text/html; charset=utf-8',
    bytes: Buffer.from(
      articleHtml({
        title: L('Tres casas de comidas tranquilas en la costa norte', 'Three quiet lunch spots along the north coast'),
        desc: L('Pescado del día, papas antiguas y comedores pequeños sin prisa cerca de Garachico.', 'Catch of the day, heirloom potatoes and unhurried dining rooms near Garachico.'),
        by: 'Inés Morales',
        date: '2026-11-05',
        h2: L('Comer junto al muelle', 'Lunch by the harbour'),
        paras: [
          L('Lejos de las avenidas grandes, los comedores familiares del norte abren al mediodía con tres o cuatro platos del día escritos a tiza en la entrada.', 'Away from the busy promenades, small family dining rooms along the north coast open at noon with three or four chalk-written dishes.'),
          L('Conviene llegar hacia la una y media si se viene de caminar por el monte para encontrar mesa tranquila junto a la ventana.', 'Arrive around half past one after a morning hike to get an unhurried table right by the window.'),
          L('El caldo de pescado, el escaldón y las viejas a la espalda dependen siempre de cómo haya amanecido el Atlántico esa mañana.', 'Fish broth, gofio escaldón and local parrotfish always depend on how calm the Atlantic woke up that morning.'),
          L('Casi todas estas casas cierran los miércoles por descanso semanal y agradecen una llamada corta la víspera.', 'Nearly all of these spots close on Wednesdays for their weekly rest and appreciate a quick call the day before.'),
          L('De postre suele haber quesillo casero o fruta de huerta recogida en las laderas templadas del valle.', 'Dessert is usually homemade caramel quesillo or orchard fruit picked on the mild valley slopes.'),
          L('Después del café, el paseo marítimo de piedra negra invita a sentarse media hora frente a las olas antes de volver.', 'After coffee, the black-stone seafront path invites you to sit for half an hour watching the surf roll in.'),
        ],
      }),
    ),
  }),
  'https://cumbre.example/mochila-de-altura': () => ({
    mime: 'text/html; charset=utf-8',
    bytes: Buffer.from(
      articleHtml({
        title: L('Qué llevar en la mochila para subir sobre el mar de nubes', 'What to pack for a walk above the sea of clouds'),
        desc: L('Agua, cortavientos, protección solar de alta montaña y el calzado adecuado para piedra volcánica.', 'Water, windbreaker, high-altitude sun protection and footwear for volcanic rock.'),
        by: 'Martín Cabrera',
        date: '2026-11-02',
        h2: L('Ligero pero previsto', 'Light and prepared'),
        paras: [
          L('En apenas veinte kilómetros de carretera se pasa de la brisa templada del puerto al aire seco, frío y luminoso de las cañadas.', 'In barely twenty kilometres of mountain road you move from mild harbour air to dry, crisp, bright caldera wind.'),
          L('Lleva al menos litro y medio de agua por persona y calzado de suela firme con buen agarre para caminar sobre pumita suelta.', 'Pack at least a litre and a half of water per person and firm-soled shoes with solid grip for loose volcanic pumice.'),
          L('La radiación ultravioleta sube muy rápido con la altitud incluso en las mañanas frescas de noviembre, así que gorra y crema solar son imprescindibles.', 'Ultraviolet light climbs fast with altitude even on cool November mornings, making a sun hat and sunscreen essential.'),
          L('Guardar el resguardo del parque descargado en el teléfono sin depender de cobertura ahorra esperas innecesarias en el puesto de acceso.', 'Keeping the park pass saved offline on your phone avoids any signal trouble or waiting at the trailhead checkpoint.'),
          L('Un par de capas finas abrigan mejor que una chaqueta pesada y ocupan la mitad de espacio cuando empieza a calentar el sol.', 'Two thin breathable layers warm better than one bulky jacket and pack down small once the mid-morning sun warms the trail.'),
          L('Respeta siempre los senderos balizados para proteger la flora endémica que crece entre las coladas antiguas.', 'Always stay on waymarked footpaths to protect the fragile endemic plants growing across old lava flows.'),
        ],
      }),
    ),
  }),
}
;(app as any).previews = new LinkPreviews(join(dataDir, 'previews'), {
  fetch: async (url: string, init: RequestInit, maxBytes: number) => {
    const hit = DEMO_ARTICLES[url]
    if (hit) {
      const { mime, bytes } = hit()
      return { res: new Response(new Uint8Array(bytes), { status: bytes.length ? 200 : 404, headers: { 'content-type': mime } }), bytes, url }
    }
    return safeFetch(url, init, maxBytes)
  },
})

const auth = new Auth(app.db, { admin: filmToken, strong: filmStrong, bridge: filmBridge })
let network: unknown = null
const handle = createApi(app, auth, { get: () => network, set: (v: unknown) => (network = v) })
/**
 * Lo que el rodaje contesta por su cuenta lleva el mismo permiso de origen que la API (api/http.ts, ALLOWED_ORIGINS en
 * desarrollo): sin él, el navegador tira la respuesta y la página enseña «No se pudo» donde debía haber datos.
 */
const DEMO_ORIGINS = new Set(['null', 'http://localhost:5174', 'http://127.0.0.1:5174'])
const jsonHead = (req: IncomingMessage) => {
  const origin = req.headers.origin
  return { 'content-type': 'application/json', ...(origin && DEMO_ORIGINS.has(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {}) }
}
const server = createServer((req, res) => {
  if (req.url?.startsWith('/corto/')) return void seam(req, res)
  // Los modelos locales de la Mac en la que se rueda no salen nunca en una captura: el rodaje dice el suyo, el modelo
  // del corto servido por oMLX (docs/models.md), y Ajustes lo enseña en uso.
  if (req.method === 'GET' && req.url?.startsWith('/api/providers/local/catalog')) {
    res.writeHead(200, jsonHead(req))
    return void res.end(JSON.stringify({ servers: [{ id: 'omlx', label: 'oMLX', models: [MODEL_ID] }], configuredServer: 'omlx' }))
  }
  void handle(req, res)
})
attachSockets(server, app, auth)

// ── Las costuras del rodaje ───────────────────────────────────────────────────────────────────────────────────────
const mainAgent = () => app.agents.list().find((a: any) => a.role === 'main')!
/** Las 9 de mañana (y unos minutos), en la hora de la Mac. */
const todayAt = (h: number, m: number) => { const d = new Date(); d.setHours(h, m, 0, 0); return d.toISOString() }
const seams: Record<string, (body: any) => Promise<unknown> | unknown> = {
  // «Pídemela»: la tarjeta de payment_authorize, hecha por su describe() de verdad con una página de pago inventada.
  // Con su sí (Face ID en el iPhone; aquí, la llave fuerte del rodaje) queda lo que deja un pago de verdad en la
  // Bitácora (tools/browser.ts), y Faro lo cuenta en ese chat.
  async pagar(body) {
    const main = mainAgent()
    const total = new Intl.NumberFormat(EN ? 'en-GB' : 'es-ES', { style: 'currency', currency: 'EUR' }).format(PACK.price)
    const page = { url: `https://${PACK.site}/checkout`, text: `${PACK.name} ${total}\nTotal ${total}` }
    const bridge = { call: async (method: string) => (method === 'location' ? { url: page.url } : method === 'text' ? { text: page.text } : {}) }
    const stub = new Proxy(app, { get: (t: any, k) => (k === 'bridge' ? bridge : t[k]) })
    const tool = browserTools.find((x: any) => x.name === 'payment_authorize')!
    const ctx = { app: stub, agent: main, conversationId: body.conversationId, depth: 0, background: false, signal: new AbortController().signal }
    const action = await tool.describe!({ merchant: PACK.shop, amount: PACK.price, currency: 'EUR', description: PACK.name }, ctx as any)
    const asked = app.approvals.ask({ agentId: main.id, conversationId: body.conversationId, action, tainted: false, timeoutMs: 60 * 60_000 })
    asked.decided.then((d: any) => {
      if (d.status !== 'approved') return
      app.activity.add(main.id, 'payment', sayServer('browserTools.pagoTofixedCurrencyEn', { toFixed: PACK.price.toFixed(2), currency: 'EUR', merchant: PACK.shop }), { status: 'submitted', amountCents: Math.round(PACK.price * 100), currency: 'EUR', merchant: PACK.shop, domain: PACK.site, conversationId: body.conversationId })
      // como el paso de verdad tras su permiso (agents/runtime.ts): una marca «approval», que abre un tramo nuevo de
      // su respuesta («Después de tu permiso»)
      app.runtime.resume(body.conversationId, `[Tu persona aprobó «${PACK.name}». El pago está hecho. Dile que ya está pagada y dónde la recoge.]`, 'approval', false, false, undefined, undefined, { background: false })
    }, () => undefined)
    return { id: asked.approval.id }
  },
  // Una página pide un código que solo ella puede dar: la espera (su tarjeta «Te toca» en el chat) y el aviso en sus
  // dispositivos, lo mismo que deja browser_code (tools/code-finder.ts awaitCode). Con el código puesto, el aviso se da
  // por leído y Faro sigue en ese chat.
  codigo(body) {
    const main = mainAgent()
    const place = 'luzdelestrecho.example'
    const thread = `code:${body.conversationId}`
    const wait = openCodeWait(body.conversationId, { kind: 'field', surface: 'browser', place, looking: false }, () => {
      const ids = app.db.all('SELECT id FROM notifications WHERE thread = ? AND read = 0', thread).map((r: any) => r.id)
      if (ids.length) app.notifications.markRead(ids)
      app.runtime.resume(body.conversationId, '[El código ya está puesto en la página: ya estás dentro. Dile lo que encontraste.]', 'faro', false, false, undefined, undefined, { background: false })
    })
    const notice = { title: sayServer('browserTools.codigoTeToca', { place }), body: sayServer('browserTools.codigoEscribelo') }
    app.notifications.send({ agentId: main.id, ...notice, urgency: 'high', conversationId: body.conversationId, thread })
    // el aviso, con sus palabras: el corto lo pinta en la pantalla de bloqueo del iPhone
    return { id: wait.id, notice }
  },
  // A la mañana siguiente: la tarea programada se hizo y pagó dentro de lo que ella autorizó (lo que dejan el runtime y
  // el botón de pagar en la Bitácora: tools/browser.ts spendAuthorization, con su título y el importe y el sitio
  // pagado en la fila), a las 9:00 y a las 9:12. Solo el iPhone de esa toma vive en la mañana siguiente; el servidor
  // sigue en hoy, y «Historial de hoy» es el día de su reloj (services/today.ts doneToday): lo que el rodaje hizo
  // hasta aquí pasa al día de antes, y lo de las 9 queda en el hoy del servidor.
  manana(body) {
    const main = mainAgent()
    for (const r of app.db.all('SELECT id, created_at FROM activity') as { id: string; created_at: string }[]) {
      app.db.run('UPDATE activity SET created_at = ? WHERE id = ?', new Date(Date.parse(r.created_at) - 86_400_000).toISOString(), r.id)
    }
    const did = app.activity.add(main.id, 'task', sayServer('runtime.hizoTitle', { title: String(body.title) }), { conversationId: body.conversationId })
    const merchant = 'Almacenes del Sur'
    const paid = app.activity.add(main.id, 'payment', sayServer('browserTools.pagoTofixedCurrencyEn', { toFixed: '54.90', currency: 'EUR', merchant }), { status: 'submitted', amountCents: 5490, currency: 'EUR', merchant, domain: 'almacenesdelsur.example', conversationId: body.conversationId })
    app.db.run('UPDATE activity SET created_at = ? WHERE id = ?', todayAt(9, 0), did.id)
    app.db.run('UPDATE activity SET created_at = ? WHERE id = ?', todayAt(9, 12), paid.id)
    return { ok: true }
  },
  leidas() {
    const ids = app.db.all("SELECT id FROM notifications WHERE kind = 'reply'").map((r: any) => r.id)
    app.notifications.markSeen(ids)
    app.notifications.markRead(ids)
    return { ok: true, n: ids.length }
  },
}
async function seam(req: IncomingMessage, res: ServerResponse): Promise<void> {
  const send = (status: number, value: unknown) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)) }
  if (req.method !== 'POST' || req.headers.authorization !== `Bearer ${filmToken}`) return send(403, { error: 'no' })
  const name = req.url!.slice('/corto/'.length)
  const run = seams[name]
  if (!run) return send(404, { error: 'no' })
  let raw = ''
  for await (const part of req) raw += part
  try {
    send(200, await run(JSON.parse(raw || '{}')))
  } catch (e: any) {
    console.log(`costura ${name}:`, e?.stack ?? e)
    send(500, { error: String(e?.message ?? e) })
  }
}

server.listen(PORT, '127.0.0.1', async () => {
  await app.start()
  app.db.setSetting('user.name', 'Marta')
  app.db.setSetting('user.city', 'Madrid')
  app.db.setSetting('ui.language', EN ? 'en' : 'es')
  setLanguage(EN ? 'en' : 'es')
  app.db.setSetting('onboarding', 'done')
  // Nada de reflexión de memoria durante el rodaje: el modelo con guion no sabe reflexionar.
  app.db.setSetting('memory.reflectDelayMs', 86_400_000)
  await app.providers.configure('local', { baseUrl: `http://127.0.0.1:${MODEL}/v1`, enabled: true })
  const main = app.agents.list().find((a: any) => a.role === 'main')!
  app.agents.update(main.id, { provider: 'local', model: MODEL_ID })
  const say = (what: string, e: any) => console.log(`siembra (${what}):`, e?.message ?? e)
  try {
    app.tasks.create({ agentId: main.id, title: L('Resumen de la semana', 'Your week in review'), instructions: 'Resume mi semana.', schedule: { type: 'daily', time: '09:00', days: [1] }, createdBy: 'agent' })
    const flight = app.notifications.send({ agentId: main.id, title: L('Tu vuelo a Tenerife sale mañana a las 9:40', 'Your flight to Tenerife leaves tomorrow at 9:40'), body: L('Sal de casa hacia las 7:30: hay obras en la M-40.', 'Leave home around 7:30: there are roadworks on the M-40.'), urgency: 'normal' })
    // Dicho por la mañana, se ruede a la hora que se ruede: la Bitácora enseña la hora del aviso.
    app.db.run('UPDATE notifications SET created_at = ? WHERE id = ?', todayAt(8, 5), flight.id)
    const { calendarTools } = await import(`${R}/tools/calendar.ts`)
    const create = calendarTools.find((x: any) => x.name === 'calendar_create_event')
    const ctx = { app, agent: main, depth: 0, background: false, conversationId: 'chat' }
    const at = (days: number, h: number, m = 0) => { const d = new Date(); d.setDate(d.getDate() + days); d.setHours(h, m, 0, 0); return d }
    const ev = (title: string, days: number, h: number, m = 0, location?: string) => create.run({ calendarId: 'faro', title, start: at(days, h, m).toISOString(), end: at(days, h + 1, m).toISOString(), allDay: false, timeZone: 'Europe/Madrid', location }, ctx)
    await ev(L('Comida con Lucía', 'Lunch with Lucía'), 0, 14, 0, 'La Lonja')
    await ev(L('Clase de cerámica', 'Pottery class'), 0, 18, 30)
    await ev(L('Vuelo a Tenerife', 'Flight to Tenerife'), 1, 9, 40, 'Barajas T4')
    await ev(L('Cena con Ana y Pablo', 'Dinner with Ana and Pablo'), 1, 21, 0)
    await ev(L('Dentista', 'Dentist'), 3, 16, 30, 'Dr. Marín')
    await ev(L('Cumpleaños de mamá', "Mum's birthday"), 5, 13, 0)
    await ev(L('Revisión del coche', 'Car check-up'), 6, 10, 0)
    app.tasks.create({ agentId: main.id, title: L('Recordarte renovar el pasaporte', 'Remind you to renew your passport'), instructions: 'x', schedule: { type: 'once', at: at(3, 9).toISOString() }, createdBy: 'agent' })
  } catch (e) { say('semana', e) }
  // Lo que Faro ya hizo esta mañana («Historial de hoy», services/today.ts): cada fila con las palabras que dejan las
  // herramientas de verdad, y a su hora. Y Marta dejó que lea su calendario: sin eso, una agenda sin nada por delante
  // dice que aún no lo lee.
  try {
    app.db.setSetting('reminders.consent', true)
    const did = (h: number, m: number, kind: string, title: string, detail: Record<string, unknown> = {}) => {
      const row = app.activity.add(main.id, kind, title, detail)
      app.db.run('UPDATE activity SET created_at = ? WHERE id = ?', todayAt(h, m), row.id)
    }
    did(7, 30, 'task', sayServer('runtime.hizoTitle', { title: L('Revisar el correo de la mañana', 'Check the morning mail') }))
    did(7, 52, 'action', L('Borrador para Lucía Ortega: «Comida del jueves»', 'Draft for Lucía Ortega: “Thursday lunch”'), { tool: 'mail_draft' })
    did(8, 20, 'action', L('Crear el evento «Cena con Ana y Pablo»', 'Create the event “Dinner with Ana and Pablo”'), { tool: 'calendar_create_event' })
    did(8, 41, 'payment', sayServer('browserTools.pagoTofixedCurrencyEn', { toFixed: '12.00', currency: 'EUR', merchant: 'Senderos de Anaga' }), { status: 'submitted', amountCents: 1200, currency: 'EUR', merchant: 'Senderos de Anaga', domain: 'senderosdeanaga.example' })
    did(9, 10, 'action', L('Crear el recordatorio «Llevar el pasaporte»', 'Create the reminder “Bring your passport”'), { tool: 'reminder_create' })
    did(9, 26, 'task', sayServer('runtime.hizoTitle', { title: L('Sacar las tarjetas de embarque', 'Get the boarding passes') }))
  } catch (e) { say('historial', e) }
  // El Cofre: secretos de pega (la tarjeta es un número de prueba conocido; las contraseñas no abren nada).
  try {
    await app.vault.addLogin({ label: 'Banco del Puerto', domain: 'bancodelpuerto.example', username: 'marta.rios', password: 'solo-para-el-corto-1' })
    await app.vault.addLogin({ label: 'Aerolíneas Alisios', domain: 'alisios.example', username: 'marta@correo.example', password: 'solo-para-el-corto-2' })
    await app.vault.addLogin({ label: L('Luz del Estrecho', 'Luz del Estrecho'), domain: 'luzdelestrecho.example', username: 'marta@correo.example', password: 'solo-para-el-corto-3' })
    await app.vault.addCard({ label: L('Tarjeta de diario', 'Everyday card'), number: '4242424242424242', expMonth: '08', expYear: '2029', cvc: '123', name: 'MARTA RIOS' })
  } catch (e) { say('cofre', e) }
  try {
    const keep = (content: string, kind = 'fact', importance = 3) => app.memory.remember({ content, kind, importance, source: 'user' })
    keep(L('Prefiere ventanilla y volar por la mañana.', 'Prefers a window seat and morning flights.'), 'preference', 4)
    keep(L('Su madre cumple años el día 16; le gustan las peonías.', "Her mum's birthday is on the 16th; she loves peonies."), 'fact', 4)
    keep(L('Va a clase de cerámica los martes por la tarde.', 'Goes to pottery class on Tuesday evenings.'))
    keep(L('No toma café después de las cinco.', 'No coffee after five.'), 'preference')
  } catch (e) { say('memoria', e) }
  // Lo que Marta y Faro tienen entre manos, cada cosa con la charla de la que salió (memory/matters.ts).
  try {
    const day = (ahead: number) => { const d = new Date(); d.setDate(d.getDate() + ahead); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}` }
    const hand = (chat: string, lines: string[], hoursAgo: number, matter: { title: string; state: string; turn: 'person' | 'faro' | 'other'; dueAt: string | null }) => {
      const c = app.conversations.create(main.id, 'chat', chat)
      const at = new Date(Date.now() - hoursAgo * 3_600_000).toISOString()
      for (const [i, content] of lines.entries()) app.conversations.add(c.id, i % 2 ? { role: 'assistant', source: 'agent', content } : { role: 'user', source: 'mac', content })
      app.db.run('UPDATE messages SET created_at = ? WHERE conversation_id = ?', at, c.id)
      app.db.run('UPDATE conversations SET created_at = ?, updated_at = ? WHERE id = ?', at, at, c.id)
      const first = app.conversations.messages(c.id)[0]!
      app.matters.keep({ news: [{ id: null, status: 'open', evidence: lines[0]!, seq: first.seq, newsAt: at, category: null, ...matter }], gone: [], dropped: [] }, { agentId: main.id, conversationId: c.id, tainted: false, bank: 0 })
    }
    hand(L('Regalo de mamá', "Mum's present"), [L('Hay que pensar el regalo de mamá: peonías o la clase de cerámica para dos', "We need to think about Mum's present: peonies or the pottery class for two"), L('Las dos le van a gustar. La clase hay que reservarla con unos días.', 'She would love either. The class needs booking a few days ahead.')], 20,
      { title: L('Regalo de mamá', "Mum's present"), state: L('Peonías o la clase de cerámica para dos; falta elegir', 'Peonies or the pottery class for two; still to choose'), turn: 'person', dueAt: day(4) })
    hand(L('Coche en Tenerife', 'Car in Tenerife'), [L('Búscame un coche pequeño para Tenerife, con recogida en el aeropuerto', 'Find me a small car for Tenerife, picked up at the airport'), L('Voy a comparar tres y te enseño el mejor.', 'I’ll compare three and show you the best one.')], 3,
      { title: L('Coche en Tenerife', 'Car in Tenerife'), state: L('Compara tres con recogida en el aeropuerto', 'Comparing three with airport pick-up'), turn: 'faro', dueAt: day(1) })
    hand(L('Fontanero', 'Plumber'), [L('¿Ha mandado el fontanero el presupuesto del baño?', 'Has the plumber sent the bathroom quote?'), L('Todavía no. Te aviso en cuanto llegue.', 'Not yet. I’ll tell you as soon as it arrives.')], 46,
      { title: L('Presupuesto del baño', 'Bathroom quote'), state: L('El fontanero quedó en mandarlo esta semana', 'The plumber said he would send it this week'), turn: 'other', dueAt: null })
  } catch (e) { say('entre manos', e) }
  // Un iPhone ya vinculado (solo la fila: nadie puede entrar con él).
  try {
    const { randomUUID, createHash } = await import('node:crypto')
    const ts = new Date().toISOString()
    app.db.run('INSERT INTO devices (id, name, platform, token_hash, secure_enclave, last_seen_at, created_at) VALUES (?, ?, ?, ?, 1, ?, ?)', 'dev_corto', L('iPhone de Marta', "Marta's iPhone"), 'ios', createHash('sha256').update(randomUUID()).digest('hex'), ts, ts)
  } catch (e) { say('iphone', e) }
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Faro no está escuchando')
  console.log(`faro del corto en http://127.0.0.1:${address.port} · idioma ${EN ? 'en' : 'es'}`)
  process.send?.({ port: address.port })
})
