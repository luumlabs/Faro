import { seedOf } from './marks-data.ts'

/*
 * Which drawing each thing gets (art/Marks.tsx draws it): it only decides, it paints nothing.
 *
 *  · A connection: the service's mark; if there is none, a seal with its initials and a colour that comes from its name
 *    and does not change.
 *  · An AI provider: its mark, by its id in Faro's catalog.
 *  · What Faro installed for itself: its seal, never a mark.
 *  · A link: the mark of the house whose site it is on.
 *
 * A mark says «this is such a house's», and a name does not earn that: a connection only carries it if its catalog
 * entry is that house's or its address is on a site of that house (`sites`). A server that is only CALLED «Notion»
 * carries its seal.
 *
 * Names and addresses are written by the services: they are text from outside. Of a name a bounded piece is read, and
 * no more comes out than a colour and one, two or three letters A–Z/0–9; of an address, only an identifier from this
 * list.
 */

/** The objects. */
export const GLYPH_IDS = ['car', 'plane', 'train', 'screen', 'plug', 'key'] as const
export type GlyphId = (typeof GLYPH_IDS)[number]

/** The colours of a seal: washes that get on well with the paper, by day and by night. */
export const SEAL_TONES = ['sea', 'sand', 'rose', 'light', 'teal', 'violet', 'pine', 'coral', 'sky', 'blue'] as const
export type SealTone = (typeof SEAL_TONES)[number]

/** The marks that are drawn, and where each is earned. */
interface Brand {
  /** Its entries in the catalog of connections (server/src/services/connectors.json), if not called like the mark. */
  entries?: string
  /** The house's own sites: an address on one of them (or under it) carries its mark. */
  sites: string
}
const BRANDS = {
  // Shops and services.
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
  // Connections.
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
  // The AI providers.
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
  meta: { sites: 'meta.ai|llama.com' },
  omlx: { sites: 'omlx.ai' },
  splash: { sites: 'inco.ai|splash.ai' },
} as const satisfies Record<string, Brand>

export type BrandId = keyof typeof BRANDS

export type MarkRef = { kind: 'brand'; id: BrandId } | { kind: 'glyph'; id: GlyphId } | { kind: 'seal'; tone: SealTone; letters: string }

// ── Text from outside, in words ──

/** Only the beginning of a text is looked at: what fits in a name, and to spare. */
const READ = 240
const MOST_WORDS = 40
const FOLD: Record<string, string> = { ø: 'o', ł: 'l', đ: 'd', ß: 'ss', æ: 'ae', œ: 'oe', ı: 'i' }

/** The words of a text from outside: no accents, lower case, only Latin letters and digits. Bounded. */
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
    // A loose accent or an apostrophe does not split the word («McDonald's», «Zürich»).
    else if ((code >= 0x300 && code <= 0x36f) || ch === "'" || ch === '’' || ch === '‘') continue
    else flush()
    if (out.length >= MOST_WORDS) return out
  }
  flush()
  return out
}

const brandEntries = Object.entries(BRANDS) as [BrandId, Brand][]
const each = (list: string | undefined) => (list ?? '').split('|').filter(Boolean)
/** Each entry of the catalog of connections → its mark: the one called like the mark, and those it names. */
const ENTRIES = new Map<string, BrandId>(brandEntries.flatMap(([id, b]) => [id as string, ...each(b.entries)].map((entry) => [entry, id] as const)))
/** Each of a house's own sites → its mark. */
const SITES = new Map<string, BrandId>(brandEntries.flatMap(([id, b]) => each(b.sites).map((site) => [site, id] as const)))

const brand = (id: BrandId): MarkRef => ({ kind: 'brand', id })
const glyph = (id: GlyphId): MarkRef => ({ kind: 'glyph', id })
/** A key to a service, whichever it is. */
export const keyMark = glyph('key')

/** Words that a bank or a company has in its name and that do not tell it from another. */
const PLAIN = new Set(
  'bank banco banca banque banc bancorp bankas the of de del la el los las y and e i na n a sa s plc ag nv inc ltd llc gmbh co corp group grupo uab se spa uk us usa es eu espana spain europe international mcp server app'.split(' '),
)

