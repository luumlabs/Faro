import { offerDeadline, PRICE, readOffer, stockState, type OfferSnapshot } from '../../../shared/product-offer.ts'
import { absolute, entries, hasType, plainText, record, str, type LdNode } from './page-words.ts'

/*
 * What a shop's page says of the thing it sells: its name, its pictures, its price and the amount struck out beside it,
 * its stars, whether it can be had and who sells it. Read here from the structured data shops publish for search
 * engines; a shop that publishes none is read from its page (services/amazon-page.ts).
 *
 * A figure is kept only when it is certain which thing it belongs to: a page lists sizes, siblings and other shops, and
 * a price of the wrong one is worse than none.
 */

export interface ProductFacts extends OfferSnapshot {
  title?: string
  description?: string
  /** Its pictures, the main one first: addresses for the Mac to fetch. */
  photos?: string[]
  /** The shop's own points about it. */
  points?: string[]
  /** What tells this one from its siblings («Negro · 42 cm»), said by its name or not. */
  variant?: string
}

export const PRODUCT = { title: 300, description: 480, photos: 8, points: 6, pointChars: 200, variant: 60, seller: 100 }

/** An amount and its currency as Faro keeps them («248.00 USD»); undefined when either is not in its exact form. */
export function priced(amount: unknown, currency: unknown): string | undefined {
  const value = typeof amount === 'number' ? String(amount) : str(amount)?.trim()
  const price = `${value} ${str(currency)?.trim().toUpperCase()}`
  return PRICE.test(price) ? price : undefined
}

