// The web of the demo: three shops, a few articles, two guides and a thread of a site like Reddit, all made up. Every
// door Faro has to the outside opens onto them, so nothing it does here leaves this computer.
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { App } from '../../server/src/app.ts'
import { LinkPreviews } from '../../server/src/services/link-preview.ts'
import { openWeb } from '../../server/src/tools/netguard.ts'
import { threads } from '../../server/src/tools/search-backup.ts'
import { answerOf, exa } from '../../server/src/tools/search-index.ts'
import { drawnSearch, drawnThread } from '../../server/test/support/reddit.ts'
import { home } from './apart.ts'
import { L, lang } from './words.ts'

const pack = (id: string, site: string, shop: string, short: string, price: number, note: string) => ({
  id, shop, short, price, note, name: L(`${short} daypack`, `Mochila ${short}`), url: `https://${site}.example/${id}`, image: `https://${site}.example/${id}.png`,
})
export const PACKS = [
  pack('alisio', 'deportescumbre', 'Deportes Cumbre', 'Alisio 20 L', 64.9, L('540 g, with a rain cover. Fits in the cabin.', '540 g, con funda de lluvia. Entra en cabina.')),
  pack('brezo', 'monteverde', 'Monteverde', 'Brezo 24 L', 79, L('Vented back and a pocket for water.', 'Espalda ventilada y bolsillo para el agua.')),
  pack('roque', 'almacenesdelsur', 'Almacenes del Sur', 'Roque 18 L', 42.5, L('Simple and packable, for the bare minimum.', 'Sencilla y plegable, para llevar lo justo.')),
] as const