/** The seal of a name: its initials (one, two, or the three of a short acronym) and a colour that does not change. */
export function sealOf(name: unknown): { tone: SealTone; letters: string } {
  // What goes in brackets is an explanation, not the name: «Exa (búsqueda web)» is Exa.
  const text = typeof name === 'string' ? name.slice(0, READ) : ''
  const head = markWords(text.split('(')[0])
  const words = head.length ? head : markWords(text)
  const own = words.filter((word) => !PLAIN.has(word))
  const told = own.length ? own : words
  const letters = told.length === 1 && told[0]!.length <= 3 ? told[0]! : told.slice(0, 2).map((word) => word[0]).join('')
  // The colour comes from what the name has of its own: «Lloyds Bank» and «LLOYDS BANK PLC» carry the same seal.
  return { tone: SEAL_TONES[seedOf(told.join(' ')) % SEAL_TONES.length]!, letters: letters.toUpperCase() }
}

/** The house on whose site an address is: only an encrypted page, on that site or under it (the most precise one). */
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
 * A connection's drawing. A house's mark is not earned with a name: it goes to that house's catalog entry (`catalogId`:
 * the catalog is Faro's) or to a connection whose address is on a site of that house. Any other, a server that calls
 * itself «Notion» too, carries the seal of its initials.
 */
export function connectionMark(c: { catalogId?: unknown; url?: unknown; name?: unknown }): MarkRef {
  const known = (typeof c.catalogId === 'string' ? ENTRIES.get(c.catalogId) : undefined) ?? brandOfAddress(c.url)
  if (known) return brand(known)
  const seal = sealOf(c.name)
  return seal.letters ? { kind: 'seal', ...seal } : glyph('plug')
}

/** Faro's providers (its catalog, not text from outside) and the mark of each. */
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
/** The local model programs Faro looks for where it runs, by the name Faro itself gives them. */
const LOCAL_BRANDS: Record<string, BrandId> = { Ollama: 'ollama', 'LM Studio': 'lmstudio', oMLX: 'omlx', Splash: 'splash' }

/** The houses OpenRouter names before the slash, and the mark of each. */
const ROUTED_BRANDS = new Map<string, BrandId>([
  ['openai', 'openai'], ['anthropic', 'anthropic'], ['google', 'gemini'], ['x-ai', 'xai'], ['deepseek', 'deepseek'], ['qwen', 'qwen'],
])

/** The families of open models Faro draws, by how their own name begins: Qwen, DeepSeek, gpt-oss (OpenAI's), Muse and Llama (Meta's). */
const LOCAL_FAMILIES: readonly (readonly [RegExp, BrandId])[] = [
  [/^qwen(?:[\d.: -]|$)/i, 'qwen'], [/^deepseek(?:[\d.: -]|$)/i, 'deepseek'], [/^gpt[ -]oss(?:[\d.: -]|$)/i, 'openai'], [/^(?:muse|llama)(?:[\d.: -]|$)/i, 'meta'],
]

/** A model's family is only known by the catalog's prefix or by what a local model is called (`name`; else as its id reads). */
export function modelMark(provider: unknown, model: unknown, name?: string): MarkRef | undefined {
  if (typeof model !== 'string') return undefined
  // A local model is known by its own name, with or without who published it in front («editor/Qwen4-35B-GGUF»).
  if (provider === 'local') {
    const own = name || model.slice(model.lastIndexOf('/') + 1)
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

/**
 * An AI provider's drawing: its mark, by its id in Faro's catalog; a local one, the mark of its program by the name
 * Faro gives it (Ollama, LM Studio…), or the screen; one Faro does not draw yet, its seal.
 */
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

/** The drawing of something Faro installed for itself: its seal, never a mark (whoever made it wrote its name). */
export function pluginMark(name: unknown, slug?: unknown): MarkRef {
  const seal = sealOf(markWords(name).length ? name : slug)
  return seal.letters ? { kind: 'seal', ...seal } : glyph('plug')
}

/** The names of known newspapers and shops, by their real domain; for any other, the bare domain. */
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
