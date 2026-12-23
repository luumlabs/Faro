/*
 * A page with the shape Amazon gives its own (invented thing, prices and pictures): each fact in the part that holds
 * it there, the second offer of a book after the first, and the struck prices of what others advertise further down.
 */
export interface Listing {
  name?: string
  /** As it is written for a screen reader: «US$56.00», «187,60&nbsp;&euro;». */
  price?: string
  was?: string
  /** A used copy, sold beside the new one. */
  used?: string
  stars?: string
  reviews?: string
  /** The words of its stock and how they are coloured. */
  stock?: [words: string, look: 'success' | 'price' | 'base']
  gone?: boolean
  basket?: boolean
  seller?: string
  photos?: (string | null)[]
  chosen?: Record<string, string>
  points?: string[]
}

const part = (id: string, inside: string, row = '') => `<div id="${id}" class="celwidget" data-feature-name="${id.replace('_feature_div', '')}" data-csa-c-slot-id="${row || id}">${inside}</div>`
const amount = (s: string, more = '') => `<span class="a-price"${more}><span class="a-offscreen">${s}</span><span aria-hidden="true">${s}</span></span>`

export function amazonPage(l: Listing): string {
  const offer = (price: string, row: string) => part('corePrice_feature_div', amount(price), row)
  const shown = (price: string, was?: string) => part('corePriceDisplay_desktop_feature_div',
    `<style>.savings{color:#c00}</style><span id="apex-pricetopay-accessibility-label" class="aok-offscreen"> ${price} con 38 porcentaje de ahorro </span>${amount(' ')}` +
    (was ? `<span class="apex-basisprice-label">Precio recomendado:</span>${amount(was, ' data-a-size="s" data-a-strike="true" data-a-color="secondary"')}` : ''))
  const stock = l.stock ?? (l.basket ? ['', 'base'] : undefined)
  return `<!doctype html><html><head><title>Tienda: ${l.name ?? ''}: Hogar</title><meta name="description" content="Tienda: ${l.name ?? ''}: Hogar"></head><body>
${l.price ? offer(l.price, 'newAccordionRow_0') : part('corePrice_feature_div', '<div></div>')}
${l.gone ? '<div id="outOfStock" class="a-box">No disponible por el momento.</div>' : ''}
${stock ? `<div id="availability" class="a-section"> <span class="a-size-medium a-color-${stock[1]} primary-availability-message"> ${stock[0]} </span></div>` : ''}
${l.basket ? '<input id="add-to-cart-button" type="submit" value="Comprar">' : ''}
${l.seller ? part('merchantInfoFeature_feature_div', `<span class="a-color-tertiary">Vendido por</span><span class="a-size-small offer-display-feature-text-message">${l.seller}</span>`) : ''}
${l.used ? `${offer(l.used, 'usedAccordionRow')}<input type="hidden" name="items[0.base][customerVisiblePrice][amount]" value="25.2"><div id="availability"><span class="a-color-price primary-availability-message">Solo queda(n) 1 en stock.</span></div>` : ''}
<script>var data = {'colorImages': { 'initial': [${(l.photos ?? []).map((id, i) => `{"hiRes":${id ? `"https://m.media-amazon.com/images/I/${id}._AC_SL1500_.jpg"` : 'null'},"thumb":"https://m.media-amazon.com/images/I/t${i}._AC_US40_.jpg","large":"https://m.media-amazon.com/images/I/g${i}._AC_.jpg","main":{"https://m.media-amazon.com/images/I/g${i}._AC_SX679_.jpg":[1,1]},"variant":"${i ? `PT0${i}` : 'MAIN'}"}`).join(',')}]},'colorToAsin': {'initial': {}}}</script>
${l.name ? `<h1 id="title"><span id="productTitle" class="a-size-large"> ${l.name} </span></h1>` : ''}
${l.stars ? `<span id="acrPopover" class="reviews" title="${l.stars}"><i></i></span><span id="acrCustomerReviewText" aria-label="${l.reviews ?? ''}">(…)</span>` : ''}
${l.price ? shown(l.price, l.was) : ''}
${Object.entries(l.chosen ?? {}).map(([k, v]) => `<span id="inline-twister-expanded-dimension-text-${k}" class="a-text-bold"> ${v} </span>`).join('')}
${l.points ? `<div id="feature-bullets"><h1> Sobre este artículo </h1><ul>${l.points.map((p) => `<li class="a-spacing-mini"><span class="a-list-item"> ${p} </span></li>`).join('')}<li class="aok-hidden"><span class="a-list-item">Escondido</span></li></ul><ul><li>Otra lista</li></ul></div>` : ''}
${part('sims-consolidated-1_feature_div', amount('US$9.99', ' data-a-strike="true"'))}
</body></html>`
}
