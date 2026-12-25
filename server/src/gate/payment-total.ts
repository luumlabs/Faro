/**
 * What a page says it charges, read from its text: the evidence a payment is judged by (agents/step-guards.ts,
 * tools/browser.ts). It is what the site shows, not what its payment processor will charge in the end, so what a page
 * leaves open is asked, never taken for granted.
 */
export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()

// ── Figures and signs ──

/** Real ISO-4217 currency codes so words like IVA, VAT, TAX, DUE, PAY or NET are never misread as currencies. */
const ISO_CODES =
  'EUR|USD|GBP|CAD|AUD|NZD|CHF|JPY|CNY|HKD|SGD|TWD|KRW|INR|MXN|ARS|CLP|COP|PEN|UYU|BRL|BOB|PYG|CRC|GTQ|HNL|NIO|PAB|DOP|VES|SEK|NOK|DKK|ISK|PLN|CZK|HUF|RON|BGN|HRK|RSD|TRY|UAH|RUB|ZAR|ILS|AED|SAR|QAR|KWD|BHD|OMR|EGP|MAD|NGN|KES|THB|MYR|IDR|PHP|VND|PKR|BDT|LKR'
/** A code as pages write it: in capitals («Try 30 days free» and «ron 12 €» name none), but for the three that are no word. */
const CODE = `\\b(?:${ISO_CODES}|[Ee]ur|[Uu]sd|[Gg]bp)\\b`
const SYMBOL = '[€£¥$]'
/** «US$», «CA $», «A$», «MXN$»: whose dollar it is. The glued ones Faro does not know («X$») are read too, as nobody's. */
const DOLLAR_SIGN = `(?:(?<![A-Za-z])(?:${ISO_CODES}|[A-Z]{1,2}|(?:US|CA|AU|MX|NZ|HK) ))?\\$`
const SOLES_SIGN = '(?<![A-Za-z])S/\\.?'

