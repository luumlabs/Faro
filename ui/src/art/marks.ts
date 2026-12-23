import { seedOf } from './marks-data.ts'

/*
 * Qué dibujo le toca a cada cosa (los dibujos están en art/Marks.tsx): solo decide, no pinta.
 *
 *  · Una conexión: la marca del servicio; si no, un sello con sus iniciales y un color que sale de su nombre y no
 *    cambia.
 *  · Un proveedor de IA: su marca, por su id del catálogo de Faro.
 *  · Lo que Faro instaló para sí: su sello, nunca una marca.
 *  · Un enlace: la marca de la casa en cuyo sitio está.
 *
 * Una marca dice «esto es de tal casa», y eso no se gana con un nombre: una conexión solo la lleva si su entrada del
 * catálogo es la de esa casa o si su dirección está en un sitio de esa casa (`sites`). Un servidor que solo se LLAMA
 * «Notion» lleva su sello. Lo que Faro instaló, nunca una marca.
 *
 * Los nombres y las direcciones los escriben los servicios: es texto de fuera. De un nombre se lee un trozo acotado y
 * no salen más que un color y una, dos o tres letras A–Z/0–9; de una dirección, solo un identificador de esta lista.
 */

/** Los objetos. */
export const GLYPH_IDS = ['car', 'plane', 'train', 'screen', 'plug', 'key'] as const
export type GlyphId = (typeof GLYPH_IDS)[number]

/** Los colores de un sello: aguadas que se llevan bien con el papel, de día y de noche. */
export const SEAL_TONES = ['sea', 'sand', 'rose', 'light', 'teal', 'violet', 'pine', 'coral', 'sky', 'blue'] as const
export type SealTone = (typeof SEAL_TONES)[number]

