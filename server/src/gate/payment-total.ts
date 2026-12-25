/**
 * Conservative evidence for automatic payments. A shipping charge, subtotal, card suffix or arbitrary number
 * is not a final total. Ambiguous dollar symbols and conflicting totals cannot establish the currency/amount.
 * This checks the checkout displayed by the trusted site, not what its payment processor will eventually charge.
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
    const tail = label[1]!.replace(/\b(?:USD|EUR|GBP|CAD|AUD|MXN|COP|ARS|CLP|PEN|CHF|BRL|NZD)\b|(?:US|CA|AU)\s*\$/gi, '').replace(own, '').replace(/[€£$():·\[\]\s]/g, '')
    if (tail && !/^[\d.,]+$/.test(tail)) continue
    const line = /\d/.test(row) ? row : `${row} ${rows[i + 1] ?? ''}`
    const currencies = [...line.toUpperCase().matchAll(/\b(USD|EUR|GBP|CAD|AUD|MXN|COP|ARS|CLP|PEN|CHF|BRL|NZD)\b/g)].map((m) => m[1]!)
    if (own.test(line)) currencies.push(currency)
    if (line.includes('€')) currencies.push('EUR')
    if (line.includes('£')) currencies.push('GBP')
    if (/US\s*\$/i.test(line)) currencies.push('USD')
    if (/CA\s*\$/i.test(line)) currencies.push('CAD')
    if (/AU\s*\$/i.test(line)) currencies.push('AUD')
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

export const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[‐‑‒–—]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()

// ── What a button charges ──

/** An amount with its currency, in a folded label. */
export const AMOUNT = String.raw`(\d[\d., ]*\s?(€|eur|usd|\$|£|gbp|mxn|pen|ars|cop|clp)|(€|us\$|\$|£)\s?\d[\d.,]*)`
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

// ── The prices of a page ──

/** Real ISO-4217 currency codes so words like IVA, VAT, TAX, DUE, PAY or NET are never misread as currencies. */
const ISO_CODES =
  'EUR|USD|GBP|CAD|AUD|NZD|CHF|JPY|CNY|HKD|SGD|TWD|KRW|INR|MXN|ARS|CLP|COP|PEN|UYU|BRL|BOB|PYG|CRC|GTQ|HNL|NIO|PAB|DOP|VES|SEK|NOK|DKK|ISK|PLN|CZK|HUF|RON|BGN|HRK|RSD|TRY|UAH|RUB|ZAR|ILS|AED|SAR|QAR|KWD|BHD|OMR|EGP|MAD|NGN|KES|THB|MYR|IDR|PHP|VND|PKR|BDT|LKR'
/** A price with its currency: «34,90 €», «EUR 34.90», «US$ 34.90», «$34.90». */
const FIGURE = String.raw`\d+(?:[.,\u00a0\u202f ]\d{3})*(?:[.,]\d{2})?`
const PRICE = new RegExp(
  `(${FIGURE})\\s?(€|£|\\$|\\b(?:${ISO_CODES})\\b)|(€|£|(?:US|CA|AU|MX|NZ)?\\$|\\b(?:${ISO_CODES})\\b)\\s?(${FIGURE})`,
  'gi',
)
/** A figure with no currency next to it: one with cents, or one that ends its line; never a date, an hour, a year, a percentage or a count of something. */
const BARE = /(?<![\d/:.,-])\d+(?:[.,\u00a0\u202f ]\d{3})*[.,]\d{2}(?![\d/:%]|[.,]\d)|(?<![\d/:.,-])(?!(?:19|20)\d\d\s*$)\d+(?:[.,\u00a0\u202f ]\d{3})*(?=\s*$)/g
/** What reads as money, however it is written («34,90 euros», «349 kr»): only to know whether a page shows any other. */
const MONEY = new RegExp(`(?<![\\d/:])\\d[\\d.,\\u00a0\\u202f ]*[.,]\\d{2}(?!\\d)|[€£$¥]\\s?\\d|\\d\\s?(?:[€£$¥]|(?:kr|euros?|dollars?|dolares|pesos|soles|reales|pounds|libras|${ISO_CODES})\\b)|\\b(?:${ISO_CODES})\\s?\\d`, 'i')

interface PagePrice { cents: number; currency?: string; written: string }

