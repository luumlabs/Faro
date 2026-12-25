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
const CODE = `(?<![A-Za-z])(?:${ISO_CODES}|[Ee]ur|[Uu]sd|[Gg]bp)(?![A-Za-z])`
/** …each time a text names one. */
const CODES = new RegExp(`\\b(?:${ISO_CODES})\\b`, 'g')
const SYMBOL = '[€£¥$₡₲₹₩₪₺₴₽฿₫₱₦]'
/** «US$», «CA $», «A$», «MXN$»: whose dollar it is. The glued ones Faro does not know («X$») are read too, as nobody's. */
const DOLLAR_SIGN = `(?:(?<![A-Za-z])(?:${ISO_CODES}|[A-Z]{1,2}|C(?:DN|AN|an)|M(?:EX|ex)|C(?:OL|ol)|A(?:RG|rg)|(?:US|CA|AU|MX|NZ|HK) ))?\\$`
const SOLES_SIGN = '(?<![A-Za-z])(?:[SB]/\\.?|(?:Gs|GS|Bs|BS)\\.?|[Uu]\\$[SsDd]|\\$U|Q(?=\\s?\\d[\\d,.]*\\.\\d\\d))'

/** What each sign says. */
const SIGNS: Record<string, string> = {
  '€': 'EUR', '£': 'GBP', 'S/': 'PEN', 'B/': 'PAB', GS: 'PYG', Q: 'GTQ', U$S: 'USD', U$D: 'USD', $U: 'UYU', MN: 'MXN', US$: 'USD', CA$: 'CAD', CDN$: 'CAD', CAN$: 'CAD', MEX$: 'MXN', COL$: 'COP', ARG$: 'ARS', AU$: 'AUD', A$: 'AUD', NZ$: 'NZD', MX$: 'MXN', AR$: 'ARS', CL$: 'CLP', CO$: 'COP',
  HK$: 'HKD', SG$: 'SGD', S$: 'SGD', NT$: 'TWD', R$: 'BRL', RD$: 'DOP',
  '₡': 'CRC', '₲': 'PYG', '₹': 'INR', '₩': 'KRW', '₪': 'ILS', '₺': 'TRY', '₴': 'UAH', '₽': 'RUB', '฿': 'THB', '₫': 'VND', '₱': 'PHP', '₦': 'NGN',
  EURO: 'EUR', EUROS: 'EUR', SOLES: 'PEN', PESOS: '$', DOLLARS: '$', DOLARES: '$',
}
/** A bare «$» or «¥» is written for these. */
const SHARED: Record<string, Set<string>> = {
  $: new Set(['USD', 'CAD', 'AUD', 'NZD', 'MXN', 'ARS', 'CLP', 'COP', 'UYU', 'SGD', 'HKD', 'TWD', 'BRL', 'DOP']),
  '¥': new Set(['JPY', 'CNY']),
  C$: new Set(['CAD', 'NIO']),
  BS: new Set(['BOB', 'VES']),
}

/** The currency a price's sign or code says; «$» and «¥» as they are, and none for a dollar nobody knows. */
function signOf(sign: string): string {
  const said = sign.toUpperCase().replace(/[\s.]/g, '').replace('Ó', 'O')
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
const FIGURE = `(?<!\\d)(?<!\\d[.,'’])${UNITS}(?:[.,]\\d{1,2}|['’]\\d\\d)?(?![.,'’]?\\d)`

/** Two digits after the last mark are cents, one is tenths and three are thousands. */
function cents(figure: string): number | undefined {
  const value = figure.replace(/['’](\d\d)$/, ',$1').replace(/[\s'’]/g, '')
  if (!/^\d+(?:[.,]\d{3})*(?:[.,]\d{1,2})?$/.test(value)) return undefined
  const [, units, dec = ''] = /^(.*?)(?:[.,](\d{1,2}))?$/.exec(value)!
  const c = Number(units!.replace(/[.,]/g, '')) * 100 + Number(dec.padEnd(2, '0'))
  return Number.isSafeInteger(c) ? c : undefined
}

// ── The prices of a page ──

const SPACE = '[ \\u00a0\\u2009\\u202f]?'
/** Money said in words after its figure, where no other word goes with it: «20,81 euros», «45 soles». */
const IN_WORDS = '(?:[Ee]uros?|EUROS?|[Dd]ollars|[Dd][oó]lares|[Pp]esos|[Ss]oles)\\b'
/** A price with its currency: «34,90 €», «EUR 34.90», «US$ 34.90», «S/ 34.90», «$34.90». */
const PRICE = new RegExp(
  [
    // A sign stuck to the figure after it is that one's («Total 3 $75.00», «Jan 15, 2027 $45.00»), unless it is stuck to cents.
    `(?<figure>${FIGURE})(?:(?<=[.,]\\d\\d)(?<sign>${SYMBOL})|${SPACE}(?<sign>${SYMBOL}(?!\\d)|${CODE}|${IN_WORDS}))`,
    `(?<sign>[€£¥₡₲₹₩₪₺₴₽฿₫₱₦]|${SOLES_SIGN}|${DOLLAR_SIGN})\\s?(?<figure>${FIGURE})`,
    // «EUR 34.90», and not «PEN 12,00 €».
    `(?<sign>${CODE})\\s?(?<figure>${FIGURE})(?!${SPACE}${SYMBOL})`,
  ].join('|'),
  'g',
)
/** How a page names the money of its «$» in a sentence, besides its code («All prices are in AUD», «Total $34.90 dólares»). */
const SAID_IN_WORDS: [RegExp, string][] = [
  [/\b(?:us|american|u\.s\.) dollars?\b|\bdolares (?:estadounidenses|americanos)\b/g, 'USD'],
  [/\bcanadian dollars?\b|\bdolares canadienses\b/g, 'CAD'],
  [/\baustralian dollars?\b|\bdolares australianos\b/g, 'AUD'],
  [/\bmexican pesos\b|\bpesos mexicanos\b/g, 'MXN'],
  [/\bargentin(?:e|ian) pesos\b|\bpesos argentinos\b/g, 'ARS'],
  [/\bchilean pesos\b|\bpesos chilenos\b/g, 'CLP'],
  [/\bcolombian pesos\b|\bpesos colombianos\b/g, 'COP'],
  [/\b(?:dollars?|dolares)\b/g, 'USD CAD AUD NZD SGD HKD TWD'],
  [/\bpesos\b/g, 'MXN ARS CLP COP UYU DOP'],
  [/\breales brasilenos\b|\ben reales\b|\bbrazilian reais\b/g, 'BRL'],
  [/\beuros?\b/g, 'EUR'],
  [/\b(?:japanese )?yen(?:es)?\b/g, 'JPY'],
  [/\b(?:pounds sterling|british pounds|libras esterlinas)\b/g, 'GBP'],
  [/\bswiss francs\b|\bfrancos suizos\b/g, 'CHF'],
  [/\bdirhams?\b/g, 'MAD AED'],
]
/** The currencies a text says in words, each time any that it can be. */
function saidInWords(text: string): string[][] {
  const out: string[][] = []
  let left = fold(text)
  for (const [words, whose] of SAID_IN_WORDS) left = left.replace(words, () => (out.push(whose.split(' ')), ' '))
  return out
}
/** Whether a page names other money than hers, and never hers, that its prices could be in as well. */
function namesAnother(rows: string[], currency: string): boolean {
  const kin = Object.values(SHARED).find((all) => all.has(currency))
  if (!kin) return false
  const text = rows.join('\n')
  const chosen = new RegExp(`\\b(?:currency|moneda|divisa)\\W{1,3}(${ISO_CODES})\\b`, 'i').exec(text)?.[1]?.toUpperCase()
  if (chosen && kin.has(chosen)) return chosen !== currency
  const named = [...[...text.matchAll(new RegExp(`\\b(?:${[...kin].join('|')})\\b`, 'g'))].map((m) => m[0]), ...saidInWords(text).flat().filter((c) => kin.has(c))]
  return named.length > 0 && !named.includes(currency)
}
/** The code that says which dollar it was: «$34.90 MXN», «$34.90 (CAD)». */
const CODE_AFTER = new RegExp(`^\\s?\\(?(${CODE}|M\\.?N\\b\\.?)\\)?(?!\\s?\\d)`)
/** A figure with no currency next to it: one with cents, or one that ends its line; never a date, an hour, a year, a percentage or a count of something. */
const BARE = new RegExp(`(?<![\\d/:.,'’-])${UNITS}[.,]\\d{2}(?!\\d|[/:]|\\s?%|[.,'’]\\d)|(?<![\\d/:.,'’-])(?!(?:19|20)\\d\\d\\s*$)${UNITS}(?=\\s*$)`, 'g')
/** What reads as money in a folded line, however it is written («34,90 euros», «349 kr»): only to know whether a page shows any other. */
const MONEY = new RegExp(`(?<![\\d/:])\\d[\\d.,\\u00a0\\u202f ]{0,18}[.,]\\d{2}(?!\\d|\\s?%)|(?:${SYMBOL}|\\bs/)\\.?\\s?\\d|\\d\\s?(?:${SYMBOL}|(?:kr|euros?|dollars?|dolares|pesos|soles|reales|pounds|libras|${ISO_CODES})\\b)|\\b(?:${ISO_CODES})\\s?\\d`, 'i')

interface PagePrice { cents: number; currency?: string; written: string }

/** A price as the page writes it, with the currency its sign says, the code right after it and what its label names. */
function priceAt(line: string, m: RegExpMatchArray, named: string[] = []): PagePrice | undefined {
  const { figure, sign } = m.groups!
  const c = cents(figure!)
  if (c === undefined) return undefined
  const after = CODE_AFTER.exec(line.slice(m.index! + m[0].length))
  return { cents: c, currency: oneCurrency([signOf(sign!), ...(after ? [signOf(after[1]!)] : []), ...named]), written: `${m[0]}${after?.[0] ?? ''}`.trim() }
}

/** Where a line writes a price, or only a figure. Most lines have no digit at all. */
const matches = (line: string, what = PRICE): RegExpExecArray[] => (/\d/.test(line) ? [...line.matchAll(what)] : [])
const pricesOf = (line: string): PagePrice[] => matches(line).flatMap((m) => priceAt(line, m) ?? [])

/** The price of a line that is nothing else. */
function alone(line = ''): PagePrice | undefined {
  const found = pricesOf(line)
  return found.length === 1 && found[0]!.written.length === line.length ? found[0] : undefined
}

/** The prices a text shows, as it writes them and in its order, none twice. */
export function pricesIn(text: string, most = Infinity): string[] {
  return [...new Set(linesOf(text).flatMap(pricesOf).map((p) => p.written.replace(/\s+/g, ' ')))].slice(0, most)
}

/** What a price as a page writes it comes to, for the ledger: that of a sum («34,90 € x 2 = 69,80 €») is its result; a bare «$» is told as dollars of the United States. */
export function priceIn(text: string): { cents: number; currency: string } | undefined {
  const p = pageTotal(`Total ${text}`) ?? pricesOf(text)[0]
  if (!p?.currency || !p.cents) return undefined
  return { cents: p.cents, currency: { $: 'USD', '¥': 'JPY' }[p.currency] ?? p.currency }
}

/** «Añadir los 3 al carrito», «Add both to Cart»: the total over it is that of what is offered together with a product. */
const ADD_THEM = /^(?:add (?:all|both)|(?:anadir|agregar) (?:los|las|ambos|ambas|todos|todas))\b.*\b(?:cart|basket|bag|carrito|cesta)\b/

/** …but not one that the order pays: its own total, or the button that places it. */
const THE_ORDERS = /\b(?:order total|total (?:del pedido|a pagar)|pagar|pay|checkout|place (?:your )?order|tramitar|finalizar)\b/

/**
 * The lines of a page as they are read here: none blank, none with its bullet («- 5,00 €» is taken off) or with marks that
 * are not seen, no lone mark that opens a note («i», «?»), a very long one in pieces, the cents a page draws apart next to
 * their figure («34», «.90»; «34», «.», «90»), and without the total of a bundle.
 */
export function linesOf(text: string): string[] {
  const rows: string[] = []
  for (const line of String(text ?? '').replace(/[\u00ad\u200b-\u200f\u202a-\u202e\u2060-\u2069\ufeff]/g, '').split('\n')) {
    const row = line.trim().replace(/^[•·*\-]\s{1,8}/, (mark, _, all: string) => (mark[0] === '-' && all.slice(mark.length).search(PRICE) === 0 ? mark : '')).replace(/(\d)\s([.,]\d\d)(?!\d)/g, '$1$2').replace(/(?<=\d)[x×](?=[A-Z]{1,3}\$|[A-Z]{3}\b)|(?<=[A-Z]{3})[x×](?=\d)/g, ' x ')
    const [before = '', mark = ''] = rows.slice(-2)
    if (row.length < 200 && (mark || before).length < 200 && /^[.,]\d\d(?!\d)/.test(row) && /\d$/.test(mark || before)) rows.push(rows.pop()! + row)
    else if (/^\d\d$/.test(row) && /^[.,]$/.test(mark) && /\d$/.test(before)) rows.splice(-2, 2, before + mark + row)
    else if (row && !/^(?:i|\?|ⓘ|ℹ️?)$/.test(row)) rows.push(...(row.length > 1000 ? row.match(/.{1,1000}(?=\s|$)|.{1,1000}/g)! : [row]))
  }
  for (let i = rows.length - 1; i > 0; i--) {
    if (!ADD_THEM.test(fold(rows[i]!))) continue
    const total = [1, 2, 3].find((n) => /\btotal\b/.test(fold(rows[i - n] ?? '')))
    if (!total || rows.slice(i - total, i).some((row) => THE_ORDERS.test(fold(row)))) continue
    rows.splice(i - total, total)
    i -= total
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
export const MONEY_VERBS = String.raw`comprar|compra|pagar|paga|pedir|pide|reservar|reserva|alquilar|alquila|contratar|contrata|donar|dona|give|suscribirme|suscribirse|finalizar|confirmar|enviar|recargar|transferir|buy|pay|order|rent|book|reserve|subscribe|donate|purchase|checkout|place order`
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
/** «Pagar 34,90 €», «Place order $34.90»: with nothing else, what it charges is the order, not a donation, a cover or a first instalment. */
const ONLY_PAYS = new RegExp(String.raw`^(?:pagar|pay|abonar|checkout)(?: (?:ya|ahora|now))?(?: (?:por|de|a|for))? ?[·•|-]? ?${AMOUNT}$`)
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
 * The words that may go with a total on its line and leave it as it is: the tax and the shipping in it, a saving, the old
 * price, paying in parts or later, points, how many things, and the links and buttons beside it. There is no end to the
 * ways of saying that more is charged, so with any other word it is asked.
 */
const HARMLESS = new Set(
  `iva vat igv gst hst itbis tax taxes sales imp impuesto impuestos envio envios shipping delivery entrega
  incl inc included includes including inclusive incluido incluida incluidos incluidas incluye incluyen ttc
  ahorro ahorros ahorras ahorra save saves saved saving savings descuento descuentos discount discounts dto promo promocion cupon coupon oferta offer deal off
  antes before was pvp pvpr rrp msrp precio price original anterior habitual regular normal list lista recomendado vez lugar instead
  o or plazo plazos cuota cuotas pago pagos payment payments installment installments instalment instalments interest free gratis gratuito gratuita gratuitos gratuitas klarna paypal affirm afterpay clearpay sequra
  mes meses mo month months monthly mensual mensuales semana week weekly ano year yr yearly annual annually anual billed
  then after despues luego later falta faltan away trial prueba puntos points earn gana ganas ganaras consigue acumulas reward rewards cashback miles millas
  articulo articulos producto productos item items unidad unidades ud uds unit units persona personas people grupo group party guest guests huesped huespedes adulto adultos adult adults nino nina ninos ninas child children kids
  noche noches night nights dia dias days entrada entradas ticket tickets billete billetes viajero viajeros passenger passengers pasajero pasajeros
  ver view see show hide mostrar ocultar detalle detalles detail details info informacion opciones options editar edit cambiar change resumen summary desglose breakdown
  pedido order compra purchase carrito cart cesta basket pagar pay comprar buy place checkout proceed tramitar realizar finalizar complete confirmar confirm continuar continue siguiente next enviar submit reservar reserva reserve book booking apply aplicar secure returns devolucion devoluciones tarjeta card visa mastercard amex ending terminada
  total final importe amount due hoy today ahora now ya euro euros eur dolar dolares dollars pesos soles
  de del la el los las the of in en con with un una an a al to for para on at as low from desde todo todos all tu su your te you lo es is are only solo`.split(/\s+/),
)
/** …and these, where it says that they are in it («incl. taxes & fees»). */
const WITH_IT = /^(?:y|and|fees?|gastos|gestion|servicio|service|tarifas?|cargos?|charges?|handling|tasas?|recargos?|comision(?:es)?)$/

const PERIOD = '(?:mo|months?|mes(?:es)?|yr|years?|anos?)'
/** The price of each month, which may be charged for longer at once («Total $9.99 per month», billed annually). */
const A_MONTH = new RegExp(`^[([]?(?:(?:(?:/ ?|per |al |por |cada |a |la )?(?:${PERIOD}|week|semana))|monthly|mensual(?:es|mente)?|weekly|semanal(?:es|mente)?)\\b`)
const UNIT = '(?:person\\w*|pers|pax|adult\\w*|pasajer\\w*|viajer\\w*|passengers?|travell?ers?|guests?|huesped\\w*|comensal\\w*|diners?|members?|miembros?|users?|usuarios?|students?|alumn[oa]s?|nights?|noches?|days?|dias?|hours?|horas?|weeks?|semanas?|trayectos?|legs?|way|trips?|rides?|vehicles?|vehiculos?|cars?|coches?|rooms?|habitacion\\w*|seats?|asientos?|unidad|units?|uds?|u|items?|articulos?|piezas?|pieces?|tickets?|entradas?|billetes?|kg|kilos?|lb|litros?|child(?:ren)?|nin[oa]s?|parejas?|couples?|players?|jugador\\w*|famil(?:y|ia)|participantes?|plazas?|sesion(?:es)?|sessions?|clases?|lessons?)'
/** For one, when it may be charged for all: «Total por persona», «Total 34,90 €/noche», «Total $34.90 each»… */
const ONE = `(?:(?:/ ?|per |por |cada |x |a )${UNIT}|per (?!order|purchase|booking|transaction|${PERIOD}|week)[a-z]+|each|ea|apiece|cada un[oa]|la unidad|c ?/ ?u|p ?\\.? ?p)\\b`
const OF_ONE = new RegExp(`^[([]?${ONE}`)
/** …said on its line with no more: «Total 90,00 € noche», «45,00 € la entrada». */
const BARE_ONE = new RegExp(`^(?:(?:la|el|una?) )?${UNIT}$`)
const FOR_ONE = new RegExp(`(?:^|[^a-z]|(?=/))${ONE}`)
/** …or «Total 2 entradas a 34,90 €», «3 nights at $120.00». */
const SOLD_AT = /\b\d{1,4} [a-z ]{2,25} (?:a|at|de|of|@)$/
/** What comes back to her, next to what is charged. */
const GIVEN_BACK = 'cashback|puntos|points|millas|miles'
/** What may go with a total too, though not each of its words: «sin intereses», «+ info», «+ 35 puntos», «o 3 x 11,63 €», «(28,84 € sin IVA)», and the price of one once the whole is said. */
const BESIDES = new RegExp([
  '\\d+ ?[x×*] ?¤', '(?:aprox\\w*|approx\\w*)\\.? ?¤', `¤ ?[([]?${ONE}`, '[([] ?¤ ?(?:sin|before|excl\\w*\\.?|ex|net\\w*)\\b[^)\\]]{0,20}[)\\]]',
  '\\bpago (?:100 ?% )?seguro\\b', '\\b(?:sin|no|without) (?:intereses|interest|comision(?:es)?|costes?|cost|cargos|charges?|recargos|gastos|fees?)\\b', `(?:/ ?|\\b(?:per|por|cada) )${PERIOD}\\b`,
  '\\+ ?(?=(?:info|detal|ver\\b|view|show))|[([]?\\+[)\\]]?$', '\\b(?:mas|more) (?=(?:info|detal|opcion|option))', '\\b(?:y|and) (?=(?:te |you )?(?:ahorr|save|gana|earn)|pagar|pay\\b|\\d{1,3} )', `\\+ ?¤?[\\d.,]* ?(?:de |en |in )?(?:${GIVEN_BACK})\\b`,
].join('|'), 'g')

/** Whether what goes with a price leaves it as it is. Each other price in it is a «¤». */
function harmless(text: string): boolean {
  // In brackets or after «=», the sum that it comes from: «44,00 € (40,00 € + 4,00 € de envío)».
  const left = text.replace(/\bi\.v\.a\b/g, 'iva').replace(/[([=][^)\]]*/g, (made) => made.replaceAll('+', ' ')).replace(BESIDES, ' ')
  // One of so many payments: «(1 de 3)».
  if (/\b\d+ (?:de|of) \d+\b/.test(left)) return false
  // «(IVA incl.) · Servicio 10 %»: what is in it is told apart from what is not.
  return left.split(/(?<!\bincl?|\bimp)\.(?= |$)|[()·|;]/).every((said) => {
    const within = /\binc(?:l\w*)?\b|\bttc\b/.test(said)
    if (said.includes('+') || (said.includes('&') && !within) || said.includes('×')) return false
    return (said.match(/\p{L}+/gu) ?? []).every((word) => HARMLESS.has(word) || (within && WITH_IT.test(word)))
  })
}
/** What there would be to spend: «Envío gratis desde 49,00 €», «Te faltan 5,00 € para…», «$5.00 away from free shipping». */
const TO_REACH = '(?:gratis|free)\\b.*\\b(?:desde|from|over|above|a partir de)|faltan?'
const REACH = new RegExp(`\\b(?:${TO_REACH}|away from|(?:spend|add|gasta|anade|agrega)\\b.*\\b(?:more|mas))\\b`)
/** What was charged before, will be later or is not charged, though it is more than the total. */
const NOT_NOW = new RegExp(`\\b(?:antes|was|before|pvp\\w*|rrp|msrp|list|original|(?:regular|normal|usual|full|retail) price|precio (?:anterior|habitual|normal|de lista|recomendado)|en (?:vez|lugar) de|instead of|compare at|then|after|despues|luego|later|${TO_REACH})\\b`)
/** «After tax $42.80» is what it comes to with it, not a later price. */
const AFTER_TAX = /\b(?:after|despues de) (?:the |los |el )?(?:sales )?(?:tax(?:es)?|vat|iva|impuestos)\b/
/** The price after these is the old one, and the next takes its place. */
const OLD = /\b(?:antes|was|before|pvp\w*|rrp|msrp)\W*$/

/** Where a price of a line ends, with the code that says its currency. */
function endOf(line: string, m: RegExpMatchArray): number {
  const end = m.index! + m[0].length
  return end + (CODE_AFTER.exec(line.slice(end))?.[0].length ?? 0)
}

/** How many of a price, written before it or after it («2 x 34,90 €», «2 noches x 34,90 €», «34,90 € x 2», «34,90 € (x2)»). */
const MANY = '(\\d{1,4}(?:[.,]\\d{1,3})?)'
const SO_MANY = new RegExp(`${MANY}(?:\\s?\\p{L}{1,12}\\.?\\s)?\\s?[x×*]\\s?$`, 'iu')
const TIMES = new RegExp(`^\\s?[([]?\\s?[x×*]\\s?${MANY}`, 'iu')

/** The last sign before a price, and what it is about: «+ envío», «(IVA incluido) − cupón», «más», «y». */
const SIGN = /^(?:.*[^\p{L}\d])?([+&−-]|(?:mas|plus|y|and|menos|less)(?!\p{L}))\s?([^+&=−]*)$/u

/** What a price that comes later is for, when it is charged besides: «después 4,90 € de envío». */
const COST = /^ ?(?:de|of|for|por|in) (?:\w+ )?(?:envio|shipping|delivery|entrega|gastos|fees?|gestion|servicio|service|comision)\b/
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
  let sum = 0, from = 0, to = 0, aside = '', kept = 0
  const or: PagePrice[] = []
  /** What it comes to so far, which may be all of it. */
  const before = () => or.push(from === to && sum === prices[from]!.cents ? prices[from]! : { ...prices[from]!, cents: sum, written: '' })
  const start = (i: number) => {
    from = to = i
    sum = all(i)
    kept = or.length
    if (sum !== prices[i]!.cents) or.push(prices[i]!)
  }
  start(0)
  for (let i = 1; i < found.length; i++) {
    const words = gap(i), after = gap(i + 1), price = all(i)
    // In its brackets, or after «=», what something is made of.
    if (aside === '=' || (aside === '(' && !/[)\]]/.test(words))) continue
    aside = Math.max(words.lastIndexOf('('), words.lastIndexOf('[')) > Math.max(words.lastIndexOf(')'), words.lastIndexOf(']')) ? '(' : ''
    const sign = words.replace(TIMES, '').replace(SO_MANY, '').replace(/^[)\]]/, '').trim()
    const [, op = '', about = ''] = SIGN.exec(sign) ?? [], result = !aside && sign.endsWith('=')
    const plus = /^(?:[+&]|mas|plus)$/.test(op), and = /^(?:y|and)$/.test(op)
    // A dash also goes between one thing and the next («40,00 € - IVA incluido 6,94 €»).
    const less = /^(?:menos|less)$/.test(op) || (/^[-−]$/.test(op) && (!about || NOT_CHARGED.test(about) || LESS.test(about)))
    // A saving, or what comes back to her: said before it, or after it and not of the next one («47,00 € Ahorras 6,25 €»).
    const back = plus ? BACK : NOT_CHARGED, its = i + 1 < found.length ? ITS.exec(after)?.[0] ?? '' : after.split(/[+=−-]/)[0]!
    const given = back.test(words.replace(ITS, '').replace(TAKEN_OFF, '')) || back.test(its)
    const cost = FEE.test(words) || SHIPPING.test(words) || TAXES.test(words) || COST.test(its)
    // «antes 49,99 € ahora 34,90 €»: whatever its words, it takes the place of the old one.
    const old = from === to && OLD.test(gap(from))
    const later = NOT_NOW.test(words.replace(AFTER_TAX, ' ')) || /^ ?away from\b/.test(after)
    const side = given || later || (!old && !TAKEN_OFF.test(words) && ((/[\p{L}(\[≈~=]/u.test(sign) && harmless(sign)) || price !== prices[i]!.cents || OF_ONE.test(after) || A_MONTH.test(after)))
    if (!oneCurrency([prices[from]!.currency ?? '$', prices[i]!.currency ?? '$'])) {
      if (side || plus || and || less) continue
    } else if (price === sum && !(plus || and || less)) {
      // It is told again, or what it comes to.
      or.length = kept
      // «$40.00 now, $40.00 on delivery»: twice.
      if (/^ ?(?:on delivery|al recibir|a la entrega|contra entrega|later|despues|luego)\b/.test(after)) or.push({ ...prices[i]!, cents: sum + price, written: '' })
      if (result) to = i
      continue
    } else if (!result && (less || ((plus || and) && !given))) {
      before()
      // «340,00 € - 360,00 €» goes from one to the other.
      sum = !less ? sum + price : price < sum ? sum - price : price
      to = i
      continue
    } else if (!result && (plus || and)) continue
    else if (sign === '=' && or.length === kept) {
      if (price > sum) or.push(prices[i]!)
      aside = '='
      continue
    } else if (!result && (side || cost)) {
      if (given || (later && !COST.test(its))) continue
      if (price > sum && prices[i]!.cents >= sum) or.push(prices[i]!)
      // It may be charged besides, unless the line says that it is in it, as the tax in brackets always is.
      const itself = `${words} ${after}`, tax = TAXES.test(words) && !FEE.test(words) && !SHIPPING.test(words)
      if (cost && !NOT_ADDED.test(itself) && !(tax && !COST.test(its) ? aside || NOTED_IN.test(itself) : IN_IT.test(itself))) or.push({ ...prices[i]!, cents: sum + price, written: '' })
      continue
    }
    // It takes the place of the one before.
    if (!old) before()
    start(i)
  }
  const at = found[from]!.index!, end = endOf(line, found[to]!)
  const first = at - (SO_MANY.exec(line.slice(0, at))?.[0].length ?? 0), last = end + (TIMES.exec(line.slice(end))?.[0].length ?? 0)
  return { ...prices[from]!, cents: sum, written: line.slice(first, last).trim(), or: or.filter((p) => p.cents !== sum), end: last }
}