/** Las marcas dibujadas, y dónde se gana cada una. */
interface Brand {
  /** Sus entradas en el catálogo de conexiones (server/src/services/connectors.json), si no se llaman como la marca. */
  entries?: string
  /** Los sitios propios de la casa: una dirección que está en uno de ellos (o debajo) lleva su marca. */
  sites: string
}
const BRANDS = {
  // Tiendas y servicios.
  amazon: { sites: 'amazon.com|amazon.es|amazon.co.uk|amazon.de|amazon.fr|amazon.it|amazon.ca|amazon.com.mx|amazon.com.br|audible.com' },
  apple: { sites: 'apple.com|icloud.com' },
  google: { entries: 'google-chat|google-contacts|google-tasks|google-workspace-local', sites: 'google.com|people.googleapis.com|chatmcp.googleapis.com|tasks.googleapis.com' },
  microsoft: { entries: 'microsoft-work-iq', sites: 'microsoft.com|cloud.microsoft|office.com' },
  spotify: { sites: 'spotify.com' },
  youtube: { sites: 'youtube.com' },
  walmart: { sites: 'walmart.com' },
  costco: { sites: 'costco.com' },
  target: { sites: 'target.com' },
  wholefoods: { sites: 'wholefoodsmarket.com' },
  instacart: { sites: 'instacart.com' },
  doordash: { sites: 'doordash.com' },
  glovo: { sites: 'glovoapp.com' },
  zara: { sites: 'zara.com' },
  hm: { sites: 'hm.com' },
  ikea: { sites: 'ikea.com' },
  nike: { sites: 'nike.com' },
  adidas: { sites: 'adidas.com' },
  ebay: { sites: 'ebay.com|ebay.es|ebay.co.uk|ebay.de' },
  airbnb: { sites: 'airbnb.com|airbnb.es' },
  booking: { sites: 'booking.com' },
  paypal: { sites: 'paypal.com' },
  mercadopago: { entries: 'mercado-pago', sites: 'mercadopago.com' },
  // Las conexiones.
  notion: { sites: 'notion.com|notion.so' },
  todoist: { sites: 'todoist.com|todoist.net' },
  ynab: { sites: 'ynab.com' },
  pocketsmith: { sites: 'pocketsmith.com' },
  linear: { sites: 'linear.app' },
  atlassian: { sites: 'atlassian.com' },
  github: { sites: 'github.com|githubcopilot.com' },
  gitlab: { sites: 'gitlab.com' },
  slack: { sites: 'slack.com' },
  gmail: { sites: 'gmail.com|mail.google.com|gmailmcp.googleapis.com' },
  gcal: { entries: 'google-calendar', sites: 'calendar.google.com|calendarmcp.googleapis.com' },
  gdrive: { entries: 'google-drive', sites: 'drive.google.com|drivemcp.googleapis.com' },
  gdocs: { entries: 'google-docs', sites: 'docs.google.com|docsmcp.googleapis.com' },
  gsheets: { entries: 'google-sheets', sites: 'sheets.google.com|sheetsmcp.googleapis.com' },
  gslides: { entries: 'google-slides', sites: 'slides.google.com|slidesmcp.googleapis.com' },
  gmaps: { entries: 'google-maps', sites: 'maps.google.com|mapstools.googleapis.com' },
  bigquery: { sites: 'bigquery.googleapis.com' },
  dropbox: { sites: 'dropbox.com' },
  box: { sites: 'box.com' },
  stripe: { sites: 'stripe.com' },
  square: { sites: 'squareup.com' },
  shopify: { sites: 'shopify.com' },
  canva: { sites: 'canva.com' },
  figma: { sites: 'figma.com' },
  trello: { sites: 'trello.com' },
  asana: { sites: 'asana.com' },
  monday: { sites: 'monday.com' },
  clickup: { sites: 'clickup.com' },
  airtable: { sites: 'airtable.com' },
  zapier: { sites: 'zapier.com' },
  outlook: { sites: 'outlook.com|outlook.office.com|outlook.live.com' },
  onedrive: { sites: 'onedrive.com|onedrive.live.com' },
  teams: { sites: 'teams.microsoft.com' },
  telegram: { sites: 'telegram.org' },
  proton: { sites: 'proton.me|protonmail.com' },
  obsidian: { sites: 'obsidian.md' },
  cloudflare: { sites: 'cloudflare.com' },
  vercel: { sites: 'vercel.com' },
  netlify: { sites: 'netlify.com' },
  supabase: { sites: 'supabase.com' },
  huggingface: { entries: 'hugging-face', sites: 'huggingface.co' },
  hubspot: { sites: 'hubspot.com' },
  salesforce: { sites: 'salesforce.com' },
  intercom: { sites: 'intercom.com|intercom.io' },
  homeassistant: { entries: 'home-assistant', sites: 'home-assistant.io' },
  brave: { entries: 'brave-search', sites: 'brave.com' },
  // Los proveedores de IA.
  openai: { sites: 'openai.com' },
  chatgpt: { sites: 'chatgpt.com|chat.openai.com' },
  anthropic: { sites: 'anthropic.com|claude.ai|claude.com' },
  gemini: { sites: 'gemini.google.com|generativelanguage.googleapis.com|aistudio.google.com' },
  xai: { sites: 'x.ai|grok.com' },
  deepseek: { sites: 'deepseek.com' },
  groq: { sites: 'groq.com' },
  venice: { sites: 'venice.ai' },
  openrouter: { sites: 'openrouter.ai' },
  commandcode: { sites: 'commandcode.ai|commandcode.dev' },
  opencode: { sites: 'opencode.ai' },
  ollama: { sites: 'ollama.com|ollama.ai' },
  lmstudio: { sites: 'lmstudio.ai' },
  qwen: { sites: 'qwen.ai|qwenlm.ai|chat.qwen.ai' },
  omlx: { sites: 'omlx.ai' },
  splash: { sites: 'inco.ai|splash.ai' },
} as const satisfies Record<string, Brand>

export type BrandId = keyof typeof BRANDS

export type MarkRef = { kind: 'brand'; id: BrandId } | { kind: 'glyph'; id: GlyphId } | { kind: 'seal'; tone: SealTone; letters: string }