interface Read { url: string; title: string; about: string; by: string; note: string; quote?: string; image?: string; text: string[] }
export const READS: Read[] = [
  {
    url: 'https://cuaderno.example/anaga',
    title: L('Through Anaga’s laurel forest, before the mist rises', 'Por la laurisilva de Anaga, antes de que suba la bruma'),
    about: L('The loop from Cruz del Carmen, the viewpoints toward Taganana and the quietest hour to set off.', 'El sendero circular de Cruz del Carmen, los miradores hacia Taganana y la mejor hora para caminar en calma.'),
    by: 'Clara Mendoza',
    note: L('The loop from Cruz del Carmen, and why to start early.', 'El circular de Cruz del Carmen y por qué salir temprano.'),
    quote: L('Set out before nine, while the trade wind still leaves the whole ridge clear down to the sea.', 'Conviene salir antes de las nueve, cuando el alisio aún deja ver toda la cresta hasta el mar.'),
    image: 'https://cuaderno.example/anaga.jpg',
    text: [
      L('High on the Anaga massif, the laurel forest holds the moisture of the Atlantic among tall ferns, twisted heather and old trunks covered in moss.', 'Arriba, en el macizo de Anaga, la laurisilva guarda la humedad del Atlántico entre helechos altos, brezos retorcidos y troncos antiguos cubiertos de musgo.'),
      L('Set out before nine, while the trade wind still leaves the whole ridge clear down to the sea. The loop takes about three easy hours and joins two viewpoints high above the green ravines of the north.', 'Conviene salir antes de las nueve, cuando el alisio aún deja ver toda la cresta hasta el mar. El circular lleva unas tres horas a paso tranquilo y une dos miradores abiertos sobre los barrancos verdes del norte.'),
      L('The path is soft and shaded, with a few steps cut into the rock. After rain the clay is slippery, and the handrails are more use than they look.', 'El sendero es blando y va a la sombra, con algunos escalones tallados en la roca. Después de llover la arcilla resbala, y los pasamanos ayudan más de lo que parece.'),
      L('Bring a light layer for the way down to the hamlet: the air changes in minutes between the sunny clearings and the closed canopy.', 'Para bajar al caserío conviene llevar algo de abrigo: el aire cambia en pocos minutos entre los claros de sol y la bóveda cerrada.'),
      L('Back in La Laguna there’s still time for an unhurried lunch before the afternoon mist closes the pass.', 'De vuelta en La Laguna queda tiempo para almorzar sin prisa antes de que la bruma de la tarde cierre el puerto.'),
    ],
  },
  {
    url: 'https://alisios.example/izana',
    title: L('Stargazing from the clear ridges of Izaña', 'Mirar el cielo limpio desde las cumbres de Izaña'),
    about: L('How the sea of clouds dims the coast and leaves the high ridge clear at dusk.', 'Por qué el mar de nubes deja a oscuras la costa y despeja la cumbre al anochecer.'),
    by: 'Tomás Vega',
    note: L('The sky above the sea of clouds, half an hour after sunset.', 'El cielo sobre el mar de nubes, media hora después de la puesta.'),
    image: 'https://alisios.example/teide.jpg',
    text: [
      L('Above two thousand meters, the layer of clouds works like a thick blanket that puts out the lights of every town on the coast.', 'A más de dos mil metros, la capa de nubes hace de manta espesa y apaga las luces de todos los pueblos de la costa.'),
      L('Stop at any pull-out facing south half an hour after sunset and the Milky Way goes from one horizon to the other. No telescope needed: ten minutes without looking at a screen are enough.', 'Basta detenerse en cualquier apartadero que mire al sur, media hora después de la puesta, para ver la Vía Láctea de un horizonte al otro. No hace falta telescopio: con diez minutos sin mirar una pantalla es suficiente.'),
      L('Nights are cold on the ridge even in fall. A warm flask, thin gloves and closed shoes make all the difference.', 'La noche cae fría en la dorsal incluso en otoño. Un termo caliente, guantes finos y calzado cerrado marcan la diferencia.'),
      L('Look at the moon before choosing the day. With a full one the landscape is beautiful, but the faintest stars go out.', 'Mira la luna antes de elegir el día. Con luna llena el paisaje es precioso, pero las estrellas más débiles se apagan.'),
      L('Switch your headlights off as soon as you park: others have been getting their eyes used to the dark for a while.', 'Apaga las luces del coche nada más aparcar: hay quien lleva un rato acostumbrando la vista a la oscuridad.'),
    ],
  },
  {
    url: 'https://mirador.example/comer-en-el-norte',
    title: L('Three quiet places for lunch on the north coast', 'Tres casas de comidas tranquilas en la costa norte'),
    about: L('Catch of the day, old potatoes and small dining rooms near Garachico.', 'Pescado del día, papas antiguas y comedores pequeños cerca de Garachico.'),
    by: 'Inés Morales',
    note: L('Small dining rooms by the harbor, with the menu in chalk.', 'Comedores pequeños junto al muelle, con la carta a tiza.'),
    text: [
      L('Away from the big promenades, the family dining rooms of the north open at noon with three or four dishes in chalk by the door.', 'Lejos de las avenidas grandes, los comedores familiares del norte abren al mediodía con tres o cuatro platos escritos a tiza en la puerta.'),
      L('Get there around half past one, after a morning walk, for a table by the window. The fish depends on how the Atlantic woke up.', 'Conviene llegar hacia la una y media, después de caminar, para tener mesa junto a la ventana. El pescado depende de cómo haya amanecido el Atlántico.'),
      L('Order the old potatoes, small and dark, boiled in very salty water until their skin wrinkles. They come with two sauces, and nobody minds if you ask for more bread.', 'Pide las papas antiguas, pequeñas y oscuras, cocidas en agua muy salada hasta que se arruga la piel. Vienen con dos mojos, y a nadie le extraña que pidas más pan.'),
      L('Dessert is usually whatever was made that morning. If there is almond cake, leave room for it: it goes early.', 'El postre suele ser lo que hayan hecho esa mañana. Si hay bienmesabe, deja sitio: se acaba pronto.'),
      L('Nearly all of them close on Wednesdays and are glad of a short call the day before.', 'Casi todos cierran los miércoles y agradecen una llamada corta la víspera.'),
    ],
  },
]

const GUIDES = [
  ['https://alisios.example/teleferico', L('Up Teide by cable car: hours, price and wind', 'Subir al Teide en teleférico: horarios, precio y viento'), L('The cable car climbs from 2,356 to 3,555 meters in eight minutes. In December it runs from 9:00 to 16:00 and closes when the wind goes over 60 km/h, mostly from noon on.', 'El teleférico sube de 2.356 a 3.555 metros en ocho minutos. En diciembre abre de 9:00 a 16:00 y cierra cuando el viento pasa de 60 km/h, casi siempre a partir del mediodía.')],
  ['https://cumbre.example/teide-en-invierno', L('Teide in winter, on foot or by cable car', 'El Teide en invierno, a pie o en cabina'), L('On foot it takes five or six hours from Montaña Blanca, and in December there is often ice on the last stretch.', 'A pie son cinco o seis horas desde Montaña Blanca, y en diciembre suele haber hielo en el último tramo.')],
] as const