function cents(written: string): number | undefined {
  const value = written.replace(/[\s\u00a0\u202f]/g, '')
  if (!/^\d+(?:[.,]\d{3})*(?:[.,]\d{2})?$/.test(value)) return undefined
  const dec = value.match(/^(.*)[.,](\d{2})$/)
  const c = Number((dec ? dec[1]! : value).replace(/[.,]/g, '')) * 100 + (dec ? Number(dec[2]) : 0)
  return Number.isSafeInteger(c) ? c : undefined
}

/** The currency a price's sign or code says: a code, «€», «£», «US$»; a bare «$» is any dollar or peso. */
function signOf(sign: string): string {
  sign = sign.toUpperCase()
  if (sign === '€') return 'EUR'
  if (sign === '£') return 'GBP'
  if (/^[A-Z]{2}\$$/.test(sign)) return { US: 'USD', CA: 'CAD', AU: 'AUD', MX: 'MXN', NZ: 'NZD' }[sign.slice(0, 2)] ?? '$'
  return sign
}

/** A bare «$» is written for these. */
const DOLLAR = new Set(['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'ARS', 'CLP', 'COP', 'UYU', 'SGD', 'HKD', 'TWD', 'BRL'])

/** One currency, said in several ways at once («Total CAD $34.90», «$34.90 MXN»); undefined when they do not agree. */
function oneCurrency(said: string[]): string | undefined {
  const codes = [...new Set(said.filter((c) => c !== '$'))]
  if (!codes.length) return said[0]
  return codes.length === 1 && (!said.includes('$') || DOLLAR.has(codes[0]!)) ? codes[0] : undefined
}

/** A price as the page writes it, with the currency its sign says, the code right after it and what its label names. */
function priceAt(line: string, m: RegExpMatchArray, named: string[] = []): PagePrice | undefined {
  const c = cents(m[1] ?? m[4]!)
  if (c === undefined) return undefined
  const suffix = m[3] && new RegExp(`^\\s*\\b(${ISO_CODES})\\b`, 'i').exec(line.slice(m.index! + m[0].length))
  return { cents: c, currency: oneCurrency([signOf(m[2] ?? m[3]!), ...(suffix ? [suffix[1]!.toUpperCase()] : []), ...named]), written: m[0].trim() }
}

const pricesOf = (line: string) => [...line.matchAll(PRICE)].flatMap((m) => priceAt(line, m) ?? [])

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

/**
 * What makes a price written after the total something else: the tax it includes, a saving, the old price, the
 * shipping in it, or a note in brackets («Total: 34,90 € (IVA incluido: 6,06 €)», «Order total: $34.90 (incl. $5.82
 * tax)», «Total 34,90 € Ahorras 5,00 €»).
 */
const SIDE_NOTE = /\b(?:iva|vat|tax|taxes|impuestos?|igv|gst|hst|incl|inc|incluid[oa]s?|included|includes|including|ahorr\w*|descuento|discount|savings?|save|antes|was|before|envio|shipping|gastos)\b|[(\[]/

/**
 * Of the prices on a line, the one it charges: the last one that is not a note on the one before it (the tax in it, a
 * saving, the old price). The first price is always a candidate, whatever its label says («Total (IVA incluido)»).
 */
function charged(line: string, found: RegExpMatchArray[]): RegExpMatchArray | undefined {
  let pick: RegExpMatchArray | undefined
  for (let i = 0; i < found.length; i++) {
    const prev = found[i - 1]
    const lead = prev ? line.slice(prev.index! + prev[0].length, found[i]!.index) : ''
    if (!prev || !SIDE_NOTE.test(fold(lead))) pick = found[i]
  }
  return pick
}

// ── The total lines of a page ──

/** What may go in front of a total's name. */
const LEAD = /^(?:(?:your|the|tu|su|el|new|nuevo|today s) )+/
const ES_ALL = '(?:a (?:pagar|abonar|cobrar|cargar)|por pagar|del? (?:la |el |tu |su |mi |este |esta )?(?:pago|pedido|compra|carrito|cesta|reserva|factura|recibo|orden)|pago|pedido|compra|carrito|reserva|factura|general|final|hoy|ahora)'
const EN_ALL = '(?:payment|amount|cost|price|charges?|charged|balance due|due|payable|to pay|to be (?:paid|charged)|(?:for )?(?:this |your |the )?(?:order|purchase|booking|payment)|today|now)'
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
  `(?:order|grand|final|payment|overall|purchase|booking|invoice|bill|checkout) total(?: ${EN_ALL})*`,
  '(?:amount|balance) (?:due|payable|to pay|to be (?:paid|charged))(?: (?:today|now))?',
].join('|')})(?: (?:iva incluido|impuestos incluidos))?$`)
/**
 * One that may be it: an estimate, one that names the tax in it, «You pay», a «Total» with words Faro does not know, or
 * the amount of this payment, which is not all of it where a fee comes after.
 */
const PERHAPS = /^(?:(?:estimated )?total|(?:amount|balance) due|you pay|payment amount|(?:importe|monto|cantidad) del pago)\b/
/** Of those, the ones that speak of what is charged: above the amount she approved, it may not be all of it. */
const CHARGES = /\b(?:due|pay|payable|charged?|pagar|abonar|cobrar|estimated|estimado|iva|vat|tax|taxes|ttc|incl\w*|inkl\w*|today|now|hoy|ahora)\b/
/** What is not charged, in a «Total …» or next to a price: savings, discounts, points, how many items. */
const NOT_CHARGED = /ahorr|descuento|discount|saving|reward|punto|point|cashback|reembolso|refund|\b\d+\s+(?:articulos?|productos?|items?|unidades|units)\b/
/** Nor is a «Total …» that says it leaves something out, or that counts a debt, what was paid before or what is left. */
const NOT_ALL = /\b(?:before|excl\w*|without|sin|antes de|net|neto|parcial|balance|saldo|loan|prestamo|principal|capital|interest|interes(?:es)?|equity|limite?|value|debt|deuda|paid|pagados?|payments|pagos|spent|gastado|remaining|restantes?)\b/
/** What is owed, on a bill that lets one pay another amount: below it, the line of this payment says which. */
const OWED = /^(?:(?:amount|balance|total(?: (?:amount|balance))?) due|(?:(?:total|importe|monto) )?a pagar)\b/
const THIS_PAYMENT = /\b(?:payment|pago)\b/
/** A line that is only a currency, or only says that the taxes are in, between «Total» and its price. */
const ONLY_CURRENCY = new RegExp(`^[(\\[]?(€|£|(?:US|CA|AU|MX|NZ)?\\$|${ISO_CODES})[)\\]]?$`)
const ONLY_TAXES = /^\W*(?:(?:iva|impuestos|tax(?:es)?|vat) (?:incluidos?|included)|incl\w*\.? (?:iva|impuestos|tax(?:es)?|vat)(?: (?:and|&) fees)?)\W*$/

interface TotalLine extends PagePrice {
  /** Its words, folded. */
  name: string
  /** They name all that is charged; else they only may (PERHAPS). */
  whole: boolean
  /** The first and the last of the page's lines it takes. */
  at: number
  to: number
  /** More amounts, each alone on a line right under its own: a column of them, and any may be the one it names. */
  under: PagePrice[]
  /** As the page writes it. */
  said: string
}

/** The lines of a page as they are read here: none blank, none with its bullet. */
const linesOf = (text: string) => String(text ?? '').split(/\n/).map((r) => r.trim().replace(/^[•·*\-]\s+/, '')).filter(Boolean)

/**
 * The total lines of a page, with what each one charges: written on the line itself or, where the name stands alone, on
 * the next one, past a currency or a word on the taxes that stand alone between them.
 */
function totalLines(rows: string[]): TotalLine[] {
  const out: TotalLine[] = []
  const figures = (line: string) => {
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
    const label = found.length ? line.slice(0, found[0]!.index) : line
    if (label.length > 80) continue
    const named: string[] = []
    const bare = label.replace(new RegExp(`\\b(?:${ISO_CODES})\\b`, 'g'), (code) => (named.push(code), ' '))
    let name = fold(bare).replace(/[^a-z0-9]+/g, ' ').trim().replace(LEAD, '')
    // The old price goes first: «Total: antes 49,99 € ahora 34,90 €».
    if (found.length > 1) name = name.replace(/ (?:antes|was|before)$/, '')
    const whole = WHOLE.test(name)
    if (!whole && (!PERHAPS.test(name) || NOT_CHARGED.test(name) || NOT_ALL.test(name))) continue
    let to = i
    const under: PagePrice[] = []
    if (!found.length) {
      for (let next; to - i < 3 && ((next = ONLY_CURRENCY.exec(rows[to + 1] ?? '')) || ONLY_TAXES.test(fold(rows[to + 1] ?? ''))); to++) if (next) named.push(signOf(next[1]!))
      line = rows[++to] ?? ''
      found = figures(line)
      // Its own price, not one after other words: «Total» is also the title of a table.
      if (!found.length || /[\p{L}\p{N}]/u.test(line.slice(0, found[0]!.index))) continue
      for (let next = to + 1, more; (more = alone(rows[next])); next++) under.push(more)
    }
    const hit = charged(line, found)!
    const amount = hit[2] || hit[3] ? priceAt(line, hit, named) : cents(hit[0]) !== undefined ? { cents: cents(hit[0])!, currency: oneCurrency(named), written: hit[0].trim() } : undefined
    if (amount) out.push({ ...amount, name, whole, at: i, to, under: under.filter((u) => u.cents !== amount.cents), said: `${label.replace(/[\s:·]+$/, '')} ${amount.written}` })
  }
  return out
}

/** A bill review can list its pre-fee balance as "Amount Due" above the actual payment summary.
 * Only treat it as a component when the itemized summary accounts for every cent in one currency. */
function billCheckout(text: string): string | undefined {
  if (!/^\s*payment amount\b/im.test(text) || !/^\s*total amount\b/im.test(text)) return text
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
    if (!m || m.index !== 0) return undefined
    const found = priceAt(written, m)
    const tail = written.slice(m[0].length).trim().toUpperCase()
    if (!found?.currency || (tail && (tail !== found.currency || !/^[A-Z]{3}$/.test(tail)))) return undefined
    return { cents: found.cents, currency: found.currency, written }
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
      if (symbol !== total.currency && !(symbol === '$' && DOLLAR.has(total.currency))) return undefined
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

/** The total a page writes: the last line that names all that is charged or, with none, the last that may. */
export function pageTotal(text: string): PagePrice | undefined {
  const lines = totalLines(linesOf(billCheckout(text) ?? ''))
  const last = lines.findLast((l) => l.whole) ?? lines.at(-1)
  return last && { cents: last.cents, currency: last.currency, written: last.written }
}

/**
 * The line that a total comes from, when the page accounts for every cent between the two: what is charged after it is
 * added and what is discounted is taken off, line by line («Total 34,90 €», «Promoción −5,00 €», «Importe total 29,90 €»).
 */
function comesFrom(rows: string[], at: number, total: number, fits: (p: PagePrice) => boolean): { at: number; cents: number } | undefined {
  const walk = (i: number, sum: number, left: number): { at: number; cents: number } | undefined => {
    for (; i >= 0 && left > 0; i--) {
      const row = rows[i]!
      const hit = charged(row, [...row.matchAll(PRICE)])
      const price = hit && priceAt(row, hit)
      if (!price) continue
      if (!fits(price)) return undefined
      const before = row.slice(0, hit.index)
      const off = /[-−–]\s?$/.test(before)
      if (!off && sum + price.cents === total) return { at: i, cents: price.cents }
      // Its name is on the line above when it stands alone. A saving may also be only told, already in the prices.
      const told = NOT_CHARGED.test(fold(/\p{L}/u.test(before) ? row : `${rows[i - 1] ?? ''} ${row}`)) || /\b(?:cupon|coupon|promo\w*|gift card|tarjeta regalo|credito|credit)\b/.test(fold(row))
      if (!off && !told) sum += price.cents
      else return walk(i - 1, sum - price.cents, left - 1) ?? (off ? undefined : walk(i - 1, sum, left - 1))
      left--
    }
    return undefined
  }
  return walk(at - 1, 0, 12)
}

/** What a page says of the total she authorized (approvedTotal), and what it writes: its total lines, with the buttons that charge another amount, and its prices. */
export interface ApprovedTotal { says: 'shown' | 'unsure' | 'other'; totals: string[]; prices: string[] }

/**
 * Whether a page charges what she approved herself (Face ID, on a card with the amount):
 *
 * - `shown`: it does, in a currency that can be hers («$» for dollars and pesos). Its total says so, or the button, or
 *   it has no total and no other price (a product's 1‑Click).
 * - `other`: it charges another amount, or this one in another currency.
 * - `unsure`: nothing settles it. The amount is there in words Faro does not know, without its currency, or next to
 *   another that does not add up; or there is none to read.
 *
 * `button`: what the control to press is called.
 */
export function approvedTotal(text: string, amountCents: number, currency: string, button = ''): ApprovedTotal {
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !/^[A-Z]{3}$/.test(currency)) return { says: 'other', totals: [], prices: [] }
  const checkout = billCheckout(text)
  const rows = linesOf(checkout ?? text)
  const lines = totalLines(rows)
  const prices = rows.flatMap(pricesOf)
  const fits = (p: PagePrice) => p.currency === currency || (p.currency === '$' && DOLLAR.has(currency))
  const ok = (p: PagePrice) => p.cents === amountCents && fits(p)
  const own = chargeOf(button)
  // The buttons that say they charge another amount.
  const buttons = own ? [] : rows.filter((row) => {
    const charge = NOT_A_CHARGE.test(fold(row)) ? undefined : chargeOf(row)
    return charge && !ok(charge)
  })
  const says = readTotal(rows, lines, prices, amountCents, ok, fits, own, buttons)
  const written = (all: string[]) => [...new Set(all)].slice(-4)
  return {
    // A bill that itemizes its fee and does not add up settles nothing.
    says: says === 'shown' && checkout === undefined ? 'unsure' : says,
    totals: written([...lines.flatMap((l) => [l.said, ...l.under.map((u) => u.written)]), ...buttons]),
    prices: written(prices.map((p) => p.written)),
  }
}

function readTotal(rows: string[], lines: TotalLine[], prices: PagePrice[], amount: number, ok: (p: PagePrice) => boolean, fits: (p: PagePrice) => boolean, own: PagePrice | undefined, buttons: string[]): ApprovedTotal['says'] {
  if (own && !ok(own)) return 'other'
  // The same figure in another currency: one of the two was misread.
  if (prices.some((p) => p.cents === amount && p.currency && !fits(p))) return 'other'

  // In a column of amounts, a line's own may be any of them: a hit there is only that it may be it.
  const hits = lines.filter((l) => ok(l) && !l.under.length)
  const maybe = lines.filter((l) => l.under.length && [l, ...l.under].some(ok))
  const sure = !!own || hits.some((l) => l.whole)
  // What the page itself adds up to get there is a part of it, not another total.
  const parts = new Set<number>()
  for (const hit of hits) {
    let from: { at: number; cents: number } | undefined = hit
    for (let n = 0; n < 4 && (from = comesFrom(rows, from.at, from.cents, fits)); n++) parts.add(from.cents)
  }
  const against = lines.filter((l) => l.cents !== amount && !maybe.includes(l) && !(fits(l) && parts.has(l.cents)))
  const more = against.filter((l) => l.cents > amount)
  const owed = (l: TotalLine) => OWED.test(l.name) && hits.some((h) => h.at > l.at && THIS_PAYMENT.test(h.name))
  if (more.some((l) => l.whole && !owed(l))) return own ? 'unsure' : 'other'

  if (!hits.length && !own) {
    if (maybe.length || lines.some((l) => l.cents === amount && !l.currency)) return 'unsure'
    if (lines.some((l) => l.whole)) return 'other'
    const seen = rows.filter((row) => !NOT_CHARGED.test(fold(row))).flatMap(pricesOf)
    if (seen.length && !lines.length && seen.every(ok)) return 'shown'
    return !seen.length || seen.some(ok) ? 'unsure' : 'other'
  }
  // Another button charges another amount: a line that only may be the total is anybody's then (an offer, an ad).
  if (buttons.length) return sure ? 'unsure' : 'other'
  if (against.some((l) => l.whole) || more.some((l) => !sure || CHARGES.test(l.name))) return 'unsure'
  if (sure || parts.size) return 'shown'
  return rows.some((row, i) => MONEY.test(fold(row)) && !hits.some((l) => i >= l.at && i <= l.to)) ? 'unsure' : 'shown'
}