/** A month's name, long or short. */
const MONTH = '(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec|ene|abr|ago|dic)[a-z]*'
/** What may go in front of a total's name, and the day it is due inside it («Amount due on Jan 15, 2027»). */
const LEAD = /^(?:(?:your|the|tu|su|el|new|nuevo|today s) )+/
const DAY = new RegExp(` (?:(?:by|on|before|el|antes del?) )?(?:${MONTH} \\d{1,2}(?: \\d{4})?|\\d{1,2} (?:de )?${MONTH}(?: (?:de )?\\d{4})?|\\d{1,2} \\d{1,2} \\d{2}(?:\\d{2})?)\\b`)
const ES_ALL = '(?:a (?:pagar|abonar|cobrar|cargar)|por pagar|del? (?:la |el |tu |su |mi |este |esta )?(?:pago|pedido|compra|carrito|cesta|reserva|factura|recibo|orden)|pago|pedido|compra|carrito|reserva|factura|recibo|general|final|hoy|ahora)'
const EN_ALL = '(?:amount|cost|price|charges?|charged|balance due|due|payable|to pay|to be (?:paid|charged)|(?:for )?(?:this |your |the )?(?:order|purchase|booking|payment)|today|now)'
const KIND = '(?:order|grand|gran|final|payment|overall|purchase|booking|invoice|bill|checkout|updated|actual|revised|transaction|compra|pedido)'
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
  '(?:(?:importe|monto|cantidad|valor|saldo|(?:total )?(?:neto|liquido)) )?a (?:pagar|abonar|cobrar|ingresar)(?: (?:hoy|ahora))?|total a ingresar|adeudo total',
  `(?:${KIND} )+total(?: ${EN_ALL})*`,
  '(?:amount|balance|net(?: amount)?) (?:due|owing|owed|payable|to pay|to be (?:paid|charged))(?: (?:today|now))?',
].join('|')})(?: (?:iva incl?(?:uido)?|impuestos incl?(?:uidos)?|this month|(?:de|del) (?:mes|${MONTH})))?$`)
/** The total of so many things: «Total (2 items)», «Order Total (3 items)», «Total 2 personas». */
const OF_SO_MANY = new RegExp(`^(?:${KIND} )*total (?:(?:for|of|de|por|para) )?\\d{1,3} (?:items?|products?|units?|articles?|tickets?|nights?|people|persons?|guests?|travell?ers?|passengers?|articulos?|productos?|unidad(?:es)?|uds?|entradas?|billetes?|noches?|personas?|huespedes|viajeros?|pasajeros?)$`)
/** What is paid now of a whole, the rest later or never: a deposit, a minimum, one payment of several. */
const A_PART = '(?:due|pay|payment|payable|to pay|charged?|pagar|pagas|pago|cargo) (?:now|today|ahora|hoy)|(?:security )?deposit|(?:down|initial|minimum|one time) payment|minimum (?:amount )?due|(?:other|custom) amount|senal|anticipo|pago (?:inicial|minimo|unico)|otro (?:importe|monto)|hoy pagas|(?:first|primer) (?:payment|pago)|due (?:at|on) (?:booking|check in|arrival|signing)|(?:importe|monto|cantidad) pendiente|a pagar con tarjeta'
const ONLY_A_PART = new RegExp(`^(?:${A_PART})\\b`)
/**
 * One that may be it: an estimate, one that names the tax in it or how many things, «You pay», a «Total» with words Faro
 * does not know, the amount of this payment, which is not all of it where a fee comes after, or a part of it.
 */
const PERHAPS = new RegExp(`^(?:${[
  `(?:(?:estimated|cart|basket|bag|trip|fare|tickets?|importe|precio|monto|valor|coste|costo|${KIND}) )*total`,
  '(?:amount|balance) due',
  'you (?:ll |will )?(?:pay|be charged)|(?:hoy )?(?:pagas|pagaras)|prima total|(?:tu|your) (?:donativo|donacion|aportacion|donation|gift|contribution|pledge)|amount outstanding|total (?:del? )?(?:viaje|estancia|trip|stay|donation)',
  'payment amount|(?:importe|monto|cantidad|valor) de(?:l| la| tu| este| esta) (?:pago|plazo|cuota|recibo|mensualidad|recarga|donacion|donativo|aportacion)|(?:importe|precio|monto|valor) con (?:iva|impuestos)',
  '(?:monthly|regular|scheduled|current) payment|(?:cuota|pago|recibo) mensual|mensualidad|has elegido|vas a pagar|you (?:are |re )(?:giving|donating|paying)',
  `(?:this|${MONTH}) payment|(?:pago|cuota|recibo) de ${MONTH}`,
  A_PART,
].join('|')})\\b|^(?:importe|monto|cantidad|amount)$`)
/** «You're paying the current balance». */
const SHE_PAYS = /^(?:you (?:are |re )(?:paying|giving|donating)|vas a pagar)\b/
/** Of those, the ones that speak of what is charged: above the amount she approved, it may not be all of it. */
const CHARGES = /\b(?:is|es|sera|due|pay|payable|charged?|pagar|abonar|cobrar|estimated|estimado|iva|vat|tax|taxes|ttc|incl\w*|inkl\w*|today|now|hoy|ahora|(?:with|con|plus|mas) (?:[a-z]+ )?(?:shipping|delivery|fees?|tip|service|interest|envio|gastos|comision(?:es)?|recargos?|propina|intereses)|of payments|(?:for|para|por) \d+)\b/
/** Of those, the ones that say it is not the last word: «Total desde», «Total so far», «Total provisional». */
const NOT_FINAL = /\btotal (?:desde|from|so far|until now|hasta ahora|de momento|provisional|minimo|minimum)$/
/** What is not charged, in a «Total …» or next to a price: savings, discounts, points. */
const NOT_CHARGED = /\b(?:ahorr\w*|descuentos?|discount(?:s|ed)?|savings?|rewards?|puntos|points|cashback|(?<!contra )reembolsos?|reembolsad\w*|refund(?:s|ed)?)\b/
/** …when it goes after its price: «6,25 € de descuento», «$6.25 in rewards», «$6.25 off». */
const ITS = /^ ?(?:(?:de|en|in|of) (?:\w+ )?(?:ahorro|descuento|discount|savings|rewards?|puntos|points|cashback)|off)\b/
const BACK = new RegExp(`\\b(?:${GIVEN_BACK})\\b`)
/** …but the total once they are taken off is. */
const TAKEN_OFF = /\b(?:con|tras|after|with|less|menos) (?:el |los |tu |the |your )?(?:descuentos?|discounts?|savings|ahorros?|puntos|points|rewards?)\b/
/** Nor is a «Total …» that says it leaves something out, or that counts a debt, what was paid before or what is left. */
const NOT_ALL = /\b(?:before|excl\w*|without|sin|antes de|net|neto|parcial|balance|saldo|loan|prestamo|principal|capital|interest|interes(?:es)?|equity|limite?|value|debt|deuda|paid|pagados?|payments|pagos|spent|gastado|remaining|restantes?)\b/
/** What is paid of a higher total: «Seña», «Cuota 1 de 3», «Your responsibility», «con reducción del 50 %», «Vence el 05/01/2027». */
const PART_OF_IT = /\b(?:deposit\w*|senal?|anticipo|adelanto|apartado|enganche|retainer|prepayment|(?:primer|1 ?er|first|initial|down) (?:plazo|pago|cuota|payment|instal?lment)|(?:cuota|plazo|pago|mensualidad|payment|instal?lment) \d+ (?:de|of) \d+|(?:tu|mi|your|my|patient) (?:parte|part|share|portion|responsibility|balance|cost)|co ?pay\w*|due now|(?:reserva|paga|book|pay) (?:ahora|now)|reduccion|reducid[oa]|bonificacion|pronto pago|discounted|early payment|vence\w*|due (?:on|by))\b/
/** Where a page goes on to another way to pay it, another date or another month. */
const ANOTHER_WAY = /\b(?:cuotas?|plazos?|financ\w*|meses|months|instal?lments?|tae|tin|apr|cft\w*|interes(?:es)?|interest|vencimiento|semestral|trimestral|recibos?|anterior(?:es)?|previous|past|history|historial)\b/
/** …but for one with them. */
const WITH_INTEREST = /\b(?:with|con) (?:the |los )?interes(?:t|es)\b|\bof (?:\d+ )?payments\b/
/** That something is not in a price: «IVA no incl.», «taxes excluded»… */
const NOT_IN = /\b(?:no|not|sin|without)\b[^.]{0,30}\binc(?:l\w*)?\b|\bexcl(?:ud\w*|uy\w*|uid\w*)?\b/
/** …or, after it, that it is still to come: «+ IVA», «before tax», «sin envío», «ex VAT». */
const TAXED = '(?:iva|igv|itbis|vat|gst|hst|tax(?:es)?|impuestos?|envio|shipping|delivery)'
const LEFT_OUT = new RegExp(`\\bfaltan? (?:el |la |los |las )?(?:${TAXED}|gastos)\\b|(?:\\+|\\b(?:mas|plus|before|antes de|ex)\\b(?! (?:info|detal|opcion)))[^\\d+¤]{0,30}\\b(?:${TAXED}|gastos|fees?|comision(?:es)?)\\b|\\b(?:sin|without) (?:el |los )?${TAXED}\\b(?! (?:cost|charge|fee))|\\b${TAXED}\\b[^.¤]{0,15}\\b(?:aparte|extra|separately)\\b|\\b${TAXED} (?:due |a pagar )?(?:later|at (?:checkout|delivery)|on delivery|al (?:finalizar|pagar|tramitar|recibir)|en la entrega|despues|luego)\\b`)
/** What is added to a total after a «+», or after «más» and «plus»: what may still come on it, the service, the tip, the customs. */
const ADDED = /\b(?:tax(?:es)?|vat|iva|igv|impuestos?|tasas?|shipping|delivery|envio|gastos|cargos?|fees?|surcharges?|recargos?|comision(?:es)?|servicio|service|handling|propina|tip|deposit|deposito|fianza|duties|aranceles|aduanas?)\b/
/** …but for what is only offered: «+ Añadir propina». */
const OFFERED = /\b(?:anad\w*|agreg\w*|add|sumar?|quiero|donar?|donate)\b/
/** One for some, when there is a higher one for everybody: «Total socios», «Total with your store card». */
const FOR_SOME = /\b(?:soci[oa]s?|miembros?|members?|club|prime|(?:con|with) (?:la |tu |a |the |your )?(?:[a-z]+ )?(?:tarjeta|card))\b/
/** Where a price begins, on a page with no total: «Desde 29,99 €», «Subtotal 29,99 €». */
const A_START = /^(?:desde|from|a partir de|starting (?:at|from))\b|\b(?:sub ?total|parcial|base imponible)\b/
/** The name of a box where an amount is typed. */
const TO_FILL = /^(?:(?:otr[oa]|other|custom|another|your|tu) )?(?:cantidad|importe|monto|valor|amount)(?: (?:a|to|de|para|for) .{1,40})?$/
/** A line that is only a currency, or only says that the taxes are in («Incluye ¤ de impuestos»), between «Total» and its price. */
const ONLY_CURRENCY = new RegExp(`^[(\\[]?(${SYMBOL}|${DOLLAR_SIGN}|${SOLES_SIGN}|${ISO_CODES})[)\\]]?$`)
/** …or how many, for whom, when, or a link: «2 noches, 2 adultos», «(2 items)», «Hoy», «Ver detalle». */
const COUNTED = '\\d{1,3} (?:items?|products?|articulos?|productos?|unidades|nights?|noches?|adult[oa]?s?|people|personas?|guests?|huespedes|children|ninos|rooms?|habitacion(?:es)?|entradas?|tickets?|billetes?|pasajeros?|passengers?)'
const BETWEEN = new RegExp(`^\\W*(?:(?:para |for )?${COUNTED}(?:(?:,| y| and)? ${COUNTED})*|hoy|today|(?:ver|view|see|show) (?:el |los |the )?(?:detalles?|details?|desglose|breakdown))\\W*$`)
const ONLY_TAXES = /^\W*(?:(?:iva|impuestos|tax(?:es)?(?: (?:and|&) fees)?|vat) (?:incl\.?|incluidos?|included)|incl\w*\.? (?:¤ )?(?:(?:de|in|of) )?(?:iva|impuestos|tax(?:es)?|vat)(?: (?:and|&) fees)?)[^\p{L}\d¤]*$/u

interface TotalLine extends PagePrice {
  /** What goes before its price, on its line or, when it stands alone, on the one above. */
  title: string
  /** Its words, folded. */
  name: string
  /** They name all that is charged; else they only may (PERHAPS). */
  whole: boolean
  /** It says itself that something is left out of it, or it goes with words that Faro does not know. */
  short: boolean
  /** The price of each month, or of one of what may be charged for all. */
  monthly: boolean
  one: boolean
  /** The first and the last of the page's lines it takes. */
  at: number
  to: number
  /** What it may charge instead: another amount on its line that nothing tells apart, or in a column under it. */
  more: PagePrice[]
  /** As the page writes it, with its currency. */
  said: string
}

/** What a bill calls the other amounts beside its total. */
const AMOUNT_NAME = /^(?:sub ?total|shipping|envio|delivery|(?:estimated |sales )?tax(?:es)?|vat|iva|impuestos|discounts?|descuentos?|fees?|minimum (?:payment|due)|pago minimo|(?:current |previous )?balance|saldo(?: anterior)?)\b/
/** «x 2», «(x 2 noches)» on a line of its own; «x2 Taza» is one of the things bought. */
const ONLY_TIMES = new RegExp(`^[([]?x ?\\d{1,4}(?: ${UNIT})?[)\\]]?$`)

/** Whether a line goes on with the total above it: «x 2», «+ 4,00 €», «+ envío 4,91 €», «= 44,00 €», or a sign alone, with its price under it. */
function goesOn(line: string, row = ''): boolean {
  if (/^[+=−-]$/.test(row) || (/[+=−]$/.test(line) && row.search(PRICE) === 0)) return true
  const added = /^[([]?[+=−-]\s?(.*)$/.exec(row)?.[1]
  if (added === undefined) return ONLY_TIMES.test(fold(row).replace(/[×*]/, 'x'))
  return added.search(PRICE) === 0 || (ADDED.test(fold(added)) && !OFFERED.test(fold(added)))
}

/**
 * The total lines of a page, with what each one charges: written on the line itself or, where the name stands alone, on
 * the next one, past a currency or a word on the taxes that stand alone between them. `any`: every line with a price is
 * read as one, whatever it names.
 */
function totalLines(rows: string[], any = false): TotalLine[] {
  const out: TotalLine[] = []
  const figures = (line: string): RegExpMatchArray[] => {
    const prices = matches(line)
    return prices.length ? prices : matches(line, BARE)
  }
  for (let i = 0; i < rows.length; i++) {
    let line = rows[i]!
    let found = figures(line)
    let label = found.length ? line.slice(0, found[0]!.index).replace(SO_MANY, '') : line
    // The old price goes first: «Total: antes 49,99 € ahora 34,90 €».
    if (found.length > 1) label = label.replace(/[\s:·]+(?:antes|was|before)\W*$/i, ' ')
    if (any ? !pricesOf(line).length : label.length > 80) continue
    const named: string[] = []
    // «Total (CAD) $34.90» and, as eBay writes it, «Total C $34.90».
    const bare = label.replace(new RegExp(`\\b(?:${ISO_CODES})\\b|(?<=\\w )C\\s*$`, 'g'), (code) => (named.push(code.trim() === 'C' ? 'CAD' : code), ' '))
    const name = fold(bare).replace(/[^a-z0-9]+/g, ' ').trim().replace(LEAD, '').replace(DAY, '')
    const whole = WHOLE.test(name)
    if (!any && !whole && (!PERHAPS.test(name) || NOT_CHARGED.test(name.replace(TAKEN_OFF, '')) || (NOT_ALL.test(name.replace(WITH_INTEREST, '')) && !SHE_PAYS.test(name)))) continue
    let to = i
    const more: PagePrice[] = []
    const join = () => {
      while (to - i < 6 && goesOn(line, rows[to + 1])) line += ` ${rows[++to]}`
      found = figures(line)
    }
    if (found.length) join()
    if (!found.length) {
      for (let next; to - i < 3 && ((next = ONLY_CURRENCY.exec(rows[to + 1] ?? '')) || ONLY_TAXES.test(fold((rows[to + 1] ?? '').replace(PRICE, '¤'))) || BETWEEN.test(fold(rows[to + 1] ?? ''))); to++) if (next) named.push(signOf(next[1]!))
      line = rows[++to] ?? ''
      found = figures(line)
      // Its own price, «USD $34.90» too, not one after other words: «Total» is also the title of a table.
      const before = line.slice(0, found[0]?.index).replace(SO_MANY, '').trim(), code = ONLY_CURRENCY.exec(before)
      if (!found.length || (!code && /[\p{L}\p{N}]/u.test(before))) continue
      if (code) named.push(signOf(code[1]!))
      join()
      let end = to
      for (let next = to + 1; next < rows.length; next++) {
        const price = alone(rows[next])
        if (price) more.push(price), end = next
        else if (!/^(?:x ?)?\d{1,3}$/i.test(rows[next]!)) break
      }
      // «Taza», «Envío», «Total», «30,00 €», «4,90 €», «34,90 €»: names first and prices after, and the last is what the others come to.
      const first = alone(line), sum = more.at(-1)
      if (first && sum?.cents === more.slice(0, -1).reduce((n, p) => n + p.cents, first.cents)) {
        line = rows[to = end]!
        found = figures(line)
        more.length = 0
      }
      // «$35.00», «Total», «$30.00», «Subtotal»: the figures go above their names.
      const above = alone(rows[i - 1])
      if (above && above.cents > (pricesOf(line)[0]?.cents ?? Infinity) && AMOUNT_NAME.test(fold(rows[to + 1] ?? '')) && !AMOUNT_NAME.test(fold(rows[i - 2] ?? ''))) more.push(above)
    }
    const charge = chargeIn(line, found, (m) => (m.groups ? priceAt(line, m, named) : cents(m[0]) !== undefined ? { cents: cents(m[0])!, currency: oneCurrency(named), written: m[0].trim() } : undefined))
    if (!charge) continue
    const { or, end, ...amount } = charge
    // «$ 1,348», «50»: the cents may stand alone under it.
    if (/^\d\d$/.test(rows[to + 1] ?? '') && amount.cents % 100 === 0 && !/[.,]\d\d(?!\d)/.test(amount.written)) more.push({ ...amount, cents: amount.cents + Number(rows[to + 1]), written: '' })
    // Its name is on the line above when it stands alone, on a page with no total.
    const title = fold(any && !/\p{L}/u.test(label) ? rows[i - 1] ?? '' : label), rest = fold(line.slice(end).replace(PRICE, ' ¤ '))
    // What the next line says of it, but for one with its own price: «por persona», «+ IVA», «IVA no incluido (8,40 €)».
    const next = fold((rows[to + 1] ?? '').slice(0, 300)), note = figures(rows[to + 1] ?? '').length ? '' : next
    const each = (ONLY_TAXES.test(note) ? fold(rows[to + 2] ?? '') : note).replace(/^(?:precio|price|tarifa|rate|importe|cost[oe]?) (?=por|per)/, '')
    out.push({
      ...amount, name, whole, title,
      short:
        NOT_FINAL.test(name) || !harmless(rest) || [title, rest, next].some((t) => NOT_IN.test(t)) || [title, rest, note].some((t) => LEFT_OUT.test(t)) ||
        (/^[([]?(?:\+|(?:mas|plus)\b(?! (?:info|detal|opcion)))/.test(next) && ADDED.test(next) && !OFFERED.test(next)) || /(?<!\p{L})[x×*]\s?$/iu.test(label) || (any && A_START.test(title)),
      monthly: A_MONTH.test(rest) || A_MONTH.test(note),
      one: FOR_ONE.test(title) || SOLD_AT.test(title) || OF_ONE.test(rest) || BARE_ONE.test(rest) || OF_ONE.test(each),
      at: i, to,
      more: [...or, ...more.filter((m) => m.cents !== amount.cents)],
      said: `${label.replace(/[\s:·]+$/, '')} ${(amount.currency && label.includes(amount.currency) ? amount : apart(amount)).written}`,
    })
  }
  return out
}

/** A bill review can list its pre-fee balance as "Amount Due" above the actual payment summary.
 * Only treat it as a component when the itemized summary accounts for every cent in one currency. */
function billCheckout(text: string): string | undefined {
  if (!/^[^\S\r\n\u2028\u2029]*payment amount\b/im.test(text) || !/^[^\S\r\n\u2028\u2029]*total amount\b(?! due\b)/im.test(text)) return text
  const fields = /^(amount due|payment amount|processing fee|convenience fee|service fee|total amount(?! due))\s*(?::\s*)?(?=$|[\d€£$]|[A-Z]{2}\$|[A-Z]{3}\s+\d)(.*)$/i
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
  /** What it says besides, that leaves an unsettled total open: «Gastos de gestión 1,00 €», «Precios sin IVA». */
  open: string[]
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
  /** The lines that say that there may be more to pay than the amount. */
  open: Set<string>
}

/** A priced line of a sum: `off`, with a minus sign; `less`, it says it is taken off (it may only be told, already in the prices). */
interface Part { price: PagePrice; off: boolean; less: boolean }

/** What is taken off a total, or paid of it before, on a line that may show no minus sign. */
const LESS = /\b(?:cupon|coupon|promo\w*|gift card|tarjeta regalo|(?<!tarjeta de )credito|credit(?! card)|paid|pagado|recibid[oa]s?|received)\b/

function partOf(page: Page, i: number): Part | null {
  const read = page.parts[i], row = page.rows[i]
  if (read !== undefined || row === undefined) return read ?? null
  const found = matches(row)
  const price = REACH.test(fold(row)) ? undefined : chargeIn(row, found, (m) => priceAt(row, m))
  if (!price) return (page.parts[i] = null)
  const before = row.slice(0, row.indexOf(price.written))
  // Its name is on the line above when it stands alone.
  const named = fold(/\p{L}/u.test(before) ? row : `${page.rows[i - 1] ?? ''} ${row}`)
  const less = NOT_CHARGED.test(named) || LESS.test(named)
  return (page.parts[i] = { price, off: /[-−–]\s?$/.test(before), less })
}

/** The price of one, in the rows over what so many of them come to: «$4.99», «x2», «$9.98»; «2», «$4.99», «$9.98». */
function oneOf(page: Page, i: number): number | undefined {
  const { rows } = page, sum = alone(rows[i])?.cents ?? 0, over = [i - 1, i - 2, i - 3].filter((k) => k >= 0)
  for (const k of over.slice(0, 2)) {
    const one = partOf(page, k)?.price.cents
    if (one && one < sum && sum % one === 0 && over.some((r) => new RegExp(`(?<![\\d.,])${sum / one}(?![\\d.,])`).test(rows[r]!))) return one
  }
  return undefined
}

/**
 * The line that a total comes from, when the page accounts for every cent between the two: what is charged after it is
 * added and what is discounted is taken off, line by line («Total 34,90 €», «Promoción −5,00 €», «Importe total 29,90 €»).
 * `told`: something was taken off that shows no minus sign, so it may only be an offer.
 */
function comesFrom(page: Page, at: number, total: number): { at: number; cents: number; told: boolean } | undefined {
  const walk = (i: number, sum: number, left: number, told: boolean): ReturnType<typeof comesFrom> => {
    for (; i >= 0 && left > 0 && page.left-- > 0; i--) {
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

// ── What the rest of a page says of its total ──

/** A sentence that says what will be charged («Your card will be charged $52.50», «Se te cobrarán 44,90 €», «$44.90 due today»). */
const WILL_CHARGE = new RegExp(`\\b(?:${[
  'you (?:ll |will )?(?:pay|be (?:charged|billed))|(?:will|to) be (?:charged|billed|debited)|we (?:ll |will )(?:charge|bill)|agree to pay|authori[sz]e (?:\\w+ ){0,3}(?:charge|payment|debit)',
  'charged? (?:to )?(?:my|your)|bill (?:you|your)|amount charged|hold of|(?:the charge|el cobro)',
  '(?:se (?:te |le )?|te |le )(?:cobra|carga|debita|descuenta|descontar|factura|retendra)\\w*|(?:cobrar|cargar|debitar|facturar)(?:emos|te|le)|(?:va|vas|van|vamos) a (?:cobrar|cargar|facturar|pagar)\\w*',
  '(?:hara|haremos|autoriz\\w+|acept\\w+) (?:un|el) cargo|asciende\\w* a|we (?:ll |will )?take(?= ¤)|(?:order|purchase|total) comes to',
  'a cargar (?:en|a)|cargo (?:en|a) tu|pagaras|(?:queda|quedara) en|como elegiste|as you (?:chose|selected)|you d be paying',
].join('|')})\\b|^(?:con|with|incl\\w*) (?:\\w+ )?(?:iva|igv|vat|gst|tax\\w*|impuestos|gastos|envio|fees?|shipping|delivery|todo|everything)\\b|^(?:pagas|pagaras|you pay|a pagar|final|after tax|despues de impuestos) |^¤ (?:due|payable|to pay|total|a pagar)\\b`)
/** Another day than today, for a charge whose price goes in the next row: «On Jan 25 you will be charged», «At pick-up you pay». */
const ANOTHER_DAY = new RegExp(`\\b(?:then|after(?! tax)|next|starting|despues(?! de impuestos)|luego|a partir de|renew\\w*|renov\\w*|(?:at|on) (?:pick ?up|arrival|check in)|al (?:llegar|recoger)|${MONTH} \\d{1,2}|\\d{1,2} (?:de )?${MONTH}|\\d{1,2} \\d{1,2} \\d{2,4})\\b`)
/** …or what will be charged if she lets it: «After 3 months you will be charged $9.99 a month unless you cancel». */
const UNLESS_SHE_CANCELS = /^(?!.*\b(?:today|now|hoy|ahora)\b).*\b(?:unless|until|salvo que|a menos que|hasta que|si no|if you don t|if you do not) (?:\w+ ){0,2}(?:cancel|anul)/
/** Something charged besides a total, by its name. */
const FEE = new RegExp(`\\b(?:${[
  'fees?|surcharges?|comision(?:es)?|recargos?|suplementos? (?:de|por|con)|gastos (?:de|por) \\w+',
  '(?:tarifas?|cargos?|cost[oe]s?) (?:de|por) (?:servicio|gestion|reserva|tramitacion|envio|entrega|conveniencia|procesamiento|manejo|emision|limpieza)|(?:tarifas?|cargos?|gastos?|cost[oe]s?) (?:adicional|administrativ|extra)\\w*',
  '(?:service|convenience|processing|shipping|delivery|handling|card|booking|admin\\w*|additional|extra|cleaning|cover) charges?|(?:shipping|delivery|handling|transaction|processing) costs?',
  'postage|handling|portes|flete|freight|activation|activacion|(?:cuota|gastos) de (?:alta|inscripcion|apertura)|fianza|(?:security|damage|cleaning|refundable)(?: \\w+)? deposit',
].join('|')})\\b|^(?:servicio|service) (?:¤|\\d)`)
/** What a note puts on top of the price with no figure of its own: «esperas y peajes se suman al cobro», «taxes are extra», «no están en el total». */
const ON_TOP = new RegExp(`\\b(?:${[
  '(?<!\\bno )(?:se (?:te |le |lo |la )?(?:sum|anad|agreg)(?:an?|en?|aran?|iran?)|(?:sum|agreg)a(?:mos|remos)|anadi(?:mos|remos))|we (?:ll |will )?(?:also )?add|(?<!\\bnot )(?:is|are|be) (?:also )?added',
  '(?:on top of|in addition to) (?:the|your|this|that|it)|(?:is|are) extra|(?:charged|billed|paid) separately|(?:va|van|cobran?|pagan?|facturan?) (?:aparte|por separado)|(?:pagas|pagaras|you (?:ll |will )?pay) [^¤%]{1,40} (?:mas|plus) (?!tarde|info)\\w+',
  'no (?:\\w+ ){1,3}(?:en|de|del) (?:(?:el|la|este|esta) )?(?:total|importe|precio)|(?:not|n t) (?:\\w+ )?(?:in|part of) (?:(?:the|this|your) )?(?:total|amount|price)',
  'por cuenta del? (?:cliente|comprador|usuario|huesped|pasajero)|(?:go|goes) on your (?:card|bill)|(?:van|va|iran|ira) a tu (?:tarjeta|cuenta|factura)',
].join('|')})\\b`)
/** …but for what goes in a basket or an account. */
const NOT_MONEY = /\b(?:(?:to|in|into|al?|en) (?:(?:your|the|tu|la) )?(?:cart|basket|bag|cesta|carrito|bolsa|wishlist|favorit\w*|library|biblioteca|calendar\w*)|puntos|points|millas|miles|(?:no|sin|without|zero) (?:extra |additional )?(?:cost[eo]?s?|cargo|charge))\b/
/** What may be the total by another name: «Importe», «To pay», «Valor a pagar», «Cargo en tarjeta». */
const ANOTHER_NAME = /^(?:(?:el|la|the|your|tu|su) )?(?:importe|monto|valor|cargo|cantidad|amount|charge|payment amount|(?:all in )?price|precio|to pay|por pagar|a pagar|(?:in|en) total)(?: (?:de la operacion|de la compra|del pedido|en (?:la |tu )?tarjeta|a (?:pagar|debitar|cobrar|cargar)|to (?:pay|be charged)|due|final|total))*$/
/** That it may come to more: «el cargo puede ser hasta un 10 % superior», «it could go up», «cobraremos el precio vigente». */
const MAY_RISE = new RegExp(`\\b(?:${[
  '(?:cargo|cobro|importe|total|precio|cost[eo]|tarifa) (?:\\w+ ){0,6}(?:puede|podria) (?:ser |resultar |salir |quedar )?(?:[\\w%]+ ){0,5}(?:superior|mayor|mas alt[oa]|variar|subir|aumentar)',
  '(?:charge|amount|total|cost|fare|price|it) (?:may|might|could|can) (?:(?:be|cost|come to) (?:[\\w%]+ ){0,4}(?:higher|more)|go up|increase|rise)|final (?:amount|price|charge|total|cost) (?:may|might|could|can) (?:vary|change|differ)',
  '(?:charged?|take|bill) (?:you )?(?:a higher|whatever|the (?:actual|current|new) (?:price|amount|fare|rate))|(?:cobr|carg|factur)\\w+ (?:el|la|lo|segun)\\b.{0,12}\\b(?:vigente|real|pes[ae]n?|marque)',
  '(?:tarifa|precio|fare|price|rate) (?:no (?:esta )?garantizad[oa]|(?:is )?not guaranteed)|(?:pagas|pagaras|you (?:ll |will )?pay) (?:mas|more)(?! (?:tarde|adelante|later|than|que))|\\d+ ?% (?:por encima|superior|higher|over the|above the)',
].join('|')})\\b`)
/** Words of a charge, by a sentence that says in what money it is: «un cargo en GBP», «settled in Japanese yen». */
const SETTLED_IN = /\b(?:charge[ds]?|cargos?|cobr\w*|liquid\w*|settle[ds]?|transac\w*|factura\w*|billed|debit\w*)\b/
/** Something still to be added to it. */
const TO_COME = new RegExp(`\\b(?:${[
  '(?:will be|is|are|to be) (?:added|calculated|applied|charged|confirmed|determined|quoted)|(?:calculated|added|due|quoted|charged|worked out) (?:at|on|in|by|upon|once|later|after|separately|when)|tb[dc]|pending',
  'enter (?:\\w+ ){0,3}(?:address|zip|postcode|postal code)|introduc\\w* (?:\\w+ ){0,2}direccion',
  '(?:se|lo|la) (?:calcula|anad|suma|aplica|cotiza|confirma)\\w*|calculad[oa]s? (?:en|al|mas|despues|tras|segun)|pendientes?|por (?:calcular|determinar|confirmar|definir|cotizar)|a (?:convenir|calcular|determinar|confirmar|consultar|cotizar)|debidos',
].join('|')})\\b`)
const TAXES = /\b(?:tax(?:es)?|iva|igv|itbis|vat|gst|hst|tasas|impuestos?)\b/, SHIPPING = /\b(?:shipping|delivery|envio|entrega|portes|postage|flete|domicilio|despacho)\b/, FEES = /\b(?:fees?|surcharge|gastos|cargos|comision(?:es)?|recargos?)\b/
const KINDS = [TAXES, SHIPPING, FEES]
const SHIPPING_COST = /\b(?:gastos|cost[oe]s?|cargos?|tarifas?) (?:de|por) (?:el |la )?(?:envio|entrega)\b|\b(?:shipping|delivery)(?: and handling)? (?:fees?|costs?|charges?)\b/g
/** A deposit, a hold or what it costs to join: often more than what is paid now. */
const DEPOSIT = /\b(?:deposit|deposito(?: (?:en|de) garantia| de seguridad)?|fianza|mes de garantia|matricula|preautorizacion(?: \w+){0,3}|(?:authori[sz]ation )?hold(?: \w+){0,3})$/
/** Paid somewhere else: «Tasa turística 6,00 €, se paga en el hotel», «$35.00 each way, pay at check-in». */
const PAID_THERE = new RegExp(`\\b(?:W\\b.*\\bP|P\\b.*\\bW)\\b|¤ (?:\\w+ ){0,2}P\\b|^P\\b`
  .replace(/W/g, '(?:pay(?:able|ment|s)?|paid|due|sold|collected|charged|settled|pag(?:ar?|as|aras|adero|adera|o|an)|abon\\w*|cobr\\w*|held|taken|blocked|requested|required|pedi\\w*|reten\\w*|bloque\\w*)')
  .replace(/P/g, '(?:(?:at|in|en|on) (?:the |el |la )?(?:reception|recepcion|hotel|property|alojamiento|destino|airport|aeropuerto|gate|door|puerta|taquilla|counter|mostrador|(?:front )?desk|bar|cafeteria|restaurante?|kiosk|clinica?|centro|office|oficina|check in|pick ?up|recogida)|on ?site|on arrival|al llegar|a (?:la|tu) llegada)'))
/** Of the shipping, and not what it costs: «Shipping protection $1.98», «Shipping address». */
const SHIPS_NOT = /\b(?:shipping|delivery) (?:protection|insurance|address|method|to)\b|\b(?:proteccion|seguro|direccion|metodo) (?:de|del) envio\b|\b(?:shipping|delivery|envio) (?:to|en|a) (?:our|the|la|el|nuestr\w*) \w+/g
/** What there will be in an account once it is paid. */
const AFTER_IT = /\b(?:saldo|balance)\b.*\b(?:despues|tras|after)\b|\b(?:nuevo saldo|new balance)\b/
/**
 * What a price after the total may be without being charged now, by the words right before it: a limit, a saving, what
 * comes later or was paid before, one payment of several, a balance, an offer. There is no end to what a shop may charge
 * besides, so any other price is asked; and a word that is only in its sentence says nothing of it («Free returns +
 * package protection $2.98», «Seguro de cancelación 4,50 €»).
 */
const SAID_BEFORE = new RegExp([
  // «Envío gratis desde 49,00 €», «pedido mínimo 10,00 €», «importes superiores a 30 €».
  '\\b(?:over|above|under|below|mas de|more than|less than|menos de|hasta|up to|(?:sup|inf)eriores? a|from|desde|a partir de|limite?|faltan?|spend|gasta\\w*)(?: (?:de|a|los|the|another|otros|solo|only|just|tan))*$|^(?:\\w+ )?m[ai][xn]im\\w*(?: \\w+){0,2}$',
  // «Ahorras 5,00 €», «ahorra hasta 25,00 €», «You could earn $4.16», «Cupón NAVIDAD 5,00 €», «un vale de 5,00 €».
  '\\b(?:ahorr\\w*|sav(?:e[ds]?|ings?)|earn\\w*|gana\\w*|acumul\\w*|consig\\w*|recupera\\w*)(?: \\w+){0,3}$|\\b(?:dev(?:olv|uelv)\\w*|receives?|recib\\w*|(?:you|they|both|each) gets?)$|\\b(?:descuentos?|discounts?|dto|rewards?|cashback|points|puntos|worth|valued at|valorad[oa] en|vale(?: de)?|(?:cupon|coupon|promo(?: code)?)(?: \\w+)?)$|\\bdaily cash\\b[^|]*$',
  // «then $9.99», «y luego 9,99 €», «Factura anterior 61,20 €», «Próximo recibo 29,90 €», «was $49.99».
  '\\b(?:then|after|despues|luego|later)(?: [a-z]+){0,3}$|\\b(?:next|last|previous|prior|upcoming|proxim[oa]s?|ultim[oa]s?) (?:\\w+ )?(?:month|year|bill|payment|charge|order|statement|invoice|purchase|period|mes|ano|recibo|pago|cuota|cargo|cobro|factura|boleta|compra|pedido|periodo)(?: \\w+)?$|\\b(?:mes|ano|recibo|pago|cuota|cargo|factura|boleta|periodo) (?:anterior|pasad[oa]|siguiente)$|\\b(?:anterior|previous|renewal|renovacion|se renueva\\w*|renews?)(?: (?:\\w+ )?(?:a|por|at|for))?$',
  '\\b(?:antes|was|before|pvpr?|rrp|msrp|original|original price|list price|compare at|(?:precio )?(?:habitual|anterior|original|normal)|usually|(?:sencillo|suelt[oa])(?: cuesta)?|(?:would|podria|could) (?:be|cost|costar|ser)|seria\\w*|costaria\\w*|en vez de|instead of|respecto a\\w*(?: \\w+){0,3})$|\\bprecio (?:habitual|anterior|normal)(?: \\w+){0,4}$',
  // «3 cuotas de 11,63 €», «en 3 plazos sin intereses de 11,63 €».
  '\\b\\d+ (?:\\w+ ){0,3}(?:cuotas?|plazos?|pagos?|payments?|instal?lments?|mensualidades)(?: \\w+){0,4}$|\\b(?:hasta|up to|en|in|or|o) \\d+ ?x$|\\b(?:cuotas?|plazos?|payments?|instal?lments?|mensualidades) (?:de|of|desde|from)$|\\bfinanc\\w*(?: \\w+){0,4}$|\\b(?:klarna|affirm|afterpay|clearpay|sequra|aplazame|scalapay|oney)\\b',
  // «Saldo disponible 312,40 €», «Capital pendiente 8.450,12 €», «Current balance $1,388.02», «Excess £250.00».
  '(?:^|\\| )(?:(?:tu|su|el|la|nuevo) )?(?:saldo|capital|interes(?:es)?|deuda|limite|credito|principal|franquicia|disponible|gastado)\\b[^|]*$|\\b(?:balance|principal|interest|credit|limit|debt|equity|escrow|deductible|excess|available|disponible|remaining|spent|restantes?|pendiente)(?: (?:of|as of|due|for|por))?$|\\bleft to pay(?: \\w+){0,3}$|\\bte qued(?:a|an|ara|aran)\\b[^¤]*$|\\b(?:millas|miles|avios|points|puntos) \\+$',
  // «Cada km extra 0,20 €», «Extra miles $0.25 each», «Tarifa por minuto 0,25 €».
  '\\b(?:cada|por|per|extra|additional|excess) (?:km|kilomet\\w*|miles?|min|minut[eo]s?|kwh)(?: (?:extra|adicional\\w*|de mas|de exceso|excedente))?$',
  // «Consumo medio diario 2,00 €», «About $3.36 a day».
  '\\b(?:average|promedio|medi[oa])\\b[^|]*$|^about$',
  // «Incluye 6,06 € de IVA», «of which $4.18».
  '\\b(?:sin|without|before|excl\\w*) (?:\\w+ )?(?:iva|impuestos|tax(?:es)?|vat)(?: \\w+)?$|(?<!\\b(?:con|with) \\w+ )\\bincl\\w*(?: \\w+){0,4}$|\\b(?:of which|de l[oa]s cuales)(?: \\w+){0,2}$',
  // «Añade envoltorio de regalo por 2,00 €», «If you prefer monthly, 5 payments of $17.00».
  '^(?:\\+ )?(?:(?:tambien|also) )?(?:add|anad(?:e|ir|elo|ela)|agreg(?:a|ar|alo)|elige|choose|upgrade|hazte|join|try|prueba\\w*)\\b[^|]*$|\\b(?:anade|add)$|\\b(?:if you (?!do not|don t|have no)|si (?!no )\\w+(?:as|es)\\b).*$',
].join('|'))
/** …or right after it: «5,00 € de descuento», «$5.00 off», «$9.99/month after», «61,20 € pagada», «1,45 €/litro». */
const SAID_AFTER = new RegExp(`^(?:${[
  '(?:off|back|de (?:\\w+ )?(?:ahorro|descuento|dto|regalo)|(?:in|en|of) (?:\\w+ )?(?:rewards?|points|puntos|savings|cashback|credit)|cashback|daily cash|gratis|free|saved|available|disponibles?|remaining|left|restantes?|away|more (?:to|for)|mas para|min(?:imum|imo)?|(?:at )?no (?:\\w+ )?cost|sin (?:cost[eo]|cargo)|(?:\\w+ ){0,2}incl\\w*)\\b|.*\\b(?:if you|solo si|only if)\\b',
  '(?:(?:a|al|per|por) )?(?:(?:mes|month|mo|ano|year|yr) )?(?:after|despues|later|luego|thereafter)\\b|(?:\\S+ ){0,4}(?:pagad[oa]s?|paid)$|(?:every|cada) (?:\\d+|other|dos|mes|ano|semana|month|year|week)\\b|(?:(?:a|per|al|por) )?(?:mo|month|mes) (?:for|x|durante) \\d+ (?:mo|months?|meses|payments)\\b',
  '(?:(?:por|per|a|al|el|la) )?(?:\\d+ )?(?:l|litros?|liters?|litres?|kg|kilos?|g|gr|gramos?|grams?|ml|cl|m2?|metros?|oz|lb|dosis|lavados?|wash(?:es)?|min|minut\\w*|llamadas?|calls?|sms)\\b',
].join('|')})`)
/** A subscription told by what it saves: «Uber One: ahorra 2,49 € en este pedido. 4,99 €/mes». */
const SAVES = /\b(?:ahorr\w*|saves?|gratis|free)\b/
/** The price for others, or with a card of the shop: «Con CMR $79.980», «Precio para antiguos alumnos». */
const FOR_OTHERS = /\b(?:con|with) (?:la |tu |the |your )?(?:\w+ )?(?:tarjeta|card)\b|^con \w+$|\b(?:soci[oa]s|members?|alumn[oa]s|students?|estudiantes|residentes)\b/
/** The same price in other money, only told: «(aprox. 38,20 US$)», «€123.74 at a rate of 1.1960». */
const CONVERTED = /\b(?:aprox\w*|approx\w*|about|equival\w*|orientativ\w*|informativ\w*|at a rate of|exchange rate|tipo de cambio)\b/
const NOT_CHOSEN = /\b(?:not (?:selected|chosen|added)|sin (?:seleccionar|elegir)|no (?:seleccionad|elegid|anadid)\w*)\b|\b(?:opcional\w*|optional)\b(?!.*\b(?:added|selected|anadid[oa]|seleccionad[oa]|incluid[oa]))/
const TO_CHOOSE = /\b(?:tips?|propinas?|donation|donacion|donativo|choose|elige|select|selecciona)\b|^(?:add|anad\w*|agreg\w*)\b/
/** Where a page goes on to other things: what else it sells, what was paid before. A heading, never «You may be charged …». */
const ELSE = new RegExp(`^(?:${[
  '(?:tambien|quizas?|podria|te|you (?:may|might)) (?:tambien |also )?(?:te )?(?:pueden? |podrian? )?(?:interes|gust|recomend|like|love|need|enjoy|be interested)\\w*|tambien (?:compraron|vieron)|recomendad\\w*|(?:l[oa]s )?mas vendid[oa]s|best ?sellers?|novedades|new arrivals|otros clientes|patrocinad\\w*|completa tu (?:look|estilo|conjunto|plan|experiencia|visita|viaje)',
  '(?:productos?|articulos?) (?:relacionad|similar|visto|patrocinad)\\w*|vistos? recientemente|recommended|customers? (?:also|who)|related|people also|frequently|similar|sponsored|recently viewed|more (?:from|like)|complete (?:the look|your (?:look|trip|visit|stay|experience))|combina\\w*|(?:goes|pairs|looks) (?:well|great|good|with)',
  '(?:payment|billing|transaction|account|order|loan) (?:history|activity)|(?:recent|past|previous|scheduled|upcoming|latest) (?:payments?|activity|transactions?|bills?|orders?)|(?:transactions|activity|movimientos|actividad(?: reciente)?)$',
  'historial|(?:ultim|proxim|anterior)\\w* (?:pagos?|movimientos?|recibos?|facturas?)|(?:pagos|recibos|facturas) (?:anteriores|realizad\\w*|programad\\w*)',
].join('|')})`)
/** A heading over what is offered: «Añade a tu viaje», «Insure your tickets», «Extras opcionales», «Otros bonos». */
const INVITES = /^(?:make it a gift|(?:anade|agrega|mejora|personaliza|protege|asegura|add|upgrade|enhance|insure|protect|customi[sz]e) [a-z ]{3,50}|(?:extras|servicios|complementos) opcionales|optional (?:extras|add ons|services|upgrades)|otr[oa]s (?:bonos|planes|servicios|opciones)|other (?:options|plans|passes))$/
/** A row of what was paid, or will be: a date and its price. */
const DATED = new RegExp(`^(?:${['M \\d{1,2} Y', '\\d{1,2} (?:de )?M (?:de )?Y', '\\d{1,2} \\d{1,2} (?:\\d{2})?\\d{2}'].join('|')
  .replace(/M/g, MONTH).replace(/Y/g, '\\d{4}')}) ¤(?:$| (?:pagad|paid|\\d))`)
/** What she has added, over its prices: «Tus extras», «Your add-ons». */
const HERS_TOO = /^(?:tus|your|mis|my) (?:extras|add ons|complementos|servicios|suplementos|upgrades)$/
/** Ticked, or put in already: in a row of its own under the price, or a mark in its row. */
const PICKED = /^(?:selected|seleccionad[oa]|added|anadid[oa]|agregad[oa]|elegid[oa]|[✓✔☑])$/, TICKED = /[✓✔☑]|(?<!add )\b(?:in your (?:order|cart|bag|basket)|en tu (?:pedido|carrito|cesta))$/i
/** The button under what is offered: «Añadir», «Add gift wrap»; not «Address» nor «Added», nor one that adds something else: «Add a note», «Añadir cupón». */
const ITS_BUTTON = /^(?:\+ )?(?:add|anad(?:e|ir)|agregar?)\b(?! (?:an?|another|more|new|un[ao]?|otr[oa]|my|your|mi|tu|promo\w*|gift card|coupons?|vouchers?|discounts?|credit|debit|card|address|payment|notes?|comments?|delivery|special|phone|guests?|cupon\w*|codigo|tarjeta|direccion|notas?|coment\w*|instruc\w*|telefono|metodo)\b)/
/** The heading over how it is sent, as she chose it: its price is in the total. Under «Shipping» alone, a name of its own says so: «Standard delivery $4.90». */
const SENT_BY = /^(?:(?:metodo|opcion|tipo|forma)(?:e?s)? de (?:envio|entrega)|(?:shipping|delivery) (?:method|option|speed)s?)$/, SENT_SO = /\b(?:standard|express|economy|priority|ground|estandar|normal|urgente)\b/
/** The shipping alone on a line: one is charged, several are to choose from. */
const ONLY_SHIPPING = /^(?:envio|shipping|delivery|entrega|transporte)(?: ¤)?$/
/**
 * Charged only for being late, for not coming or for undoing it, or paid already: «Late fee», «Recargo por mora», «if you
 * cancel»; never what is bought for that («Seguro de cancelación», «Late check-out»).
 */
const NOT_THIS_TIME = new RegExp(`\\b(?:${[
  'E (?:(?:payment|check|recibo|pago) )?F', 'F(?: \\w+){0,2} (?:for|of|if|por|de|si|en caso de)(?: (?!envio|y|and|con|with)\\w+){0,4} E(?! (?:de|for|of|from) (?:M|last|el mes)\\b)', '(?:recibos?|pagos?|cuotas?|payments?|checks?) E(?: [\\w¤]+){0,5} F', 'E(?: \\w+){0,5} (?:tienen?|tendran?|have|has|cuestan?|cost|(?:will be|are) charged)', '¤(?: (?:per|por|a|al) \\w+)? (?:for|por|if|si|when|cuando) (?:(?!free|gratis|flexible)\\w+ ){0,4}E', '(?:devoluciones|returns|cancellations|cancelaciones|anulaciones)(?: \\w+){0,2} ¤', 'mora por|refunded less|depositad[oa]s? en',
  '(?:if|when|once|si|cuando|en caso de|in case of)(?: \\w+){0,4} E', '(?:not|n t|fail(?:ure|s|ing)? to)(?: \\w+)? (?:show up|return|pay(?! (?:by|with|using|through) (?!\\d|M)))|si no (?:pagas|abonas|se (?:paga|abona))(?! (?:por|con|en|mediante) )|if not (?:paid|received)|no (?:te |se |os |nos )?presenta\\w*|missing an? \\w+|failure to|penal(?:idad|izacion|ty|ties)',
  '(?:pasad[oa]|transcurrid[oa]|vencid[oa]) (?:el|la|es[ea]|est[ea]|dich[oa])|fuera de plazo (?:conlleva|se|tendr|supon|implic|genera)\\w*|(?:if you|si) pa(?:y|gas) (?:after|later|despues|mas tarde)',
  'changes? (?:cost|fees?)|changes? ¤ plus|cambios (?:con|tienen)|cambio de (?:fecha|nombre|titular|vuelo)|modificable\\w*',
  '(?:already|ya) (?:paid|charged|(?:pagad|abonad|cobrad)[oa]s?)|(?:para|to) (?:evitar|avoid)',
].join('|')
  .replace(/\bM\b/g, MONTH)
  .replace(/\bE\b/g, '(?:late|overdue|unpaid|no shows?|cancel\\w*|refund\\w*|return\\w*|mora|demora|retras\\w*|impag\\w*|anul\\w*|dev(?:ol|uel)\\w*)')
  .replace(/\bF\b/g, '(?:fees?|charges?|penalt(?:y|ies)|cargos?|recargos?|gastos|comision(?:es)?|cost[eo]s?|interes(?:es)?)')})\\b`)
/** A fee that there is not, or that is of something else. */
const NOT_ADDED = /\b(?:no|sin|without|zero) (?:\w+ ){0,2}(?:fees?|surcharges?|comision\w*|recargos?|gastos|cargos?|cost\w*|charges?)\b|(?<!\b(?:con|with) \w+ )\b(?:free|gratis|waived|annual fee|cuota anual|faltan?|save|ahorra\w*|(?:para|to) (?:evitar|avoid))\b/
/** That something is in a price: «IVA incl.», «incluye ¤ de IVA». */
const NOTED_IN = /(?<!\b(?:no|not|sin|without)\b.{0,12})\binc(?:l\w*)?\b/
/** …a fee itself, and not only its tax («4,00 € (IVA incluido)»). */
const IN_IT = /(?<!\b(?:no|not|sin|without)\b.{0,12})(?<!\b(?:con|with) \w+ )(?<!\b(?:iva|igv|vat|gst|tax|taxes|impuestos?) )\binc(?:l\w*)?\b(?! (?:(?:de|of|the|el|los) )?(?:iva|igv|vat|gst|tax|taxes|impuestos?)\b(?! (?:and |y )?(?:fees|gastos|cargos)))/
/** What a fee says of itself: that it is not given back. */
const NOT_BACK = /\bno[nt]? re(?:fundable|embolsable).*/
/** A price with the tax in it, told after one without. */
const WITH_TAX = /^¤ (?:con iva|iva inc\w*|inc\w* (?:vat|iva|tax\w*))\b/
/** A share of the price, not «0 %». */
const PERCENT = /[1-9]\d* ?%/
/** What a card adds to the price: «3% will be added to credit card payments», «Credit card +3%». */
const CARD_ADDS = /^(?=.*\b(?:cards?|tarjetas?)\b)(?=.*(?:\+ ?\d|\b(?:added|add \d|anad\w*|se (?:suma|aplica)\w*)\b))/
/** …a sum: «Si pagas con tarjeta, 1,50 € más», «Credit card payments add $2.50». */
const BY_CARD = /^(?=.*\b(?:pay\w*|pag\w+)\b)(?=.*\b(?:cards?|tarjetas?)\b)(?=.*\b(?:add(?:s|ed)?|anad\w*|cobr\w*|cost\w*|charges?|mas|more|extra|recargo|surcharge)\b)(?!.*\b(?:gift|save|off|earn|minim\w*|plazos|ahorr\w*|no|sin|without)\b)/
/** …and what is charged as a share of it, with no figure: «Discretionary service 12.5%», «18% gratuity», «Damage waiver 15%». */
const BY_SHARE = /\b(?:service|servicio|gratuity|propina|tip|waiver|suplemento|aportacion|contribucion|contribution|convenience|extra)\b/
const A_GIFT = /\b(?:off|dto|cashback|puntos|points|descuentos?|discount)\b/
/** The price of a month, charged for longer at once. */
const BILLED = /\b(?:(?:billed|charged|paid|payable|factura\w*|cobra\w*|pagad\w+|pago) (?:annual\w*|yearly|quarterly|once a year|up ?front|in full|every (?:year|quarter|\d+ (?:weeks|months|years))|al ano|(?:el ano|anual\w*|trimestral\w*|semestral\w*)|cada (?:ano|trimestre|\d+ (?:semanas|meses|anos))|una vez al ano|por adelantado)|(?:annual|yearly|quarterly) (?:billing|payment)|pago unico|one.time payment|prepa(?:id|go|gado) (?:for |por |de )?\d+ (?:months|meses)|\d+ (?:months|meses) (?:due|en un))\b/
/** …or with words of its own: «you pay all 12 months today», «first and last month», «six months up front», an annual plan. */
const MONTHS_AT_ONCE = /\b(?:\d{1,2}|two|three|six|twelve|dos|tres|seis|doce|all|both) (?:\w+ )?(?:months|meses)\b|\b(?:first and last|primer y ultimo) (?:month|mes)\b|\b(?:annual\w*|yearly|anual\w*|(?:al|per|a|one|un) (?:year|ano)|up ?front|por adelantado|in advance|de una vez)\b/
/** …but for an offer, a free month or how long the contract lasts. */
const NOT_AT_ONCE = /\b(?:free|gratis|save|ahorra\w*|permanencia|trial|prueba|minimum term)\b/
/** «Billed annually», «7-day free trial» and «then billed yearly», not «Save 20% with annual billing». */
function isBilled(words: string): boolean {
  // «Or $95.88 billed annually»: the other way to pay it.
  if (/^(?:or|o) ¤/.test(words)) return false
  const said = words.replace(/¤ ?/g, ''), at = said.search(BILLED), offer = said.search(NOT_AT_ONCE)
  return at >= 0 && (offer < 0 || offer > at)
}
const FOR_A_MONTH = new RegExp(`\\b(?:${PERIOD}|monthly|mensual(?:es|mente|idad)?)\\b`)
/** The rates of a tax on sales, for one told under a total without its own. */
const RATES = [3, 4, 5, 5.5, 6, 7, 7.5, 8, 8.1, 9, 9.5, 10, 10.5, 12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23, 24, 25, 27]
/** Words of a price that do not say what it buys. */
const OF_A_PRICE = /^(?:cuotas?|plazos?|mensualidad(?:es)?|recibos?|facturas?|bills?|instal?lments?|total|importe|precio|price|valor|cost[eo]?|tarifa|rate|fare|amount|monto|cantidad|suma|pago|pagar|payment|order|pedido|compra|para|your|this|este|esta|with|final|before|after|desde|from)$/
/** A row that only counts what goes with it: «x2», «Qty 2», «Cant.: 2», «2 uds». */
const SO_MANY_OF_IT = /^(?:(?:qty|quantity|cantidad|cant|uds?|unidades|units?)\W{0,3})?(?:x ?)?(\d{1,2})(?: ?x| (?:uds?|unidades|units?|items?|pcs|noches|nights|personas|people|guests|adultos|adults|entradas|tickets|dias|days|horas|hours))?$/
/** What the things bought come to, before the rest: «Subtotal (3 items)», «Order value», «Valor del pedido». */
const OF_THINGS = /\bsub ?total\b|\b(?:items?|articulos?|products?|productos?|merchandise)\b|\b(?:order|pedido|cart|basket|bag|compra) value\b|\bvalor del pedido\b/
const SUBTOTAL = /^sub ?total\b/
/** What is offered with the things bought, and is none of them. */
const COVERS = /\b(?:garantia|seguro|warranty|insurance|protection|proteccion|tip|propina|donat\w*|donativo)\b/
/** «IVA 7,33 €», «Montaje 5,00 €»: a tax, or what a shop does besides, when that is what the price is of. */
const TAX_OR_SERVICE = /^(?:(?:sales|estimated|state|city|local|tourist) )*(?:tax(?:es)?|iva|igv|itbis|vat|gst|hst|tasas?|impuestos?|montaje|instalacion|puesta en marcha|embalaje|envoltorio|assembly|installation|handling|gift ?wrap\w*|equipaje|baggage|parking|aparcamiento|desayuno|breakfast|limpieza|cleaning)\b/
/** Whether a price with this name is a charge. The others are of things, and which of them a page offers may change with every look at it. */
const isCharge = (name: string): boolean => [DEPOSIT, COVERS, SHIPPING, FEE, TAX_OR_SERVICE].some((kind) => kind.test(name))
/** The button to pay, by how it begins. */
const PRESSED = new RegExp(`^(?:${AMOUNT_VERBS}|confirm\\w*|authori[sz]e|autorizar|tramitar|realizar|completar?|complete|continu\\w*|proceed)\\b`)
/** «Paga en 3 plazos», «4 interest-free payments», over the price of each. */
const IN_SO_MANY = /(?<=^(?:pay|paga) (?:in|en) )\d{1,2}$|\b\d{1,2}(?= (?:[a-z-]+ ){0,2}(?:cuotas|plazos|pagos|payments|instal?lments|veces|meses|months)\b)/
/** So many of something, on a page with no total. */
const QUANTITY = /\b(?:qty|quantity|cantidad|cant)\W{0,3}(?:[2-9]|\d\d)|(?<![\d.,])(?:[2-9]|\d{2,3}) (?:uds?|unidades|units|noches|nights|personas|people|guests|huespedes|adultos|adults|pasajeros|passengers|viajeros|travell?ers|entradas|boletos|billetes|tickets|articulos|items|productos|cuotas|mensualidades|installments|instalments)\b|\b(?:adultos|adults|personas|people|guests|huespedes|pasajeros|passengers|viajeros|entradas|tickets|noches|nights|unidades|units):? (?:[2-9]|\d\d)$|^(?:(?:[-−] ?)?(?:[2-9]|\d\d) ?\+|x ?(?:[2-9]|\d\d)|(?:[2-9]|\d\d) (?:dias|days|semanas|weeks|horas|hours|meses|months))$/
/** «12 personas lo están viendo», «Quedan 3 unidades»: how many of others, or in the shop, which changes by itself. */
const BY_ITSELF = /\b(?:viendo|mirando|viewing|watching|looking|their|quedan?|ultim[oa]s|left|last|remaining|restantes?|disponibles?|available|stock|vendid[oa]s?|sold|compr(?:ado|aron)|bought|online|en linea|conectad[oa]s?|libres?|a este precio|at this price)\b|\b(?:personas|people|viajeros|huespedes|guests|clientes|customers)\b.*\b(?:han|tienen|estan|les|delante|booked|booking|ordered|added|have|are|ahead|carts?)\b|\b(?:han|cestas?|carritos?|carts?)\b.*\b(?:personas|people)\b/
/** «09:58», «9 min 58 s»: a clock, or what is left of a while. */
const CLOCK = /\b\d{1,2}(?::\d\d){1,2}\b|\b\d{1,3} ?(?:m|min(?:s|utos?|utes?)?|s|seg(?:undos?)?|secs?|seconds?)\b/gi
/** What a price is of: «34,90 € por clase», «$12.00/seat», «Price per lesson $42.00», «30 € la entrada». */
const PRICE_OF = /(?:¤ ?\/ ?|\b(?:per|por|cada) |¤ (?:la|el|an?) )([a-z]{3,})/g
/** What says that there are several of any of these: «10 clases», «Seats 5». */
const severalOf = (nouns: string[]): RegExp | undefined => {
  const its = [...new Set(nouns.filter((w) => !OF_A_PRICE.test(w)).map((w) => w.replace(/s$/, '')))].slice(0, 8)
  return its.length ? new RegExp(its.map((noun) => `(?<![\\d.,/-])(?:[2-9]|\\d\\d) (?:[a-z]+ )?${noun}|\\b${noun}[a-z]{0,2}:? (?:[2-9]|\\d\\d)$`).join('|')) : undefined
}
/** «2 noches · Quedan 3 habitaciones», «Quantity: 2 (in stock)»: what a line says apart. */
const partsOf = (row: string): string[] => {
  const aside: string[] = [], rest = row.replace(/[([]([^)\]]*)[)\]]/g, (_, within: string) => (aside.push(within), ' '))
  return [rest, ...aside].flatMap((one) => one.split(/ [·|–—-] |[|;]|, |\. /)).map((part) => part.replace(/\s+/g, ' ').trim()).filter(Boolean)
}

/** A line's words, with each of its prices as «¤». */
const wordsOf = (text: string): string => fold(text.replace(PRICE, ' ¤ ')).replace(/[^a-z0-9¤%+]+/g, ' ').trim()

/** Whether a charge told at `at` is only for being late, for not coming, or for undoing it: «If you cancel, you will be charged $50.00», «… if you cancel»; not «$44.90 today, cancel anytime». */
function onlyIf(words: string, at = 0): boolean {
  const late = words.search(NOT_THIS_TIME)
  return late >= 0 && (late < at || /\b(?:if|si|en caso de|in case of|unless|for|por)\b/.test(words.slice(at, late)))
}

/** A sentence of a line, and its pieces: what is said in one of another charge says nothing of this one («$44.90 today. Cancel anytime»). */
interface Sentence { text: string; words: string; prices: PagePrice[]; pieces: string[]; told: Told[] }
/** One of its prices, with the words before it, from its beginning, and after it, up to the next; a «|» parts its pieces. `name`: what it is for, with nothing of what is in brackets. */
interface Told { price: PagePrice; before: string; after: string; name: string }
function toldIn(text: string): Told[] {
  const out: Told[] = []
  let before = '', name = '', within = false
  text.split(PIECES).forEach((piece, n) => {
    if (n % 2) within = /[([]/.test(piece) || (within && !/[)\]]/.test(piece))
    else {
      const prices = pricesOf(piece), said = wordsOf(piece).split('¤').map((words) => words.trim())
      prices.forEach((price, k) => {
        if (k || !within) name = k ? said[k]! : `${name} ${said[0]}`.trim()
        out.push({ price, before: `${before}${said.slice(0, k + 1).join(' ¤ ')}`.trim(), after: said[k + 1] ?? '', name })
      })
      if (!within) name = prices.length ? said.at(-1)! : `${name} ${said[0]}`.trim()
      before += `${wordsOf(piece)} | `
    }
  })
  return out
}
const PIECES = /([()[\]]|,\s)/
function sentencesOf(line: string): Sentence[] {
  return line.split(/(?<!\bS\/|\b(?:incl?|excl?|app?rox|est|reg|orig|m[aá]x|m[ií]n|dto|imp))[.;·|•!?]+(?=\s|$)/i).flatMap((text) => {
    const words = wordsOf(text)
    return words ? { text, words, prices: pricesOf(text), pieces: text.split(PIECES).filter((_, n) => n % 2 === 0).map(wordsOf).filter(Boolean), told: toldIn(text) } : []
  })
}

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
  if (!Number.isSafeInteger(amountCents) || amountCents <= 0 || !(/^[A-Z]{3}$/.test(currency) || SHARED[currency])) return { says: 'other', short: false, totals: [], prices: [], open: [], weighs: '' }
  const checkout = billCheckout(text)
  const rows = linesOf(checkout ?? text)
  const fits = (p: PagePrice) => p.currency === currency || !!SHARED[p.currency!]?.has(currency)
  const page: Page = { rows, lines: totalLines(rows), fits, parts: [], left: 10_000_000, open: new Set() }
  // «Total $32.74 $28.64», where the page takes $4.10 off before it: the first is the one struck out.
  if (page.lines.some((l) => l.more.length)) {
    const off = new Map<number, number>()
    rows.forEach((_, i) => partOf(page, i)?.off && !off.has(partOf(page, i)!.price.cents) && off.set(partOf(page, i)!.price.cents, i))
    page.lines = page.lines.map((l) => {
      const [other] = l.more
      if (l.more.length !== 1 || other!.currency !== l.currency) return l
      const [low, high] = other!.cents < l.cents ? [other!, l] : [l, other!]
      return (off.get(high.cents - low.cents) ?? rows.length) < l.at ? { ...l, cents: low.cents, written: low.written, more: [] } : l
    })
  }
  const ok = (p: PagePrice) => p.cents === amountCents && fits(p)
  const own = chargeOf(button)
  // «Pagar con Bizum 44,90 €», «Tramitar pedido (44,90 €)»: another price, in words that are not read.
  const unread = !own && pricesOf(button).length > 0 && !pricesOf(button).some(ok)
  /** «$ 1.800 (USD 45,00)»: where a line says it in two moneys, its bare «$» is not the one that it names. */
  const inTwo = (row: string) => {
    const its = /[(=≈~/]|\b[ae](?:prox|pprox|quiv)/i.test(row) && !/\d ?[x×*]|[x×*] ?\d/i.test(row) ? pricesOf(row) : []
    return its.some((p) => ok(p) && SHARED[p.currency!]) && its.some((p) => p.currency === currency && p.cents !== amountCents)
  }
  // The buttons that say they charge another amount. One that charges less and says more than that one pays is another way to pay, or another thing.
  const others = rows.flatMap((row) => {
    const charge = NOT_A_CHARGE.test(fold(row)) ? undefined : chargeOf(row)
    return charge && !ok(charge) ? [{ row, order: !(charge.cents < amountCents) || ONLY_PAYS.test(fold(row).replace(PAYS, 'pay')) }] : []
  })
  const read = own && !ok(own) ? 'other' : readTotal(page, amountCents, ok, own ? [] : others.flatMap((b) => (b.order || !button ? b.order : [])), own && { monthly: /\b(?:mes|month|mo|mensual|monthly)\b/.test(fold(button)) })
  // A bill that itemizes its fee and does not add up settles nothing, nor a «$» on a page that speaks of other dollars.
  const says = read === 'shown' && (unread || checkout === undefined || page.left <= 0 || namesAnother(rows, currency) || rows.some(inTwo)) ? 'unsure' : read
  // With no currency on it, a figure with cents may be a price all the same.
  const priced = rows.map((row): PagePrice[] => {
    const prices = pricesOf(row)
    return prices.length ? prices : matches(row, BARE).flatMap((m) => (/[.,]\d\d$/.test(m[0]) ? { cents: cents(m[0]) ?? NaN, written: m[0].trim() } : []))
  })
  const prices = priced.flat()
  const totals = [...new Set([...page.lines.flatMap((l) => [l.said, ...l.more.flatMap((m) => m.written || [])]), ...others.map((b) => b.row)])]
  const higher = prices.filter((p) => !(p.cents < amountCents))
  const { lines } = page
  // How many there are of what is bought: «2 personas», «Cantidad: 2»; «10 clases», at «34,90 € por clase».
  const several = says === 'shown' ? undefined : severalOf(rows.flatMap((row, i) => (priced[i]!.some(ok) ? [...fold(row.replace(PRICE, ' ¤ ')).matchAll(PRICE_OF)].map((m) => m[1]!) : [])))
  const isMany = (one: string) => (QUANTITY.test(fold(one)) || !!several?.test(fold(one))) && !BY_ITSELF.test(fold(one))
  const many = says === 'shown' ? [] : rows.flatMap((row, i) => (/^\d+$/.test(row) ? [`${rows[i - 1] ?? ''} ${row}`, row].filter(isMany).slice(0, 1) : partsOf(row).filter(isMany)))
  const hers = lines.findLast((l) => l.whole && ok(l)) ?? lines.findLast(ok) ?? prices.find(ok)
  return {
    says,
    hers: hers && apart(hers).written,
    short: !own && lines.some((l) => l.cents > amountCents && (fits(l) || !l.currency)) && !lines.some((l) => [l, ...l.more].some((p) => p.cents === amountCents)),
    totals: totals.slice(-6),
    prices: someOf(prices, higher),
    open: says === 'unsure' ? [...page.open] : [],
    weighs: JSON.stringify([
      says,
      totals,
      [...new Set(higher.map((p) => `${p.cents} ${p.currency ?? ''}`))].sort(),
      // Money written in a way that is not read here.
      rows.filter((row, i) => !priced[i]!.length && MONEY.test(fold(row))),
      // What leaves it open, but for prices with no name of a charge: which offers a page shows may change with every look at it, as its clocks do.
      ...(says === 'shown' ? [] : [[...page.open], many].map((all) => all.map((row) => row.replace(CLOCK, '')))),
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

/** What a total is of, in its name or in a heading over it: «Total de enero», «Passenger 2», «Vendido por Casa Sol», «Vuelta: 9 ene». */
const OF_A_TIME = new RegExp(`\\b(?:this|last|next) month\\b|\\b(?:${MONTH})$|^(?:${MONTH}) payment`)
const HEADED = new RegExp(`^(?:(sold by|vendido por|seller|vendedor|store|tienda) (.+)|(ida|vuelta|outbound|inbound|return)(?: .*)?|(?!(?:step|paso|visa|page|pagina|${MONTH})\\b)([a-z]{3,}(?: de)?) (?:no? |num\\w* )?(\\d{1,6}|[a-e]|${MONTH})\\b(?! ?%).*)$`)

/** Several totals of the same amount, each of one part: «Total ida», «Total vuelta»; «Vendedor A», «Total», «Vendedor B», «Total». */
function severalTotals(rows: string[], hits: TotalLine[]): boolean {
  if (hits.length < 2) return false
  if (new Set(hits.flatMap((l) => (OF_A_TIME.test(l.name) || (!l.whole && /^total /.test(l.name)) ? l.name : []))).size > 1) return true
  const heads = new Map<string, Set<string>>()
  hits.forEach((l, k) => {
    for (let i = l.at - 1; i > (hits[k - 1]?.to ?? -1) && l.at - i < 7; i--) {
      const [, by, whose, way, what, which] = HEADED.exec(wordsOf(rows[i]!)) ?? []
      const kind = by ? 'by' : what ?? (way ? 'way' : undefined)
      if (!kind) continue
      heads.set(kind, (heads.get(kind) ?? new Set()).add(whose ?? which ?? way!))
      break
    }
  })
  return [...heads.values()].some((all) => all.size > 1)
}

/** `buttons`: those that charge another amount, whether it is for the order. `own`: the one to press says that it charges hers, perhaps for each month. */
function readTotal(page: Page, amount: number, ok: (p: PagePrice) => boolean, buttons: boolean[], own?: { monthly: boolean }): ApprovedTotal['says'] {
  const { rows, lines, fits } = page
  const monthly = !!own?.monthly
  // Where a line has several amounts, its own may be any of them; one that is short, for one or for some, may be less than
  // what is charged. A hit there is only that it may be it.
  const top = Math.max(0, ...lines.map((l) => (l.whole ? l.cents : 0)))
  const open = (l: TotalLine) => l.short || l.one || l.more.length > 0 || (top > l.cents && FOR_SOME.test(l.name) && !ONLY_A_PART.test(l.name))
  const hits = lines.filter((l) => ok(l) && !open(l))
  const maybe = lines.filter((l) => open(l) && ([l, ...l.more].some(ok) || (l.one && fits(l) && amount % l.cents === 0)))
  const sure = !!own || hits.some((l) => l.whole)
  // What the page itself adds up to get there is a part of it, not another total. A saving that is only told explains
  // a line that names all that is charged, never one that may be for some («Ahorra 20,00 € con el Club»).
  const parts = new Set(hits.flatMap((l) => madeOf(page, l.at, l.cents).filter((p) => l.whole || !p.told).map((p) => p.cents)))
  const priced = rows.map(pricesOf)
  /** The rows of the totals that say the amount. */
  const theirs = new Set(hits.flatMap((l) => Array.from({ length: l.to - l.at + 1 }, (_, n) => l.at + n)))
  /** How many of something the page speaks of, read when it is needed. */
  let counts: Set<number> | undefined
  // The same figure in another currency: one of the two was misread, unless the page adds up to hers.
  if (!parts.size && rows.some((row, i) => !REACH.test(fold(row)) && priced[i]!.some((p) => p.cents === amount && p.currency && !fits(p)))) return own ? 'unsure' : 'other'

  // The total first and, under it, what it is made of: each of them is added, or is what those before it come to.
  let last = Math.max(-1, ...hits.map((l) => l.to))
  // With no total but the button's, what goes before it and comes to it.
  if (last < 0 && own) last = rows.findLastIndex((row, i) => { const c = chargeOf(row); return !!c && ok(c) && !!comesFrom(page, i, amount) })
  const under = last
  for (let i = last + 1, n = 0, sums = new Set([0]); last >= 0 && i < rows.length && n < 12; i++) {
    // Another total is no part of this one, whatever it says of itself: «Total $30.00», «Total after tax $32.40».
    const its = lines.filter((l) => l.at <= i && i <= l.to && l.cents !== amount)
    if (its.some((l) => l.whole || (l.cents > amount && CHARGES.test(l.name)))) break
    const part = partOf(page, i)
    if (!part) continue
    if (!fits(part.price)) break
    const { cents } = part.price, off = part.off || part.less
    if (cents === partOf(page, i - 1)?.price.cents && alone(rows[i]) && /[x×*]\s?\d/i.test(rows[i - 1]!)) {
      if (last === i - 1) last = i
      continue
    }
    const one = off ? undefined : oneOf(page, i)
    sums = new Set([...sums].flatMap((sum) => [off ? sum - cents : sum + cents, ...(one ? [sum + cents - one] : []), ...(sum === cents || (isAside(i) && !its.some((l) => l.cents > amount)) || (TAXES.test(wordsOf(rows[i]!)) && isInIt(cents, wordsOf(rows[i]!))) ? [sum] : [])]).slice(0, 16))
    if (n++ && sums.has(amount)) last = i
  }

  /** Where the page goes on to something else. */
  const elsewhere = rows.findIndex((row, i) => i > last && ELSE.test(fold(row)) && !/\d(?!\d*\)?$)/.test(row))
  const against = lines.filter((l) => l.cents !== amount && (l.whole || !onlyIf(wordsOf(rows[l.at]!))) && !maybe.includes(l) && !(fits(l) && parts.has(l.cents) && hits.some((h) => h.at > l.at)) && !(l.at > under && l.to <= last))
  const higher = against.filter((l) => l.cents > amount && (fits(l) || !l.currency))
  const above = higher.filter((l) => l.whole)
  /** Whether the page adds up one of its prices from one of these lines. */
  const from = (to: TotalLine[], which: (p: PagePrice) => boolean) =>
    to.length > 0 && priced.some((all, i) => !AFTER_IT.test(fold(rows[i]!)) && all.some((p) => which(p) && madeOf(page, i, p.cents).some((m) => to.some((l) => m.at >= l.at && m.at <= l.to))))
  const others = against.filter((l) => l.whole)
  const more = moreToPay()

  if (above.length) {
    if (own) return 'unsure'
    // Hers comes after the last of them (what is left once something is taken off), or says itself that it is a part.
    const last = above.at(-1)!.at
    if (hits.some((l) => l.at > last || ONLY_A_PART.test(l.name)) || from(others, ok)) return 'unsure'
    const named = (i: number) => fold(alone(rows[i]) ? rows.slice(Math.max(0, i - 2), i).join(' ') : rows[i]!)
    if (rows.some((_, i) => priced[i]!.some(ok) && PART_OF_IT.test(named(i)) && !above.some((l) => l.at <= i && i <= l.to))) return 'unsure'
    const first = hits.find((l) => l.whole)
    // «A pagar 34,90 €», «Total 44,90 €», «Cupón -10,00 €»: what is taken off goes after it.
    if (first && above.some((l) => partOf(page, l.to + 1)?.off && l.cents - partOf(page, l.to + 1)!.price.cents === amount)) return 'unsure'
    return first && first.at < above[0]!.at && rows.slice(first.to + 1, above[0]!.at + 1).some((row) => ANOTHER_WAY.test(fold(row))) ? 'unsure' : 'other'
  }
  if (!hits.length && !own) {
    if (maybe.length || lines.some((l) => l.cents === amount && !l.currency)) return 'unsure'
    const all = lines.filter((l) => l.whole || (l.cents > amount && OF_SO_MANY.test(l.name)))
    if (all.length) return from(all, ok) || (all.every((l) => l.cents === 0) && priced.some((its) => its.some(ok))) ? 'unsure' : 'other'
    const seen = rows.flatMap((_, i) => (isAside(i) || partOf(page, i)?.off ? [] : priced[i]!.filter((p) => p.cents > 0)))
    const told = rows.flatMap((row, i) => (NOT_CHARGED.test(fold(row)) ? [] : priced[i]!))
    // No total, and one price: it is that, unless its line, or how many there are, says that it is not all.
    if (seen.length && !lines.length && seen.every(ok)) return more || rows.some((row, i) => QUANTITY.test(fold(/^\d+$/.test(row) ? `${rows[i - 1] ?? ''} ${row}` : row)) && !(IN_SO_MANY.test(fold(row)) && isAside(priced[i]!.length ? i : i + 1) && !(priced[i]!.length ? priced[i]! : priced[i + 1]!).some(ok))) || totalLines(rows, true).some((l) => open(l) && (ok(l) || !isAside(l.at))) ? 'unsure' : 'shown'
    // What she types in a box is not in the text of a page: «Otra cantidad», «€».
    return !told.length || told.some(ok) || rows.some((row, i) => TO_FILL.test(wordsOf(row)) && ONLY_CURRENCY.test(rows[i + 1] ?? '')) ? 'unsure' : 'other'
  }
  // Another button charges another amount: a line that only may be the total is anybody's then (an offer, an ad).
  if (buttons.length) return sure || !buttons.includes(true) ? 'unsure' : 'other'
  if (others.length || severalTotals(rows, hits) || against.some((l) => l.currency && !fits(l) && CHARGES.test(l.name)) || higher.some((l) => !sure || CHARGES.test(l.name) || /\btotal\b/.test(l.name))) return 'unsure'
  // What the page adds to it further down, whatever it calls the sum, is what it charges.
  if (from(hits, (p) => p.cents > amount && fits(p)) || more) return 'unsure'
  if (sure || (parts.size && !hits.every((l) => DEPOSIT.test(l.name)))) return 'shown'
  return rows.some((row, i) => !theirs.has(i) && !(elsewhere >= 0 && i > elsewhere) && MONEY.test(fold(row)) && !(priced[i]!.length && priced[i]!.every(ok) && !hits.every((l) => DEPOSIT.test(l.name))) && !isAside(i)) ? 'unsure' : 'shown'

  /** One of the several that make up the amount: «x2 Taza 17,45 €», «£7.25 a lesson» of 10, «$17.84/mo», «Pay in 4 $8.73». */
  function isShare(p: PagePrice, about: string, i: number): boolean {
    const n = Math.round(amount / p.cents)
    if (!fits(p) || n < 2 || n > 60 || Math.abs(amount - n * p.cents) > n) return false
    if (/¤ (?:(?:per|al|por|a) )?(?:mo|month|mes)\b/.test(about)) return true
    if (/(?:^|\b)(?:per|por|cada) \w+(?: \w+)? ¤|¤ (?:(?:per|por|cada|an?|la|el) \w|each\b)/.test(about) && (counts ??= new Set(rows.flatMap((row) => Array.from(row.matchAll(/(?<![\d.,/:])\d{1,2}(?![\d.,/:])/g), (m) => Number(m[0]))))).has(n)) return true
    return new RegExp(`(?<![\\d.,/:])${n}(?![\\d.,/:]| ?%)`).test(rows[i]!.replace(PRICE, ' ')) ||
      [rows[i - 1], rows[i + 1], rows[i + 2]].some((row) => Number(SO_MANY_OF_IT.exec(fold(row ?? ''))?.[1]) === n) || [rows[i - 1], rows[i - 2]].some((row) => Number(IN_SO_MANY.exec(fold(row ?? ''))?.[0]) === n)
  }
  /** Whether what goes with a price says that it is not charged now, besides the total. `above`: the row over one that begins with it. */
  function isExplained({ price, before, after }: Told, i: number, above = ''): boolean {
    const name = before || above, about = `${name} ¤ ${after}`
    return SAID_BEFORE.test(name) || SAID_AFTER.test(after) || NOT_THIS_TIME.test(about) || PAID_THERE.test(about) || isShare(price, about, i) ||
      (A_MONTH.test(after || about.split('¤ ')[1] || '') && SAVES.test(fold(rows[i]!))) || (FOR_OTHERS.test(name) && price.cents * 2 > amount) || (!!price.currency && !fits(price) && CONVERTED.test(about))
  }
  /** Whether a tax told under the total is in it, by its figure: 6,06 € of 34,90 € is what its 21 % comes to. On top it would be 7,33 €. */
  function isInIt(tax: number, about: string): boolean {
    if (NOTED_IN.test(about)) return true
    const told = /(\d{1,2})(?: (\d{1,2}))? ?%/.exec(about), rate = told && Number(`${told[1]}.${told[2] ?? 0}`)
    const within = (r: number) => (amount * r) / (100 + r), onTop = (r: number) => Math.abs(tax - (amount * r) / 100) <= 2
    // Its own rate may be that of some of the things only.
    if (rate) return tax <= within(rate) + 3
    return RATES.some((r) => Math.abs(tax - within(r)) <= 2) && !RATES.some(onTop)
  }
  /** …and so for a name that only may be the total, where a higher one could be what is charged. */
  function isAside(i: number): boolean {
    const said = sentencesOf(rows[i] ?? '').filter((one) => one.told.length), above = wordsOf(rows[i - 1] ?? '')
    return said.length > 0 && said.every((one, k) => PAID_THERE.test(one.words) || one.told.every((it, n) => isExplained(it, i, k || n ? '' : above)))
  }

  /** Whether the rest of the page says that there is more to pay than the amount, or leaves a price that nothing explains. */
  function moreToPay(): boolean {
    const said = rows.map(sentencesOf), words = said.map((all) => all.map((one) => one.words).join(' '))
    const more = (p: PagePrice) => !ok(p) && (p.cents > amount || (!!p.currency && !fits(p)))
    /** The price that the next row begins with, for one with none: «Gastos de gestión», «4,00 € (IVA incl.)». */
    const next = (i: number) => (!priced[i]!.length && rows[i + 1]?.search(PRICE) === 0 ? priced[i + 1]!.slice(0, 1) : [])

    /** What each price was for among the parts of the total, by how the words of its name begin. */
    const parted = new Map<number, Set<string>>()
    const namesIn = (about: string) => [...(about.match(/[a-z]{4,}/g) ?? about.match(/\b(?!pay|buy)[a-z]{3}\b/g) ?? []).map((w) => w.slice(0, 6)), ...(SHIPPING.test(about) ? ['envio'] : [])]
    for (let i = 0; i <= last; i++) if (i < last || !theirs.has(i)) for (const p of priced[i]!) {
      const its = parted.get(p.cents) ?? new Set()
      for (const name of namesIn(`${words[i]!.startsWith('¤') ? words[i - 1] ?? '' : ''} ${words[i]}`)) its.add(name)
      parted.set(p.cents, its)
    }
    /** Whether a price is only told again, with some word of its name: «Envío 4,90 €», «Gastos de envío 4,90 €». */
    const isAgain = (p: PagePrice, about: string) => {
      const before = parted.get(p.cents), own = before ? namesIn(about) : []
      return !!before && (!own.length || own.some((name) => before.has(name)))
    }

    const settled: (boolean | undefined)[] = []
    /** Whether the page has a kind of charge already: «Shipping $5.00» above the total, or «(tax included)» in it. */
    const has = (kind: RegExp) => rows.some((row, i) =>
      (last < 0 || i <= last + 1) && kind.test(words[i]!.replace(SHIPS_NOT, '')) && !TO_COME.test(words[i]!) && !FOR_SOME.test(words[i]!) && !NOT_IN.test(words[i]!) && !REACH.test(fold(row)) && (!LEFT_OUT.test(words[i]!) || (i < last && !/¤ (?:\+|mas|plus) \D*$/.test(words[i]!))) &&
      ([...priced[i]!, ...next(i)].some((p) => p.cents > 0) || /\b(?:free|gratis|inc(?:l\w*)?)\b/.test(words[i]!) || /^(?:free|gratis|incl\w*)\b/.test(words[i + 1] ?? '')))
    /** Whether a line that leaves something open speaks of a charge that is not there. */
    const missing = (about: string) => KINDS.some((kind, k) => kind.test(about.replace(SHIPPING_COST, 'envio')) && !(settled[k] ??= has(kind)))

    /** «Your card will be charged $44.90», «You will be charged in USD», and «£48.00 inc VAT» under «Total £40.00». */
    const chargesMore = ({ text, words: plain, prices: its, told }: Sentence, i: number) => {
      // «Se cargará en tu tarjeta», «44,90 €».
      const prices = its.length || /[.!?]$/.test(rows[i]!) || plain.length > 60 || ANOTHER_DAY.test(plain) ? its : next(i), above = i ? words[i - 1]! : ''
      if (i > last && last >= 0 && told.some((one) => more(one.price) && (ANOTHER_NAME.test(one.name || (plain.startsWith('¤') ? above : '')) || /^(?:in|en) total\b/.test(one.after)) && !isExplained(one, i))) return true
      if (i > last && i < last + 3 && WITH_TAX.test(plain) && prices.some(more)) return true
      // She pays with a card: «Total 20,00 €», «Con tarjeta 21,00 €».
      if (i > last && last >= 0 && /^(?:con|with|by) (?:\w+ )?(?:tarjeta|card) ¤$/.test(plain) && prices.some(more)) return true
      const at = plain.search(WILL_CHARGE), foreign = (whose: string[]) => !whose.some((c) => fits({ cents: 0, currency: c, written: '' }))
      if (own && last < 0 && at >= 0 && !onlyIf(plain, at) && told.some((one) => one.price.cents > 0 && !ok(one.price) && !isExplained(one, i))) return true
      if (SETTLED_IN.test(plain) && [...[...text.matchAll(CODES)].map((m) => [m[0]]), ...saidInWords(text)].some(foreign)) return true
      return ((at >= 0 && !onlyIf(plain, at) && !UNLESS_SHE_CANCELS.test(plain)) || isBilled(plain)) && prices.some(more)
    }
    /** Several prices under one heading, to choose one: «Add a tip», «$2.00», «$3.00». */
    const heads: number[] = [], offered: number[] = []
    words.forEach((t, i) => {
      const head = i && /^(?:¤|\d+ ?%)$/.test(t) ? heads[i - 1]! : i
      heads.push(head)
      if (t === '¤') offered[head] = (offered[head] ?? 0) + 1
    })
    const isChoice = (i: number) => words[i] === '¤' && offered[heads[i]!]! > 1 && TO_CHOOSE.test(words[heads[i]!]!)
    const ways = words.filter((t, i) => i > last && SHIPPING.test(t) && (/\b(?:free|gratis)\b/.test(t) || [...priced[i]!, ...next(i)].length > 0)).length
    /** A cost by its name, that nothing beside it says is free: «Shipping $6.00», «Cubierto 4,00 €». */
    const isCost = (i: number) => {
      const about = words[i]!.startsWith('¤') ? `${words[i - 1] ?? ''} ${words[i]}` : words[i]!, beside = [rows[i - 1], rows[i + 1]].map((row) => fold(row ?? ''))
      return (FEE.test(about) || SHIPPING.test(about) || BY_SHARE.test(about) || /\bcubierto\b/.test(about)) && !NOT_ADDED.test(about) && !IN_IT.test(about) && !beside.some((row) => /^(?:free|gratis)\b|^\D{0,3}0[.,]00\b/.test(row)) &&
        // Nor one of two prices together, the old and the new, or one and what so many come to.
        !alone(rows[i + 1]) && !(alone(rows[i]) && alone(rows[i - 1])) && !toldIn(rows[i]!).some((one) => OF_ONE.test(one.after) || isExplained(one, i))
    }
    /** «Set menu £210.00», «Corkage £24.00», «Total £210.00»: what goes between one line and the total that only says that one. */
    const unadded = new Set(hits.flatMap((l) => {
      if (comesFrom(page, l.at, amount)) return []
      for (let k = l.at - 1, n = 0; k >= 0 && n < 6; k--) {
        const part = partOf(page, k)
        if (!part) continue
        page.parts[k] = null
        const without = isCost(k) && comesFrom(page, l.at, amount)
        page.parts[k] = part
        if (without && without.at < k && without.cents !== amount) return [k]
        n++
      }
      // Those next to it and, further up, those told as hers or as charged: «Tus extras», «Montaje: 45,00 €, se factura al confirmar».
      const out: number[] = []
      for (let i = l.at - 1, beside = true, its: number[] = []; i >= 0 && l.at - i < 13; i--) {
        if (partOf(page, i)?.price.cents === amount) return beside ? [...out, ...its] : out
        if (!priced[i]!.length && !next(i).length) {
          if (HERS_TOO.test(words[i]!)) out.push(...its)
          beside = false
          its = []
        } else (WILL_CHARGE.test(words[i]!) && !isAside(i) ? out : its).push(i)
      }
      return []
    }))
    /** The things bought, told again under the total: their prices, each by its quantity, come to the subtotal or to the amount. */
    const bought = new Set<number>()
    let whole = parts.size > 0 || rows.some((_, i) => i < last && !theirs.has(i) && priced[i]!.some(ok))
    if (last >= 0) {
      const isSubtotal = (i: number) => SUBTOTAL.test(words[i]!) || (words[i]!.startsWith('¤') && SUBTOTAL.test(words[i - 1] ?? ''))
      const sums = new Set(rows.flatMap((_, i) => ((i <= last || isSubtotal(i)) && OF_THINGS.test(words[i]!) ? [...priced[i]!, ...next(i)].map((p) => p.cents) : [])).concat(amount))
      const things: { rows: number[]; prices: number[] }[] = []
      for (let i = last + 1, named = true; i < (elsewhere < 0 ? rows.length : elsewhere) && things.length < 24; i++) {
        const name = words[i]!.replace(/ ?¤.*/, '') || (words[i - 1] ?? '')
        const its = DEPOSIT.test(name) || COVERS.test(name) || (priced[i]!.every(ok) && PRESSED.test(name)) ? [] : priced[i]!.filter((p) => fits(p) && p.cents > 0).map((p) => p.cents)
        if (!its.length || isSubtotal(i)) named ||= /[a-z]{3}/.test(words[i]!) && !SO_MANY_OF_IT.test(words[i]!)
        else {
          const many = Number([rows[i - 1], rows[i + 1], rows[i + 2], i - 2 > last ? rows[i - 2] : ''].map((row) => SO_MANY_OF_IT.exec(fold(row ?? ''))?.[1]).find(Boolean) ?? /^\d{1,2}(?= [a-z]{3})/.exec(words[i - 1] ?? '')?.[0] ?? 1)
          // An old price and a new one, side by side, are of one thing.
          if (named || !words[i]!.startsWith('¤')) things.push({ rows: [], prices: [] })
          things.at(-1)!.rows.push(i)
          things.at(-1)!.prices.push(...new Set(its.slice(0, 4).flatMap((c) => [c, c * many])))
          named = false
        }
      }
      // Once for the amount itself: what costs as much again is another thing.
      for (let from = 0, once = false; from < things.length; from++) {
        let so = new Set([0])
        for (let to = from; to < things.length; to++) {
          so = new Set([...so].flatMap((sum) => things[to]!.prices.map((c) => sum + c)).slice(0, 64))
          const sum = [...so].find((it) => sums.has(it) && !(once && it === amount))
          if (sum === undefined) continue
          once ||= sum === amount
          whole ||= once
          for (; from <= to; from++) for (const i of things[from]!.rows) bought.add(i)
          from--
          break
        }
      }
    }
    const isPicked = (i: number) => TICKED.test(rows[i]!) || PICKED.test(fold(rows[i + 1] ?? ''))
    /** «$35.00 core deposit, due with the order»: a price after the total that nothing explains, or in other money anywhere. */
    const isLoose = ({ words: plain, pieces, told }: Sentence, i: number) => {
      const above = plain.startsWith('¤') ? words[i - 1] ?? '' : ''
      if (told.some((one) => one.price.currency && !fits(one.price) && one.price.cents !== amount && !isExplained(one, i, above))) return true
      if (last < 0 || bought.has(i) || (i <= last && !unadded.has(i)) || (elsewhere >= 0 && i > elsewhere && !isPicked(i) && !WILL_CHARGE.test(plain)) || (partOf(page, i)?.off && !/\p{L}\S* [-–] \S*\d/u.test(rows[i]!)) || isChoice(i) || (!isPicked(i) && ([1, 2, 3].some((k) => i - k > last && !priced[i - k]!.length && INVITES.test(words[i - k]!)) || rows[i]!.slice(0, Math.max(0, rows[i]!.search(PRICE))).includes('?') || (above && rows[i - 1]!.endsWith('?')))) ||
        (!whole && ([1, 2].some((k) => i - k > last && SENT_BY.test(words[i - k]!)) || (ONLY_SHIPPING.test(words[i - 1] ?? '') && !priced[i - 1]!.length && SENT_SO.test(plain))))) return false
      // What goes before a price, or with it, tells what it is: «20,00 € for the wristband (you get back what you do not spend)».
      const at = pieces.findLastIndex((piece) => piece.includes('¤'))
      const about = `${above} ${pieces.slice(0, at + 1).join(' ')}`.trim()
      // One over the total is what is owed, another plan or what it cost before; a deposit goes by its name (chargesBesides).
      const its = told.filter(({ price: p, name }) => p.cents > 0 && (p.cents < amount || ONLY_SHIPPING.test(about) || unadded.has(i) || isPicked(i) || DEPOSIT.test(name || above)) && (unadded.has(i) || !isAgain(p, about)))
      return its.some((one) => !isExplained(one, i, above)) && !DATED.test(about) && !PAID_THERE.test(plain) && !NOT_CHOSEN.test(plain) && !/^(?:(?:not|no) (?:selected|chosen|added|seleccionad[oa]|elegid[oa]|anadid[oa]|incluid[oa])|opcional|optional)$/.test(words[i + 1] ?? '') && !its.every((one) => TAXES.test(`${one.name || above} ${one.after}`) && isInIt(one.price.cents, `${about} ${plain}`)) && !(ways > 1 && SHIPPING.test(about)) && !ITS_BUTTON.test(words[i + 1] ?? '')
    }
    /** «Service fee $4.00», «+ Entrega 3,00 €», «3% surcharge on credit cards», also in two rows: by its name, whatever else is said of it. */
    const chargesBesides = ({ text, words: plain, prices, pieces }: Sentence, i: number) => {
      const share = PERCENT.test(plain) && !A_GIFT.test(plain), its = (prices.length ? prices : next(i)).filter((p) => p.cents > 0)
      if (share && (CARD_ADDS.test(plain) || (i > last && !prices.length && BY_SHARE.test(plain) && !/\b100 ?%/.test(plain) && !NOT_CHOSEN.test(plain) && !NOT_ADDED.test(plain) && !IN_IT.test(plain) && !TO_CHOOSE.test(words[heads[i]!]!.replace(BY_SHARE, ''))))) return true
      if (i > last && last >= 0 && BY_CARD.test(plain) && prices.some((p) => !ok(p))) return true
      const fee = pieces.some((piece, k) => FEE.test(piece) && (!NOT_ADDED.test(piece) || (share && /\b(?:sin|without)\b/.test(piece))) && !NOT_THIS_TIME.test([...pieces.slice(0, k), piece.replace(NOT_BACK, '')].join(' ')))
      if (pieces.some((piece) => IN_IT.test(piece) && (FEE.test(piece) || /^(?:(?:ya|already|all|todo) )?incl/.test(piece))) || !(fee || (/^\+/.test(plain) && ADDED.test(plain) && !OFFERED.test(plain)))) return false
      if (i <= last) return PERCENT.test(plain) && !its.length
      if (PAID_THERE.test(plain) || (!PERCENT.test(plain) && NOT_CHOSEN.test(plain))) return false
      const below = words[i + 1] ?? ''
      if (!prices.length && /^[1-9][\d.,]* ?%/.test(below) && !A_GIFT.test(below) && !IN_IT.test(below)) return true
      return PERCENT.test(plain) || its.some((p) => !isAgain(p, plain)) || (!prices.length && !next(i).length && /[1-9]/.test(text) && MONEY.test(fold(text)))
    }
    /** «*IVA no incluido», «Precios sin IVA»; not «Total (impuestos excl.) 28,84 €», which is another figure, nor «Plan Estudio, desde 49,00 € + IVA», another offer. */
    const leavesOut = ({ words: plain, prices }: Sentence, i: number) =>
      (NOT_IN.test(plain) || LEFT_OUT.test(plain)) && !NOT_THIS_TIME.test(plain) && missing(LEFT_OUT.exec(plain)?.[0] ?? plain) && !(prices.length && !prices.some(ok) && /\b(?:desde|from)\b/.test(plain)) &&
      !(/^(?:sub ?total|total|importe|precio|price|base|amount)\b[^¤]*¤?$/.test(plain) && (prices.length || next(i).length))
    /** «Shipping calculated at checkout», also in two rows. */
    const isToCome = ({ words: plain, pieces }: Sentence, i: number) =>
      pieces.some((piece) => TO_COME.test(piece) && !NOT_ADDED.test(piece)) && !NOT_THIS_TIME.test(plain) && !isCounted(plain, i) && missing([plain, words[i]!, words[i - 1] ?? ''].find((t) => KINDS.some((kind) => kind.test(t))) ?? '')
    /** What has a line or a box of its own over the total, and which of them a price. */
    const nameOf = (i: number) => words[i]!.replace(/ ?¤.*/, '')
    let named: Set<string> | undefined, charged: string[] | undefined
    /** «Additional principal is added to your payment total», on a page with a box for it, or with its price: the total counts it. */
    const isCounted = (plain: string, i: number) =>
      (i < under && Array.from(plain.matchAll(/ /g)).slice(0, 8).some((m) => (named ??= new Set(words.slice(0, under).map((_, k) => nameOf(k)))).has(plain.slice(0, m.index)))) ||
      (charged ??= rows.flatMap((_, k) => (k < last && [...priced[k]!, ...next(k)].some((p) => p.cents > 0) && / .{8}/.test(nameOf(k)) ? nameOf(k) : [])).slice(0, 100)).some((name) => plain.includes(name))
    /** «Esperas y peajes se suman al cobro», «the final amount may be higher»: more to pay, told with no price. */
    const notesMore = ({ words: plain, pieces }: Sentence, i: number) => pieces.some((piece, k) =>
      (MAY_RISE.test(piece) || (ON_TOP.test(piece) && (!KINDS.some((kind) => kind.test(plain)) || missing(plain)) && !isCounted(plain, i))) &&
      !NOT_MONEY.test(piece) && !NOT_ADDED.test(piece) && !NOT_THIS_TIME.test(pieces.slice(0, k + 1).join(' ')))

    /** «2 x 50,00 €», «2 de 50,00 €»: so many times the amount. */
    const isMultiplied = (row: string) => matches(row).some((m) => ok(priceAt(row, m) ?? { cents: 0, written: '' }) && Number(/(?<![\d.,/])(\d{1,2}) ?(?:x|×|de|of|a|at) ?$/i.exec(row.slice(Math.max(0, m.index - 12), m.index))?.[1]) > 1)

    let loose = false
    said.forEach((all, i) => {
      if (theirs.has(i)) return
      const from = i && words[i]!.startsWith('¤') && !priced[i - 1]!.length ? i - 1 : i
      // Named before its price, or after it: «Propina 3,00 €», «$3.00 tip»; not a thing's «9,99 € Envío gratis».
      const after = /^¤ (de |del |for )?([^¤]+)/.exec(words[i]!)
      const charge = isCharge(nameOf(from)) || (!!after && (from === i || !!after[1]) && !NOT_ADDED.test(after[2]!) && isCharge(after[2]!))
      const open = all.filter((one) => {
        const its = isLoose(one, i)
        loose ||= its
        return (its && charge) || chargesMore(one, i) || chargesBesides(one, i) || leavesOut(one, i) || isToCome(one, i) || notesMore(one, i)
      })
      if (!open.length && !isMultiplied(rows[i]!)) return
      // Of a line that says several things, only what leaves it open.
      const its = open.length && all.length > 1 ? [open.map((one) => one.text.trim()).join(' · '), ...(open.some((one) => one.prices.length) ? [] : rows.slice(i + 1, i + 1 + next(i).length))] : rows.slice(from, i + 1 + next(i).length)
      page.open.add(its.join(' '))
    })
    return isOneOfSeveral(said) || loose || page.open.size > 0
  }

  /** Whether the amount is for a month or for one of something, on a page that speaks of several: «$6.99/month», «You pay all 12 months today»; «Price per lesson $42.00», «10 lessons». */
  function isOneOfSeveral(said: Sentence[][]): boolean {
    const its = hits.length ? hits : totalLines(rows, true)
    /** What tells of several leaves it open, but for how many are left of them. */
    const tell = (told: string[]) => {
      for (const one of told) if (!BY_ITSELF.test(fold(one))) page.open.add(one.trim())
      return told.length > 0
    }
    if ((monthly || its.some((l) => l.monthly || FOR_A_MONTH.test(l.title))) && tell(said.flatMap((all) => all.flatMap((one) => (one.pieces.some((t) => isBilled(t) || (MONTHS_AT_ONCE.test(t) && !NOT_AT_ONCE.test(t) && !/^(?:or|o) ¤/.test(t))) ? one.text : []))))) return true
    // With a total that names all, only what a row over it says that the amount is for: «$12.00 per seat», «Seats», «5».
    const names = sure ? rows.flatMap((row, i) => (theirs.has(i) || !priced[i]!.some(ok) ? [] : /¤ (?:per|por|cada|la|el|an?) (?!month|year|week|semana)([a-z]{4,})/.exec(wordsOf(row))?.[1] ?? [])) : its.flatMap((l) => (/\d/.test(l.title) ? [] : l.title.match(/[a-z]{4,}/g) ?? []))
    const several = severalOf(names)
    const totals = new Set(its.flatMap((l) => [l.at, l.to]))
    return !!several && tell(rows.flatMap((row, i) => {
      const all = /^\d+$/.test(rows[i + 1] ?? '') ? `${row} ${rows[i + 1]}` : row, isIt = (one: string) => several.test(fold(one))
      if (totals.has(i) || !isIt(all)) return []
      const parts = partsOf(all).filter(isIt)
      return parts.length ? parts : all
    }))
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