/** What each sign says. */
const SIGNS: Record<string, string> = {
  '€': 'EUR', '£': 'GBP', 'S/': 'PEN', US$: 'USD', CA$: 'CAD', C$: 'CAD', AU$: 'AUD', A$: 'AUD', NZ$: 'NZD', MX$: 'MXN', AR$: 'ARS', CL$: 'CLP', CO$: 'COP',
  HK$: 'HKD', SG$: 'SGD', S$: 'SGD', NT$: 'TWD', R$: 'BRL', RD$: 'DOP',
}
/** A bare «$» or «¥» is written for these. */
const SHARED: Record<string, Set<string>> = {
  $: new Set(['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'ARS', 'CLP', 'COP', 'UYU', 'SGD', 'HKD', 'TWD', 'BRL', 'DOP']),
  '¥': new Set(['JPY', 'CNY']),
}

/** The currency a price's sign or code says; «$» and «¥» as they are, and none for a dollar nobody knows. */
function signOf(sign: string): string {
  const said = sign.toUpperCase().replace(/[\s.]/g, '')
  return SIGNS[said] ?? (/^[A-Z]{3}\$?$/.test(said) ? said.slice(0, 3) : SHARED[said] ? said : '')
}

/** One currency, said in several ways at once («Total CAD $34.90», «$34.90 MXN»); undefined when they do not agree. */
function oneCurrency(said: string[]): string | undefined {
  const [code, ...others] = new Set(said.filter((c) => !SHARED[c]))
  if (code === undefined) return new Set(said).size === 1 ? said[0] : undefined
  return code && !others.length && said.every((c) => c === code || SHARED[c]!.has(code)) ? code : undefined
}

/** The figure before its cents: «1.234», «1,234», «1 234», «1'234», «12345». No open repeats: a page may hold anything. */
const UNITS = `(?:\\d{1,3}(?:[.,'’\\u00a0\\u2009\\u202f ]\\d{3}){1,4}|\\d{1,15})`
/** A whole figure, never a piece of a longer one: «34,90», «1.234,56», «34,9». */
const FIGURE = `(?<!\\d)(?<!\\d[.,'’])${UNITS}(?:[.,]\\d{1,2})?(?![.,'’]?\\d)`

/** Two digits after the last mark are cents, one is tenths and three are thousands. */
function cents(figure: string): number | undefined {
  const value = figure.replace(/[\s'’]/g, '')
  if (!/^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/.test(value)) return undefined
  const [, units, dec = ''] = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(value)!
  const c = Number(units!.replace(/[.,]/g, '')) * 100 + Number(dec.padEnd(2, '0'))
  return Number.isSafeInteger(c) ? c : undefined
}

// ── The prices of a page ──

const SPACE = '[ \\u00a0\\u2009\\u202f]?'
/** A price with its currency: «34,90 €», «EUR 34.90», «US$ 34.90», «S/ 34.90», «$34.90». */
const PRICE = new RegExp(
  [
    // A sign stuck to the figure after it is that one's («Total 3 $75.00», «Jan 15, 2027 $45.00»), unless it is stuck to cents.
    `(?<figure>${FIGURE})(?:(?<=[.,]\\d\\d)(?<sign>${SYMBOL})|${SPACE}(?<sign>${SYMBOL}(?!\\d)|${CODE}))`,
    `(?<sign>[€£¥]|${SOLES_SIGN}|${DOLLAR_SIGN})\\s?(?<figure>${FIGURE})`,
    // «EUR 34.90», and not «PEN 12,00 €».
    `(?<sign>${CODE})\\s?(?<figure>${FIGURE})(?!${SPACE}${SYMBOL})`,
  ].join('|'),
  'g',
)
/** How a page names the money of its «$» in a sentence, besides its code («All prices are in AUD», «Total $34.90 dólares»). */
const SAID_IN_WORDS: [RegExp, string][] = [
  [/\b(?:dollars?|dolares)\b/, 'USD CAD AUD NZD SGD HKD TWD'],
  [/\bpesos\b/, 'MXN ARS CLP COP UYU DOP'],
  [/\breales\b/, 'BRL'],
]
/** Whether a page names other money than hers, and never hers, that its prices could be in as well. */
function namesAnother(rows: string[], currency: string): boolean {
  const kin = Object.values(SHARED).find((all) => all.has(currency))
  if (!kin) return false
  const text = rows.join('\n')
  const named = [...text.matchAll(new RegExp(`\\b(?:${[...kin].join('|')})\\b`, 'g'))].map((m) => m[0])
  for (const [words, whose] of SAID_IN_WORDS) if (words.test(fold(text))) named.push(...whose.split(' '))
  return named.length > 0 && !named.includes(currency)
}
/** The code that says which dollar it was: «$34.90 MXN», «$34.90 (CAD)». */
const CODE_AFTER = new RegExp(`^\\s?\\(?(${CODE})\\)?(?!\\s?\\d)`)
/** A figure with no currency next to it: one with cents, or one that ends its line; never a date, an hour, a year, a percentage or a count of something. */
const BARE = new RegExp(`(?<![\\d/:.,'’-])${UNITS}[.,]\\d{2}(?!\\d|[/:]|\\s?%|[.,'’]\\d)|(?<![\\d/:.,'’-])(?!(?:19|20)\\d\\d\\s*$)${UNITS}(?=\\s*$)`, 'g')
/** What reads as money in a folded line, however it is written («34,90 euros», «349 kr»): only to know whether a page shows any other. */
const MONEY = new RegExp(`(?<![\\d/:])\\d[\\d.,\\u00a0\\u202f ]{0,18}[.,]\\d{2}(?!\\d)|(?:${SYMBOL}|\\bs/)\\.?\\s?\\d|\\d\\s?(?:${SYMBOL}|(?:kr|euros?|dollars?|dolares|pesos|soles|reales|pounds|libras|${ISO_CODES})\\b)|\\b(?:${ISO_CODES})\\s?\\d`, 'i')

interface PagePrice { cents: number; currency?: string; written: string }

/** A price as the page writes it, with the currency its sign says, the code right after it and what its label names. */
function priceAt(line: string, m: RegExpMatchArray, named: string[] = []): PagePrice | undefined {
  const { figure, sign } = m.groups!
  const c = cents(figure!)
  if (c === undefined) return undefined
  const after = CODE_AFTER.exec(line.slice(m.index! + m[0].length))
  return { cents: c, currency: oneCurrency([signOf(sign!), ...(after ? [signOf(after[1]!)] : []), ...named]), written: `${m[0]}${after?.[0] ?? ''}`.trim() }
}

const pricesOf = (line: string): PagePrice[] => [...line.matchAll(PRICE)].flatMap((m) => priceAt(line, m) ?? [])

/** The prices a text shows, as it writes them and in its order, none twice. */
export function pricesIn(text: string, most = Infinity): string[] {
  return [...new Set(linesOf(text).flatMap(pricesOf).map((p) => p.written.replace(/\s+/g, ' ')))].slice(0, most)
}

/** One price as a page writes it, for the ledger: a bare «$» is told as dollars of the United States. */
export function priceIn(text: string): { cents: number; currency: string } | undefined {
  const [p] = pricesOf(text)
  if (!p?.currency || !p.cents) return undefined
  return { cents: p.cents, currency: { $: 'USD', '¥': 'JPY' }[p.currency] ?? p.currency }
}

/** «Añadir los 3 al carrito», «Add both to Cart»: the total over it is that of what is offered together with a product. */
const ADD_THEM = /^(?:add (?:all|both)|(?:anadir|agregar) (?:los|las|ambos|ambas|todos|todas))\b.*\b(?:cart|basket|bag|carrito|cesta)\b/

/**
 * The lines of a page as they are read here: none blank, none with its bullet or with marks that are not seen, a very long
 * one in pieces, the cents a page draws apart next to their figure («34», «.90»; «34», «.», «90»), and without the total
 * of a bundle.
 */
export function linesOf(text: string): string[] {
  const rows: string[] = []
  for (const line of String(text ?? '').replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').split('\n')) {
    const row = line.trim().replace(/^[•·*\-]\s{1,8}/, '').replace(/(\d)\s([.,]\d\d)(?!\d)/g, '$1$2').replace(/(?<=\d)[x×](?=[A-Z]{1,3}\$|[A-Z]{3}\b)|(?<=[A-Z]{3})[x×](?=\d)/g, ' x ')
    const [before = '', mark = ''] = rows.slice(-2)
    if (/^[.,]\d\d(?!\d)/.test(row) && /\d$/.test(mark || before)) rows.push(rows.pop()! + row)
    else if (/^\d\d$/.test(row) && /^[.,]$/.test(mark) && /\d$/.test(before)) rows.splice(-2, 2, before + mark + row)
    else if (row) rows.push(...(row.length > 1000 ? row.match(/.{1,1000}(?=\s|$)|.{1,1000}/g)! : [row]))
  }
  for (let i = rows.length - 1; i > 0; i--) {
    if (!ADD_THEM.test(fold(rows[i]!))) continue
    const total = [1, 2, 3].find((n) => /\btotal\b/.test(fold(rows[i - n] ?? '')))
    if (total) rows.splice(i - total, total)
  }
  return rows
}

/**
 * Amounts written on a page, in cents: «34,90 €», «US$1,234.56», «1.234,56», «12.345», «¥3,490». Two digits after
 * the last mark are cents, three are thousands. Generous on purpose: it only has to find an authorized amount.
 */
export function amountsOn(text: string): Set<number> {
  const out = new Set<number>()
  const scan = (t: string, groups: string) => {
    const re = new RegExp(`\\d{1,3}(?:[${groups}]\\d{3})+(?:[.,]\\d{1,2})?|\\d+(?:[.,]\\d{1,2})?`, 'g')
    for (const m of t.matchAll(re)) {
      const dec = m[0].match(/^(.*?)[.,](\d{1,2})$/)
      const units = (dec ? dec[1]! : m[0]).replace(/\D/g, '')
      out.add(Number(units || '0') * 100 + (dec ? Number(dec[2]!.padEnd(2, '0')) : 0))
    }
  }
  const s = String(text ?? '')
  scan(s, ".,'   ")
  scan(s, ".,'  ")
  return out
}

// ── What a button charges ──

/** An amount with its currency, in a folded label. */
export const AMOUNT = String.raw`(\d[\d., ]*\s?(€|eur|usd|\$|£|gbp|mxn|pen|ars|cop|clp)|(€|[a-z]{0,3}\$|£|¥|s/\.?)\s?\d[\d.,]*(?: (?:${ISO_CODES.toLowerCase()}))?)`
/** Verbs that spend money when they are what a button does («Pedir 18,40 €», «Alquilar por 3,99 €»). */
export const MONEY_VERBS = String.raw`comprar|compra|pagar|paga|pedir|pide|reservar|reserva|alquilar|alquila|contratar|contrata|donar|dona|suscribirme|suscribirse|finalizar|confirmar|enviar|recargar|transferir|buy|pay|order|rent|book|reserve|subscribe|donate|purchase|checkout|place order`
/**
 * The same verbs when the whole label is one of them and its amount, where «Check out» and «Check-out» are «Checkout».
 * Only there: «Check out 5 € deals» inside a longer text is an invitation to look, not a payment.
 */
const AMOUNT_VERBS = String.raw`${MONEY_VERBS}|check[ -]out`
/**
 * A label that is only a verb and its amount, either way round and with or without a bullet, a bar or a dash between
 * them (fold drops a middle dot), followed at most by when and how it pays: «Pedir 18,40 €», «Alquilar por 3,99 €»,
 * «Check out – 34,90 €», «Check out 34,90 € con tarjeta», «18,40 € · Pedir». It pays wherever it is, a checkbox included.
 */
export const VERB_AND_AMOUNT: RegExp[] = [
  new RegExp(String.raw`^(${AMOUNT_VERBS})( (ya|ahora|now))?( (por|de|a|for))? ?[·•|-]? ?${AMOUNT}( (en total|total|al mes|\/mes|al ano|\/ano|per month|\/month))?( (ya|ahora|now))?( (con|with) [a-z ]{1,25})?$`),
  new RegExp(String.raw`^${AMOUNT} ?[·•|-]? ?(${AMOUNT_VERBS})( (ya|ahora|now))?( (con|with) [a-z ]{1,25})?$`),
]

/** The longer ways a last button has of saying «pay»: «Place your order», «Realizar el pago», «Confirmar y pagar». */
const PAYS = /^(?:(?:place|submit|complete|confirm|make) (?:your |my |the |a )?(?:order|purchase|payment)|(?:realizar|hacer|completar|finalizar|confirmar|enviar|efectuar) (?:el |la |tu |mi |su |un )?(?:pedido|compra|pago)|[a-z]+ (?:y|and) (?:pagar|pay))\b/
/** What a button says it charges: a verb that pays and one price («Pagar 36,30 €», «Place order for $32.10»). */
function chargeOf(label: string): PagePrice | undefined {
  if (!VERB_AND_AMOUNT.some((r) => r.test(fold(label).replace(PAYS, 'pay')))) return undefined
  const prices = pricesOf(label)
  return prices.length === 1 ? prices[0] : undefined
}
/** Not what another button charges: the name of something on a bill («Rent $900», «Compra 45,00 €»), or paying by the month. */
const NOT_A_CHARGE = /^(?:compra|reserva|order|purchase|book|rent|checkout)\b(?! (?:ya|ahora|now)\b)|\b(?:mes|month|semana|week|ano|year)\b/

// ── The total lines of a page ──

/**
 * What makes a price written after the total something else: the tax it includes, a saving, the old price, the shipping
 * in it, paying in parts or later, another currency, or a note in brackets («Total: 34,90 € (IVA incluido: 6,06 €)»,
 * «Total 34,90 € Ahorras 5,00 €», «Total $34.90 or 4 payments of $8.73», «Total US$34.90 ≈ MXN 700.00»).
 */
const SIDE_NOTE = /\b(?:iva|vat|tax|taxes|impuestos?|igv|gst|hst|incl|inc|incluid[oa]s?|included|includes|including|ahorr\w*|descuento|discount|savings?|save|antes|was|before|envio|shipping|gastos|or|then|despues|luego|later|plazos?|cuotas?|pagos|payments?|installments?|instalments?|meses|months?|at|faltan?|aprox\w*|approx\w*|o)\b|[(\[≈~=]|\d ?[x×*]$/
/** …or the price of each month («Total $119.88 billed annually, $9.99 per month»). */
const A_MONTH = /^(?:\/ ?|per |al |por |cada |a )(?:mo|month|mes|week|semana|year|yr|ano)\b/
/** For one, when it may be charged for all: «Total por persona», «Total 34,90 €/noche», «Total $34.90 each». */
const ONE = '(?:(?:/ ?|per |por |cada )(?:person\\w*|pers|pax|adult\\w*|pasajer\\w*|viajer\\w*|passengers?|travell?ers?|guests?|huesped\\w*|night|noche|day|dia|unidad|unit|uds?|u|item|articulo|ticket|entrada|billete)|each|cada un[oa]|c ?/ ?u)\\b'
const OF_ONE = new RegExp(`^[([]?${ONE}`)
const FOR_ONE = new RegExp(`\\b${ONE}`)
/** What was charged before, or is not charged, though it is more than the total. */
const OLD = /\b(?:antes|was|before|pvp\w*|rrp|msrp|list|original\w*|regular|normal|value|valor|en (?:vez|lugar) de|instead of|gratis|free|desde|from|over)\b/

/** Where a price of a line ends, with the code that says its currency. */
function endOf(line: string, m: RegExpMatchArray): number {
  const end = m.index! + m[0].length
  return end + (CODE_AFTER.exec(line.slice(end))?.[0].length ?? 0)
}

/** How many of a price, written before it or after it («2 x 34,90 €», «2 noches x 34,90 €», «34,90 € x 2», «34,90 € (x2)»). */
const MANY = '(\\d{1,4}(?:[.,]\\d{1,3})?)'
const SO_MANY = new RegExp(`${MANY}(?:\\s?\\p{L}{1,12}\\.?\\s)?\\s?[x×*]\\s?$`, 'iu')
const TIMES = new RegExp(`^\\s?[([]?\\s?[x×*]\\s?${MANY}`, 'iu')

/** What the line of a total charges. `or`: what it may charge instead, when the line does not settle it; `end`: where it ends there. */
interface Charge extends PagePrice { or: PagePrice[]; end: number }

/**
 * What a line charges, from all its prices: the first of them, with what the line adds to it, takes off it or multiplies
 * it by («2 x 34,90 €», «40,00 € + 4,00 € de gastos»), or the one that takes its place («antes 49,99 € ahora 34,90 €»).
 * What only goes with it is left aside.
 */
function chargeIn(line: string, found: RegExpMatchArray[], read: (m: RegExpMatchArray) => PagePrice | undefined): Charge | undefined {
  if (!found.length) return undefined
  /** The words before a price, from the one before it, or after the last. */
  const gap = (i: number) => fold(line.slice(i ? endOf(line, found[i - 1]!) : 0, found[i]?.index))
  const prices = found.map((m) => read(m) ?? { cents: NaN, written: m[0] })
  const all = (i: number) => Math.round(prices[i]!.cents * Number((SO_MANY.exec(gap(i)) ?? TIMES.exec(gap(i + 1)))?.[1]!.replace(',', '.') ?? 1))
  let sum = 0, from = 0, to = 0, aside = ''
  const or: PagePrice[] = []
  /** What it comes to so far, which may be all of it. */
  const before = () => or.push(from === to && sum === prices[from]!.cents ? prices[from]! : { ...prices[from]!, cents: sum, written: '' })
  const start = (i: number) => {
    from = to = i
    sum = all(i)
    if (sum !== prices[i]!.cents) or.push(prices[i]!)
  }
  start(0)
  for (let i = 1; i < found.length; i++) {
    const words = gap(i), after = gap(i + 1), price = all(i)
    // In its brackets, or after «=», what something is made of.
    if (aside === '=' || (aside === '(' && !/[)\]]/.test(words))) continue
    aside = /[([][^)\]]*$/.test(words) ? '(' : ''
    const sign = words.replace(TIMES, '').replace(SO_MANY, '').replace(/^[)\]]/, '').trim()
    const more = /^[([]?(?:[+&]|(?:mas|plus|y|and)\b)/.test(sign), less = /^[-−]/.test(sign), result = sign.endsWith('=')
    // A saving, or what comes back to her.
    const given = NOT_CHARGED.test(`${words} ${after.split(/[+=−-]/)[0]}`)
    const side = given || SIDE_NOTE.test(words) || OLD.test(words) || FEE.test(words) || OF_ONE.test(after) || A_MONTH.test(after)
    if (!oneCurrency([prices[from]!.currency ?? '$', prices[i]!.currency ?? '$'])) {
      if (side || more || less) continue
    } else if (price === sum && !(more || less)) {
      // It is told again, or what it comes to.
      or.length = 0
      if (result) to = i
      continue
    } else if (!result && (less || (more && !given))) {
      before()
      // «340,00 € - 360,00 €» goes from one to the other.
      sum = more ? sum + price : price < sum ? sum - price : price
      to = i
      continue
    } else if (side && !(more || less)) {
      if (prices[i]!.cents > sum && !given && !OLD.test(words)) or.push(prices[i]!)
      else if (aside !== '(' && FEE.test(words) && !NOT_ADDED.test(`${words} ${after}`)) or.push({ ...prices[i]!, cents: sum + price, written: '' })
      if (sign === '=') aside = '='
      continue
    } else if (more && given) continue
    // It takes the place of the one before.
    if (!OLD.test(gap(i - 1))) before()
    start(i)
  }
  const at = found[from]!.index!, end = endOf(line, found[to]!)
  const first = at - (SO_MANY.exec(line.slice(0, at))?.[0].length ?? 0), last = end + (TIMES.exec(line.slice(end))?.[0].length ?? 0)
  return { ...prices[from]!, cents: sum, written: line.slice(first, last).trim(), or: or.filter((p) => p.cents !== sum), end: last }
}

/** What may go in front of a total's name, and the day it is due inside it («Amount due on Jan 15, 2027»). */
const LEAD = /^(?:(?:your|the|tu|su|el|new|nuevo|today s) )+/
const DAY = / (?:(?:by|on|before|el|antes del?) )?(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic)[a-z]* \d{1,2}(?: \d{4})?|\d{1,2} (?:de )?(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic)[a-z]*(?: (?:de )?\d{4})?|\d{1,2} \d{1,2} \d{2}(?:\d{2})?)\b/
const ES_ALL = '(?:a (?:pagar|abonar|cobrar|cargar)|por pagar|del? (?:la |el |tu |su |mi |este |esta )?(?:pago|pedido|compra|carrito|cesta|reserva|factura|recibo|orden)|pago|pedido|compra|carrito|reserva|factura|general|final|hoy|ahora)'
const EN_ALL = '(?:payment|amount|cost|price|charges?|charged|balance due|due|payable|to pay|to be (?:paid|charged)|(?:for )?(?:this |your |the )?(?:order|purchase|booking|payment)|today|now)'
const KIND = '(?:order|grand|final|payment|overall|purchase|booking|invoice|bill|checkout)'
/**
 * The names of all that is charged, as shops and bills in Spain, Latin America and English write them: «Total», «Total
 * del pedido», «Total a pagar hoy», «Importe total», «Precio final», «A pagar», «Order total», «Total payment», «Total
 * amount due», «Balance due».
 */
const WHOLE = new RegExp(`^(?:${[
  `total(?: ${ES_ALL})*`,
  `total(?: ${EN_ALL})*`,
  `(?:importe|precio|monto|valor|coste|costo|suma|cargo|pago) total(?: ${ES_ALL})*`,
  '(?:importe|precio|monto|valor|coste|costo|cargo) final',
  '(?:(?:importe|monto|cantidad|valor) )?a (?:pagar|abonar|cobrar)(?: (?:hoy|ahora))?',
  `(?:${KIND} )+total(?: ${EN_ALL})*`,
  '(?:amount|balance) (?:due|payable|to pay|to be (?:paid|charged))(?: (?:today|now))?',
].join('|')})(?: (?:iva incluido|impuestos incluidos))?$`)
/** The total of so many things: «Total (2 items)», «Order Total (3 items)», «Total 2 personas». */
const OF_SO_MANY = new RegExp(`^(?:${KIND} )*total (?:(?:for|of|de|por|para) )?\\d{1,3} (?:items?|products?|units?|articles?|tickets?|nights?|people|persons?|guests?|travell?ers?|passengers?|articulos?|productos?|unidad(?:es)?|uds?|entradas?|billetes?|noches?|personas?|huespedes|viajeros?|pasajeros?)$`)
/** What is paid now of a whole, the rest later or never: a deposit, a minimum, one payment of several. */
const A_PART = '(?:due|pay|payment|payable|to pay|charged?|pagar|pagas|pago|cargo) (?:now|today|ahora|hoy)|(?:security )?deposit|(?:down|initial|minimum|one time) payment|minimum (?:amount )?due|(?:other|custom) amount|senal|anticipo|pago (?:inicial|minimo|unico)|otro (?:importe|monto)'
const ONLY_A_PART = new RegExp(`^(?:${A_PART})\\b`)
/**
 * One that may be it: an estimate, one that names the tax in it or how many things, «You pay», a «Total» with words Faro
 * does not know, the amount of this payment, which is not all of it where a fee comes after, or a part of it.
 */
const PERHAPS = new RegExp(`^(?:${[
  `(?:(?:estimated|cart|basket|bag|trip|fare|tickets?|importe|precio|monto|valor|coste|costo|${KIND}) )*total`,
  '(?:amount|balance) due',
  'you (?:ll |will )?(?:pay|be charged)',
  'payment amount|(?:importe|monto|cantidad) del pago',
  A_PART,
].join('|')})\\b`)
/** Of those, the ones that speak of what is charged: above the amount she approved, it may not be all of it. */
const CHARGES = /\b(?:is|es|sera|due|pay|payable|charged?|pagar|abonar|cobrar|estimated|estimado|iva|vat|tax|taxes|ttc|incl\w*|inkl\w*|today|now|hoy|ahora|(?:with|con|plus|mas) (?:[a-z]+ )?(?:shipping|delivery|fees?|tip|service|envio|gastos|comision(?:es)?|recargos?|propina)|(?:for|para|por) \d+)\b/
/** What is not charged, in a «Total …» or next to a price: savings, discounts, points. */
const NOT_CHARGED = /ahorr|descuento|discount|saving|reward|punto|point|cashback|reembolso|refund/
/** …but the total once they are taken off is. */
const TAKEN_OFF = /\b(?:con|tras|after|with|less|menos) (?:el |los |tu |the |your )?(?:descuentos?|discounts?|savings|ahorros?|puntos|points|rewards?)\b/
/** Nor is a «Total …» that says it leaves something out, or that counts a debt, what was paid before or what is left. */
const NOT_ALL = /\b(?:before|excl\w*|without|sin|antes de|net|neto|parcial|balance|saldo|loan|prestamo|principal|capital|interest|interes(?:es)?|equity|limite?|value|debt|deuda|paid|pagados?|payments|pagos|spent|gastado|remaining|restantes?)\b/
/** After its price, that something is still not in it («+ IVA», «before tax», «envío no incluido»)… */
const LEFT_OUT = /(?:\+|\b(?:mas|plus|sin|without|before|antes de|excl\w*)\b)[^\d+]{0,30}\b(?:iva|igv|vat|tax|taxes|impuestos?|envio|shipping|gastos|fees?|delivery|comision(?:es)?)\b|\b(?:no|not) (?:inclu(?:ye|yen|id[oa]s?|de|des|ded|ding))\b/
/** …or that something is added to it, whatever it is («+ 10% de servicio», «plus tip»), but for a link («+ info»). */
const PLUS = /^[([]?(?:\+ ?(?!info|detal)\S|(?:mas|plus)\b.*%)/
/** What is added to a total after a «+», or after «más» and «plus»: what may still come on it, the service, the tip, the customs. */
const ADDED = /\b(?:tax(?:es)?|vat|iva|igv|impuestos?|tasas?|shipping|delivery|envio|gastos|cargos?|fees?|surcharges?|recargos?|comision(?:es)?|servicio|service|handling|propina|tip|duties|aranceles|aduanas?)\b/
/** One for some, when there is a higher one for everybody: «Total socios», «Total with your store card». */
const FOR_SOME = /\b(?:soci[oa]s?|miembros?|members?|club|prime|(?:con|with) (?:la |tu |a |the |your )?(?:[a-z]+ )?(?:tarjeta|card))\b/
/** A line that is only a currency, or only says that the taxes are in, between «Total» and its price. */
const ONLY_CURRENCY = new RegExp(`^[(\\[]?(${SYMBOL}|${DOLLAR_SIGN}|${SOLES_SIGN}|${ISO_CODES})[)\\]]?$`)
const ONLY_TAXES = /^\W*(?:(?:iva|impuestos|tax(?:es)?|vat) (?:incluidos?|included)|incl\w*\.? (?:iva|impuestos|tax(?:es)?|vat)(?: (?:and|&) fees)?)\W*$/

interface TotalLine extends PagePrice {
  /** Its words, folded. */
  name: string
  /** They name all that is charged; else they only may (PERHAPS). */
  whole: boolean
  /** It says itself that something is left out of it. */
  short: boolean
  /** The price of each month, or of one of what may be charged for all. */
  monthly: boolean
  one: boolean
  /** The first and the last of the page's lines it takes. */
  at: number
  to: number
  /** What it may charge instead: another amount on its line that nothing tells apart, or in a column under it. */
  more: PagePrice[]
  /** As the page writes it. */
  said: string
}

/** Whether a line goes on with the total above it: «x 2», «+ 4,00 €», «+ envío 4,91 €», «= 44,00 €», or a sign alone, with its price under it. */
function goesOn(line: string, row = ''): boolean {
  if (/^(?:[([]?[x×*]\s?\d.*|[+=−])$/i.test(row) || (/[+=−]$/.test(line) && pricesOf(row).length > 0)) return true
  const words = /^[([]?[+=−-](\D*)\d/.exec(row)?.[1]
  return words !== undefined && (!/\p{Ll}/u.test(words) || ADDED.test(fold(words)))
}

/**
 * The total lines of a page, with what each one charges: written on the line itself or, where the name stands alone, on
 * the next one, past a currency or a word on the taxes that stand alone between them.
 */
function totalLines(rows: string[]): TotalLine[] {
  const out: TotalLine[] = []
  const figures = (line: string): RegExpMatchArray[] => {
    const prices = [...line.matchAll(PRICE)]
    return prices.length ? prices : [...line.matchAll(BARE)]
  }
  const alone = (line: string | undefined) => {
    const found = pricesOf(line ?? '')
    return found.length === 1 && found[0]!.written.length === line!.length ? found[0] : undefined
  }
  for (let i = 0; i < rows.length; i++) {
    let line = rows[i]!
    let found = figures(line)
    const label = found.length ? line.slice(0, found[0]!.index).replace(SO_MANY, '') : line
    if (label.length > 80) continue
    const named: string[] = []
    // «Total (CAD) $34.90» and, as eBay writes it, «Total C $34.90».
    const bare = label.replace(new RegExp(`\\b(?:${ISO_CODES})\\b|(?<=\\w )C\\s*$`, 'g'), (code) => (named.push(code.trim() === 'C' ? 'CAD' : code), ' '))
    let name = fold(bare).replace(/[^a-z0-9]+/g, ' ').trim().replace(LEAD, '').replace(DAY, '')
    // The old price goes first: «Total: antes 49,99 € ahora 34,90 €».
    if (found.length > 1) name = name.replace(/ (?:antes|was|before)$/, '')
    const whole = WHOLE.test(name)
    if (!whole && (!PERHAPS.test(name) || NOT_CHARGED.test(name.replace(TAKEN_OFF, '')) || NOT_ALL.test(name))) continue
    let to = i
    const more: PagePrice[] = []
    const join = () => {
      while (goesOn(line, rows[to + 1])) line += ` ${rows[++to]}`
      found = figures(line)
    }
    if (found.length) join()
    if (!found.length) {
      for (let next; to - i < 3 && ((next = ONLY_CURRENCY.exec(rows[to + 1] ?? '')) || ONLY_TAXES.test(fold(rows[to + 1] ?? ''))); to++) if (next) named.push(signOf(next[1]!))
      line = rows[++to] ?? ''
      found = figures(line)
      // Its own price, not one after other words: «Total» is also the title of a table.
      if (!found.length || /[\p{L}\p{N}]/u.test(line.slice(0, found[0]!.index).replace(SO_MANY, ''))) continue
      join()
      for (let next = to + 1, price; (price = alone(rows[next])); next++) more.push(price)
    }
    const charge = chargeIn(line, found, (m) => (m.groups ? priceAt(line, m, named) : cents(m[0]) !== undefined ? { cents: cents(m[0])!, currency: oneCurrency(named), written: m[0].trim() } : undefined))
    if (!charge) continue
    const { or, end, ...amount } = charge
    const after = rows[to + 1] ?? '', rest = fold(line.slice(end))
    const notes = [rest, figures(after).length || after.length > 60 ? '' : fold(after)]
    out.push({
      ...amount, name, whole,
      short: notes.some((n) => LEFT_OUT.test(n) || (/^[([]?(?:\+|(?:mas|plus)\b)/.test(n) && ADDED.test(n))) || (PLUS.test(rest) && !NOT_CHARGED.test(rest)) || /(?<!\p{L})[x×*]\s?$/iu.test(label),
      monthly: A_MONTH.test(rest),
      one: FOR_ONE.test(name) || OF_ONE.test(rest),
      at: i, to,
      more: [...or, ...more.filter((m) => m.cents !== amount.cents)],
      said: `${label.replace(/[\s:·]+$/, '')} ${amount.written}`,
    })
  }
  return out
}

/** A bill review can list its pre-fee balance as "Amount Due" above the actual payment summary.
 * Only treat it as a component when the itemized summary accounts for every cent in one currency. */
function billCheckout(text: string): string | undefined {
  if (!/^[^\S\n]*payment amount\b/im.test(text) || !/^[^\S\n]*total amount\b/im.test(text)) return text
  const fields = /^(amount due|payment amount|processing fee|convenience fee|service fee|total amount)\s*:?\s*(?=$|[\d€£$]|[A-Z]{2}\$|[A-Z]{3}\s+\d)(.*)$/i
  const rows = text.split('\n').map(row => row.trim()).filter(Boolean)
    .flatMap(row => {
      const m = fields.exec(row)
      return m && m[2] ? [m[1]!, m[2]] : [row.replace(/:$/, '')]
    })
  const is = (i: number, label: string) => rows[i]?.toLowerCase() === label
  const feeLabel = /^(processing|convenience|service) fee$/i
  const start = rows.findIndex((_, i) => is(i, 'payment amount') && feeLabel.test(rows[i + 2] ?? '') && is(i + 4, 'total amount'))
  if (start < 0) return undefined
  function price(written = '') {
    const [m] = written.matchAll(PRICE)
    const found = m?.index === 0 ? priceAt(written, m) : undefined
    return found?.currency && found.written === written.trim() ? { cents: found.cents, currency: found.currency, written } : undefined
  }
  const principal = price(rows[start + 1]), fee = price(rows[start + 3]), total = price(rows[start + 5])
  if (!principal || !fee || !total || principal.currency !== total.currency || fee.currency !== total.currency ||
      principal.cents + fee.cents !== total.cents) return undefined

  const other: string[] = []
  for (let i = 0; i < rows.length; i++) {
    if (i === start) {
      other.push(`Total ${total.written}`)
      i += 5
    } else if (is(i, 'amount due')) {
      const due = price(rows[++i])
      if (!due || due.currency !== principal.currency || due.cents !== principal.cents) return undefined
    } else if (i < start && is(i, 'payment amount') && is(i + 2, 'payment date') && /^[€£$]$/.test(rows[i + 1] ?? '')) {
      // An empty input can expose its currency prefix immediately before the next field's label.
      const symbol = signOf(rows[i + 1]!)
      if (symbol !== total.currency && !SHARED[symbol]?.has(total.currency)) return undefined
      i++
    } else if (is(i, 'payment amount') || is(i, 'total amount') || feeLabel.test(rows[i]!)) {
      return undefined
    } else {
      const button = /^pay\s+(.+)$/i.exec(rows[i]!)?.[1]
      if (button && button.search(PRICE) === 0) {
        const charge = price(button)
        if (!charge || charge.cents !== total.cents) return undefined
        other.push(`Total ${charge.written}`)
      } else {
        other.push(rows[i]!)
      }
    }
  }
  return other.join('\n')
}

/** A price on its own, so that apart from its line it says the same («Total (MXN) $450.00»). */
const apart = ({ cents, currency, written }: PagePrice): PagePrice => ({ cents, currency, written: currency && pricesOf(written)[0]?.currency !== currency ? `${written} ${currency}` : written })

/** The total a page writes: the last line that names all that is charged or, with none, the last that may. */
export function pageTotal(text: string): PagePrice | undefined {
  const lines = totalLines(linesOf(billCheckout(text) ?? ''))
  const last = lines.findLast((l) => l.whole) ?? lines.at(-1)
  return last && apart(last)
}

// ── Whether it is the one she approved ──

/** What a page says of the total she authorized (approvedTotal), and what it writes: its total lines, with the buttons that charge another amount, and its prices. */
export interface ApprovedTotal {
  says: 'shown' | 'unsure' | 'other'
  /** The amount as the page writes it, on a total line of its own if it has one. */
  hers?: string
  /** None of its total lines says the amount, and one says more: nearly always a misread (the price of one, and there are two). */
  short: boolean
  totals: string[]
  prices: string[]
  /** All that weighs in it, for her yes to cover the page she read and no other: what it says, those lines, and every amount from hers up. */
  weighs: string
}

interface Page {
  rows: string[]
  lines: TotalLine[]
  /** In a currency that can be hers. */
  fits: (p: PagePrice) => boolean
  /** What each line adds to a sum or takes off it, read once (partOf). */
  parts: (Part | null)[]
  /** How many more steps its sums may take: no page keeps Faro adding up for ever. One that uses them up settles nothing. */
  left: number
}

/** A priced line of a sum: `off`, with a minus sign; `less`, it says it is taken off (it may only be told, already in the prices). */
interface Part { price: PagePrice; off: boolean; less: boolean }

/** What is taken off a total, or paid of it before, on a line that may show no minus sign. */
const LESS = /\b(?:cupon|coupon|promo\w*|gift card|tarjeta regalo|credito|credit|paid|pagado|recibid[oa]s?|received)\b/

function partOf(page: Page, i: number): Part | null {
  const read = page.parts[i]
  if (read !== undefined) return read
  const row = page.rows[i]!
  const found = [...row.matchAll(PRICE)]
  const price = chargeIn(row, found, (m) => priceAt(row, m))
  if (!price) return (page.parts[i] = null)
  const before = row.slice(0, row.indexOf(price.written))
  // Its name is on the line above when it stands alone.
  const less = NOT_CHARGED.test(fold(/\p{L}/u.test(before) ? row : `${page.rows[i - 1] ?? ''} ${row}`)) || LESS.test(fold(row))
  return (page.parts[i] = { price, off: /[-−–]\s?$/.test(before), less })
}

/**
 * The line that a total comes from, when the page accounts for every cent between the two: what is charged after it is
 * added and what is discounted is taken off, line by line («Total 34,90 €», «Promoción −5,00 €», «Importe total 29,90 €»).
 * `told`: something was taken off that shows no minus sign, so it may only be an offer.
 */
function comesFrom(page: Page, at: number, total: number): { at: number; cents: number; told: boolean } | undefined {
  const walk = (i: number, sum: number, left: number, told: boolean): ReturnType<typeof comesFrom> => {
    for (; i >= 0 && left > 0 && page.left > 0; i--, page.left--) {
      const part = partOf(page, i)
      if (!part) continue
      const { price, off, less } = part
      if (!page.fits(price)) return undefined
      if (!off && sum + price.cents === total) return { at: i, cents: price.cents, told }
      if (!off && !less) sum += price.cents
      else return walk(i - 1, sum - price.cents, left - 1, told || !off) ?? (off ? undefined : walk(i - 1, sum, left - 1, told))
      left--
    }
    return undefined
  }
  return walk(at - 1, 0, 12, false)
}

/** The amounts a price is made of, back to where the page begins to add them up. */
function madeOf(page: Page, at: number, total: number): { at: number; cents: number; told: boolean }[] {
  const out: { at: number; cents: number; told: boolean }[] = []
  for (let from = comesFrom(page, at, total); from && out.length < 4; from = comesFrom(page, from.at, from.cents)) out.push(from)
  return out
}

/** A sentence that says what will be charged («Your card will be charged $52.50», «Se te cobrarán 44,90 €»), but for being late. */
const WILL_CHARGE = /\b(?:you (?:ll |will )?(?:pay|be charged)|(?:will|to) be charged|agree to pay|charge (?:to )?(?:my|your)|we (?:ll |will )charge|se (?:te |le )?(?:cobra|carga)\w*|(?:cobrar|cargar)(?:emos|te|le)|a cargar (?:en|a)|pagaras|vas a pagar|cargo (?:en|a) tu|hold of|se retendra\w*)\b/
/** Something charged besides a total. */
const FEE = /\b(?:fees?|surcharge|comision(?:es)?|recargos?|gastos de (?:gestion|tramitacion|reserva|emision|servicio|envio)|(?:tarifas?|cargos?|costos?|costes?) (?:de|por) (?:servicio|gestion|reserva|tramitacion|envio|entrega)|cargos adicionales|(?:shipping|delivery|handling) (?:cost|charge)s?)\b/
/** Something still to be added to it. */
const TO_COME = /\b(?:will be|is|are) (?:added|calculated|applied|charged)\b|\bcalculated at\b|\bse (?:calcula|anad|suma|aplica)\w*/
const TO_COME_ON = /\b(?:tax(?:es)?|shipping|delivery|fees?|surcharge|iva|impuestos?|envio|gastos|cargos|comision(?:es)?|recargos?)\b/
/** Charged only for being late, for not coming, or for undoing it. */
const NOT_THIS_TIME = /\b(?:late|returned|overdue|no.show|show up|cancel\w*|mora|retras\w*|presenta\w*|devol\w*)\b/
/** A fee that there is not, that is already in it, or that is of something else. */
const NOT_ADDED = /\b(?:no|free|gratis|sin|waived|annual|anual|if|si|inclu\w*|incl|faltan?|evita\w*|avoid|ahorr\w*|sav(?:e|ed|ing|ings))\b/
/** The price of a month, for a whole year charged at once. */
const BY_THE_YEAR = /\b(?:(?:billed|charged|paid|payable|factura\w*|cobra\w*|pagad\w+|pago) (?:annual\w*|yearly|once a year|every (?:year|12 months)|al ano|anual\w*|cada (?:ano|12 meses)|una vez al ano)|(?:annual|yearly) (?:billing|payment))\b/

/**
 * Whether a page charges what she approved herself (Face ID, on a card with the amount):
 *
 * - `shown`: it does, in a currency that can be hers («$» for dollars and pesos). Its total says so, or the button, or
 *   it has no total and no other price (a product's 1‑Click).
 * - `other`: it charges another amount, or this one in another currency.
 * - `unsure`: nothing settles it. The amount is there in words Faro does not know, without its currency, as a part of
 *   another, or next to one that does not add up or to something still to be added; or there is none to read.
 *
 * `button`: what the control to press is called.
 */
export function approvedTotal(text: string, amountCents: number, currency: string, button = ''): ApprovedTotal {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !/^[A-Z]{3}$/.test(currency)) return { says: 'other', short: false, totals: [], prices: [], weighs: '' }
  const checkout = billCheckout(text)
  const rows = linesOf(checkout ?? text)
  const fits = (p: PagePrice) => p.currency === currency || !!SHARED[p.currency!]?.has(currency)
  const page: Page = { rows, lines: totalLines(rows), fits, parts: [], left: 1_000_000 }
  const ok = (p: PagePrice) => p.cents === amountCents && fits(p)
  const own = chargeOf(button)
  // The buttons that say they charge another amount.
  const buttons = rows.filter((row) => {
    const charge = NOT_A_CHARGE.test(fold(row)) ? undefined : chargeOf(row)
    return charge && !ok(charge)
  })
  const read = own && !ok(own) ? 'other' : readTotal(page, amountCents, ok, !!own, own ? [] : buttons)
  // A bill that itemizes its fee and does not add up settles nothing, nor a «$» on a page that speaks of other dollars.
  const says = read === 'shown' && (checkout === undefined || page.left <= 0 || namesAnother(rows, currency)) ? 'unsure' : read
  // With no currency on it, a figure with cents may be a price all the same.
  const priced = rows.map((row): PagePrice[] => {
    const prices = pricesOf(row)
    return prices.length ? prices : [...row.matchAll(BARE)].flatMap((m) => (/[.,]\d\d$/.test(m[0]) ? { cents: cents(m[0]) ?? NaN, written: m[0].trim() } : []))
  })
  const prices = priced.flat()
  const totals = [...new Set([...page.lines.flatMap((l) => [l.said, ...l.more.flatMap((m) => m.written || [])]), ...buttons])]
  const higher = prices.filter((p) => !(p.cents < amountCents))
  const { lines } = page
  const hers = lines.findLast((l) => l.whole && ok(l)) ?? lines.findLast(ok) ?? prices.find(ok)
  return {
    says,
    hers: hers && apart(hers).written,
    short: !own && lines.some((l) => l.cents > amountCents && (fits(l) || !l.currency)) && !lines.some((l) => [l, ...l.more].some((p) => p.cents === amountCents)),
    totals: totals.slice(-6),
    prices: someOf(prices, higher),
    weighs: JSON.stringify([
      says,
      totals,
      [...new Set(higher.map((p) => `${p.cents} ${p.currency ?? ''}`))].sort(),
      // Money written in a way that is not read here.
      rows.filter((row, i) => !priced[i]!.length && MONEY.test(fold(row))),
    ]),
  }
}

/** The prices of a page for a card, in the page's order: first of all those from the amount up, then the last ones. */
function someOf(prices: PagePrice[], higher: PagePrice[]): string[] {
  const all = [...new Set(prices.map((p) => p.written))]
  const first = new Set(higher.map((p) => p.written))
  const kept = new Set([...all.filter((p) => first.has(p)), ...all.filter((p) => !first.has(p)).reverse()].slice(0, 8))
  return all.filter((p) => kept.has(p))
}

function readTotal(page: Page, amount: number, ok: (p: PagePrice) => boolean, own: boolean, buttons: string[]): ApprovedTotal['says'] {
  const { rows, lines, fits } = page
  // Where a line has several amounts, its own may be any of them; one that is short, for one or for some, may be less than
  // what is charged. A hit there is only that it may be it.
  const open = (l: TotalLine) => l.short || l.one || l.more.length > 0 || (FOR_SOME.test(l.name) && lines.some((o) => o.whole && o.cents > l.cents))
  const hits = lines.filter((l) => ok(l) && !open(l))
  const maybe = lines.filter((l) => open(l) && ([l, ...l.more].some(ok) || (l.one && fits(l) && amount % l.cents === 0)))
  const sure = own || hits.some((l) => l.whole)
  // What the page itself adds up to get there is a part of it, not another total. A saving that is only told explains
  // a line that names all that is charged, never one that may be for some («Ahorra 20,00 € con el Club»).
  const parts = new Set(hits.flatMap((l) => madeOf(page, l.at, l.cents).filter((p) => l.whole || !p.told).map((p) => p.cents)))
  const priced = rows.map(pricesOf)
  // The same figure in another currency: one of the two was misread, unless the page adds up to hers.
  if (!parts.size && priced.flat().some((p) => p.cents === amount && p.currency && !fits(p))) return own ? 'unsure' : 'other'

  const against = lines.filter((l) => l.cents !== amount && !maybe.includes(l) && !(fits(l) && parts.has(l.cents)))
  const higher = against.filter((l) => l.cents > amount && (fits(l) || !l.currency))
  const above = higher.filter((l) => l.whole)
  /** Whether the page adds up one of its prices from one of these lines. */
  const from = (to: TotalLine[], which: (p: PagePrice) => boolean) =>
    to.length > 0 && priced.some((all, i) => all.some((p) => which(p) && madeOf(page, i, p.cents).some((m) => to.some((l) => m.at >= l.at && m.at <= l.to))))
  const others = against.filter((l) => l.whole)

  if (above.length) {
    if (own) return 'unsure'
    // Hers comes after the last of them (what is left once something is taken off), or says itself that it is a part.
    const last = above.at(-1)!.at
    return hits.some((l) => l.at > last || ONLY_A_PART.test(l.name)) || from(others, ok) ? 'unsure' : 'other'
  }
  if (!hits.length && !own) {
    if (maybe.length || lines.some((l) => l.cents === amount && !l.currency)) return 'unsure'
    const all = lines.filter((l) => l.whole || (l.cents > amount && OF_SO_MANY.test(l.name)))
    if (all.length) return from(all, ok) ? 'unsure' : 'other'
    const seen = rows.flatMap((row, i) => (NOT_CHARGED.test(fold(row)) ? [] : priced[i]!))
    if (seen.length && !lines.length && seen.every(ok)) return moreToPay() ? 'unsure' : 'shown'
    return !seen.length || seen.some(ok) ? 'unsure' : 'other'
  }
  // Another button charges another amount: a line that only may be the total is anybody's then (an offer, an ad).
  if (buttons.length) return sure ? 'unsure' : 'other'
  if (others.length || against.some((l) => l.currency && !fits(l) && CHARGES.test(l.name)) || higher.some((l) => !sure || CHARGES.test(l.name))) return 'unsure'
  // What the page adds to it further down, whatever it calls the sum, is what it charges.
  if (from(hits, (p) => p.cents > amount && fits(p)) || moreToPay()) return 'unsure'
  if (sure || parts.size) return 'shown'
  return rows.some((row, i) => MONEY.test(fold(row)) && !hits.some((l) => i >= l.at && i <= l.to)) ? 'unsure' : 'shown'

  /** Whether some line says that there is more to pay than the amount: a higher charge, a fee after it, or what is still to be added. */
  function moreToPay(): boolean {
    let last = Math.max(-1, ...hits.map((l) => l.to))
    // The total first and, under it, what it is made of.
    for (let i = last + 1, sum = 0, n = 0; last >= 0 && i < rows.length && n < 12; i++) {
      const part = partOf(page, i)
      if (!part) continue
      if (!fits(part.price)) break
      sum += part.off || part.less ? -part.price.cents : part.price.cents
      if (n++ && sum === amount) last = i
    }
    const words = rows.map((row) => fold(row).replace(/[^a-z0-9]+/g, ' '))
    /** The prices of a row, or of the next one when its name stands alone. */
    const itsPrices = (i: number) => [...priced[i]!, ...(/\d/.test(rows[i]!) ? [] : priced[i + 1] ?? [])].filter((p) => p.cents > 0 && fits(p))
    // What was among its parts is only told again.
    const inIt = new Set(rows.flatMap((_, i) => (i < last && (FEE.test(words[i]!) || TO_COME_ON.test(words[i]!)) ? itsPrices(i).map((p) => p.cents) : [])))
    return rows.some((row, i) => {
      const said = fold(row), plain = words[i]!
      if (BY_THE_YEAR.test(said) && (!sure || hits.some((l) => l.monthly))) return true
      if (NOT_THIS_TIME.test(said) || lines.some((l) => i >= l.at && i <= l.to)) return false
      if (WILL_CHARGE.test(plain) && priced[i]!.some((p) => p.cents > amount && (fits(p) || !p.currency))) return true
      if (NOT_ADDED.test(plain)) return false
      const besides = FEE.test(plain) || (/^[([]?\+/.test(said) && ADDED.test(plain))
      if (besides && i > last && itsPrices(i).some((p) => !inIt.has(p.cents))) return true
      return !parts.size && TO_COME.test(plain) && TO_COME_ON.test(plain)
    })
  }
}

// ── Under a rule of hers ──

/** Nobody looks at the total before it goes: the page has to say it with its currency, and nothing that may add to it. */
export const totalForARule = (text: string, amountCents: number, currency: string, button?: string): boolean =>
  finalTotalMatches(text, amountCents, currency) && approvedTotal(text, amountCents, currency, button).says === 'shown'

/**
 * Conservative evidence for automatic payments. A shipping charge, subtotal, card suffix or arbitrary number
 * is not a final total. Ambiguous dollar symbols and conflicting totals cannot establish the currency/amount.
 */
export function finalTotalMatches(text: string, amountCents: number, currency: string): boolean {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !/^[A-Z]{3}$/.test(currency)) return false
  const rows = String(text ?? '').split(/\n/)
  // The currency being paid counts when the total line writes its code, also outside the usual ones (JPY, SEK…):
  // every rule of hers is checked here now, in whatever currency she set it.
  const own = new RegExp(`\\b${currency}\\b`, 'i')
  const amounts: { cents: number; currency: string }[] = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!.trim().replace(/^[•·*\-]\s*/, '')
    const label = row.match(/^(?:(?:order|grand|final|payment)\s+total|total(?:\s+(?:a\s+pagar|del\s+pedido|final|de\s+la\s+compra))?|amount\s+due|importe\s+total)\b(.*)$/i)
    if (!label) continue
    // «Total savings», «Total rewards» or prose about a total is not the checkout's total label.
    const tail = label[1]!.replace(/\b(?:USD|EUR|GBP|CAD|AUD|MXN|COP|ARS|CLP|PEN|CHF|BRL|NZD)\b|(?:US|CA|AU)\s*\$|\bS\/\.?/gi, '').replace(own, '').replace(/[€£$():·\[\]\s]/g, '')
    if (tail && !/^[\d.,]+$/.test(tail)) continue
    const line = /\d/.test(row) ? row : `${row} ${rows[i + 1] ?? ''}`
    const currencies = [...line.toUpperCase().matchAll(/\b(USD|EUR|GBP|CAD|AUD|MXN|COP|ARS|CLP|PEN|CHF|BRL|NZD)\b/g)].map((m) => m[1]!)
    if (own.test(line)) currencies.push(currency)
    if (line.includes('€')) currencies.push('EUR')
    if (line.includes('£')) currencies.push('GBP')
    if (/US\s*\$/i.test(line)) currencies.push('USD')
    if (/CA\s*\$/i.test(line)) currencies.push('CAD')
    if (/AU\s*\$/i.test(line)) currencies.push('AUD')
    if (/\bS\/\.?\s?\d/.test(line)) currencies.push('PEN')
    const found = [...new Set(currencies)]
    const numbers = [...line.matchAll(/\d[\d.,\u00a0\u202f ]*/g)].map((m) => m[0].trim())
    if (found.length !== 1 || numbers.length !== 1) return false
    const value = numbers[0]!.replace(/[ \u00a0\u202f]/g, '')
    if (!/^\d+(?:[.,]\d{3})*(?:[.,]\d{2})?$/.test(value)) return false
    const dec = value.match(/^(.*)[.,](\d{2})$/)
    const cents = Number((dec ? dec[1]! : value).replace(/[.,]/g, '')) * 100 + (dec ? Number(dec[2]) : 0)
    if (!Number.isSafeInteger(cents)) return false
    amounts.push({ cents, currency: found[0]! })
  }
  return amounts.length > 0 && amounts.every((a) => a.cents === amountCents && a.currency === currency)
}
