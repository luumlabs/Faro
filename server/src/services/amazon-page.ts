import { decodeEntities, plainText } from './page-words.ts'
import { PRODUCT, type ProductFacts } from './product-page.ts'

/*
 * A thing on Amazon, read from its page. Amazon publishes no structured data, so each fact is read from the part of the
 * page that holds it, by the name of that part and never by its words, which change with the country. The first offer
 * of the page is the one it sells; the ones after it are used or from other sellers.
 *
 * Every search is for fixed text, once, and what follows it is read within a short stretch: a page of three million
 * characters costs a few milliseconds. What is not found is left out, and a page without the name of a thing (a robot
 * check, an error) says nothing.
 */

/** Amazon's shops, and what each one charges in when the amount only says «$» or «kr». */
const SHOPS = new Map(Object.entries({
  com: 'USD', ca: 'CAD', 'com.mx': 'MXN', 'com.br': 'BRL', 'co.uk': 'GBP', ie: 'EUR', es: 'EUR', de: 'EUR', fr: 'EUR', it: 'EUR', nl: 'EUR', 'com.be': 'EUR',
  se: 'SEK', pl: 'PLN', 'com.tr': 'TRY', in: 'INR', 'co.jp': 'JPY', 'com.au': 'AUD', sg: 'SGD', ae: 'AED', sa: 'SAR', eg: 'EGP', 'co.za': 'ZAR',
}))
const SIGNS: [string, string][] = [['US$', 'USD'], ['R$', 'BRL'], ['€', 'EUR'], ['£', 'GBP'], ['₹', 'INR'], ['¥', 'JPY'], ['￥', 'JPY']]

const currencyOfShop = (url: URL) => SHOPS.get(/^(?:www\.|m\.)?amazon\.([a-z.]{2,6})$/i.exec(url.hostname)?.[1]?.toLowerCase() ?? '')

/** The number Amazon gives a thing, when the address is that of one. */
export function amazonItem(url: URL): string | undefined {
  return currencyOfShop(url) && /\/(?:dp|gp\/product|gp\/aw\/d)\/([a-z0-9]{10})(?:\/|$)/i.exec(url.pathname)?.[1]?.toUpperCase()
}

/** What follows a piece of fixed text, `reach` characters at most. */
function after(html: string, mark: string, reach: number, from = 0): string {
  const at = html.indexOf(mark, from)
  return at < 0 ? '' : html.slice(at + mark.length, at + mark.length + reach)
}

/** One part of the page by its id: up to where the next one begins. */
function part(html: string, id: string, reach = 12_000): string {
  const s = after(html, ` id="${id}"`, reach)
  const next = s.indexOf(' data-feature-name="', s.indexOf('>') + 1)
  return next < 0 ? s : s.slice(0, next)
}

const attribute = (s: string, name: string) => new RegExp(` ${name}="([^"]*)"`).exec(s)?.[1]
const wordsIn = (s: string, max: number) => plainText(s.replace(/<[^<>]*>/g, ' '), max)