// ── El texto de fuera, en palabras ──

/** De un texto solo se mira el principio: lo que cabe en un nombre, y de sobra. */
const READ = 240
const MOST_WORDS = 40
const FOLD: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' }

/** Las palabras de un texto de fuera: sin acentos, en minúscula, solo letras latinas y cifras. Acotado. */
export function markWords(text: unknown): string[] {
  if (typeof text !== 'string') return []
  const out: string[] = []
  let word = ''
  const flush = () => {
    if (word) out.push(word.slice(0, 32))
    word = ''
  }
  for (const raw of text.slice(0, READ).normalize('NFKD').toLowerCase()) {
    const ch = FOLD[raw] ?? raw
    const code = ch.charCodeAt(0)
    if ((code >= 97 && code <= 122) || (code >= 48 && code <= 57)) word += ch
    // Un acento suelto o un apóstrofo no parten la palabra («McDonald's», «Zürich»).
    else if ((code >= 0x300 && code <= 0x36f) || ch === "'" || ch === '’' || ch === '‘') continue
    else flush()
    if (out.length >= MOST_WORDS) return out
  }
  flush()
  return out
}

const brandEntries = Object.entries(BRANDS) as [BrandId, Brand][]
const each = (list: string | undefined) => (list ?? '').split('|').filter(Boolean)
/** Cada entrada del catálogo de conexiones → su marca: la que se llama como la marca y las que ella dice. */
const ENTRIES = new Map<string, BrandId>(brandEntries.flatMap(([id, b]) => [id as string, ...each(b.entries)].map((entry) => [entry, id] as const)))
/** Cada sitio propio de una casa → su marca. */
const SITES = new Map<string, BrandId>(brandEntries.flatMap(([id, b]) => each(b.sites).map((site) => [site, id] as const)))

const brand = (id: BrandId): MarkRef => ({ kind: 'brand', id })
const glyph = (id: GlyphId): MarkRef => ({ kind: 'glyph', id })
/** A key to a service, whichever it is. */
export const keyMark = glyph('key')

/** Palabras que un banco o una empresa llevan en el nombre y no lo distinguen de otro. */
const PLAIN = new Set(
  'bank banco banca banque banc bancorp bankas the of de del la el los las y and e i na n a sa s plc ag nv inc ltd llc gmbh co corp group grupo uab se spa uk us usa es eu espana spain europe international mcp server app'.split(' '),
)

/** El sello de un nombre: sus iniciales (una, dos, o las tres de una sigla corta) y un color que no cambia. */
export function sealOf(name: unknown): { tone: SealTone; letters: string } {
  // Lo que va entre paréntesis es una aclaración, no el nombre: «Exa (búsqueda web)» es Exa.
  const text = typeof name === 'string' ? name.slice(0, READ) : ''
  const head = markWords(text.split('(')[0])
  const words = head.length ? head : markWords(text)
  const own = words.filter((word) => !PLAIN.has(word))
  const told = own.length ? own : words
  const letters = told.length === 1 && told[0]!.length <= 3 ? told[0]! : told.slice(0, 2).map((word) => word[0]).join('')
  // El color sale de lo que el nombre tiene de propio: «Lloyds Bank» y «LLOYDS BANK PLC» llevan el mismo sello.
  return { tone: SEAL_TONES[seedOf(told.join(' ')) % SEAL_TONES.length]!, letters: letters.toUpperCase() }
}

/** La casa en cuyo sitio está una dirección: solo una página cifrada, en ese sitio o debajo de él (el más preciso). */
export function brandOfAddress(url: unknown): BrandId | undefined {
  if (typeof url !== 'string' || !url || url.length > 2000) return undefined
  let host: string
  try {
    const u = new URL(url)
    if (u.protocol !== 'https:' || u.username || u.password) return undefined
    host = u.hostname.toLowerCase().replace(/\.$/, '')
  } catch {
    return undefined
  }
  for (let at = 0; at >= 0 && at < host.length; at = host.indexOf('.', at) + 1 || -1) {
    const known = SITES.get(host.slice(at))
    if (known) return known
  }
  return undefined
}