export const THREAD = {
  post: 'tei101', community: 'islas', on: '2026-11-27',
  title: L('Teide cable car in December: worth it?', 'Teleférico del Teide en diciembre: ¿merece la pena?'),
  text: L('We have three days and can only go up on one of them.', 'Vamos tres días y solo podemos subir uno.'),
  said: [
    { id: 't1a', by: 'termo_rojo_2400', votes: 212, on: '2026-11-27', text: L('Take the first car up. By noon the wind had closed it, and they gave us our money back.', 'Coged la primera cabina. A mediodía ya lo habían cerrado por el viento y nos devolvieron el dinero.') },
    { id: 't2b', by: 'cresta_y_bocadillo', votes: 87, on: '2026-11-28', text: L('We walked up, and I wouldn’t do it again in December: five hours, and ice on the last stretch.', 'Nosotros subimos andando y en diciembre no lo repetiría: cinco horas y hielo en el último tramo.') },
  ],
} as const

const html = (title: string, head: string, body: string) => `<!doctype html><html lang="${lang}"><head><meta charset="utf-8"><title>${title}</title>${head}</head><body><article><h1>${title}</h1>${body}</article></body></html>`
const paragraphs = (text: readonly string[]) => text.map((one) => `<p>${one}</p>`).join('')
/** Every page there is, by its address. A price is read by Faro from the shop's page, never from what the model says. */
const PAGES = new Map<string, string>([
  ...PACKS.map((p): [string, string] => [p.url, html(p.name, `<meta property="og:image" content="${p.image}"><script type="application/ld+json">${JSON.stringify({
    '@context': 'https://schema.org', '@type': 'Product', name: p.name, image: p.image,
    offers: { '@type': 'Offer', price: p.price.toFixed(2), priceCurrency: 'EUR', availability: 'https://schema.org/InStock', seller: { '@type': 'Organization', name: p.shop } },
  })}</script>`, `<p>${p.note}</p>`)]),
  ...READS.map((r): [string, string] => [r.url, html(r.title, `<meta name="description" content="${r.about}"><meta name="author" content="${r.by}"><meta property="article:published_time" content="2026-11-12T08:30:00Z">${r.image ? `<meta property="og:image" content="${r.image}">` : ''}`, paragraphs(r.text))]),
  ...GUIDES.map(([url, title, text]): [string, string] => [url, html(title, '', paragraphs([text, text]))]),
])
const picture = (url: string) => /^https:\/\/\w+\.example\/(\w+\.(png|jpg))$/.exec(url)

/** What is at an address: a page, one of the pictures beside this file, or nothing. */
function visit(url: string) {
  const [, file, kind] = picture(url) ?? []
  const bytes = file ? readFileSync(join(import.meta.dirname, 'pictures', file)) : Buffer.from(PAGES.get(url) ?? '')
  const type = kind === 'png' ? 'image/png' : kind ? 'image/jpeg' : 'text/html; charset=utf-8'
  return { res: new Response(null, { status: bytes.length ? 200 : 404, headers: { 'content-type': type } }), body: kind ? '' : bytes.toString(), bytes, url }
}

/** Puts it all in the place of the real one. The shop's checkout is the page Faro has open when it asks for a yes. */
export function invent(app: App): void {
  const [alisio] = PACKS
  const total = `${alisio.price.toFixed(2)} EUR`
  Object.assign(app, { previews: new LinkPreviews(join(home, 'previews'), { fetch: async (url) => visit(url) }) })
  openWeb.fetch = async (url) => visit(url)
  exa.ask = async (ask) => answerOf(ask, ask.channel === 'web' ? GUIDES.map(([url, title, text]) => ({ url, title, text })) : [])
  threads.ask = async (ask) => ({ ...ask, status: 'empty', items: [] })
  // Reddit is read as with an account of hers: these two pages are all there is of it.
  app.db.setSetting('web.redditSession', true)
  Object.defineProperty(app.bridge, 'connected', { get: () => true })
  app.bridge.tellAwaiting = () => undefined
  app.bridge.call = (async (op: string, { url = '', peek }: { url?: string; peek?: boolean } = {}) => {
    if (op === 'location') return { url: new URL('checkout', alisio.url).href }
    if (op === 'text') return { text: `${alisio.name} ${total}\nTotal ${total}` }
    if (op !== 'aside') return {}
    if (peek) return { signedIn: true }
    return { url, status: 200, html: url.includes('/comments/') ? drawnThread(THREAD.post, [...THREAD.said], THREAD) : drawnSearch([THREAD]) }
  }) as typeof app.bridge.call
}