/** «US$1,299.00», «1.299,00 €», «USD188.29», «￥34,800»: two figures after the last separator are cents. */
function amountIn(written: string | undefined, home: string): string | undefined {
  const text = decodeEntities(written ?? '')
  const groups = /\d[\d.,'’\s]*/.exec(text)?.[0].split(/\D+/).filter(Boolean)
  if (!groups?.length) return undefined
  const cents = groups.length > 1 && groups.at(-1)!.length === 2 ? groups.pop() : undefined
  const currency = /(?<![A-Z])[A-Z]{3}(?=\s?\d)/.exec(text)?.[0] ?? SIGNS.find(([sign]) => text.includes(sign))?.[1] ?? home
  return `${groups.join('')}${cents ? `.${cents}` : ''} ${currency}`
}

/** An amount is written once for screen readers and again in pieces for the eye: this is the first. */
const spoken = (s: string) => /class="a-offscreen">([^<]*\d[^<]*)</.exec(s)?.[1]

function stockOf(html: string): ProductFacts['availability'] {
  if (html.includes(' id="outOfStock"')) return 'OutOfStock'
  const [, look = '', message = ''] = /class="([^"]*primary-availability-message[^"]*)"[^>]*>([^<]*)/.exec(after(html, ' id="availability"', 1500)) ?? []
  if (look.includes('a-color-success')) return 'InStock'
  // «Only 2 left in stock»: one figure. Two of them, or none, is a wait («ships within 2 to 3 weeks»).
  if (look.includes('a-color-price')) return message.match(/\d+/g)?.length === 1 ? 'LimitedAvailability' : undefined
  return html.includes(' id="add-to-cart-button"') ? 'InStock' : undefined
}

/** Its pictures, at the size of a card on a sharp screen. Only from where Amazon keeps them. */
function photosOf(html: string): string[] {
  const gallery = after(html, "'colorImages'", 150_000).split("'colorToAsin'")[0]!
  const found = gallery.split('"hiRes":').slice(1).map((s) => (/^"([^"]+)"/.exec(s) ?? /"large":"([^"]+)"/.exec(s.slice(0, 2000)))?.[1])
  const all = found.length ? found : [attribute(after(html, ' id="landingImage"', 3000), 'data-old-hires')]
  const sized = all.flatMap((s) => {
    const m = /^(https:\/\/(?:m\.media-amazon|images-[a-z]{2}\.ssl-images-amazon)\.com\/images\/I\/[\w%+-]+)\.(?:(_\w*?)SL\d+_\.|_\w*_\.)?(jpg|png|webp)$/i.exec(s ?? '')
    return m ? [`${m[1]}.${m[2] ?? '_AC_'}SL1000_.${m[3]}`] : []
  })
  return [...new Set(sized)].slice(0, PRODUCT.photos)
}

/** Short names that are capitals by nature. */
const CAPITALS = new Set(['USB', 'USB-C', 'LED', 'OLED', 'LCD', 'UHD', 'ANC', 'NFC', 'GPS', 'RAM', 'UV', 'IP', 'IA', 'AI', 'UE', 'EU', 'USA', 'AUX', 'TV', 'PC', 'SSD', 'RGB', 'HDMI', 'HDR'])

/**
 * A shop's point without its shouting: «✅【BATERÍA DE LARGA DURACIÓN】Hasta 40 h» → «Batería de larga duración: hasta…».
 * Models and what is written in capitals by nature stay as they are.
 */
function quiet(point: string): string {
  const said = point.replace(/^[\p{Extended_Pictographic}\uFE0F\u200D•✓\s]+/u, '').replace(/^[【[]([^】\]]{2,80})[】\]]\s*[:：.–—-]?\s*/u, '$1: ')
  const head = /^[^\p{Ll}:：]{6,}(?=[:：]|\s[–—-]\s|$)/u.exec(said)?.[0]
  if (!head || !/\p{Lu}{4}/u.test(head)) return said
  const low = head.replace(/[\p{L}\p{N}][\p{L}\p{N}.-]*/gu, (w) => (/\d/.test(w) || CAPITALS.has(w) ? w : w.toLowerCase()))
  return low.replace(/\p{L}/u, (c) => c.toUpperCase()) + said.slice(head.length)
}

/** What a page of Amazon says of the thing it sells; undefined when it is not one. */
export function amazonFacts(html: string, base: string): ProductFacts | undefined {
  const url = new URL(base)
  const home = currencyOfShop(url)
  if (!home || !amazonItem(url)) return undefined
  const title = wordsIn(/^[^>]*>([^<]*)/.exec(after(html, ' id="productTitle"', 3000))?.[1] ?? '', PRODUCT.title)
  if (!title) return undefined
  const facts: ProductFacts = { title }

  const shown = part(html, 'corePriceDisplay_desktop_feature_div')
  const price = amountIn(spoken(part(html, 'corePrice_feature_div')) ?? /id="apex-pricetopay-accessibility-label"[^>]*>([^<]*)/.exec(shown)?.[1], home)
  if (price) facts.price = price
  const struck = amountIn(spoken(after(shown, 'data-a-strike="true"', 400)), home)
  if (struck) facts.priceWas = struck
  const availability = stockOf(html)
  if (availability) facts.availability = availability
  const seller = /offer-display-feature-text-message[^>]*>([^<]*)/.exec(part(html, 'merchantInfoFeature_feature_div'))?.[1]
  if (seller?.trim()) facts.seller = wordsIn(seller, PRODUCT.seller)

  // «4.2 de 5», «5つ星のうち4.3»: the mark is the one with a decimal.
  const rating = /\d[.,]\d/.exec(attribute(after(html, ' id="acrPopover"', 600), 'title') ?? '')?.[0]
  const ratings = (attribute(after(html, ' id="acrCustomerReviewText"', 300), 'aria-label') ?? '').replace(/\D/g, '')
  if (rating) facts.rating = Number(rating.replace(',', '.'))
  if (rating && ratings) facts.ratings = Number(ratings)

  const photos = photosOf(html)
  if (photos.length) facts.photos = photos
  const chosen = html.split(' id="inline-twister-expanded-dimension-text-', 4).slice(1).map((s) => wordsIn(/^[^>]*>([^<]*)/.exec(s.slice(0, 600))?.[1] ?? '', 48).replace(/[\s-]+$/, ''))
  const variant = [...new Set(chosen.filter(Boolean))].join(' · ')
  if (variant) facts.variant = plainText(variant, PRODUCT.variant)
  const points = after(html, ' id="feature-bullets"', 14_000).split('</ul>')[0]!.split('<li').slice(1)
    .filter((li) => !li.includes('aok-hidden')).map((li) => quiet(wordsIn(li.slice(li.indexOf('>') + 1), PRODUCT.pointChars))).filter(Boolean)
  if (points.length) facts.points = points.slice(0, PRODUCT.points)
  return facts
}
