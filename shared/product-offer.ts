/** Availability as published by a shop on the page that the product card opens. */
export const stockStates = ['InStock', 'OutOfStock', 'SoldOut', 'PreOrder', 'PreSale', 'BackOrder', 'Discontinued', 'LimitedAvailability', 'OnlineOnly', 'InStoreOnly', 'Reserved', 'MadeToOrder'] as const
export type StockState = typeof stockStates[number]
export function stockState(value: unknown): StockState | undefined {
  return stockStates.find(state => value === state)
}

/** A calendar day remains valid through the end of that day (UTC when the shop gives no time zone). */
export function offerDeadline(value: unknown): number | undefined {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined
  const start = Date.parse(value + 'T00:00:00Z')
  return Number.isFinite(start) && new Date(start).toISOString().startsWith(value) ? start + 86400000 : undefined
}

/** An amount as it is kept everywhere: «248.00 USD». */
export const PRICE = /^(\d{1,14}(?:\.\d{1,8})?) ([A-Z]{3})$/

export interface OfferSnapshot {
  price?: string
  /** The price is the lowest of several offers for the same thing. */
  priceFrom?: true
  /** The amount the shop strikes out beside its price: higher, and in the same currency. */
  priceWas?: string
  availability?: StockState
  priceValidUntil?: string
  offerReadAt?: string
  seller?: string
  /** Its stars, out of five, and how many people gave them. */
  rating?: number
  ratings?: number
}

/**
 * What a shop's page said of an offer, checked again wherever it is read from (a thread, a file, a message): each figure
 * in its exact shape, or left out. The seller is a page's words: whoever reads them cleans them.
 */
export function readOffer(o: Record<string, unknown>): Omit<OfferSnapshot, 'seller'> {
  const out: Omit<OfferSnapshot, 'seller'> = {}
  const price = typeof o.price === 'string' ? PRICE.exec(o.price) : null
  if (price) {
    out.price = price[0]
    if (o.priceFrom === true) out.priceFrom = true
    const was = typeof o.priceWas === 'string' ? PRICE.exec(o.priceWas) : null
    if (was && was[2] === price[2] && Number(was[1]) > Number(price[1])) out.priceWas = was[0]
  }
  const availability = stockState(o.availability)
  if (availability) out.availability = availability
  if (typeof o.priceValidUntil === 'string' && offerDeadline(o.priceValidUntil)) out.priceValidUntil = o.priceValidUntil
  if (typeof o.offerReadAt === 'string' && /^\d{4}-\d\d-\d\dT/.test(o.offerReadAt) && Number.isFinite(Date.parse(o.offerReadAt))) out.offerReadAt = o.offerReadAt
  if (typeof o.rating === 'number' && o.rating > 0 && o.rating <= 5) {
    out.rating = Math.round(o.rating * 10) / 10
    if (Number.isSafeInteger(o.ratings) && (o.ratings as number) > 0) out.ratings = o.ratings as number
  }
  return out
}

/** How much less than the struck amount it costs, in whole per cent; undefined when it is not worth saying (under 3). */
export function discount(o: Pick<OfferSnapshot, 'price' | 'priceWas'>): number | undefined {
  if (!o.price || !o.priceWas) return undefined
  const less = Math.round((1 - parseFloat(o.price) / parseFloat(o.priceWas)) * 100)
  return less >= 3 ? less : undefined
}