/**
 * El dibujo de una conexión. La marca de una casa no se gana con un nombre: la lleva la entrada del catálogo de esa
 * casa (`catalogId`: el catálogo es de Faro) o una conexión cuya dirección está en un sitio de esa casa. Cualquier
 * otra — también un servidor que se llama a sí mismo «Notion» — lleva el sello de sus iniciales.
 */
export function connectionMark(c: { catalogId?: unknown; url?: unknown; name?: unknown }): MarkRef {
  const known = (typeof c.catalogId === 'string' ? ENTRIES.get(c.catalogId) : undefined) ?? brandOfAddress(c.url)
  if (known) return brand(known)
  const seal = sealOf(c.name)
  return seal.letters ? { kind: 'seal', ...seal } : glyph('plug')
}

/** Los proveedores de Faro (su catálogo, no texto de fuera) y la marca de cada uno. */
const PROVIDER_BRANDS: Record<string, BrandId> = {
  openai: 'openai',
  chatgpt: 'chatgpt',
  anthropic: 'anthropic',
  google: 'gemini',
  xai: 'xai',
  deepseek: 'deepseek',
  groq: 'groq',
  venice: 'venice',
  openrouter: 'openrouter',
  commandcode: 'commandcode',
  opencode: 'opencode',
}
/** Los programas de modelos locales que Faro busca en esta Mac, por el nombre que les da el propio Faro. */
const LOCAL_BRANDS: Record<string, BrandId> = { Ollama: 'ollama', 'LM Studio': 'lmstudio', oMLX: 'omlx', Splash: 'splash' }

/**
 * El dibujo de un proveedor de IA en Ajustes › Modelo: su marca, por su id del catálogo de Faro; un modelo local, la
 * de Ollama o LM Studio por el nombre que les pone Faro, o la pantalla; uno que Faro aún no dibuja, su sello.
 */
const ROUTED_BRANDS = new Map<string, BrandId>([
  ['openai', 'openai'], ['anthropic', 'anthropic'], ['google', 'gemini'], ['x-ai', 'xai'], ['deepseek', 'deepseek'], ['qwen', 'qwen'],
])

/** Las familias de modelos abiertos que Faro dibuja, por el principio de su propio nombre: Qwen, DeepSeek y gpt-oss (de OpenAI). */
const LOCAL_FAMILIES: readonly (readonly [RegExp, BrandId])[] = [
  [/^qwen(?:[\d.:-]|$)/i, 'qwen'], [/^deepseek(?:[\d.:-]|$)/i, 'deepseek'], [/^gpt-oss(?:[\d.:-]|$)/i, 'openai'],
]

/** La familia del modelo sólo se reconoce por el prefijo del catálogo o por el nombre de un modelo local. */
export function modelMark(provider: unknown, model: unknown): MarkRef | undefined {
  if (typeof model !== 'string') return undefined
  // Un modelo local se reconoce por su propio nombre, lleve o no delante a quien lo publicó («editor/Qwen4-35B-GGUF»).
  if (provider === 'local') {
    const own = model.slice(model.lastIndexOf('/') + 1)
    const family = LOCAL_FAMILIES.find(([name]) => name.test(own))
    if (family) return brand(family[1])
  }
  if (provider === 'openrouter') {
    const author = /^([a-z-]+)\/[\w.-]/.exec(model)?.[1]
    const known = author && ROUTED_BRANDS.get(author)
    if (known) return brand(known)
  }
  return undefined
}

export function providerMark(id: unknown, label?: unknown): MarkRef {
  const known = typeof id === 'string' && Object.hasOwn(PROVIDER_BRANDS, id) ? PROVIDER_BRANDS[id] : undefined
  if (known) return brand(known)
  if (id === 'local') {
    const local = typeof label === 'string' && Object.hasOwn(LOCAL_BRANDS, label) ? LOCAL_BRANDS[label] : undefined
    return local ? brand(local) : glyph('screen')
  }
  const seal = sealOf(label)
  return seal.letters ? { kind: 'seal', ...seal } : glyph('plug')
}