/** What a thread or a file says of a product, checked again as it is read. */
export function productOf(p: Record<string, unknown>): ProductFacts {
  const lines = (v: unknown, n: number, chars: number) => (Array.isArray(v) ? v.slice(0, n).flatMap((s) => (typeof s === 'string' && plainText(s, chars)) || []) : [])
  const product: ProductFacts = readOffer(p)
  if (typeof p.title === 'string') product.title = plainText(p.title, PRODUCT.title)
  if (typeof p.description === 'string') product.description = plainText(p.description, PRODUCT.description)
  if (typeof p.seller === 'string') product.seller = plainText(p.seller, PRODUCT.seller)
  if (typeof p.variant === 'string') product.variant = plainText(p.variant, PRODUCT.variant)
  const photos = Array.isArray(p.photos) ? p.photos.slice(0, PRODUCT.photos).flatMap((u) => (typeof u === 'string' && /^https?:\/\//i.test(u) && absolute(u, u)) || []) : []
  if (photos.length) product.photos = photos
  const points = lines(p.points, PRODUCT.points, PRODUCT.pointChars)
  if (points.length) product.points = points
  return product
}

/** «Sony WH-1000XM5» → sony, wh, 1000xm5: how two names are compared. */
const nameWords = (s: string) => s.normalize('NFD').replace(/\p{M}/gu, '').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * What to call a thing on its card. The agent's name when it is how the shop's begins, so a card never calls it
 * something it is not; otherwise the shop's, up to its first natural pause when it is a long one. What tells it from
 * its siblings comes after.
 */
export function cardName(shop: string, agent = '', variant = ''): string {
  const whole = nameWords(shop)
  const short = nameWords(agent)
  let name = shop
  if (short.length && short.every((w, i) => w === whole[i])) name = agent
  else if (shop.length > 90) {
    const pause = shop.slice(20, 90).search(/\s[|–—-]\s|[,:;]\s|\s\(/)
    name = pause < 0 ? `${shop.slice(0, shop.lastIndexOf(' ', 89) > 20 ? shop.lastIndexOf(' ', 89) : 89).trimEnd()}…` : shop.slice(0, 20 + pause)
  }
  const said = new Set(nameWords(name))
  return [name, ...variant.split(' · ').filter((v) => v && !nameWords(v).every((w) => said.has(w)))].join(' · ')
}

const num = (v: unknown): number | undefined => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\s*\d{1,9}(?:[.,]\d{1,4})?\s*$/.test(v) ? Number(v.replace(',', '.')) : NaN
  return Number.isFinite(n) ? n : undefined
}

/** Its stars, brought to five whatever the shop counts to. */
function stars(node: LdNode | undefined): Pick<OfferSnapshot, 'rating' | 'ratings'> {
  const r = entries(node?.aggregateRating).find(record)
  const value = num(r?.ratingValue)
  const best = num(r?.bestRating) ?? 5
  if (value === undefined || value <= 0 || best <= 0 || value > best) return {}
  const ratings = num(r?.ratingCount) ?? num(r?.reviewCount)
  return { rating: Math.round((value / best) * 50) / 10, ...(ratings && Number.isInteger(ratings) ? { ratings } : {}) }
}

/** The kinds of price a shop publishes to be struck out beside the one it asks. */
const STRUCK = /(?:ListPrice|StrikethroughPrice|MSRP|SRP|RegularPrice)$/i

/** Selects the entity and its offer independently. A product family or a marketplace may list both siblings and other shops. */
export function productFacts(nodes: LdNode[], base: string): ProductFacts | 'listing' | undefined {
  const ids = new Map<string, LdNode>()
  for (const node of nodes) {
    const id = absolute(str(node['@id']), base)
    if (id) ids.set(id, node)
  }
  function resolve(value: unknown): LdNode | undefined {
    if (!record(value)) return undefined
    const id = absolute(str(value['@id']), base)
    return !value['@type'] && id ? ids.get(id) ?? value : value
  }
  if (nodes.some(n => hasType(n, 'collectionpage') || hasType(n, 'searchresultspage'))) return 'listing'
  const groups = nodes.filter(n => hasType(n, 'productgroup'))
  const products = new Set(nodes.filter(n => hasType(n, 'product')))
  const family = new Map<LdNode, LdNode>()
  for (const group of groups) {
    for (const entry of entries(group.hasVariant)) {
      const variant = resolve(entry)
      if (variant && hasType(variant, 'product')) { products.add(variant); family.set(variant, group) }
    }
  }

  function pageAddress(raw: unknown) {
    const url = absolute(str(raw), base)
    if (!url) return undefined
    const u = new URL(url)
    // Some shops publish the same product with a www page and an apex offer.
    // Never discard a variant in the path, query or fragment.
    if (u.protocol === 'https:' && !u.port && /^www\.[^.]+\..+/i.test(u.hostname)) u.hostname = u.hostname.slice(4)
    u.searchParams.sort()
    return u.href
  }
  const here = pageAddress(base)
  const familyAddress = here?.split(/[?#]/)[0]
  const mainProducts = new Set<LdNode>()
  for (const page of nodes.filter(n => hasType(n, 'webpage'))) {
    const pageURL = page.url ? pageAddress(page.url) : pageAddress(page['@id'])?.split('#')[0]
    if (pageURL && pageURL !== here && pageURL !== familyAddress) continue
    for (const entry of entries(page.mainEntity)) {
      const main = resolve(entry)
      if (main && hasType(main, 'product')) { mainProducts.add(main); products.add(main) }
    }
  }
  const offers = (node: LdNode) => entries(node.offers).map(resolve).filter((n): n is LdNode => !!n && hasType(n, 'offer'))
  const viaOffer = [...products].filter(n =>
    (!n.url || pageAddress(n.url) === here || pageAddress(n.url) === familyAddress) && offers(n).some(o => pageAddress(o.url) === here))
  const exact = viaOffer.length ? viaOffer : [...products].filter(n => n.url && pageAddress(n.url) === here)
  if (!products.size && !groups.length) return undefined
  const main = mainProducts.size === 1 ? [...mainProducts][0] : undefined
  const sole = products.size === 1 ? [...products][0] : undefined
  let variant = exact.length === 1 ? exact[0] : undefined
  if (!exact.length) {
    if (main && (!main.url || pageAddress(main.url) === here)) variant = main
    else if (!groups.length && sole && !sole.url) variant = sole
  }
  if (!variant && !groups.length) return 'listing'
  const name = str(variant?.name) ?? str(groups.length === 1 ? groups[0]?.name : undefined)
  const result: ProductFacts = name ? { title: plainText(name, PRODUCT.title) } : {}
  if (!variant) return result
  const description = str(variant.description)
  if (description) result.description = plainText(description.slice(0, 4000).replace(/<[^>]*>/g, ' '), PRODUCT.description)
  // Shops often give every capacity the same name and publish the distinction as a variant property.
  const attributes = [variant.size, variant.color, variant.material, variant.pattern].flatMap(v =>
    entries(v).map(x => str(x) ?? (record(x) ? str(x.name) : undefined)).filter((x): x is string => !!x))
  for (const p of entries(variant.additionalProperty).filter(record)) {
    if (hasType(p, 'propertyvalue') && /^(?:capacity|storage|memory|capacidad|almacenamiento|memoria)$/i.test(str(p.name) ?? '')) {
      const size = str(p.value) ?? (typeof p.value === 'number' ? String(p.value) : '')
      if (size) attributes.push([size, str(p.unitText)].filter(Boolean).join(' '))
    }
  }
  const sku = str(variant.sku)
  if (!attributes.length && sku && (groups.length || variant.isVariantOf || products.size > 1)) attributes.push(sku)
  const distinction = [...new Set(attributes.slice(0, 8).map(v => plainText(v, 48)).filter(Boolean))].join(' · ')
  if (distinction) result.variant = plainText(distinction, PRODUCT.variant)
  const photos = new Set<string>()
  for (const value of entries(variant.image)) {
    const address = absolute(str(value) ?? (record(value) ? str(value.contentUrl) ?? str(value.url) : undefined), base)
    if (address && photos.size < PRODUCT.photos) photos.add(address)
  }
  if (photos.size) result.photos = [...photos]
  const own = stars(variant)
  Object.assign(result, own.rating ? own : stars(family.get(variant) ?? resolve(variant.isVariantOf)))

  const all = offers(variant)
  const linked = all.filter(o => pageAddress(o.url) === here)
  const offer = linked.length === 1 ? linked[0] : all.length === 1 && !all[0]!.url ? all[0] : undefined
  if (!offer) return { ...result, ...(all.length ? {} : several(entries(variant.offers).map(resolve))) }
  const seller = resolve(offer.seller)
  const sellerName = str(seller?.name) ?? str(offer.seller)
  if (sellerName) result.seller = plainText(sellerName, PRODUCT.seller)
  const availability = stockState(str(offer.availability)?.replace(/^https?:\/\/schema\.org\//i, ''))
  if (availability) result.availability = availability
  const end = offer.priceValidUntil
  if (end !== undefined && offerDeadline(end) === undefined) return result
  if (typeof end === 'string') result.priceValidUntil = end
  // Some shops write the amount in the offer, others in the prices it is made of, one of them the struck one.
  const parts = entries(offer.priceSpecification).filter(record)
  const amount = (p: LdNode | undefined) => p && priced(p.price, p.priceCurrency ?? offer.priceCurrency)
  const price = priced(offer.price, offer.priceCurrency) ?? amount(parts.find(p => !p.priceType))
  if (price) result.price = price
  const was = amount(parts.find(p => STRUCK.test(str(p.priceType) ?? '')))
  if (was) result.priceWas = was
  return result
}

/** One thing offered by several sellers at once: from what it can be had, or its price when all ask the same. */
function several(offers: (LdNode | undefined)[]): Pick<OfferSnapshot, 'price' | 'priceFrom'> {
  const range = offers.length === 1 && offers[0] && hasType(offers[0], 'aggregateoffer') ? offers[0] : undefined
  const low = range && priced(range.lowPrice, range.priceCurrency)
  if (!low) return {}
  const high = priced(range.highPrice, range.priceCurrency)
  return high && Number.parseFloat(high) === Number.parseFloat(low) ? { price: low } : { price: low, priceFrom: true }
}