/** El dibujo de algo que Faro instaló para sí: su sello, nunca una marca (su nombre lo escribió quien lo hizo). */
export function pluginMark(name: unknown, slug?: unknown): MarkRef {
  const seal = sealOf(markWords(name).length ? name : slug)
  return seal.letters ? { kind: 'seal', ...seal } : glyph('plug')
}

/** Cabeceras propias de cabeceras periodísticas y comercios conocidos, por su dominio real; si no, el dominio limpio. */
const MASTHEADS: Record<string, string> = {
  'theguardian.com': 'The Guardian',
  'nytimes.com': 'The New York Times',
  'washingtonpost.com': 'The Washington Post',
  'washingtonexaminer.com': 'Washington Examiner',
  'nypost.com': 'New York Post',
  'wsj.com': 'Wall Street Journal',
  'ft.com': 'Financial Times',
  'bloomberg.com': 'Bloomberg',
  'reuters.com': 'Reuters',
  'apnews.com': 'AP News',
  'economist.com': 'The Economist',
  'bbc.com': 'BBC',
  'bbc.co.uk': 'BBC',
  'cnn.com': 'CNN',
  'npr.org': 'NPR',
  'politico.com': 'Politico',
  'politico.eu': 'Politico',
  'theatlantic.com': 'The Atlantic',
  'newyorker.com': 'The New Yorker',
  'elpais.com': 'El País',
  'elmundo.es': 'El Mundo',
  'rtve.es': 'RTVE',
  'lavanguardia.com': 'La Vanguardia',
  'abc.es': 'ABC',
  'elconfidencial.com': 'El Confidencial',
  'eldiario.es': 'elDiario.es',
  'efe.com': 'EFE',
  'france24.com': 'France 24',
  'dw.com': 'DW',
  'lemonde.fr': 'Le Monde',
  'spiegel.de': 'Der Spiegel',
  'news.un.org': 'UN News',
  'globalissues.org': 'Global Issues',
  'espn.com': 'ESPN',
  'theverge.com': 'The Verge',
  'arstechnica.com': 'Ars Technica',
  'wired.com': 'Wired',
  'techcrunch.com': 'TechCrunch',
  '9to5mac.com': '9to5Mac',
  'macrumors.com': 'MacRumors',
  'nature.com': 'Nature',
  'science.org': 'Science',
  'amazon.com': 'Amazon',
  'amazon.es': 'Amazon',
  'amazon.co.uk': 'Amazon',
  'amazon.de': 'Amazon',
  'amazon.fr': 'Amazon',
  'amazon.it': 'Amazon',
  'amazon.ca': 'Amazon',
  'amazon.com.mx': 'Amazon',
  'apple.com': 'Apple',
  'walmart.com': 'Walmart',
  'target.com': 'Target',
  'bestbuy.com': 'Best Buy',
  'costco.com': 'Costco',
  'ebay.com': 'eBay',
  'ikea.com': 'IKEA',
  'wikipedia.org': 'Wikipedia',
  'github.com': 'GitHub',
  'reddit.com': 'Reddit',
  'youtube.com': 'YouTube',
  'youtu.be': 'YouTube',
  'substack.com': 'Substack',
  'medium.com': 'Medium',
}

export function publisherName(site: string): string {
  const clean = site.trim().toLowerCase().replace(/^(?:www|m|mobile|amp)\./, '')
  if (!clean) return site
  if (Object.hasOwn(MASTHEADS, clean)) return MASTHEADS[clean]!
  const parts = clean.split('.')
  if (parts.length >= 3) {
    const tail2 = parts.slice(-2).join('.')
    if (Object.hasOwn(MASTHEADS, tail2)) return MASTHEADS[tail2]!
    const tail3 = parts.slice(-3).join('.')
    if (Object.hasOwn(MASTHEADS, tail3)) return MASTHEADS[tail3]!
  }
  return clean
}
