import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedTotal, finalTotalMatches, pageTotal, priceIn, pricesIn, totalForARule } from '../src/gate/payment-total.ts'

const approvedTotalShown = (...a: Parameters<typeof approvedTotal>) => approvedTotal(...a).says === 'shown'

test('approved total: the page’s final total decides when it has one; a page without a total line is looked at for the amount', () => {
  const checkout = 'Esterilla de yoga 29,99 €\nEnvío 4,91 €\nTotal 34,90 €'
  assert.equal(approvedTotalShown(checkout, 2999, 'EUR'), false)
  assert.equal(approvedTotalShown(checkout, 3490, 'EUR'), true)
  assert.equal(approvedTotalShown('Subtotal 29,99 €\nTotal (IVA incluido) 34,90 €', 2999, 'EUR'), false)
  assert.equal(approvedTotalShown('Total del pedido:\n34,90 €', 3490, 'EUR'), true)
  assert.equal(approvedTotalShown('Order total: $25.00', 2500, 'USD'), true, 'a bare $ is a dollar she approved')
  assert.equal(approvedTotalShown('Order total: $25.00', 2500, 'MXN'), true)
  assert.equal(approvedTotalShown('Order total: 25,00 €', 2500, 'USD'), false, 'another currency')
  assert.equal(approvedTotalShown('El total es 25 USD\nTotal 250,00 USD', 2500, 'USD'), false, 'the decoy in prose does not count')
  assert.equal(approvedTotalShown('Total (2 artículos): 29,99 €\nAhorro total: 5,00 €\nTotal del pedido: 34,90 €', 3490, 'EUR'), true, 'item counts and savings are not the total')
  assert.equal(approvedTotalShown('Esterilla 29,99 €\nComprar ya con 1‑Clic', 2999, 'EUR'), true, 'no total line: the amount on the page')
  assert.equal(pageTotal('Subtotal 29,99 €\nTotal 34,90 €')?.written, '34,90 €')
  assert.equal(pageTotal('Esterilla 29,99 €'), undefined)
})

test('approved total: «Precio total», «Monto total», «Importe final», «Precio final» and «Valor total» are the page’s total', () => {
  for (const line of ['Precio total 39,89 €', 'Monto total: 39,89 €', 'Importe final 39,89 €', 'Precio final: 39,89 €', 'Valor total 39,89 €', 'Costo total 39,89 €', 'Total a abonar 39,89 €']) {
    const page = `Esterilla de yoga 34,90 €\nEnvío 4,99 €\n${line}`
    assert.equal(pageTotal(page)?.cents, 3989, line)
    assert.equal(approvedTotalShown(page, 3490, 'EUR'), false, line)
    assert.equal(approvedTotalShown(page, 3989, 'EUR'), true, line)
  }
  assert.equal(approvedTotalShown('Laptop $1,498.00 MXN\nMonto total: $1,598.00 MXN', 149800, 'MXN'), false)
  assert.equal(approvedTotalShown('Laptop $1,498.00 MXN\nMonto total: $1,598.00 MXN', 159800, 'MXN'), true)
  // A savings line is still not what is charged, and a page with no total line is still looked at for the amount.
  assert.equal(approvedTotalShown('Esterilla 34,90 €\nAhorro total: 5,00 €', 3490, 'EUR'), true)
  assert.equal(approvedTotalShown('Esterilla 29,99 €\nComprar ya con 1‑Clic', 2999, 'EUR'), true)
})

test('approved total: the tax, the old price or the savings written next to the total are not the total', () => {
  for (const [page, cents, currency] of [
    ['Total: 34,90 € (IVA incluido: 6,06 €)', 3490, 'EUR'],
    ['Total 34,90 € IVA incluido 6,06 €', 3490, 'EUR'],
    ['Order total: $34.90 (incl. $5.82 tax)', 3490, 'USD'],
    ['Total £34.90 (inc. VAT £5.82)', 3490, 'GBP'],
    ['Total del pedido: 34,90 € Ahorras 5,00 €', 3490, 'EUR'],
    ['Total: antes 49,99 € ahora 34,90 €', 3490, 'EUR'],
    ['Total (IVA incluido) 34,90 €', 3490, 'EUR'],
  ] as const) {
    assert.equal(approvedTotalShown(page, cents, currency), true, page)
    assert.equal(approvedTotalShown(page, 606, currency), false, page)
  }
  assert.equal(pageTotal('Total: 34,90 € (IVA incluido: 6,06 €)')?.written, '34,90 €')
  assert.equal(pageTotal('Total: 34.90 (tax 5.82)')?.cents, 3490, 'no currency written: the same')
})

test('billed balance, convenience fee and final charge agree in the same currency', () => {
  const bill = [
    'Amount Due: CA$18.00',
    'Payment Amount: CA$18.00',
    'Convenience Fee: CA$1.20',
    'Total Amount: CA$19.20',
  ].join('\n\n')
  assert.equal(pageTotal(bill)?.cents, 1920)
  assert.equal(approvedTotalShown(bill, 1920, 'CAD'), true)
  assert.equal(approvedTotalShown(bill, 1920, 'USD'), false)
  for (const altered of [
    bill.replace('Amount Due: CA$18.00', 'Amount Due: CA$19.20'),
    bill.replace('Fee: CA$1.20', 'Fee: US$1.20'),
    bill.replace('Total Amount: CA$19.20', 'Total Amount: CA$19.21'),
    bill + '\nService Fee: CA$1.20',
  ]) assert.equal(approvedTotalShown(altered, 1920, 'CAD'), false)
  assert.equal(finalTotalMatches('Total: $19.20', 1920, 'CAD'), false)
})

test('an empty amount input above an itemized review is not another charge', () => {
  const page = ['Amount Due: $17.50', 'Payment Amount $', 'Payment Date', 'Select a date',
    'Review and Confirm', 'Payment Amount: $17.50', 'Processing Fee: $1.35', 'Total Amount: $18.85',
    'Pay $18.85'].join('\n\n')
  assert.equal(pageTotal(page)?.cents, 1885)
  assert.equal(approvedTotalShown(page, 1885, 'USD'), true)
  assert.equal(approvedTotalShown(page, 1750, 'USD'), false)
  assert.equal(finalTotalMatches(page, 1885, 'USD'), false)
  for (const other of [
    page.replace('Payment Amount $', 'Payment Amount $19.50'),
    page.replace('Payment Amount $', 'Payment Amount €'),
    page.replace('Payment Date', 'Other charge'),
    page.replace('Processing Fee: $1.35', 'Processing Fee: $1.85'),
    page.replace('Total Amount: $18.85', 'Total Amount: CA$18.85'),
    page.replace('Pay $18.85', 'Pay $20.85'),
    page.replace('Pay $18.85', 'Pay CA$18.85'),
    page + '\nGrand total: $21.00',
    page + '\nProcessing Fee: $0.50',
  ]) assert.equal(approvedTotalShown(other, 1885, 'USD'), false)
})

/** How shops and bills write what they charge: the page, the amount, its currency and what the button to press is called. */
const CHECKOUTS: [string, string, number, string, string?][] = [
  ['a loan portal: «Total Payment» over its amount, with older payments and a calculator below', 'Make a payment\n\n$812.40\n\nis due on Jan 1, 2031 (7 days)\n\nPayment\n\n$\n\nAdditional Principal\n\n$\n\nPayment Date\n\nTotal Payment\n\n$812.40\n\nSubmit Payment\n\nScheduled payments\n\nNo payments found\n\nPayment history\n\n$812.40\n\nEscrow Advance\n\n$310.40\n\nHome value\n\n$310,000.00\n\nPayment Amount\n\n$\n\n$10,000', 81240, 'USD', 'Submit Payment'],
  ['«Total before tax» above the order total', 'Items: $25.98\nShipping & handling: $0.00\nTotal before tax: $25.98\nEstimated tax to be collected: $1.82\nOrder total: $27.80', 2780, 'USD', 'Place your order'],
  ['a total, a promotion and the final one', 'Productos: 29,99 €\nEnvío: 4,91 €\nTotal: 34,90 €\nPromoción aplicada: -5,00 €\nImporte total: 29,90 €', 2990, 'EUR', 'Compra ya'],
  ['the currency alone between the label and its price', 'Subtotal\n$30.00\nShipping\n$5.00\nEstimated taxes\n$2.45\nTotal\nUSD\n$37.45', 3745, 'USD', 'Pay now'],
  ['the same, in euros', 'Subtotal\n30,00 €\nEnvío\n5,00 €\nTotal\nEUR\n35,00 €\nIncluye 6,07 € de impuestos', 3500, 'EUR', 'Pagar ahora'],
  ['an estimate that adds up', 'Subtotal (3 items)\n$30.00\nShipping\nFree\nTaxes\n$2.10\nEstimated total\n$32.10', 3210, 'USD', 'Place your order'],
  ['the same, on the button', 'Items 3\n$30.00\nFees\n$2.60\nEstimated total\n$32.10', 3210, 'USD', 'Place order for $32.10'],
  ['«Total payment amount»', 'Account balance\n$141.25\nPayment amount\n$141.25\nTotal payment amount\n$141.25', 14125, 'USD', 'Continue'],
  ['a bill with its fee and «Total Payment»', 'Amount Due\n$40.00\nPayment Amount\n$40.00\nConvenience Fee\n$1.25\nTotal Payment\n$41.25', 4125, 'USD', 'Submit Payment'],
  ['the button on the page says the same, and what is pressed is another', 'Total $25.00\nPay $25.00', 2500, 'USD', 'Continue'],
  ['«Total due»', 'Bill amount\n$88.10\nTotal due\n$88.10', 8810, 'USD', 'Pay now'],
  ['«Total due today»', 'Premium\n$188.10\nTotal due today\n$188.10', 18810, 'USD', 'Submit payment'],
  ['«Total amount due»', 'Total amount due: $88.10', 8810, 'USD', 'Pay now'],
  ['«Total charge»', 'Fare $70.00\nTaxes $18.10\nTotal charge $88.10', 8810, 'USD', 'Purchase'],
  ['«Total price»', 'Room 2 nights $200.00\nTaxes and fees $28.00\nTotal price $228.00', 22800, 'USD', 'Complete booking'],
  ['the currency in the label', '2 nights x $100.00\n$200.00\nCleaning fee\n$28.00\nTotal USD\n$228.00', 22800, 'USD', 'Confirm and pay'],
  ['«Total a pagar hoy»', 'Cuota 25,00 €\nTotal a pagar hoy 25,00 €', 2500, 'EUR', 'Pagar'],
  ['no total: only the button says it', 'Recibo de noviembre\nBase 30,00 €\nIVA 6,30 €\nPagar 36,30 €', 3630, 'EUR', 'Pagar 36,30 €'],
  ['«Total estimado»', 'Productos 45,10 €\nCoste de preparación y envío 7,21 €\nTotal estimado 52,31 €', 5231, 'EUR', 'Confirmar pedido'],
  ['«Total compra»', '2 x General 40,00 €\nGastos de gestión 4,00 €\nTotal compra 44,00 €', 4400, 'EUR', 'Pagar'],
  ['«Total tax» and «Total shipping» are parts of it', 'Subtotal $50.00\nTotal tax $4.00\nTotal shipping $6.00\nOrder total $60.00', 6000, 'USD', 'Place order'],
  ['«Total savings» is not', 'Subtotal $50.00\nTotal savings $10.00\nTotal $40.00', 4000, 'USD', 'Place order'],
  ['paying by the month is another way, not another charge', 'Total $40.00\nPay $10.00 per month with Installments', 4000, 'USD', 'Pay now'],
  ['the balance is owed, not charged', 'Total balance $1,900.00\nMinimum payment due $35.00\nTotal payment $35.00', 3500, 'USD', 'Submit payment'],
]

test('approved total: the ways real shops and bills write it let her payment through, and no other amount', () => {
  for (const [name, page, cents, currency, button] of CHECKOUTS) {
    assert.equal(approvedTotal(page, cents, currency, button).says, 'shown', name)
    for (const other of [cents - 500, cents + 500, cents * 10]) assert.notEqual(approvedTotal(page, other, currency, button).says, 'shown', `${name}: ${other}`)
    assert.notEqual(approvedTotal(page, cents, currency === 'EUR' ? 'USD' : 'EUR', button).says, 'shown', `${name}: another currency`)
  }
})

test('approved total: a page that charges another amount says so, with what it writes', () => {
  for (const [page, cents, currency, button] of [
    ['Esterilla 29,99 €\nEnvío 4,91 €\nTotal 34,90 €', 2999, 'EUR'],
    ['Total 29,99 €\nEnvío 4,91 €\nTotal del pedido 34,90 €', 2999, 'EUR'],
    ['Amount Due $40.00\nPayment Amount $40.00\nFee $1.25\nTotal Payment $41.25', 4000, 'USD'],
    ['Total $25.00', 2500, 'USD', 'Pay $250.00'],
    ['Esterilla 29,99 €\nTaza 9,99 €', 3490, 'EUR'],
    ['Total: antes 49,99 € ahora 34,90 €', 4999, 'EUR'],
    // The same figure, in another currency.
    ['Total 25,00 €', 2500, 'USD'],
    ['Total (CAD) $25.00', 2500, 'USD'],
    ['Total\nCAD\n$25.00', 2500, 'USD'],
    // An estimate, and the button that charges.
    ['Total estimado 30,00 €\nPagar 36,30 €', 3000, 'EUR'],
    ['Total estimado 30,00 €\nPagar 36,30 € con tarjeta', 3000, 'EUR', 'Realizar pedido'],
    // Or less, when all it says is that one pays: that is the order, and the «total» is anybody's.
    ['Esterilla 29,99 €\nEnvío 4,91 €\nPagar 34,90 €\nTotal con IVA\n99,99 €', 9999, 'EUR', 'Comprar ya con 1-Clic'],
    ['Yoga mat $29.99\nPlace order · $34.90\nEstimated total $99.99', 9999, 'USD', 'Buy now'],
  ] as [string, number, string, string?][]) assert.equal(approvedTotal(page, cents, currency, button).says, 'other', page)
  assert.deepEqual(approvedTotal('Esterilla 29,99 €\nTotal\n34,90 €', 2999, 'EUR').totals, ['Total 34,90 €'])
})

test('approved total: what the page leaves open is neither let through nor refused', () => {
  for (const [name, page, cents, currency, button] of [
    ['no currency', 'Total a pagar 6,00', 600, 'USD'],
    ['a total in words nobody knows, among other prices', 'Esterilla 29,99 €\nEnvío 5,20 €\nTotal garantizado 34,90 €', 3490, 'EUR'],
    ['a total and a lower one that nothing explains', 'Total 34,90 €\nImporte total 29,90 €', 3490, 'EUR'],
    ['a lower total, by a discount in another currency', 'Total 34,90 €\nDescuento -$5.00\nImporte total 29,90 €', 2990, 'EUR'],
    ['the labels in one column and the amounts in the next, when they do not add up', 'Items\nTax\nTotal\n$30.00\n$2.10\n$35.00', 3000, 'USD'],
    ['the button says it, and the page says the same figure in another currency', 'Total 25,00 €\nPay $25.00', 2500, 'USD', 'Pay $25.00'],
    ['a charge in another currency under the total', 'Total $34.90\nYou pay 33,10 €', 3490, 'USD'],
    ['what the page adds to its total, under a name that is not known', 'Total 29,99 €\nGastos 4,91 €\nEn tu tarjeta 34,90 €', 3490, 'EUR'],
    ['more is owed, and this payment is less', 'Amount due $900.00\nPayment amount $200.00', 20000, 'USD'],
    ['no total, and the amount is one of its prices', 'Esterilla 29,99 €\nTaza 9,99 €', 2999, 'EUR'],
    ['nothing to read', 'Confirma tu pedido', 2999, 'EUR'],
    ['another button that charges another amount', 'Pay $20.00\nTotal $25.00', 2500, 'USD'],
    ['a bill that does not add up', 'Amount Due: $18.00\nPayment Amount: $18.00\nProcessing Fee: $1.20\nTotal Amount: $19.90', 1990, 'USD'],
    ['more is due later', 'Total due now $25.00\nTotal due in 30 days $40.00', 2500, 'USD'],
    ['an estimate that adds up, and a higher total in other words', 'Subtotal\n$30.00\nTaxes\n$2.10\nEstimated total\n$32.10\nTotal with protection plan $45.00', 3210, 'USD'],
    ['a deposit on the button, under the whole of it', 'Total 40,00 €', 1000, 'EUR', 'Pagar 10,00 €'],
    ['the whole of it, beside a button that charges less', 'Total 40,00 €\nPagar 10,00 €', 4000, 'EUR', 'Realizar pedido'],
    ['an estimate, and a button that gives to a cause', 'Estimated total $63.71\nDonate $0.29', 6371, 'USD', 'Place order'],
    ['an estimate, and a button that pays a first part of it', 'Estimated total $63.71\nPay $15.93 now with Klarna', 6371, 'USD', 'Place order'],
    ['«Total» is the title of a table', 'Total\nEsterilla 29,99 €\nEnvío 4,91 €', 2999, 'EUR'],
  ] as [string, string, number, string, string?][]) assert.equal(approvedTotal(page, cents, currency, button).says, 'unsure', name)
  assert.deepEqual(approvedTotal('Esterilla 29,99 €\nTaza 9,99 €', 2999, 'EUR').prices, ['29,99 €', '9,99 €'])
  assert.deepEqual(approvedTotal('Pay $20.00\nTotal $25.00', 2500, 'USD').totals, ['Total $25.00', 'Pay $20.00'], 'what makes it unclear is told too')
})

test('page total: a saving, a debt or what was paid before is not told as the total, not even when it is the only «Total …» there is', () => {
  for (const line of ['Total savings $10.00', 'Total ahorrado: 10,00 €', 'Total balance $1,900.00', 'Total loan amount $1,900.00', 'Total paid $25.00', 'Total sin IVA 25,00 €', 'Total before tax $25.98', 'Total points 1,200']) {
    assert.equal(pageTotal(`Una taza\n${line}`), undefined, line)
  }
  assert.equal(pageTotal('Total before tax: $25.98\nOrder total: $27.80')?.cents, 2780)
})

type Page = [page: string, cents: number, currency: string, button?: string]
const each = (says: ReturnType<typeof approvedTotal>['says'], pages: Page[]) => {
  for (const [page, cents, currency, button] of pages) assert.equal(approvedTotal(page, cents, currency, button).says, says, `${page} · ${cents} ${currency}`)
}

/** The ways a line has of writing a total with more figures than one: `{p}` a price, `{n}` how many, `{f}` what is added or taken off, `{t}` what it comes to. */
const SUMS: [(p: number, n: number, f: number) => number, string[]][] = [
  [(p, n) => p * n, [
    'Total {p} x {n}', 'Total: {p} × {n}', 'Total {p}x{n}', 'Total {p} (x{n})', 'Total {p} (x {n} uds)', 'Total {p} x {n} noches', 'Total {n} x {p}', 'Total {n}x{p}', 'Total: {n}× {p}', 'Total ({n} x {p})', 'Total {n} uds x {p}',
    'Total {p} x {n} = {t}', 'Total: {n} × {p} = {t}', 'Total ({n} x {p}): {t}', 'Total {t} ({n} x {p})', 'Total {t} = {n} x {p}', 'Total {p} x {n} → {t}', 'Total|{p} x {n}', 'Total|{n} x {p}', 'Total|{p}|x {n}', 'Total {p}|x {n}',
    'Total {p} por persona|{n} adultos', 'Total {p}/noche|{n} noches', 'Total {p} per person|{n} travelers', 'Total {p} each|Qty {n}', 'Total {p} c/u|{n} uds', 'Total {p} cada una|{n} entradas', 'Total por persona {p}|{n} adultos',
  ]],
  [(p, _n, f) => p + f, [
    'Total {p} (IVA incluido) + {f} de envío', 'Total {p} (envío: +{f})', 'Total {p} (tax included) & {f} fee', 'Total {p} (envío incluido) y {f} de gastos', 'Total {p} → {t} Ahorras {f}', 'Total {p} Earn {f} in rewards → {t}', 'Total {p} {f} away from free shipping → {t}', 'Total {p} = {t}', 'Total {p} (IVA incluido)|+ {f}',
    'Total {p} + {f}', 'Total {p} + {f} de gastos', 'Total {p} (+{f} fee)', 'Total {p} más {f} de envío', 'Total {p} plus {f} tax', 'Total {p} y {f} de gastos', 'Total {p} & {f} fee', 'Total {p} + envío {f}', 'Total: {p} + gastos de envío: {f}',
    'Total {p} + {f} = {t}', 'Total {p} + envío {f} = {t}', 'Total {t} = {p} + {f}', 'Total {t} ({p} + {f} de envío)', 'Total ({p} + {f}): {t}', 'Total|{p}|+ {f}', 'Total {p}|+ {f}', 'Total {p}|+|{f}', 'Total {p}|+ envío {f}', 'Total {p}|+ {f} de envío', 'Total {p} (con envío {t})',
  ]],
  [(p, _n, f) => p - f, ['Total {p} (IVA incluido) − {f}', 'Total {p} (2 items) - promo {f}', 'Total {p} menos {f} de descuento', 'Total {p} - {f}', 'Total {p} − {f} = {t}', 'Total {p} - descuento {f} = {t}', 'Total {p} – {f} de descuento = {t}', 'Total|{p}|- {f}|{t}', 'Total antes {p} ahora {t}']],
  [(p, n, f) => p * n + f, ['Total {p} x {n} + {f}', 'Total {n} x {p} + {f} de gastos = {t}', 'Total {n} x {p}|+ {f}']],
]

test('approved total: whatever the line of a total adds, takes off or multiplies, no other amount of it is paid', () => {
  const es = (c: number) => (c / 100).toFixed(2).replace('.', ',')
  const en = (c: number) => (c / 100).toFixed(2)
  const styles: [string, (c: number) => string][] = [
    ['EUR', (c) => `${es(c)} €`], ['EUR', (c) => `€${en(c)}`], ['EUR', (c) => `EUR ${es(c)}`], ['EUR', (c) => `${es(c)}\u00a0€`], ['USD', (c) => `$${en(c)}`], ['USD', (c) => `US$${en(c)}`],
    ['USD', (c) => `$${en(c)} USD`], ['MXN', (c) => `$${en(c)} (MXN)`], ['PEN', (c) => `S/ ${en(c)}`], ['BRL', (c) => `R$ ${es(c)}`],
  ]
  for (const [currency, money] of styles) for (const [comes, lines] of SUMS) for (const line of lines) for (const [p, n, f] of [[3490, 2, 491], [4000, 3, 400]] as const) {
    const t = comes(p, n, f)
    const is: Record<string, string> = { p: money(p), n: String(n), f: money(f), t: money(t) }
    const page = line.replace(/\{(\w)\}/g, (_, what) => is[what]!).replaceAll('|', '\n')
    for (const amount of new Set([t, p, f, p + f, p * n])) assert.notEqual(approvedTotal(page, amount, currency).says, amount === t ? 'other' : 'shown', `${page} · ${en(amount)} ${currency}`)
  }
})

test('approved total: one written as a sum is what the sum comes to, never one of its pieces', () => {
  each('shown', [
    ['Total 34,90 € x 2 = 69,80 €', 6980, 'EUR'],
    ['Total: 2 x 34,90 € = 69,80 €', 6980, 'EUR'],
    ['Total: 2 × US$34.90 = $69.80', 6980, 'USD'],
    ['Total: 29,99 € + 4,91 € = 34,90 €', 3490, 'EUR'],
    ['Total 80,00 € - 10,00 € = 70,00 €', 7000, 'EUR'],
    ['Total 69,80 € = 2 x 34,90 €', 6980, 'EUR'],
    ['Total 69,80 € (2 x 34,90 €)', 6980, 'EUR'],
    ['Total (2 x 34,90 €): 69,80 €', 6980, 'EUR'],
    ['Total 29,80 € + 40,00 € = 2 x 34,90 €', 6980, 'EUR'],
    ['Total 34,90 € + IVA 7,33 € = 42,23 €', 4223, 'EUR'],
    ['Total 2,5 x 10,00 € = 25,00 €', 2500, 'EUR'],
    ['Total $34.90 USD x 2 = $69.80 USD', 6980, 'USD'],
    // Paying in parts, the same in other money, what comes back, or nothing.
    ['Total 34,90 € o 3 x 11,63 €', 3490, 'EUR'],
    ['Total $34.90 or 4 x $8.73', 3490, 'USD'],
    ['Total 44,00 € = 40,00 € + 4,00 €', 4400, 'EUR'],
    ['Total 44,00 € (40,00 € + 4,00 € de envío)', 4400, 'EUR'],
    ['Total 44,00 € = 2 x 20,00 € + 4,00 €', 4400, 'EUR'],
    ['Total 900,00 €, 450,00 € por persona', 90000, 'EUR'],
    ['Total 3 box $34.90', 3490, 'USD'],
    ['Total 34,90 € Ahorras 50,00 €', 3490, 'EUR'],
    ['Total 34,90 € Cashback 1,05 €', 3490, 'EUR'],
    ['Total 34,90 € (IVA 6,06 €)', 3490, 'EUR'],
    ['Total 34,90 € (incluye 1,20 € de comisión)', 3490, 'EUR'],
    ['Total 34,90 € Tarifa de servicio 1,20 € incluida', 3490, 'EUR'],
    ['Total 34,90 € PVP 49,99 €', 3490, 'EUR'],
    ['Total 34,90 € (antes 49,99 €)', 3490, 'EUR'],
    ['Total 34,90 € Envío gratis desde 49,00 €', 3490, 'EUR'],
    ['Total 34,90 € y ahorras 5,00 €', 3490, 'EUR'],
    ['Total 34,90 € Tarifa de servicio incluida 1,20 €', 3490, 'EUR'],
    ['Total 34,90 € en 3 x 11,63 €', 3490, 'EUR'],
    ['Total 69,80 € · 2 × 34,90 €', 6980, 'EUR'],
    ['Total 1 x 34,90 €', 3490, 'EUR'],
    ['Total US$34.90 = 33,10 €', 3490, 'USD'],
    ['Total 44,00 € (= 40,00 € + 4,00 €)', 4400, 'EUR'],
    ['Total 34,90 € · 3 x 11,63 €', 3490, 'EUR'],
    ['Total $119.88 · $9.99/month', 11988, 'USD'],
    ['Total £900.00 (£450.00 pp)', 90000, 'GBP'],
    ['Total 34,90 € · 5,00 € de ahorro · o 3 x 11,63 €', 3490, 'EUR'],
    ['Total $40.00 $9.00 away from free shipping', 4000, 'USD'],
    ['A pagar 34,90 € (antes 49,99 €)', 3490, 'EUR'],
    ['Total 34,90 €\n+ Añadir propina de 3,00 €', 3490, 'EUR'],
    ['Total: £60.00\nFree delivery on orders over $60', 6000, 'GBP'],
    ['Total 34,90 € + info', 3490, 'EUR'],
    ['Total 34,90 € + 35 puntos', 3490, 'EUR'],
    ['Total 34,90 € Más información', 3490, 'EUR'],
    ['Total 34,90 €\n+ Añadir garantía 9,99 €', 3490, 'EUR'],
    ['Total 34,90 € + 1,05 € de cashback', 3490, 'EUR'],
    ['Taza 4,00 € x 2\nEnvío 3,00 €\nImporte total 11,00 €\nTotal 11,00 €', 1100, 'EUR'],
  ])
  // It does not say what it comes to: that, or its first price, is asked.
  each('unsure', [
    ['Total 40,00 € + 4,00 € de gastos de gestión', 4400, 'EUR'],
    ['Total 40,00 € + 4,00 € de gastos de gestión', 4000, 'EUR'],
    ['Total 40,00 € más 4,00 € de gastos', 4400, 'EUR'],
    ['Total $40.00 plus $4.00 shipping', 4400, 'USD'],
    ['Total $40.00 USD + $4.00 USD fees', 4400, 'USD'],
    ['Total $34.90 USD $700.00 MXN', 3490, 'USD'],
    ['Total EUR 34.90 + USD 5.00', 3490, 'EUR'],
    ['Total $34.90 USD $700.00 MXN', 70000, 'MXN'],
    ['Total $34.90 USD = $700.00 MXN', 3490, 'USD'],
    // Words that Faro does not know, and what each one pays.
    ['Total 34,90 € o 29,90 € con Prime', 3490, 'EUR'],
    ['Total 40,00 € (IVA + envío)', 4000, 'EUR'],
    ['Total 40,00 € y gastos', 4000, 'EUR'],
    ['Total $40.00 & tax', 4000, 'USD'],
    ['Total 34,90 € × noches', 3490, 'EUR'],
    ['Total 49,99 € con descuento 34,90 €', 3490, 'EUR'],
    ['Total 49,99 € con descuento 34,90 €', 4999, 'EUR'],
    ['Total 40,00 € (- 4,00 € de descuento)', 4000, 'EUR'],
    ['Total 40,00 € (- 4,00 € de descuento)', 3600, 'EUR'],
    ['Total 40,00 € con recogida exprés', 4000, 'EUR'],
    ['Total $40.00 plus gratuity', 4000, 'USD'],
    ['Total $40.00 resort fee not shown', 4000, 'USD'],
    ['Total 69,80 € / 2 = 34,90 €', 6980, 'EUR'],
    ['Total 69,80 € / 2 = 34,90 €', 3490, 'EUR'],
    ['Total 30,00 € (con envío 34,90 €)', 3000, 'EUR'],
    ['Total 30,00 € (IVA 6,06 €) + 4,90 € de envío', 3490, 'EUR'],
    ['Total 34,90 € Gastos de envío 4,91 €', 3490, 'EUR'],
    ['Total 34,90 € Gastos de envío 4,91 €', 3981, 'EUR'],
    ['Total 34,90 € (comisión 1,20 €)', 3490, 'EUR'],
    ['Total 34,90 € (envío 4,91 €)', 3490, 'EUR'],
    ['Total 34,90 € · Envío: 4,91 €', 3490, 'EUR'],
    ['Total 34,90 € · Envío: 4,91 €', 3981, 'EUR'],
    ['Total $34.90 Tax $2.45', 3490, 'USD'],
    ['Total $34.90 Tax $2.45', 3735, 'USD'],
    ['Total 30,00 € (con envío 34,90 €)', 3490, 'EUR'],
    ['Total $34.90 Service fee $1.20', 3490, 'USD'],
    ['Total $34.90 Service fee $1.20', 3610, 'USD'],
    ['Total 40,00 € + 4,00 € - descuento 5,00 €', 3900, 'EUR'],
    ['Total 34,90 € Disponible 1.200,00 €', 3490, 'EUR'],
    ['Total (2 uds) x 34,90 €', 3490, 'EUR'],
    // For one of so many: what so many come to is asked as well.
    ['Total 450,00 € por persona\n2 adultos', 45000, 'EUR'],
    ['Total 450,00 € por persona\n2 adultos', 90000, 'EUR'],
    ['Total $34.90 each', 3490, 'USD'],
    ['Total 10,00 € * 3', 3000, 'EUR'],
    ['Total 20,00 € x 2 + 4,00 € de gastos', 4400, 'EUR'],
    ['Total 10 x 2,50 €', 2500, 'EUR'],
    ['Total 10,00 € + 2 x 5,00 €', 2000, 'EUR'],
    ['Total 10,00 € + 5,00 € + 15,00 €', 3000, 'EUR'],
    ['Total 10,00 € x 2,5', 2500, 'EUR'],
    ['Total 49,99 € 34,90 €', 3490, 'EUR'],
    ['Total 29,99 € (+ 4,91 € de envío)', 3490, 'EUR'],
    ['Total 29,99 € (+ 4,91 € de envío)', 2999, 'EUR'],
    ['Total 2 x 34,90 €', 6980, 'EUR'],
    ['Total 2 x 34,90 €', 3490, 'EUR'],
    ['Total 34,90 € x2', 6980, 'EUR'],
    ['Total\n2 x 34,90 €', 6980, 'EUR'],
    ['Total 80,00 € − 10,00 €', 7000, 'EUR'],
    ['Total 340,00 € - 360,00 €', 34000, 'EUR'],
    ['Total 340,00 € - 360,00 €', 36000, 'EUR'],
    ['Total 34,90 € - 10% = 31,41 €', 3490, 'EUR'],
    ['Total 34,90 € - 10% = 31,41 €', 3141, 'EUR'],
    ['Total 34,90 € + IVA 21% = 42,23 €', 4223, 'EUR'],
  ])
  each('other', [
    ['Total 34,90 € x 2 = 69,80 €', 3490, 'EUR'],
    ['Total: 2 x 34,90 € = 69,80 €', 3490, 'EUR'],
    ['Total $34.90 USD x 2 = $69.80 USD', 3490, 'USD'],
    ['Total: 29,99 € + 4,91 € = 34,90 €', 491, 'EUR'],
    ['Total 40,00 € + 4,00 € de gastos de gestión', 400, 'EUR'],
    ['Total 80,00 € − 10,00 €', 1000, 'EUR'],
    ['Total 34,90 € o 3 x 11,63 €', 1163, 'EUR'],
    ['Total 450,00 € por persona\n2 adultos', 80000, 'EUR'],
    ['Total $450.00 CAD per person\n2 adults', 90000, 'USD'],
    ['Total $34.90 Service fee $1.20', 120, 'USD'],
    ['Total 34,90 € - 10% = 31,41 €', 349, 'EUR'],
    ['Total EUR 34.90 + USD 5.00', 500, 'USD'],
  ])
  assert.deepEqual(approvedTotal('Total 34,90 € x 2 = 69,80 €', 3490, 'EUR').totals, ['Total 34,90 € x 2 = 69,80 €'])
  assert.deepEqual(approvedTotal('Total: 34,90 € x 2', 3490, 'EUR').totals, ['Total 34,90 € x 2', '34,90 €'])
  assert.deepEqual(approvedTotal('Total 40,00 € + 4,00 € de gastos', 4400, 'EUR').totals, ['Total 40,00 € + 4,00 €', '40,00 €'])
  assert.deepEqual(approvedTotal('Total 34,90 € Gastos de envío 4,91 €', 3490, 'EUR').totals, ['Total 34,90 €'])
  assert.deepEqual(approvedTotal('Total\n2 x 34,90 €', 6980, 'EUR').hers, '2 x 34,90 €')
  assert.ok(approvedTotal(`Total 10,00 €\n${'+ 1,00 €\n'.repeat(500)}`, 1000, 'EUR').totals[0]!.length < 100, 'a card is not told a whole list')
  for (const [page, cents, written] of [
    ['Total 40,00 € + 4,00 € de gastos', 4400, '40,00 € + 4,00 €'],
    ['Total: 2 x 34,90 € = 69,80 €', 6980, '2 x 34,90 € = 69,80 €'],
    ['Total 340,00 € - 360,00 €', 36000, '340,00 € - 360,00 €'],
    ['Total 69,80 € (2 x 34,90 €)', 6980, '69,80 €'],
    ['Total 34,90 € (EUR), IVA incluido', 3490, '34,90 € (EUR)'],
  ] as const) assert.deepEqual(pageTotal(page), { cents, currency: 'EUR', written }, page)
})

test('approved total: what the page adds after the total is asked, whatever name it has there', () => {
  each('unsure', [
    ['Total 54,80 €\nGastos de gestión\n4 % del importe, se liquidan en la compra\nPagar', 5480, 'EUR'],
    ['Total 29,99 €\nGastos de envío 4,91 €\nTotal con gastos de envío 34,90 €', 2999, 'EUR'],
    ['Total $25.00\nProcessing fee $1.35\nTotal with fee $26.35', 2500, 'USD'],
    ['Total $20.00\nTip $4.00\nTotal with tip $24.00', 2000, 'USD'],
    ['Total 80,00 €\nRecargo 1,20 €\nTotal con recargo 81,20 €', 8000, 'EUR'],
    ['Total $20.00\nFees $4.00\nAll-in total $24.00', 2000, 'USD'],
    ['Total 80,00 €\nGestión 1,20 €\nEn tu tarjeta 81,20 €', 8000, 'EUR'],
    ['Total $120.00\nTotal for 2 travelers $240.00', 12000, 'USD'],
    ['Total ida 45,00 €\nTotal vuelta 52,00 €\nTotal billetes 97,00 €', 4500, 'EUR'],
    ['Order total $29.99\nTotal with 2-year protection plan $39.98', 2999, 'USD'],
    // Said in a sentence.
    ['Total $20.00\nFees $4.00\nYour card will be charged $24.00 today', 2000, 'USD'],
    ['Total 20,00 €\nGastos 4,00 €\nPagarás 24,00 €', 2000, 'EUR'],
    ['Yoga mat $29.99\nBy clicking Place order you agree to pay $34.90, shipping included', 2999, 'USD'],
    ['Total 40,00 €\nTe cobraremos 44,90 €', 4000, 'EUR'],
    ['Total 40,00 €\nVamos a cobrarte 44,90 €', 4000, 'EUR'],
    ['Total 40,00 €\nImporte a cargar en tu tarjeta 44,90 €', 4000, 'EUR'],
    ["Total $40.00\nWe'll charge $44.90 to your card", 4000, 'USD'],
    ['Total $40.00\nYour total is $44.90', 4000, 'USD'],
    // On a line of its own, with no new sum.
    ['Total 40,00 €\nGastos de gestión 4,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nGastos de envío\n4,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nCargos por servicio: 1,10 €', 4000, 'EUR'],
    ['Total $40.00\nShipping cost $4.91', 4000, 'USD'],
    ['Total € 240\n+ € 20 de impuestos y cargos', 24000, 'EUR'],
    ['Total 29,99 €\n(+ 4,91 € de envío)', 2999, 'EUR'],
    ['Importe 40,00 €\nComisión 1,00 €\nTotal 41,00 €\nGastos de envío 4,00 €', 4100, 'EUR'],
    ['2 x Taza 4,00 €\nTotal 8,00 €\nGastos de gestión 4,00 €', 800, 'EUR'],
    ['Total 40,00 €\nGastos de gestión 40,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nSe aplicarán otros cargos', 4000, 'EUR'],
    // Still to be added.
    ['Amount due $50.00\nA $2.50 convenience fee will be added to your payment', 5000, 'USD'],
    ['Amount due $50.00\nA 2.35% service fee will be added to card payments', 5000, 'USD'],
    ['Total $25.98\nTaxes and shipping calculated at checkout', 2598, 'USD'],
    ['Total 100,00 € + IVA', 10000, 'EUR'],
    ['Total 100,00 € + 21 % IVA', 10000, 'EUR'],
    ['Total 100,00 € + 10 %', 10000, 'EUR'],
    ['Total 100,00 € más 10 % de lo que sea', 10000, 'EUR'],
    ['Total 100,00 € (+ seguro)', 10000, 'EUR'],
    ['Total 100,00 € más propina', 10000, 'EUR'],
    ['Total 100,00 €\n+ Servicio 10 %', 10000, 'EUR'],
    ['Total 100,00 €\n+ servicio', 10000, 'EUR'],
    ['Total 100,00 €\n+ Servicio 3,49 €', 10000, 'EUR'],
    ['Total 100,00 €\n+ Servicio 3,49 €', 10349, 'EUR'],
    ['Total 100,00 €\nVisa •••• 1234\n+ Tasas de aduana 3,49 €', 10000, 'EUR'],
    ['Total $50.00\n+ 2.35% processing fee', 5000, 'USD'],
    ['Total 34,90 € (envío no incluido)', 3490, 'EUR'],
    ['Total £25.98 excl. VAT', 2598, 'GBP'],
    // The price of a month, for a year at once.
    ['Annual plan\n$9.99/mo\nBilled annually', 999, 'USD'],
    ['4,99 €/mes\nSe factura una vez al año', 499, 'EUR'],
    ['$4.99/mo\nBilled once a year', 499, 'USD'],
    ['Total $4.99 USD/month\nBilled yearly', 499, 'USD'],
    ['Total 4,99 €/mes\nSe factura anualmente', 499, 'EUR'],
  ])
  each('other', [
    ['Total $20.00\nExpress delivery $4.00\nNew total $24.00', 2000, 'USD'],
    ['Rent $1,900.00\nService fee (2.95%) $56.05\nTotal $1,956.05', 190000, 'USD'],
  ])
  each('shown', [
    ['Total 54,80 €\nGastos de gestión\n4 % incluido en el total\nPagar', 5480, 'EUR'],
    ['Total $25.00\nProcessing fee $1.35\nTotal with fee $26.35', 2635, 'USD'],
    ['Rent $1,900.00\nService fee (2.95%) $56.05\nTotal $1,956.05', 195605, 'USD'],
  ])
})

test('approved total: what goes next to a total and is not charged with it does not get in the way', () => {
  each('shown', [
    ['Total $63.71\nPlace order\nYou may also like\nMug\nBuy now $9.99', 6371, 'USD', 'Place order'],
    ['Total 45,20 €\nPagar\nTambién te puede gustar\nTaza\nComprar ya 9,99 €', 4520, 'EUR', 'Pagar'],
    ['Item(s) total $30.00\nShipping $4.90\nTotal (2 items) $34.90', 3490, 'USD'],
    ['Total $34.90 or 4 interest-free payments of $8.73', 3490, 'USD'],
    ['Total 300,00 € en 3 plazos de 100,00 €', 30000, 'EUR'],
    ['Total 34,90 € Te faltan 15,10 € para el envío gratis', 3490, 'EUR'],
    ['Total $119.88 billed annually, $9.99 per month', 11988, 'USD'],
    ['Total $300.00 for 3 nights at $100.00 per night', 30000, 'USD'],
    ['Total: antes 49,99 € ahora 34,90 €', 3490, 'EUR'],
    ['Subtotal 49,99 €\nTotal: antes 49,99 € ahora 34,90 €', 3490, 'EUR'],
    ['Total 3$75.00', 7500, 'USD'],
    ['Subtotal $30.00\nTax $4.90\nTotal $34.90\nTaza 34,90 €', 3490, 'USD'],
    // Fees that there are not, that are in it already or that are of another day, and what was still to be added and is there.
    ['Total $25.00\nNo service fee will be added', 2500, 'USD'],
    ['Total 25,00 €\nTasas y recargos incluidos 1,20 €', 2500, 'EUR'],
    ['Amount due $88.10\nA late fee of $10.00 will be charged after Jan 5', 8810, 'USD'],
    ['Subtotal $30.00\nShipping and taxes are calculated at checkout\nShipping $5.00\nTax $2.45\nTotal $37.45', 3745, 'USD'],
    ['Total $34.90\nPay in 4 $8.73 today\nPay with Visa •••• 4242', 3490, 'USD'],
    ['Total 34,90 €\nTotal artículos 3\nPeso total 2,40 kg', 3490, 'EUR'],
    ['Taza de barro\n19,99 €\nComprar ya\nComprados juntos habitualmente\nPrecio total: 52,80 €\nAñadir los 3 al carrito', 1999, 'EUR'],
    ['Total 25,00 €\nSi no te presentas, te cobraremos 50,00 €', 2500, 'EUR'],
    ['Total 25,00 €\nTe faltan 5,00 € para evitar gastos de envío', 2500, 'EUR'],
    // What the total is made of, under it, or told again there; and other ways to have it sent.
    ['Total 44,90 €\nTaza 20,00 € x 2\nGastos de gestión 4,90 €', 4490, 'EUR'],
    ['Total 39,90 €\nTazas 40,00 €\nDescuento 5,00 €\nGastos de envío 4,90 €', 3990, 'EUR'],
    ['Total 39,90 €\nTazas 40,00 €\nNavidad -5,00 €\nGastos de envío 4,90 €', 3990, 'EUR'],
    ['Total 34,90 €\n+ Añadir 2 años de garantía 9,99 €', 3490, 'EUR'],
    ['Tazas 40,00 €\nEnvío 4,90 €\nTotal 44,90 €\nGastos de envío 4,90 €', 4490, 'EUR'],
    ['Taza 30,00 €\nEnvío 4,90 €\nTotal 34,90 €\nLos gastos de envío se calculan al pagar', 3490, 'EUR'],
    ['Total productos\n€276.93\nNavidad\n- €20.84\nImporte total\n€256.09', 25609, 'EUR'],
    ['Total artículos 40,00 €\nCupón -5,00 €\nEnvío gratis a partir de 60,00 €\nImporte a pagar 35,00 €', 3500, 'EUR'],
    ['Importe total\n105,95€\nTotal productos\n126,19€\nIGV (18%)\n1,16€\nTarjeta regalo\n−21,40€', 10595, 'EUR'],
    ['Total 44,90 €\nEnvío exprés 9,99 €\nEnvío estándar 4,91 €', 4490, 'EUR'],
    ['Order total $44.90\n$4.99 One-day delivery\nFREE delivery', 4490, 'USD'],
    // Paid before, or taken off.
    ['Total 34,90 €\nCupón BIENVENIDA -5,00 €\nTotal tras descuento 29,90 €', 2990, 'EUR'],
    ['Order total $80.00\nGift card -$50.00\nAmount due $30.00', 3000, 'USD'],
    ['Total $120.00\nAmount paid $20.00\nAmount due $100.00', 10000, 'USD'],
    // Words that are also a currency's code.
    ['Botella de ron 12 €\nMad 30 min\nTry 7 days for free\nTotal 12,00 €', 1200, 'EUR'],
  ])
  each('other', [
    ['Total $34.90 or 4 interest-free payments of $8.73', 873, 'USD'],
    ['Total 300,00 € en 3 plazos de 100,00 €', 10000, 'EUR'],
  ])
})

/** Whole checkouts, as a browser gives their text, with what each one charges and what its button is called. */
const WHOLE_PAGES: [string, number, string, string][] = [
  // A loan's portal: boxes over the total, a note about one of them, what was paid before, what is owed and a calculator.
  ["Harbour Loans\nAccount number\n40021 Alder Rd (bal. $210,450.75)\nDue: 01/01\n$812.40\nPayment\nLoan balance\n$210,450.75\nView loan\nYour estimated home value\n$310,000\nLearn more\nMake a payment\n$812.40\nis due on Jan 1, 2031 (7 days)\nMonthly payment\nOther payment (extra principal, escrow or fees.)\nPayment\n$\nNumber of payments\n1\nAdditional Principal\n$\nAdditional principal is added to your payment total\nAdditional Escrow\n$\nPayment Method\nChecking (6789)\nPayment Date\nAutopay:\nEnroll in autopay\nTotal Payment\n$812.40\nThe late fee you owe will be waived if you make this payment before scheduling a payment. Click here to view the fee schedule\nPlease note: if you schedule a payment on a day that we are closed, it may not be reflected on your account until next business day.\nSubmit Payment\nScheduled payments\nNo payments found\nRecent activity\nPayment applied\nDec 1, 2030\n$812.40\nEscrow deposit\nDec 1, 2030\n$310.40\nHazard insurance disbursement\nNov 20, 2030\n-$950.00\nView additional activity\nYour loan balance is\n$210,450.75\nas of 2030\n348 payments remaining\n5.125% rate\nPay a little extra\nA small extra payment can greatly increase your long-term savings.\nPayment amount\n$\n$10,000\nsaved in interest\n2 years 3 months\nfewer payments\nYour loan pays off in 2057.", 81240, 'USD', 'Submit Payment'],
  // The same one with its history before anything else is said.
  ['Total Payment\n$812.40\nSubmit Payment\nDec 1, 2030\n$815.10\nJan 3, 2030 $799.00\n3 de noviembre de 2030\n$640.00', 81240, 'USD', 'Submit Payment'],
  ['Checkout\nReturning customer? Click here to login\nYour order\nProduct\tSubtotal\nLinen apron  × 1\t$75.00\nTea towel  × 1\t$30.00\nSubtotal\t$105.00\nShipping\t\nFlat rate: $5.00\n\nCA State Tax\t$7.88\nTotal\t$117.88\n Direct bank transfer\nPLACE ORDER', 11788, 'USD', 'Place order'],
  [' 1 item(s) - $123.20\nShopping Cart  (10.00kg)\nImage\tProduct Name\tModel\tQuantity\tUnit Price\tTotal\n\tDesk lamp ***\tmodel 11\t\n \n\t$123.20\t$123.20\nUse Coupon Code \nEstimate Shipping & Taxes \nSub-Total:\t$101.00\nEco Tax (-2.00):\t$2.00\nVAT (20%):\t$20.20\nTotal:\t$123.20\nContinue Shopping\nCheckout\nGift Certificates', 12320, 'USD', 'Checkout'],
  ['Order summary\nCotton tee\nSize M\n$24.00\nDiscount code or gift card\nApply\nSubtotal\n$24.00\nShipping\n$5.95\nEstimated taxes\n$1.98\nTotal\nUSD $31.93\nRefund policy\nPrivacy policy\nPay now', 3193, 'USD', 'Pay now'],
  ['Subtotal\n24,00 €\nEnvío\nGRATIS\nTotal\nIncluye 4,17 € de impuestos\nEUR\n24,00 €\nPagar ahora', 2400, 'EUR', 'Pagar ahora'],
  ['Items:\t$25.98\nShipping & handling:\t$6.99\nFree Shipping:\t-$6.99\nTotal before tax:\t$25.98\nEstimated tax to be collected:\t$1.82\nOrder total:\t$27.80\nPlace your order\nBy placing your order, you agree to our privacy notice and conditions of use.', 2780, 'USD', 'Place your order'],
  ['Productos:\n24,79 €\nEnvío:\n4,99 €\nTotal antes de impuestos:\n24,61 €\nImpuestos estimados:\n5,17 €\nTotal:\n29,78 €\nPromoción aplicada:\n-4,99 €\nImporte total:\n24,79 €\nComprar ahora', 2479, 'EUR', 'Comprar ahora'],
  ['Pay Acme Inc\n$49.00\nPro plan\n$49.00\nQty 1\nSubtotal\n$49.00\nAdd promotion code\nTax\n$0.00\nTotal due\n$49.00\nPay with card\nEmail\nCard information\nPay', 4900, 'USD', 'Pay'],
  ['Send to\nAcme Store\n$34.90 USD\nPay with\nVisa ••••1234\nPay in 4\n$8.72 due today\nShip to\nAlex\nTotal\n$34.90 USD\nComplete Purchase', 3490, 'USD', 'Complete Purchase'],
  ['Item (1)\nUS $18.50\nShipping\nUS $4.10\nTax*\nUS $1.62\nOrder total\nUS $24.22\n*We’re required by law to collect sales tax and applicable fees for certain tax authorities. Learn more\nConfirm and pay', 2422, 'USD', 'Confirm and pay'],
  ['Precio original\n€ 240\nOferta de última hora\n- € 24\nTotal\n€ 216\nIncluye impuestos y cargos\n¿Cuándo pagarás?\nPagarás hoy: € 216\nCompletar la reserva', 21600, 'EUR', 'Completar la reserva'],
  ['Price details\n3 nights x $120.00\n$360.00\nCleaning fee\n$45.00\nService fee\n$57.18\nTaxes\n$41.22\nTotal (USD)\n$503.40\nPrice breakdown\nConfirm and pay', 50340, 'USD', 'Confirm and pay'],
  ['TOTAL\n54,95 EUR\n* IVA INCLUIDO\nAUTORIZAR PAGO', 5495, 'EUR', 'AUTORIZAR PAGO'],
  ['Subtotal\n329,00 €\nEntrega estándar\n0,00 €\nTotal\n329,00 €\n(IVA incluido)\nFinánciate desde 27,42 €/mes\nPagar ahora', 32900, 'EUR', 'Pagar ahora'],
  ['Subtotal\n$22.50\nDelivery Fee\n$2.99\nTaxes & Other Fees\n$5.12\nAdd a tip\n10%\n15%\n20%\nTotal\n$30.61\nPlace Order\nIf you’re not around when the delivery person arrives, they’ll leave your order at the door.', 3061, 'USD', 'Place Order'],
  ['Item Subtotal\n$199.99\nStore Pickup\nFREE\nEstimated Sales Tax\n$14.00\nTotal\n$213.99\n$17.84/mo.*\nsuggested payments with 12-month financing on this $213.99 purchase\nPlace Your Order', 21399, 'USD', 'Place Your Order'],
  ['Total\n$188.40\nTickets\nResale Ticket: $72.00 x 2\n$144.00\nFees\nService Fee: $22.20 x 2\n$44.40\nCancel Order\nAll Sales Final - No Refunds\nPlace Order', 18840, 'USD', 'Place Order'],
  ['Your donation\n$50.00\nTip\n17.5%\nYour donation\n$50.00\nTip\n$8.75\nTotal due today\n$58.75\nDonate now', 5875, 'USD', 'Donate now'],
  ['Producto\n$ 1,249\nEnvío\n$ 99\nPagas\n$ 1,348\nhasta 3x $ 449 33 sin interés\nConfirmar compra', 134800, 'MXN', 'Confirmar compra'],
  ['Productos (2)\nS/ 159.80\nEntrega\nS/ 9.90\nDescuentos\n- S/ 20.00\nTotal\nS/ 149.70\nContinuar', 14970, 'PEN', 'Continuar'],
  ['Producto\tSubtotal\nTaza × 2\t24,00 €\nSubtotal\t24,00 €\nEnvío\tPrecio fijo: 4,50 €\nTotal\t28,50 € (incluye 4,95 € IVA)\nRealizar el pedido', 2850, 'EUR', 'Realizar el pedido'],
  ['Potencia 12,40 €\nEnergía 31,18 €\nImpuesto electricidad 2,23 €\nIVA 21 % 9,62 €\nTotal a pagar 55,43 €\nFecha límite: 10 ene 2027\nPagar factura', 5543, 'EUR', 'Pagar factura'],
  ['Fine\n$65.00\nProcessing fee\n$2.50\nTotal amount due\n$67.50\nA late penalty of $25.00 will be added after Jan 15, 2027\nPay', 6750, 'USD', 'Pay'],
  ['Monthly payment\n$1,234.56\nAdditional principal\n$0.00\nLate fees\n$0.00\nTotal payment\n$1,234.56\nPayment date\nJan 1, 2031\nPayments made after 5:00 p.m. will be posted the next business day. A late charge may be assessed after the 16th.\nSubmit payment', 123456, 'USD', 'Submit payment'],
  ['Room rate\n2 nights x $150.00\n$300.00\nResort fee\n$50.00\nTax\n$42.00\nTotal for stay\n$392.00\nDue now\n$392.00\nBook now', 39200, 'USD', 'Book now'],
]

test('approved total: whole checkouts of shops, bills and bookings are paid without asking, and no other amount of theirs is', () => {
  for (const [page, cents, currency, button] of WHOLE_PAGES) {
    assert.equal(approvedTotal(page, cents, currency, button).says, 'shown', page)
    const others = new Set([cents - 1, cents + 1, cents * 2, ...pricesIn(page).flatMap((p) => priceIn(p)?.cents ?? [])])
    for (const other of others) if (other > 0 && other !== cents) assert.notEqual(approvedTotal(page, other, currency, button).says, 'shown', `${other} · ${page}`)
  }
})

test('approved total: a part of the whole, or a price for some, is asked', () => {
  each('unsure', [
    ['Total (USD) $1,200.00\nDue now $600.00\nDue Jan 5, 2027 $600.00', 60000, 'USD'],
    ['Due now $600.00\nDue Jan 5, 2027 $600.00\nTotal (USD) $1,200.00', 60000, 'USD'],
    ['Total 500,00 €\nA pagar ahora 100,00 €\nA pagar en el alojamiento 400,00 €', 10000, 'EUR'],
    ['Order total $800.00\nDeposit due today $200.00\nRemaining balance $600.00', 20000, 'USD'],
    ['Statement balance $1,240.00\nMinimum payment due $35.00\nPayment amount $1,240.00', 3500, 'USD'],
    ['Total 100,00 €\nAhorra 20,00 € con el Club\nTotal socios 80,00 €', 8000, 'EUR'],
    ['Total 100,00 €\nAhorra 20,00 € con la app\nTotal en la app 80,00 €', 8000, 'EUR'],
    ['Total estimado con IVA 59,98 €\nEsterilla 29,99 €', 2999, 'EUR'],
    ['Total por persona 450,00 €\n2 adultos', 45000, 'EUR'],
  ])
  each('other', [
    ['Total $120.00\nOpen a Store Card and save $24.00\nTotal with Store Card $96.00', 9600, 'USD'],
    // The price of one, where the page charges several.
    ['Yoga mat $29.99\nQty 2\nOrder Total (2 Items): $59.98', 2999, 'USD'],
    ['Esterilla 29,99 €\nTotal 2 artículos 59,98 €', 2999, 'EUR'],
  ])
})

test('approved total: the price of one, of a month or before the tax is asked, wherever the page says so', () => {
  each('unsure', [
    ['Total 450,00 €\npor persona\n2 adultos', 45000, 'EUR'],
    ['Total 450,00 € p.p.\n2 adultos', 45000, 'EUR'],
    ['Total $120.00\nper night\n3 nights', 12000, 'USD'],
    ['Total $120.00 per room per night\n3 nights', 12000, 'USD'],
    ['Total $34.90\neach\nQty 2', 3490, 'USD'],
    ['Total 34,90 €\nc/u\n2 uds', 3490, 'EUR'],
    ['Total 120,00 € por habitación y noche\n3 noches', 12000, 'EUR'],
    ['Total $12.00 per user\n5 users', 1200, 'USD'],
    ['Total 12,00 €/hora\n3 horas', 1200, 'EUR'],
    ['Total 12,00 € por asiento\n3 asientos', 1200, 'EUR'],
    ['Total £450.00 pp\n2 adults', 45000, 'GBP'],
    ['Total $450.00 x persona\n2 adultos', 45000, 'MXN'],
    ['Total $450.00 x persona\n2 adultos', 90000, 'MXN'],
    ['Total £450.00 pp\n2 adults', 90000, 'GBP'],
    ['Total $34.90 ea.\nQty 2', 3490, 'USD'],
    ['Total: 3 nights at $120.00', 12000, 'USD'],
    ['Total 2 entradas a 34,90 €', 3490, 'EUR'],
    ['Total 12 cuotas de $1,000.00', 100000, 'MXN'],
    ['Total/persona 450,00 €\n2 adultos', 45000, 'EUR'],
    // A month, charged for longer at once.
    ['Total $4.99\n/mo\nBilled annually', 499, 'USD'],
    ['Total $4.99/mo\nBilled quarterly', 499, 'USD'],
    ['Total $4.99/mo\nBilled every 2 years', 499, 'USD'],
    ['Total $4.99/mo\n$59.88 billed upfront', 499, 'USD'],
    ['Total 2,99 €/mes\nPago único de 143,52 €', 299, 'EUR'],
    ['Total 4,99 € mensuales\nFacturado anualmente', 499, 'EUR'],
    // Without a total.
    ['Entrada general 2 x 34,90 €\nPagar', 3490, 'EUR'],
    ['Yoga mat $29.99\nQty 2\nBuy now', 2999, 'USD'],
    ['Yoga mat £25.98 excl. VAT\nBuy now', 2598, 'GBP'],
    ['120,00 €/noche\n3 noches\nReservar', 12000, 'EUR'],
    ['Esterilla 29,99 € + envío\nComprar ya', 2999, 'EUR'],
    ['Total sin IVA 40,00 €\nPagar', 4000, 'EUR'],
    // Without the tax or the shipping.
    ['Total 40,00 € (IVA no incl.)', 4000, 'EUR'],
    ['Total £25.98 ex VAT', 2598, 'GBP'],
    ['Total (IVA no incluido) 40,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nEl IVA no está incluido', 4000, 'EUR'],
    ['Total 40,00 €\nsin IVA', 4000, 'EUR'],
    ['Total $40.00\nbefore tax', 4000, 'USD'],
    ['Total 40,00 €\nVisa •••• 4242\nEl total no incluye los gastos de envío', 4000, 'EUR'],
    ['Subtotal $30.00\nShipping not included\nShipping calculated at next step\nTotal $30.00', 3000, 'USD'],
    ['Total $30.00\nShipping calculated at checkout\nStandard shipping $5.00', 3000, 'USD'],
    ['Total 40,00 €\nIVA no incluido (8,40 €)', 4000, 'EUR'],
    ['Total 40,00 €\nEl total no incluye los gastos de envío ni los impuestos aplicables.', 4000, 'EUR'],
    ['Subtotal $30.00\nShipping\nCalculated at next step\nTotal $30.00', 3000, 'USD'],
  ])
  each('shown', [
    ['Esterilla 29,99 €\nComprar ya', 2999, 'EUR'],
    ['Yoga mat $29.99\nQty 1\nBuy now', 2999, 'USD'],
  ])
})

test('approved total: what goes on its line, and on the ones under it, is told from what is charged besides', () => {
  each('unsure', [
    ['Total\t44,00 €\t40,00 €\t40,00 €', 4000, 'EUR'],
    ['Total\t44,00 €\t40,00 €\t40,00 €', 4400, 'EUR'],
    ['Total $300.00 + $50.00 refundable deposit', 30000, 'USD'],
    ['Total $300.00\n+ $50.00 refundable deposit', 30000, 'USD'],
    ['Total 30,00 € + 3,00 € contra reembolso', 3000, 'EUR'],
    ['Total 30,00 € Valor a pagar 34,90 €', 3000, 'EUR'],
    ['Total 30,00 € Valor a pagar 34,90 €', 3490, 'EUR'],
    ['Total 40,00 € + 4,90 € en punto de recogida', 4000, 'EUR'],
    ['Total 40,00 € + 4,90 € de fianza (reembolso en 7 días)', 4000, 'EUR'],
    ['Total 40,00 € + 4,90 € de fianza (reembolso en 7 días)', 4490, 'EUR'],
    ['Total $80.00 + $25.00 appointment', 8000, 'USD'],
    ['Total pedido: $30.000 | Envío: $4.900 | Valor a pagar: $34.900', 3000000, 'COP'],
    ['Total pedido: $30.000 | Envío: $4.900 | Valor a pagar: $34.900', 3490000, 'COP'],
    ['Valor total\t$ 34.900\t$ 30.000', 3000000, 'COP'],
    ['Valor total\t$ 34.900\t$ 30.000', 3490000, 'COP'],
    ['Total with card $30.00 Regular $34.90', 3000, 'USD'],
    ['Total 40,00 € (IVA incluido) + 4,90 € de envío', 4000, 'EUR'],
    ['Total 40,00 € (IVA incluido)\n+ 4,90 € de envío', 4000, 'EUR'],
    ['Total 40,00 € (envío: +4,90 €)', 4000, 'EUR'],
    ['Total $40.00 (tax included) + $4.90 shipping', 4000, 'USD'],
    ['Total 40,00 € IVA incluido x 2 personas', 4000, 'EUR'],
    ['Total 2 x 34,90 € (-10%) = 62,82 €', 6282, 'EUR'],
    ['Total 3 x 10,00 € = 27,00 € (10 % dto.)', 2700, 'EUR'],
    ['Total 2,345 kg x 3,99 € = 9,35 €', 935, 'EUR'],
    ['Total 100 kWh x 0,151 €/kWh = 15,10 €', 1510, 'EUR'],
    // Under it.
    ['Total $40.00\nConvenience fee $2.50. Avoid this fee by paying from a bank account', 4000, 'USD'],
    ['Total $40.00\nService fee $4.00 · Save on fees with Plus', 4000, 'USD'],
    ['Total $40.00\nYour card will be charged $44.90 and it will show up as ACME', 4000, 'USD'],
    ['Total $40.00\nTotal fees $4.00', 4000, 'USD'],
    ['Total $40.00\nTotal with card $44.90', 4000, 'USD'],
    ['Total 40,00 €\nComisión por pago con tarjeta 1,20 € (evítala con Bizum)', 4000, 'EUR'],
    ['Total 40,00 €\nCon IVA 48,40 €', 4000, 'EUR'],
    ['Total 40,00 €\nCon envío 44,90 €', 4000, 'EUR'],
    ['Total 40,00 €\nPagas 44,90 €', 4000, 'EUR'],
    ['Subtotal $30.00\nShipping $5.00\nTotal $35.00\nService fee $5.00', 3500, 'USD'],
    ['Total $50.00\nA 2.35% processing fee applies to card payments', 5000, 'USD'],
    ['Total $50.00\nService fee 10%', 5000, 'USD'],
    ['Total $50.00\nThere is a 3% surcharge on credit cards', 5000, 'USD'],
    ['Total 50,00 €\nGastos de gestión 1,50 € (no reembolsables)', 5000, 'EUR'],
    ['Total 50,00 €\nComisión de 1,50 € si pagas con tarjeta', 5000, 'EUR'],
  ])
  each('shown', [
    ['Total 20,00 €\nx1 Taza 10,00 €\nx1 Plato 10,00 €', 2000, 'EUR'],
    ['Total 15,00 €\nx2 Caña 5,00 €\nx2 Tapa 10,00 €', 1500, 'EUR'],
    ['Total 34,90 €\nx2 Taza 17,45 €', 3490, 'EUR'],
    ['Total $300.00 + $50.00 refundable deposit = $350.00', 35000, 'USD'],
    ['Subtotal $30.00\nShipping cost $5.00\nTotal $35.00\nOrder summary\nSubtotal $30.00\nShipping cost $5.00\nTotal $35.00', 3500, 'USD'],
    ['Total 44,90 €\nTaza 40,00 €\nSubtotal 40,00 €\nGastos de envío 4,90 €', 4490, 'EUR'],
    ['Total 44,90 €\nTaza 40,00 €\nSubtotal 40,00 €\nGastos de gestión 4,90 €', 4490, 'EUR'],
    ['Total $1.00 today, then $9.99/month', 100, 'USD'],
    ['Total 14,90 € Te faltan 34,10 € para el envío gratis', 1490, 'EUR'],
    ['Total 34,90 €\n+ Añadir propina', 3490, 'EUR'],
    ['Total $34.90\n+ Add a tip', 3490, 'USD'],
    ['Total 34,90 € + Ver detalles', 3490, 'EUR'],
    ['Total 34,90 € [+]', 3490, 'EUR'],
    ['Total 34,90 €\n+34 912 345 678', 3490, 'EUR'],
    ['Total 34,90 €\n*24 h de entrega', 3490, 'EUR'],
    ['Total 40,00 € - IVA incluido 6,94 €', 4000, 'EUR'],
    ['Total 34,90 €\nPaga en 3 plazos sin comisiones', 3490, 'EUR'],
    ['Total 34,90 €\nSin gastos de envío', 3490, 'EUR'],
  ])
  each('other', [
    ['Total 20,00 €\nx1 Taza 10,00 €\nx1 Plato 10,00 €', 1000, 'EUR'],
    ['Total 15,00 €\nx2 Caña 5,00 €\nx2 Tapa 10,00 €', 1000, 'EUR'],
    ['Total 34,90 €\nx2 Taza 17,45 €', 1745, 'EUR'],
    ['Total $300.00 + $50.00 refundable deposit = $350.00', 30000, 'USD'],
  ])
})

test('approved total: what a line says of cancelling, of its tax or of being free excuses no charge but its own', () => {
  each('unsure', [
    ['Total $40.00\nYour card will be charged $44.90 today. Cancel anytime.', 4000, 'USD'],
    ['Total 40,00 €\nSe te cobrarán 44,90 € hoy. Cancela cuando quieras.', 4000, 'EUR'],
    ['Total 40,00 €\nTe cobraremos 44,90 €. Devolución gratis en 30 días', 4000, 'EUR'],
    ['Total $40.00\nService fee $4.00 (non-refundable if cancelled)', 4000, 'USD'],
    ['Total 40,00 €\nGastos de gestión 4,00 €, no reembolsables en caso de cancelación', 4000, 'EUR'],
    ['Total $40.00\nYour card will be charged $44.90 today.', 4000, 'USD'],
    ['Total 40,00 €\nSe te cobrarán 44,90 € hoy.', 4000, 'EUR'],
    ['Total 40,00 €\nTe cobraremos 44,90 €.', 4000, 'EUR'],
    ['Total $40.00\nService fee $4.00', 4000, 'USD'],
    ['Total 40,00 €\nGastos de gestión 4,00 € (IVA incluido)', 4000, 'EUR'],
    ['Total £40.00\nBooking fee £2.50 (incl. VAT)\nPay now', 4000, 'GBP'],
    ['Total 40,00 €\nGastos de gestión\n4,00 € (IVA incl.)', 4000, 'EUR'],
    ['Total 40,00 € Gastos de gestión 4,00 € (IVA incluido)', 4000, 'EUR'],
    ['Total 30,00 €\nGastos de envío 4,90 € (gratis a partir de 60 €)\nPagar', 3000, 'EUR'],
    ['Total 30,00 €\nGastos de envío: 4,90 €. ¡Te faltan 30,00 € para el envío gratis!\nPagar', 3000, 'EUR'],
    ['Total $30.00\nDelivery fee $3.99 · Add $10.00 more for free delivery\nPlace order', 3000, 'USD'],
    ['Total $30.00\nDelivery fee $3.99. Spend $10.00 more to save on delivery', 3000, 'USD'],
    ['Total $40.00\nService fee $4.00 · Free with Plus', 4000, 'USD'],
    ['Total $40.00\nService fee $4.00, waived for members', 4000, 'USD'],
    ['Total $40.00\n3% surcharge on credit cards. No fee for debit cards', 4000, 'USD'],
    ['Total 40,00 €\nRecargo del 3 % con tarjeta de crédito; sin recargo con débito', 4000, 'EUR'],
    ['Total 40,00 €\nComisión 1,20 € (gratis con transferencia)', 4000, 'EUR'],
    ['Total $40.00\nAnnual membership fee $12.00', 4000, 'USD'],
    ['Total 40,00 €\nGastos de gestión 4,00 €', 4000, 'EUR'],
    ['Total £40.00\nBooking fee £2.50\nPay now', 4000, 'GBP'],
    ['Total 30,00 €\nGastos de envío 4,90 €\nPagar', 3000, 'EUR'],
    ['Total $30.00\nDelivery fee $3.99\nPlace order', 3000, 'USD'],
    ['Total $40.00\n3% surcharge on credit cards', 4000, 'USD'],
    ['Total 40,00 €\nComisión 1,20 €', 4000, 'EUR'],
  ])
})

test('approved total: what is still to be added or is left out is asked, wherever the page says so', () => {
  each('unsure', [
    ['Subtotal\n$30.00\nShipping\nEnter shipping address\nTotal\nUSD\n$30.00\nPay now', 3000, 'USD'],
    ['Subtotal\n30,00 €\nEnvío\nCalculado en el siguiente paso\nTotal\nEUR\n30,00 €\nPagar ahora', 3000, 'EUR'],
    ['Subtotal\n30,00 €\nEnvío\nIntroducir dirección de envío\nTotal\nEUR\n30,00 €\nPagar ahora', 3000, 'EUR'],
    ['Free shipping on orders over $50\nSubtotal $30.00\nShipping calculated at checkout\nTotal $30.00', 3000, 'USD'],
    ['Envío gratis a partir de 50 €\nTotal 30,00 €\nLos gastos de envío se calculan en la pantalla de pago', 3000, 'EUR'],
    ['Subtotal $30.00\nShipping TBD\nTotal $30.00', 3000, 'USD'],
    ['Subtotal $30.00\nShipping calculated after you enter your address\nTotal $30.00', 3000, 'USD'],
    ['Total $30.00\nShipping costs will be confirmed by email', 3000, 'USD'],
    ['Subtotal $300.00\nEnvío: por calcular\nTotal $300.00', 30000, 'MXN'],
    ['Subtotal $300.00\nEnvío\nPendiente\nTotal $300.00', 30000, 'MXN'],
    ['Subtotal $300.00\nEnvío a convenir\nTotal $300.00', 30000, 'ARS'],
    ['Total $300.00\nEl envío se cotiza por separado', 30000, 'MXN'],
    ['Total 30,00 €\nGastos de envío por determinar', 3000, 'EUR'],
    ['Total 30,00 €\nPortes debidos', 3000, 'EUR'],
    ['Subtotal\n$30.00\nShipping\nCalculated at next step\nTotal\nUSD\n$30.00\nContinue to shipping', 3000, 'USD'],
    ['Subtotal $30.00\nShipping calculated at checkout\nTotal $30.00', 3000, 'USD'],
    ['Total 30,00 €\nLos gastos de envío se calculan en la pantalla de pago', 3000, 'EUR'],
    ['Total 40,00 €*\nPagar\n*IVA no incluido', 4000, 'EUR'],
    ['Total $40.00*\nPlace order\n* Taxes and shipping not included', 4000, 'USD'],
    ['Total 40,00 €\n2 artículos\nGastos de envío no incluidos\nPagar', 4000, 'EUR'],
    ['All prices exclude VAT\nTotal £40.00\nPay now', 4000, 'GBP'],
    ['Precios sin IVA\nTotal 40,00 €\nPagar', 4000, 'EUR'],
    ['Total $40.00\n2 items\n+ shipping\nPay now', 4000, 'USD'],
    ['Total 40,00 €\n2 artículos\n+ gastos de envío\nPagar', 4000, 'EUR'],
    ['Total 40,00 €\nIVA no incluido\nPagar', 4000, 'EUR'],
    ['Total 40,00 €\nPagar\nIVA no incluido en el importe', 4000, 'EUR'],
  ])
})

test('approved total: a charge after the total is asked, by whatever name and wherever its price is', () => {
  each('unsure', [
    ['Total £40.00\nService charge (12.5%) £5.00', 4000, 'GBP'],
    ['Total $120.00\nSurcharges $20.00', 12000, 'USD'],
    ['Amount due $50.00\nConvenience charge $2.50', 5000, 'USD'],
    ['Total $450.00\nCargo por conveniencia $15.00\nPagar', 45000, 'MXN'],
    ['Total $400.00\nCargo por procesamiento $25.00', 40000, 'MXN'],
    ['Total $350.000\nTarifa administrativa $45.000', 35000000, 'COP'],
    ['Total 300,00 €\nGastos de limpieza 60,00 €', 30000, 'EUR'],
    ['Total 40,00 €\nSuplemento por pago con tarjeta 1,50 €', 4000, 'EUR'],
    ['Total 9,99 €/mes\nCuota de alta 29,00 €', 999, 'EUR'],
    ['Total $45.00/mo\nOne-time activation $35.00', 4500, 'USD'],
    ['Total $300.00\nRefundable damage deposit $50.00', 30000, 'USD'],
    ['Total 300,00 €\nFianza 50,00 €', 30000, 'EUR'],
    ['Total $30.00\nHandling $3.00\nPay', 3000, 'USD'],
    ['Total 40,00 €\nGastos de gestión (2 entradas)\n4,00 €\nPagar', 4000, 'EUR'],
    ['Total £40.00\nBooking fee (2 tickets)\n£4.00', 4000, 'GBP'],
    ['Total 40,00 €\nGastos de gestión\ni\n4,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nComisión de servicio: 2 euros', 4000, 'EUR'],
    ['Total $40.00\nSurcharge $20.00', 4000, 'USD'],
    ['Total $300.00\nCleaning fee $60.00', 30000, 'USD'],
    ['Total $45.00/mo\nActivation fee $35.00', 4500, 'USD'],
    ['Total 40,00 €\nGastos de gestión\n4,00 €\nPagar', 4000, 'EUR'],
    ['Total $40.00\nService fee (2 tickets) $4.00', 4000, 'USD'],
    ['Total $40.00\nBy clicking Pay you authorize a charge of $44.90 to your card', 4000, 'USD'],
    ['Total $40.00\nYou will be billed $44.90', 4000, 'USD'],
    ["Total $40.00\nWe'll bill you $44.90 today", 4000, 'USD'],
    ['Total $40.00\n$44.90 will be debited from your account', 4000, 'USD'],
    ['Total $40.00\nAmount charged $44.90', 4000, 'USD'],
    ['Total $400.00\nSe debitarán $449.00 de tu tarjeta', 40000, 'MXN'],
    ['Total 40,00 €\nSe descontarán 44,90 € de tu cuenta', 4000, 'EUR'],
    ['Total 40,00 €\nTe vamos a cobrar 44,90 €', 4000, 'EUR'],
    ['Total 40,00 €\nSe facturarán 44,90 €', 4000, 'EUR'],
    ['Credit card payments incur a 3% surcharge\nTotal $50.00\nPay', 5000, 'USD'],
    ['Recargo del 3 % con tarjeta\nTotal 50,00 €\nPagar', 5000, 'EUR'],
    ['Total $50.00\n3% will be added to credit card payments', 5000, 'USD'],
    ['Total $50.00\nCredit card +3%\nPay by card', 5000, 'USD'],
    ['Total $50.00\nCredit card surcharge 3%', 5000, 'USD'],
  ])
})

test('approved total: another name for all that is charged, or for what is paid today of it, is read as one', () => {
  each('unsure', [
    ['Total $40.00\nTotal with interest $48.00', 4000, 'USD'],
    ['Total 40,00 €\nTotal con intereses 48,00 €', 4000, 'EUR'],
    ['Total $40.00\nAPR 19.99%\nTotal of payments $48.00', 4000, 'USD'],
    ['Total 40,00 €\nImporte con IVA 48,40 €', 4000, 'EUR'],
    ['Total £40.00\n£48.00 inc VAT', 4000, 'GBP'],
    ['Total $40.00\n$44.90 due today', 4000, 'USD'],
    ['Total $400.00\nGran total $449.00', 44900, 'MXN'],
    ['Total $849.00\nAdeudo total $969.00\nPagar', 96900, 'MXN'],
    ['Total 40,00 €\nTotal con intereses 48,00 €', 4800, 'EUR'],
    ['Total 40,00 €\nImporte con IVA 48,40 €', 4840, 'EUR'],
    ['Total 120,00 €\nHoy pagas 40,00 €\nPagar', 4000, 'EUR'],
    ['Total $120.00\nFirst payment today $30.00', 3000, 'USD'],
    ['Total $400.00\n4 pagos de $100.00\nPrimer pago hoy $100.00', 10000, 'MXN'],
    ['Total price $120.00\nDue at booking $30.00', 3000, 'USD'],
    ['Total factura 45,60 €\nPago a cuenta 20,00 €\nImporte pendiente 25,60 €', 2560, 'EUR'],
    ['Total 40,00 €\nSaldo del monedero 25,00 €\nA pagar con tarjeta 15,00 €', 1500, 'EUR'],
    ['Total $120.00\nDue today $30.00\nPay', 3000, 'USD'],
  ])
  each('other', [
    ['Total $849.00\nAdeudo total $969.00\nPagar', 84900, 'MXN'],
    ['Total $400.00\nGran total $449.00', 40000, 'MXN'],
    ['Total $400.00\nTotal neto a pagar $449.00', 40000, 'MXN'],
    ['Total $400.00\nNeto a pagar $449.00', 40000, 'MXN'],
    ['Total 40,00 €\nLíquido a pagar 44,90 €', 4000, 'EUR'],
    ['Total $40.00\nNet payable $44.90', 4000, 'USD'],
    ['Total $400.00\nEnvío $49.00\nGran total $449.00\nPagar', 40000, 'MXN'],
  ])
})

test('approved total: what is charged for a year, for each one or for each part is asked', () => {
  each('unsure', [
    ['Total $4.99/mo\nBilled $59.88 annually', 499, 'USD'],
    ['Total 4,99 €/mes\nSe facturarán 59,88 € al año', 499, 'EUR'],
    ['Total $4.99/mo\nPrepaid for 12 months', 499, 'USD'],
    ['Total $4.99/mo (12 months due today)', 499, 'USD'],
    ['Total 2,99 €/mes · 48 meses en un solo pago', 299, 'EUR'],
    ['Annual plan\n$4.99/mo\nBilled annually', 499, 'USD', 'Subscribe for $4.99 per month'],
    ['Total $4.99/mo\nBilled annually\nSubscribe', 499, 'USD'],
    ['Annual plan\n$4.99/mo\nBilled annually', 499, 'USD'],
    ['Total 450,00 €\nPrecio por persona\n2 adultos', 45000, 'EUR'],
    ['Total £450.00\nPrice per person\n2 adults', 45000, 'GBP'],
    ['Total 450,00 €\nIVA incluido\npor persona\n2 adultos', 45000, 'EUR'],
    ['Total 45,00 €\npor trayecto\nIda y vuelta', 4500, 'EUR'],
    ['Total por trayecto 45,00 €\nIda y vuelta\nPagar', 4500, 'EUR'],
    ['Total 30,00 €\npor comensal\n4 comensales', 3000, 'EUR'],
    ['Total 300,00 €/semana\n2 semanas', 30000, 'EUR'],
    ['Total\n12 cuotas de\n$1,000.00\nPagar', 100000, 'MXN'],
    ['Total 450,00 €\npor persona\n2 adultos', 45000, 'EUR'],
    ['Total por persona 450,00 €\n2 adultos', 45000, 'EUR'],
    ['Vendedor A\nTotal 20,00 €\nVendedor B\nTotal 20,00 €\nPagar', 2000, 'EUR'],
    ['Total ida 50,00 €\nTotal vuelta 50,00 €\nPagar', 5000, 'EUR'],
    ['Total habitación 1: 120,00 €\nTotal habitación 2: 120,00 €\nReservar', 12000, 'EUR'],
    ['Shipment 1\nTotal $20.00\nShipment 2\nTotal $20.00\nPlace order', 2000, 'USD'],
  ])
})

test('approved total: a page with no total is asked when it says how many, for whom or from what price', () => {
  each('unsure', [
    ['Boleto general $450.00\n2 boletos\nComprar', 45000, 'MXN'],
    ['Vuelo Madrid-Roma 45,00 €\n2 pasajeros\nPagar', 4500, 'EUR'],
    ['Alquiler de coche 35,00 €\n4 días\nReservar', 3500, 'EUR'],
    ['Yoga mat\n$29.99\nQuantity\n2\nBuy now', 2999, 'USD'],
    ['Yoga mat\nx2\n$29.99\nBuy now', 2999, 'USD'],
    ['Precio por persona\n450,00 €\nReservar', 45000, 'EUR'],
    ['Desde 29,99 €\nReservar', 2999, 'EUR'],
    ['Subtotal 29,99 €\nRealizar pedido', 2999, 'EUR'],
    ['Total parcial 40,00 €\nPagar', 4000, 'EUR'],
    ['Base imponible 40,00 €\nIVA 21 %\nPagar', 4000, 'EUR'],
    ['Yoga mat $29.99\n2 items\nBuy now', 2999, 'USD'],
  ])
})

test('approved total: a figure above its name, and another currency in words, are asked', () => {
  each('unsure', [
    ['$849.00\nTotal a pagar\n$350.00\nPago mínimo\nPagar', 35000, 'MXN'],
    ['$849.00\nTotal a pagar\n$350.00\nPago mínimo\nPagar', 84900, 'MXN'],
    ['$35.00\nTotal\n$30.00\nSubtotal\n$5.00\nShipping\nPay now', 3000, 'USD'],
    ['$35.00\nTotal\n$30.00\nSubtotal\n$5.00\nShipping\nPay now', 3500, 'USD'],
    ['Precio\nCantidad\nTotal\n20,00 €\n2\n40,00 €\nPagar', 2000, 'EUR'],
    ['Precio\nCantidad\nTotal\n20,00 €\n2\n40,00 €\nPagar', 4000, 'EUR'],
    ['Total $34.90\nAll prices are in Canadian dollars', 3490, 'USD'],
    ["Total 34,90 €\nYou'll be charged in USD", 3490, 'EUR'],
    ['Total 34,90 €\nEl cobro se hará en USD', 3490, 'EUR'],
    ['Total 34,90 €\nTu banco te cobrará US$ 37,69', 3490, 'EUR'],
    ['Total $34.90\nAll prices in CAD', 3490, 'USD'],
  ])
})

test('approved total: the words that often go with a total, and what comes after tax', () => {
  each('unsure', [
    ['Total $40.00 After tax $42.80', 4000, 'USD'],
    ['Total $40.00 (after tax $42.80)', 4000, 'USD'],
    ['Total 40,00 € después de impuestos 48,40 €', 4000, 'EUR'],
    ['Total $40.00\nAfter tax $42.80\nPlace order', 4000, 'USD'],
    ['Total 40,00 € (IVA incl.) · Servicio 10 %', 4000, 'EUR'],
    ['Total £40.00 inc. VAT. Service charge 12.5%', 4000, 'GBP'],
    ['Total $40.00 before tax $42.80', 4000, 'USD'],
  ])
  each('shown', [
    ['Total 120,00 € (1 noche)', 12000, 'EUR'],
    ['Total $120.00 for 1 night, 2 guests', 12000, 'USD'],
    ['Total 120,00 € para 2 adultos y 1 niño', 12000, 'EUR'],
    ['Total $120.00 for 2 adults, 1 child', 12000, 'USD'],
    ['Total 34,90 € (3 uds.)', 3490, 'EUR'],
    ['Total 34,90 € (I.V.A. incluido)', 3490, 'EUR'],
    ['Total 34,90 € (imp. incl.)', 3490, 'EUR'],
    ['Total 34,90 € Envío gratuito', 3490, 'EUR'],
    ['Total 34,90 € · Devolución gratis', 3490, 'EUR'],
    ['Total $34.90 Confirm and pay', 3490, 'USD'],
    ['Total 34,90 € Confirmar y pagar', 3490, 'EUR'],
    ['Subtotal $30.00\nShipping $5.00\nTotal\nUSD $35.00\nPay now', 3500, 'USD'],
    ['Subtotal $300.00\nTotal\nMXN $350.00', 35000, 'MXN'],
    ['Subtotal $30.00\nTotal\nCAD $35.00', 3500, 'CAD'],
    ['Subtotal $30.00\nTotal\n$35.00 USD', 3500, 'USD'],
    ['Subtotal\n$30.00\nShipping\n$5.00\nEstimated taxes\n$2.10\nTotal\nUSD\n$37.10\nPay now', 3710, 'USD'],
    ['Total (impuestos excl.) 28,84 €\nIVA 6,06 €\nTotal (impuestos inc.) 34,90 €', 3490, 'EUR'],
    ['2 artículos 30,00 €\nTransporte 4,90 €\nTotal (impuestos excl.) 28,84 €\nTotal (impuestos inc.) 34,90 €\nImpuestos: 6,06 €', 3490, 'EUR'],
    ['Total 34,90 €\nMás información sobre el envío', 3490, 'EUR'],
    ['Entradas 40,00 €\nGastos de gestión 4,00 €\nPagar 44,00 €', 4400, 'EUR', 'Pagar 44,00 €'],
    ['Total $40.00\nItems $38.50\nCredit card fee $1.50\nPlace order', 4000, 'USD'],
    ['Total $40.00\nItems $38.50\nCard fee $1.50\nPlace order', 4000, 'USD'],
    ['Total 34,90 €\nMás información\nPagar', 3490, 'EUR'],
  ])
})

test('approved total: a price after it that the page does not explain is asked, whatever it is for', () => {
  each('unsure', [
    ['Total $118.99\n$35.00 core deposit, due with the order', 11899, 'USD'],
    ['Total $27.85\nCourier tip: $4.00 (goes on your card with this order)', 2785, 'USD'],
    ['Total 9,90 €\nSIM física, 4,99 € (elegida)', 990, 'EUR'],
    ['Total: 249,60 €¹\n¹ Ecovalor de reciclaje (1,45 € por rueda) fuera de este precio.', 24960, 'EUR'],
    ['Total 104,90 € (*)\n(*) Precio antes de canon digital, 6,45 € por disco.', 10490, 'EUR'],
    ['Total carrito: $1,840.50\nPara comprar aquí necesitas una: te la activamos hoy por otros $450.00 al año.', 184050, 'MXN'],
    ['Total consumo $ 41.700\nCubierto por comensal $ 2.600', 4170000, 'ARS'],
    ['Order total $468.00\nLift-gate unloading at a home runs $55.00, which the order total leaves out.', 46800, 'USD'],
    ['Total 239,00 € (incluye 41,48 € de IVA)\nAmpliación de garantía a 5 años, 39,99 €. Se incorpora al finalizar salvo que la desmarques.', 23900, 'EUR'],
    ['Total 27,65 €\nUn artículo necesita frío: el transporte refrigerado cuesta 5,90 € y se cobra con el pedido.', 2765, 'EUR'],
    ['Total 34,90 €\n+\nTaza 29,99 €', 3490, 'EUR'],
    ['Total $4.99\nAnnual plan: $59.88 billed annually', 499, 'USD'],
    // In other money.
    ['Total £412.00\nWe bank in Norwegian kroner, so NOK 5,480 is what leaves your card.', 41200, 'GBP'],
    ['Total 61,90 €\nLa compra pasará por tu banco en francos suizos: CHF 58.00.', 6190, 'EUR'],
    ['Total 72,50 €\nTu tarjeta verá un cargo en GBP al cambio de nuestro banco.', 7250, 'EUR'],
    ['Total 19,99 €\nEsta tienda liquida en yenes. Tu banco hará la conversión.', 1999, 'EUR'],
  ])
  each('shown', [
    // Told again, or a part of it.
    ['Desk lamp $30.00\nDelivery $4.90\nTotal $34.90\nDesk lamp $30.00\nDelivery cost $4.90', 3490, 'USD'],
    ['Total £72.50\nThat works out at £7.25 a lesson\n10 lessons', 7250, 'GBP'],
    ['Total 75,00 €\n5 sesiones\n15,00 € por sesión (una suelta cuesta 22,00 €)', 7500, 'EUR'],
    ['Total $176.00\nSplitLater: 4 x $44.00', 17600, 'USD'],
    // Of another time, of something else or not chosen.
    ['Total a pagar: 64,18 €\nEl año pasado, por estas fechas: 71,02 €', 6418, 'EUR'],
    ['Total: 69,50 €\nComprar ya\nVer otros vendedores desde 66,90 €', 6950, 'EUR'],
    ['Amount owing $18.45\nPickup: free\nCourier: $7.99 (not selected)', 1845, 'CAD'],
    ['Total 6,45 €\n¿Vale más? Puedes ampliar el seguro desde 2,50 €', 645, 'EUR'],
    ['Total $115.00\nFirewood is sold at the gate, $9.00 a bundle', 11500, 'CAD'],
    ['Total recibo anual 197,62 €\nCapital asegurado: contenido 25.000,00 €\nFranquicia por siniestro: 150,00 €', 19762, 'EUR'],
    ['Total $26.980\nDespacho gratis por compras sobre $50.000', 2698000, 'CLP'],
    ['Total $31.50\nNew balance after top-up: $41.75', 3150, 'USD'],
    ['Total 34,90 €\nPagar\nTambién te puede gustar\nTaza azul\n12,00 €\nPlato hondo\n9,50 €', 3490, 'EUR'],
    ['Total 34,90 €\nPagar\nÚltimos pagos\nLuz\n48,20 €\nAgua\n21,35 €', 3490, 'EUR'],
    ['Total $812.40\nSubmit\nPayment history\nEscrow\n$310.40', 81240, 'USD'],
  ])
})

test('approved total: names in one column and prices in the next are read by what they come to', () => {
  each('shown', [
    ['Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3500, 'USD'],
    ['Lemon chicken\nEgg fried rice\nDelivery\nTotal\n£7.80\n£3.60\n£2.50\n£13.90\nSend to kitchen', 1390, 'GBP'],
    // The price of one and what so many come to, under the total.
    ['Total $10.98\nReturn ticket\n$4.99\nx2\n$9.98\nTax $1.00', 1098, 'USD'],
    ['Total\n$12.98\nLamp\n2\n$4.99\n$9.98\nDelivery\n$3.00', 1298, 'USD'],
    ['Total\n$12.98\nLamp\n$4.99 each\nQty 2\n$9.98\nDelivery\n$3.00', 1298, 'USD'],
    // One of several to choose from.
    ['Total $44.90\nAdd a tip\n$2.00\n$3.00\n$4.00\nOther', 4490, 'USD'],
    ['Total 44,90 €\nElige tu propina\n5 %\n2,00 €\n3,00 €', 4490, 'EUR'],
  ])
  each('other', [
    ['Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3000, 'USD'],
    ['Lemon chicken\nEgg fried rice\nDelivery\nTotal\n£7.80\n£3.60\n£2.50\n£13.90\nSend to kitchen', 780, 'GBP'],
  ])
  each('unsure', [
    ['Total\n$30.00\n$5.00\n$36.00', 3600, 'USD'],
    ['Total $10.98\nReturn ticket\n$4.99\nx2\n$9.98\nTax $1.00\nSeat $1.50', 1098, 'USD'],
    ['Total 44,90 €\nPropina\n2,00 €\nPagar', 4490, 'EUR'],
    ['Total 44,90 €\nSuplemento\n2,00 €\n3,00 €', 4490, 'EUR'],
  ])
})

test('approved total: a price over the total is what is owed, another plan or what it cost before, but for a deposit or a charge by its name', () => {
  each('shown', [
    ['Total (IVA incluido) 44,90 €\n¿Quieres ir más rápido? Fibra 1 Gb por 49,90 € al mes', 4490, 'EUR'],
    ['Total 19,85 €\nCon tarifa Flexible: 31,40 €', 1985, 'EUR'],
    ['Total, con impuestos 96,00 €\nPrecio habitual en esas fechas: 118,00 €', 9600, 'EUR'],
    ['Total 21,95 €\nAntes de rebajas: 29,95 €', 2195, 'EUR'],
    ['Total $ 21.500\nDel 11 en adelante: $ 23.650', 2150000, 'ARS'],
    ['Total 680,00 €\nFianza depositada en 2024: 1.360,00 €', 68000, 'EUR'],
    ['Total this month $30.00\nUnlimited data is $45.00 a month', 3000, 'USD'],
    // By a name that only may be the total, what is owed or kept somewhere is no other charge.
    ['Importe\n212,76 €\nCrédito disponible ahora: 2.787,24 €\nLímite de la tarjeta: 3.000,00 €', 21276, 'EUR'],
    ['Vas a pagar\n$ 128.000\nDeuda total: $ 1.946.300\nCupo disponible: $ 3.053.700', 12800000, 'COP'],
    ['Instalment 2 of 3\nThis payment\n£65.00\nLeft to pay by March: £70.00', 6500, 'GBP'],
    ['January payment\n$1,188.54\nRemaining balance: $203,417.92', 118854, 'CAD'],
    ['Total cuota 118,40 €\nTe quedarán 28 cuotas, 3.315,20 €', 11840, 'EUR'],
  ])
  each('unsure', [
    ['Total $120.00\nRefundable damage deposit $300.00', 12000, 'USD'],
    ['Total 39,90 €\nFianza 900,00 €', 3990, 'EUR'],
    ['Total 39,90 €\nTe cobraremos 46,90 € al confirmar', 3990, 'EUR'],
    ['Importe 40,00 €\nImporte con recargo 46,90 €', 4000, 'EUR'],
    ['Fare total $3.60\nThis leaves you under $5.00, which triggers a charge: you will be charged $25.00', 360, 'USD'],
  ])
})

test('approved total: a line of the list that the total does not add is asked, but for what is offered, told or explained', () => {
  each('unsure', [
    ['Vestido de lino\n49,95 €\nArreglo de bajos 8,00 €\nTotal 49,95 €', 4995, 'EUR'],
    ['Set menu £210.00\nCorkage £24.00\nTotal: £210.00', 21000, 'GBP'],
    ['Lamp $30.00\nGift wrap $3.00\nTotal $30.00', 3000, 'USD'],
    ['Habitación doble 120,00 €\nDesayuno 12,00 €\nTasa turística 2,00 €\nTotal 120,00 €', 12000, 'EUR'],
    ['Plan Pro $20.00\nExtra seat $8.00\nTotal due today $20.00', 2000, 'USD'],
    ['Entrada general 25,00 €\nGastos de gestión 2,50 €\nTotal 25,00 €', 2500, 'EUR'],
  ])
  each('shown', [
    ['Vestido de lino\n49,95 €\nArreglo de bajos 8,00 €\nTotal 57,95 €', 5795, 'EUR'],
    // To choose from, with none chosen.
    ['Camiseta 19,90 €\nRecogida en tienda: gratis\nEnvío a domicilio 3,90 €\nEnvío exprés 6,90 €\nTotal 19,90 €', 1990, 'EUR'],
    ['Subtotal $30.00\nShipping\nFree pickup in store\nStandard delivery $5.00\nNext day $12.00\nOrder total $30.00', 3000, 'USD'],
    ['Lámpara 30,00 €\nSeguro opcional 3,00 €\nTotal 30,00 €', 3000, 'EUR'],
    ['Lamp $30.00\nAdd gift wrap $3.00\nTotal $30.00', 3000, 'USD'],
    // Told: the tax in it, what is saved, the old price, the parts, what costs nothing.
    ['Lámpara 30,00 €\nIVA 5,21 €\nTotal 30,00 €', 3000, 'EUR'],
    ['Lámpara 30,00 €\nAhorras 5,00 €\nEn 3 plazos de 10,00 €\nTotal 30,00 €', 3000, 'EUR'],
    ['Your donation £20.00\nGift Aid adds £5.00 at no cost to you\nTotal to pay £20.00', 2000, 'GBP'],
    ['Zapatos 48,20 €\nCalcetines 6,00 €\nCódigo HOLA −6,00 €\nTotal 48,20 €', 4820, 'EUR'],
    ['Factura de luz 48,20 €\nPotencia 12,10 €\nEnergía 30,00 €\nImpuestos 6,10 €\nTotal 48,20 €', 4820, 'EUR'],
  ])
})

test('approved total: a price by weight, of one bought alone or paid somewhere else is not charged besides', () => {
  each('shown', [
    ['Total 17,94 €\n2,99 € por litro', 1794, 'EUR'],
    ['Total $21.98\n$2.42 per 100 g', 2198, 'CAD'],
    ['Total 12,40 €\n6,20 €/kg', 1240, 'EUR'],
    ['Total 8,60 €\nBillete sencillo: 1,45 €', 860, 'EUR'],
    ['Total 102,00 €\nDía suelto: 7,20 €', 10200, 'EUR'],
    ['Total 15,00 €\nEn el bar: palomitas y refresco por 8,50 €', 1500, 'EUR'],
    ['Total $39.00\nGuest passes are $12.00 at the front desk', 3900, 'USD'],
    ['Total £52.00\nA second bin would be £38.00', 5200, 'GBP'],
    ['Total 39,90 €\nCombínalo con\nBufanda tejida 19,90 €\nGorro a juego 14,90 €', 3990, 'EUR'],
    ['Total $30.92\nGoes well with\nWool socks $9.00', 3092, 'USD'],
  ])
  each('unsure', [
    ['Total 114,00 €\nTasa turística: 0,99 € por persona y noche, la sumamos al cargo de hoy.', 11400, 'EUR'],
    ['Total 34,18 €\nBolsas: 0,15 € cada una; te cobraremos las que hagan falta', 3418, 'EUR'],
    ['Total 27,85 €\nHielo seco: 2,00 € por bulto', 2785, 'EUR'],
  ])
})

test('approved total: for a month or for one of them, on a page that speaks of several, is asked', () => {
  each('unsure', [
    ['Your price today\n$6.99/month\nOne payment for the full 12 months', 699, 'USD'],
    ['Monthly rent\n$1,420.00\nDue at signing: first and last month', 142000, 'USD'],
    ['Rent per month\n£780.00\nWithout a guarantor, rent is paid six months up front', 78000, 'GBP'],
    ['Monthly premium\n£18.64\nWe take the first two months together on the day your cover starts.', 1864, 'GBP'],
    ['Price per lesson\n$42.00\nWinter term: 10 lessons', 4200, 'CAD'],
    ['Flight segments: 4\nPrice per segment\n$39.00', 3900, 'USD'],
    ['Dispositivos: 3\nTotal por dispositivo\n12,99 €', 1299, 'EUR'],
    ['Archivo: certificado.pdf (5 páginas)\nImporte por página\n28,00 €', 2800, 'EUR'],
  ])
  each('shown', [
    ['Total $6.99/month\nFree for 3 months, then renews', 699, 'USD'],
    ['Cuota mensual\n24,90 €\nSin permanencia de 12 meses', 2490, 'EUR'],
    ['Total 62,30 €\n3 dispositivos\n2 páginas', 6230, 'EUR'],
  ])
})

test('approved total: a note that more is to come is asked though it gives no price', () => {
  each('unsure', [
    ['Total 16,40 €\nEsperas y peajes se suman al cobro.', 1640, 'EUR'],
    ['Total 263,40 €\nLa tarifa no está garantizada. Si sube mientras emitimos, cobraremos el precio vigente.', 26340, 'EUR'],
    ['Total 58,32 €\nLo que va al peso se cobra según lo que pese: el cargo puede ser hasta un 10 % superior.', 5832, 'EUR'],
    ['Total 43,60 €\nPagarás la cuenta más la propina elegida.', 4360, 'EUR'],
    ["Total $50.00\nUnless you untick this box, we'll add 3% so your whole gift reaches families.", 5000, 'USD'],
    ['Total £62.45\nIt could go up if we pick heavier items.', 6245, 'GBP'],
    ['Total CA$229.00\nTaxes, fees and charges are extra and collected now.', 22900, 'CAD'],
    ['Tip is added to your payment total\nTotal $40.00', 4000, 'USD'],
  ])
  each('shown', [
    // The page has a line or a box for it over the total.
    ['Tip\n$\nTip is added to your payment total\nTotal $40.00', 4000, 'USD'],
    ['Propina 4,00 €\nPropina se suma al total\nTotal 44,00 €', 4400, 'EUR'],
    ['Total 34,90 €\nLos puntos se suman a tu cuenta al recibirlo', 3490, 'EUR'],
    ['Linen apron was added to your cart\nTotal $34.90', 3490, 'USD'],
    ['Total 34,90 €\nSin cargos extra: nunca se añade nada', 3490, 'EUR'],
  ])
})

test('approved total: what only sounds like a charge, is settled already or is for another time does not get in the way', () => {
  each('shown', [
    ['Total $40.00\nIf you cancel after Jan 10, you will be charged $50.00', 4000, 'USD'],
    ['Total $40.00\nYou will be charged $50.00 if you do not show up', 4000, 'USD'],
    ['Total 40,00 €\nSi cancelas más tarde, se te cobrarán 60,00 €', 4000, 'EUR'],
    ['Total $40.00\nLate fee $25.00 after the due date', 4000, 'USD'],
    ['Total $40.00\nIf you cancel later, a fee of $30.00 applies', 4000, 'USD'],
    ['Total 40,00 €\nGastos de cancelación 30,00 €', 4000, 'EUR'],
    ['Total 40,00 €\nCargo por devolución 5,00 €', 4000, 'EUR'],
    ['Total $40.00\nIncludes a $4.00 service fee', 4000, 'USD'],
    ['Total $40.00\nService fee $4.00 included', 4000, 'USD'],
    ['Total $40.00\nIncludes taxes and fees of $6.00', 4000, 'USD'],
    ['Total 40,00 €\nIncluye 4,00 € de gastos de gestión', 4000, 'EUR'],
    ['Total $40.00\nNo booking fees', 4000, 'USD'],
    ['Total $40.00\nSave $5.00 on fees with Plus', 4000, 'USD'],
    ['Total 40,00 €\n0 % de comisión', 4000, 'EUR'],
    ['Total 40,00 €\nTe faltan 9,00 € para ahorrarte los gastos de envío', 4000, 'EUR'],
    ['Subtotal $30.00\nShipping $5.00\nTotal $35.00\nShipping calculated at checkout', 3500, 'USD'],
    ['Subtotal $30.00\nShipping\nFree\nTotal $30.00\nShipping calculated at checkout', 3000, 'USD'],
    ['Subtotal 30,00 €\nEnvío gratis\nTotal 30,00 €\nLos gastos de envío se calculan en la pantalla de pago', 3000, 'EUR'],
    ['Subtotal sin IVA 28,84 €\nIVA 6,06 €\nTotal 34,90 €', 3490, 'EUR'],
    ['Precios sin IVA\nBase 28,84 €\nIVA 6,06 €\nTotal 34,90 €', 3490, 'EUR'],
    ['Total $40.00\nPay with your card and get 5% cashback', 4000, 'USD'],
    ['Total $40.00\n+5% cashback with your card', 4000, 'USD'],
    ['Total 34,90 €\nEnvío estándar 4,90 €\nEnvío exprés 9,90 €', 3490, 'EUR'],
    ['Subtotal 30,00 €\nEnvío 4,90 €\nTotal 34,90 €\nEnvío 4,90 €', 3490, 'EUR'],
    ['Total $4.99/mo\nBilled monthly', 499, 'USD'],
    ['Total 45,00 €\nPrecio por persona 22,50 €\n2 adultos', 4500, 'EUR'],
    ['Total $34.90\nPrices in USD', 3490, 'USD'],
    ['Total $34.90\nAll prices are in US dollars', 3490, 'USD'],
    ['Total $34.90\nAll prices are in Canadian dollars', 3490, 'CAD'],
    ['Total 34,90 €\nEl cobro se hará en EUR', 3490, 'EUR'],
    ['Total $20.00\nOrder 1\nTotal $20.00', 2000, 'USD'],
    ['Total 34,90 €\ni\nMás información', 3490, 'EUR'],
    ['Total\ni\n34,90 €', 3490, 'EUR'],
    ['Total 40,00 €\nPortes gratis', 4000, 'EUR'],
    ['Subtotal $35.00\nTotal\n$30.00\nShipping\nFree', 3000, 'USD'],
    ['Tax\n$2.00\nTotal\n$35.00\nShipping\nFree', 3500, 'USD'],
    ['Yoga mat\n$29.99\n30 days to return it\nBuy now', 2999, 'USD'],
    ['Total $34.90 for 2 adults and 1 child', 3490, 'USD'],
    ['Total 34,90 €\nMás detalles del envío', 3490, 'EUR'],
    ['Total to pay\n$237.80\nor 4 interest-free payments of $59.45\nFare\n$182.52\nShipping\n$26.67\nHandling\n$28.61\nPay', 23780, 'USD'],
    ['Total to pay\n$237.80\nSpend $79.00 more for free shipping\nFare\n$182.52\nShipping\n$26.67\nHandling\n$28.61\nPay', 23780, 'USD'],
  ])
})

test('approved total: her amount is told as the page writes it, and one that none of its totals says and one goes over is told as short', () => {
  for (const [page, cents, currency, hers, short] of [
    ['Esterilla 34,90 €\nTotal del pedido 34,90 €', 3490, 'EUR', '34,90 €', false],
    ['Taza $450.00\nTotal (MXN) $450.00', 45000, 'MXN', '$450.00 MXN', false],
    ['Recibo de la luz\nImporte del recibo 34,90 €\nMes anterior 31,20 €', 3490, 'EUR', '34,90 €', false],
    ['Esterilla 29,99 €\nTotal 34,90 €', 2999, 'EUR', '29,99 €', true],
    ['Total estimado con IVA 59,98 €\nEsterilla 29,99 €', 2999, 'EUR', '29,99 €', true],
    // A part of it, on a total line of its own, and one above all that the page writes.
    ['Total (USD) $1,200.00\nDue now $600.00', 60000, 'USD', '$600.00', false],
    ['Total 29,99 €', 3490, 'EUR', undefined, false],
    ['Cargando…', 3490, 'EUR', undefined, false],
  ] as const) {
    const read = approvedTotal(page, cents, currency)
    assert.deepEqual([read.hers, read.short], [hers, short], page)
  }
})

test('approved total: every dollar, and every other sign, is read as whose it is', () => {
  // Whose the total is, told between its name and its price, is told on the card too.
  assert.deepEqual(approvedTotal('Total\nCAD $31.93', 3193, 'USD').totals, ['Total $31.93 CAD'])
  assert.deepEqual(approvedTotal('Total (CAD) $31.93', 3193, 'USD').totals, ['Total (CAD) $31.93'])
  for (const [page, currency] of [['Total\nCAD $31.93', 'CAD'], ['Total\nMXN $31.93', 'MXN'], ['Total\n(USD) $31.93', 'USD']] as const) {
    assert.equal(approvedTotal(page, 3193, currency).says, 'shown', page)
    assert.equal(approvedTotal(page, 3193, currency === 'CAD' ? 'USD' : 'CAD').says, 'other', page)
  }
  each('shown', [
    ['Total S/ 34.90', 3490, 'PEN'], ['Total S/.34.90', 3490, 'PEN'], ['Total ¥3,490', 349000, 'JPY'], ['Order total\nUS $34.90', 3490, 'USD'],
    ['Total C$34.90', 3490, 'CAD'], ['Total CDN$ 34.90', 3490, 'CAD'], ['Total MEX$ 34.90', 3490, 'MXN'], ['Total A$34.90', 3490, 'AUD'], ['Total R$ 34,90', 3490, 'BRL'], ['Total $34.90 MXN', 3490, 'MXN'], ['Total $ 34.900', 3490000, 'COP'],
  ])
  each('other', [
    ['Total CDN$ 34.90', 3490, 'USD'], ['Total CAN$ 34.90', 3490, 'USD'], ['Total Mex$ 34.90', 3490, 'USD'], ['Total COL$ 34.900', 3490000, 'USD'],
    ['Total C$34.90', 3490, 'USD'], ['Total A$34.90', 3490, 'USD'], ['Total HK$34.90', 3490, 'USD'], ['Total R$34,90', 3490, 'USD'],
    ['Total $34.90 CAD', 3490, 'USD'], ['Total $34.90 (CAD)', 3490, 'USD'], ['Order total US $34.90', 3490, 'MXN'], ['Total S/134.90', 3490, 'PEN'],
  ])
  // Every sign that is of one currency, two that share theirs, and money said in words.
  each('shown', [
    ['Total ₹3,490.00', 349000, 'INR'], ['Total ₡28.500', 2850000, 'CRC'], ['Total C$ 350.00', 35000, 'NIO'], ['Total C$ 34.90', 3490, 'CAD'],
    ['Total 34,90 euros', 3490, 'EUR'], ['Total: 45 soles', 4500, 'PEN'], ["Total 45'50 €", 4550, 'EUR'],
  ])
  each('other', [['Total 34,90 euros', 3590, 'EUR'], ['Total ₡28.500', 2850000, 'COP'], ["Total 45'50 €", 455000, 'EUR']])
  // Signs Faro does not know, and pages that name other money than hers.
  each('unsure', [
    ['Total 349,00 zł', 34900, 'PLN'], ['Totalt 349 kr', 34900, 'SEK'],
    ['All prices are in AUD\nTotal $34.90', 3490, 'USD'], ['Total $34.90 US dollars', 3490, 'MXN'], ['Total US$34.90 ≈ MXN 700.00', 3490, 'USD'],
    ['Total US$34.90 MXN', 3490, 'USD'], ['Total US$34.90 MXN', 3490, 'MXN'],
    ['Total $34.90 cad', 3490, 'USD'],
    ['Total $34.90 Canadian dollars', 3490, 'USD'],
    ['Total $450.00 pesos argentinos', 45000, 'MXN'],
    ['Total 34,90 €\nYour card will be charged US$37.69', 3490, 'EUR'],
    ['Total 34,90 €\nYour card will be charged £29.90', 3490, 'EUR'],
  ])
})

test('approved total: a figure is read whole, however the page draws it', () => {
  each('shown', [
    ['Total 34,9 €', 3490, 'EUR'], ["Total CHF 1'234.50", 123450, 'CHF'], ['Total 1 234,50 €', 123450, 'EUR'], ['Total 1\u00a0234,50 €', 123450, 'EUR'],
    ['Total\n$34\n.90', 3490, 'USD'], ['Total\n$\n34\n.\n90', 3490, 'USD'], ['Total \u202a$34.90\u202c', 3490, 'USD'],
  ])
  each('other', [
    ['Total 34,9 €', 900, 'EUR'], ["Total CHF 1'234.50", 100, 'CHF'], ["Total 1'234.50 CHF", 23450, 'CHF'], ['Total 1 234,50 €', 23450, 'EUR'],
    ['Total\n$34\n.90', 3400, 'USD'], ['Total $1\u200b34.90', 3490, 'USD'], ['Total $ 34.900', 3490, 'USD'],
  ])
})

test('what weighs in a total she is asked about: its lines, every amount from hers up and what it says; never a cheaper price beside it', () => {
  const page = 'Cuota 29,99 €\nSeguro 5,20 €\nTotal garantizado 34,90 €\nTe puede gustar: taza 9,99 €'
  const weighs = (text: string, button?: string) => approvedTotal(text, 3490, 'EUR', button).weighs
  assert.equal(weighs(page.replace('9,99 €', '8,50 €')), weighs(page), 'another offer')
  for (const other of [
    page.replace('garantizado', 'orientativo'),
    page.replace('Seguro 5,20 €', 'Seguro 50,20 €'),
    `${page}\nCargo final 44,90 €`,
    `${page}\n${'Taza 1,00 €\n'.repeat(40)}Cargo final 44,90 €`,
    `${page}\nCargo final 449 kr`,
    `${page}\nTotal del pedido 34,90 €`,
    `${page}\nPagar 34,90 €`.replace('Pagar 34,90', 'Pagar 44,90'),
  ]) assert.notEqual(weighs(other), weighs(page), other)
  assert.notEqual(weighs(page, 'Pagar 44,90 €'), weighs(page), 'the button to press charges another')
  const less = (text: string) => approvedTotal(text, 2999, 'EUR').weighs
  assert.notEqual(less('Total 34,90 €\nDescuento -4,91 €\nA tu tarjeta 29,99 €'), less('Total 34,90 €\nA tu tarjeta 29,99 €'), 'what it says of the amount')
})

test('what leaves a total open weighs in it too, and is told as the page writes it; an offer that changes does not', () => {
  const read = (text: string) => approvedTotal(text, 3490, 'EUR', 'Pagar')
  for (const [page, open, later] of [
    ['Total 34,90 €\nGastos de gestión 1,00 €', ['Gastos de gestión 1,00 €'], ['Total 34,90 €\nGastos de gestión 30,00 €', 'Total 34,90 €\nGastos de gestión 1,00 €\nSeguro de anulación 29,00 €', 'Total 34,90 €']],
    ['Total 34,90 €\nGastos de gestión\n1,00 €', ['Gastos de gestión 1,00 €'], ['Total 34,90 €\nGastos de gestión\n30,00 €']],
    ['Total 34,90 €\nSeguro de anulación\n5,00 €', ['Seguro de anulación 5,00 €'], ['Total 34,90 €\nSeguro de anulación\n29,00 €']],
    ['Total 34,90 €\nRecargo por tarjeta 3 %', ['Recargo por tarjeta 3 %'], ['Total 34,90 €\nRecargo por tarjeta 30 %']],
    ['Total 34,90 €\nPrecios sin IVA', ['Precios sin IVA'], ['Total 34,90 €\nEsperas y peajes se suman al cobro']],
    ['Total 34,90 €\n2 x 34,90 €', ['2 x 34,90 €'], ['Total 34,90 €\n6 x 34,90 €']],
    ['34,90 € por persona\n2 personas', [], ['34,90 € por persona\n6 personas']],
    ['Precio por entrada 34,90 €\nEntradas\n2', ['Entradas 2'], ['Precio por entrada 34,90 €\nEntradas\n6']],
    // a service, a tax, and a charge named after its price
    ['Total 34,90 €\nMontaje 5,00 €', ['Montaje 5,00 €'], ['Total 34,90 €\nMontaje 30,00 €']],
    ['Total 34,90 €\nIVA 7,33 €', ['IVA 7,33 €'], ['Total 34,90 €\nIVA 14,00 €']],
    ['Total 34,90 €\n3,00 € de propina', ['3,00 € de propina'], ['Total 34,90 €\n30,00 € de propina']],
    ['Total 34,90 €\nLimpieza con sábanas incluidas 6,00 €', ['Limpieza con sábanas incluidas 6,00 €'], ['Total 34,90 €\nLimpieza con sábanas incluidas 26,00 €']],
    // how many times a price is charged, whatever else its line says
    ['Price per lesson 34,90 €\nLessons 10', ['Lessons 10'], ['Price per lesson 34,90 €\nLessons 20']],
    ['34,90 € por clase\n10 clases', [], ['34,90 € por clase\n20 clases']],
    ['34,90 €/asiento\nAsientos: 5', [], ['34,90 €/asiento\nAsientos: 50']],
    ['34,90 €/mes\n3 meses facturados a la vez', ['3 meses facturados a la vez'], ['34,90 €/mes\n12 meses facturados a la vez']],
    ['34,90 € por noche\n2 noches · Quedan 3 habitaciones', [], ['34,90 € por noche\n9 noches · Quedan 3 habitaciones']],
    ['34,90 € por hora\n3 horas de alquiler', [], ['34,90 € por hora\n8 horas de alquiler']],
    ['Total 34,90 €\nEnvío 2,00 €\nCantidad: 2 · En stock', ['Envío 2,00 €'], ['Total 34,90 €\nEnvío 2,00 €\nCantidad: 20 · En stock']],
    ['Total 34,90 €\nEnvío 2,00 €\nCantidad: 2 (en stock)', ['Envío 2,00 €'], ['Total 34,90 €\nEnvío 2,00 €\nCantidad: 20 (en stock)']],
    // of a line that says several things, only what leaves it open
    ['Total 34,90 €\nGastos de gestión 1,00 € · Quedan 5 entradas', ['Gastos de gestión 1,00 €'], ['Total 34,90 €\nGastos de gestión 9,00 € · Quedan 5 entradas']],
  ] as [string, string[], string[]][]) {
    const its = read(page)
    assert.deepEqual([its.says, its.open], ['unsure', open], page)
    for (const other of later) assert.notEqual(read(other).weighs, its.weighs, other)
    for (const besides of ['Taza 9,99 €', 'Plato 8,50 €', '12 personas lo están viendo', 'Quedan 3 unidades', '3 people have this in their cart', 'Últimas\n5']) assert.equal(read(`${page}\n${besides}`).weighs, its.weighs, `${page}\n${besides}`)
  }
  assert.deepEqual(read('Total 34,90 €').open, [])
  // Also where the page writes another total.
  const [fee, more] = ['3,00 €', '30,00 €'].map((its) => read(`Total 44,90 €\nGastos de gestión ${its}`))
  assert.deepEqual([fee!.says, more!.says, fee!.weighs === more!.weighs], ['other', 'other', false])
})

test('what moves by itself on a page that leaves its total open is no change of it; what is hers is', () => {
  const read = (line: string) => approvedTotal(`Total 34,90 €\nGastos de gestión 1,00 €\n${line}`, 3490, 'EUR', 'Pagar')
  for (const [now, soon] of [
    // the time she has, also in the line that leaves it open
    ['Paga antes de 09:58 o se añadirán gastos de gestión de 1,00 €', 'Paga antes de 09:12 o se añadirán gastos de gestión de 1,00 €'],
    ['Tienes 09:58 para completar la compra de tus 2 entradas', 'Tienes 09:12 para completar la compra de tus 2 entradas'],
    ['Tienes 9 min 58 s para comprar tus 2 entradas', 'Tienes 9 min 12 s para comprar tus 2 entradas'],
    ['Your 2 tickets are held for 09:58', 'Your 2 tickets are held for 09:12'],
    // how many others there are
    ['12 personas han reservado hoy', '14 personas han reservado hoy'], ['Hoy lo han pedido 12 personas', 'Hoy lo han pedido 14 personas'],
    ['12 personas lo tienen en su cesta', '14 personas lo tienen en su cesta'], ['En la cesta de 12 personas', 'En la cesta de 14 personas'],
    ['12 personas (3 de España) lo están viendo', '14 personas (4 de España) lo están viendo'], ['87 users online', '88 users online'],
    ['Hay 35 personas delante de ti', 'Hay 31 personas delante de ti'], ['12 people added this to cart', '14 people added this to cart'],
    ['12 people booked this today', '14 people booked this today'], ['In 12 people’s carts', 'In 14 people’s carts'],
    // and how many are left
    ['Solo hay 5 entradas a este precio', 'Solo hay 4 entradas a este precio'], ['Only 5 tickets at this price', 'Only 4 tickets at this price'], ['5 tickets remaining', '4 tickets remaining'],
    // and the things a page offers, whatever it says of each
    ['Taza 9,99 € Envío gratis', 'Plato 8,50 € Envío gratis'], ['Taza\n9,99 € Entrega mañana', 'Plato\n8,50 € Entrega mañana'], ['Taza 9,99 € (IVA incl.)', 'Plato 8,50 € (IVA incl.)'], ['Taza 9,99 € · Envío 2,99 €', 'Plato 8,50 € · Envío 1,99 €'],
    ['Cafetera Express 29,99 €', 'Cafetera Express 24,99 €'], ['Antes 12,00 €\n9,99 € sin gastos de envío', 'Antes 10,00 €\n8,50 € sin gastos de envío'],
  ]) {
    assert.equal(read(now!).says, 'unsure', now)
    assert.equal(read(now!).weighs, read(soon!).weighs, now)
  }
  for (const [hers, other] of [
    ['2 artículos en tu cesta', '20 artículos en tu cesta'], ['Carrito (2 artículos)', 'Carrito (20 artículos)'], ['Tu pedido: 2 artículos', 'Tu pedido: 20 artículos'], ['Your cart: 2 items', 'Your cart: 20 items'],
    ['Reserva para 2 personas', 'Reserva para 6 personas'], ['2 personas, 3 noches', '6 personas, 3 noches'], ['Your 2 tickets are held for 09:58', 'Your 8 tickets are held for 09:58'],
  ]) assert.notEqual(read(hers!).weighs, read(other!).weighs, hers)
})

test('a total in a sign that several countries write is read as the page writes it', () => {
  for (const [sign, currency] of [['C$', 'C$'], ['Bs', 'BS']] as const) {
    const [clear, fee, more, other] = ['Total # 45.00', 'Total # 45.00\nService fee # 4.00', 'Total # 45.00\nService fee # 9.00', 'Total # 54.00'].map((page) => approvedTotal(page.replaceAll('#', sign), 4500, currency))
    assert.deepEqual([clear, fee, more, other].map((read) => read!.says), ['shown', 'unsure', 'unsure', 'other'], sign)
    assert.notEqual(fee!.weighs, more!.weighs, sign)
  }
})

test('the prices of a page are told as it writes them, and one is kept in its own currency', () => {
  assert.deepEqual(pricesIn('Taza US$ 12.50\nPlato 34,90 €\nCena S/ 45.00\nVuelo $450.00 MXN\nOtro plato 34,90 €\n2 tazas, 20/12/2026'), ['US$ 12.50', '34,90 €', 'S/ 45.00', '$450.00 MXN'])
  for (const [text, cents, currency] of [['$450.00 MXN', 45000, 'MXN'], ['S/ 45.00', 4500, 'PEN'], ['¥3,490', 349000, 'JPY'], ['$12.50', 1250, 'USD'], ['CA$12.50', 1250, 'CAD'], ['1.234,56 €', 123456, 'EUR'],
    // One written as a sum is what the sum comes to.
    ['34,90 € x 2 = 69,80 €', 6980, 'EUR'], ['2 x 34,90 €', 6980, 'EUR'], ['40,00 € + 4,00 € de gastos', 4400, 'EUR']] as const) {
    assert.deepEqual(priceIn(text), { cents, currency }, text)
  }
  assert.equal(priceIn('Gratis'), undefined)
  assert.equal(priceIn('0,00 €'), undefined)
})

test('under a rule the total has to be written with its currency, and nothing may be added to it', () => {
  for (const [page, button, goes] of [
    ['Subtotal $18.00\nTax $2.00\nTotal USD 20.00', undefined, true],
    ['Total USD 20.00', 'Pay $20.00', true],
    ['Total $20.00', undefined, false],
    ['Total USD 20.00', 'Pay $25.00', false],
    ['Total USD 20.00\nService fee $2.00', undefined, false],
    ['Total USD 20.00\nFees $4.00\nTotal with fees $24.00', undefined, false],
    ['Total USD 20.00\nYour card will be charged $24.00', undefined, false],
    ['Total USD 20.00\nTax calculated at checkout', undefined, false],
  ] as const) assert.equal(totalForARule(page, 2000, 'USD', button), goes, `${page} · ${button}`)
})

test('approved total: each rule about the rest of a page, on a page where nothing else decides', () => {
  each('shown', [
    // names first and prices after, also two of them, or with nothing taken off
    ['Subtotal\nTotal\n34,90 €\n34,90 €', 3490, 'EUR'],
    ['Descuento\nSubtotal\nTotal\n0,00 €\n30,00 €\n30,00 €', 3000, 'EUR'],
    // the figure over the total is the one of the line above
    ['Subtotal\n$40.00\nTotal\n$35.00\nTax\n$0.00', 3500, 'USD'],
    // the price of a product, with its tax
    ['Drill\n£48.00 inc VAT\nDiscount −£8.00\nTotal £40.00', 4000, 'GBP'],
    ['Total £40.00\nPay now\nSee it in the shop\nDrill\n£48.00 inc VAT', 4000, 'GBP'],
    ['2 artículos\n24,00 €\nTransporte\n4,50 €\nTotal\n28,50 €\nImpuestos\n4,95 €', 2850, 'EUR'],
    // what is taken off, whatever its name
    ['Total 40,00 €\nCódigo NAVIDAD\n−5,00 €', 4000, 'EUR'],
    // what the total has already
    ['Base 40,00 €\n+ IVA 8,40 €\nTotal 48,40 €\nPagar\nLos precios del catálogo van sin IVA', 4840, 'EUR'],
    ['Subtotal 30,00 €\nEnvío gratis\nTotal 30,00 €\nLos gastos de envío se calculan en la pantalla de pago', 3000, 'EUR'],
    ['Subtotal $30.00\nShipping\nFree\nTotal $30.00\nShipping calculated at checkout', 3000, 'USD'],
    ['Mug $30.00\nShipping $5.00\nTotal $35.00\nPay\nShipping is added to every order', 3500, 'USD'],
    // told again, with another word for it or with none
    ['Taza\n30,00 €\nEnvío\n4,90 €\nTotal\n34,90 €\nPagar\nGastos de envío 4,90 €', 3490, 'EUR'],
    ['Mug $30.00\nDelivery $4.90\nTotal $34.90\nPay\nShipping $4.90', 3490, 'USD'],
    ['Mug $30.00\nDesk mat $5.00\nTotal $35.00\nPay\n$5.00', 3500, 'USD'],
    // only for paying late, or for giving it back
    ['Total 40,00 €\nPagar\nRecargo por retraso: 3 € + IVA', 4000, 'EUR'],
    ['Total $187.50\nA 1.5% penalty is added to balances unpaid after January 20', 18750, 'USD'],
    // a conversion, a part, a payment of many, another plan
    ['Estimated total $40.00\napprox. 37,00 €', 4000, 'USD'],
    ['Total $214.00\n$17.84/mo with your card', 21400, 'USD'],
    ['Total $9.99\nSwitch to annual and save 20%: $95.88 billed annually', 999, 'USD'],
    ['Total 9,99 €\n¿Sois un equipo? Plan Estudio, desde 49,00 €/mes + IVA', 999, 'EUR'],
    ['Payment amount\n$842.19\nCurrent balance\n$901.55', 84219, 'USD'],
    // paid there, or only if she adds it
    ['You pay £267.00\nBringing a dog? £15.00 per stay, payable at reception', 26700, 'GBP'],
    ['Total 40,00 €\nEnvío a Canarias 4,90 €\nEnvío a Baleares 3,90 €', 4000, 'EUR'],
    ['Total 41,95 €\nEnviar flores\nAcompáñalo con unos bombones\n7,50 €\nAñadir', 4195, 'EUR'],
    ['Total $40.00\nThe lamp is added to your bag', 4000, 'USD'],
  ])
  each('unsure', [
    // still to come, though something else is free
    ['Lamp $40.00\nShipping is calculated at the next step. Free returns\nTotal $40.00', 4000, 'USD'],
    ['Plan Negocio $1,299.00 + IVA\nTotal $1,299.00\n¿Factura? Captura tu RFC\nPagar', 129900, 'MXN'],
    ['Total $45,000\nPagar\n* Valor sin cargo por servicio (15%)', 4500000, 'CLP'],
    // a line of its own over the total, with no price: it is not counted there
    ['Lunch $40.00\nService charge\nTotal $40.00\nService charge is added to your bill at the table', 4000, 'USD'],
    ["Total $40.00\nWe'll add $5.00 for the bag", 4000, 'USD'],
    // one shipping under it, even over the price of what is bought
    ['Total 10,00 €\nEnvío 12,00 €', 1000, 'EUR'],
    ['Total 10,00 €\nEnvío\n12,00 €', 1000, 'EUR'],
    ['Total 40,00 €\nEnvío a Canarias 4,90 €', 4000, 'EUR'],
    // not a payment of some, nor in her currency, nor a gift to choose
    ['Total $812.40\nInsurance $1.00/mo', 81240, 'USD'],
    ['Total 34,90 €\nPagar 1 artículo\nSeguro 34,89 €', 3490, 'EUR'],
    ['Estimated total $40.00\n2 x 20,00 €', 4000, 'USD'],
    ['Total 44,90 €\nPropina\n2,00 €\nPagar', 4490, 'EUR'],
    ['Total S/ 122.90\nEl pago entra en euros (29,00 €) y tu banco hace el cambio', 12290, 'PEN'],
    // a fee is one whatever happens later
    ['Total $40.00\nBooking fee $4.00 non-refundable if you cancel', 4000, 'USD'],
    // over the total, and not in it
    ['Lamp $30.00\nTire storage\n$6.00\nTotal\n$30.00', 3000, 'USD'],
    ['Lamp $30.00\nYou save −$5.00\nGift wrap $3.00\nTotal $30.00', 3000, 'USD'],
  ])
})

// Every word of the lists of the judge that no page above needs has here the shortest one that does: without the word, its page would be told otherwise.
test('approved total: every word that names, excuses or adds a price', () => {
  each('shown', [
    // what is offered beside it, and its button
    ['Lamp $37.45\nTotal price: $52.80\nAdd both to cart', 3745, 'USD', 'Buy now'],
    ['Total 44,90 €\nPagar\nAñadir los 2 al carrito', 4490, 'EUR', 'Pagar'],
    ['Total $160.00\nExpedited processing (optional) $60.00', 16000, 'USD', 'Pay'],
    ['Total $34.90\nYou may also like\nCap $15.00', 3490, 'USD', 'Place order'],
    ['€64.90\n€5.00\nTotal (tax incl.)\n€69.90\nYou might also like\n€24.50', 6990, 'EUR', 'Place order'],
    ['Total 25,40 €\nLos más vendidos\nTaza 9,90 €', 2540, 'EUR', 'Pagar'],
    ['Total $25.40\nBest sellers\nMug $9.90', 2540, 'USD', 'Pay'],
    ['Total: $26.940\nPuntos por esta compra: 220\nOtros clientes también compraron\n$11.250', 2694000, 'CLP', 'Confirmar pedido'],
    ['Total\n19,80 €\nCompleta tu plan\n3,50 €', 1980, 'EUR', 'Pagar'],
    ['Total a pagar (IVA incluido)\n62,40 €\nÚltimas facturas\n58,90 €', 6240, 'EUR', 'Pagar factura'],
    ['Importe pendiente\n61,25 €\nFacturas anteriores\n58,10 €', 6125, 'EUR', 'Pagar'],
    ['Total $40.00\nMake it a gift\nGift wrap for $5.00', 4000, 'USD', 'Pay'],
    ['Total\n$33.98\nAdd popcorn before you arrive\nLarge popcorn $8.79', 3398, 'USD', 'Complete My Purchase'],
    ['Total\n84,98 €\n69,98 €\n7,50 €\n7,50 €\nTotal\n84,98 €\nAñade a tu viaje\nFast Track 9,00 €', 8498, 'EUR', 'Pagar'],
    ['Total\n$176.45\nInsure your tickets\nTicket insurance is $9.00 per ticket', 17645, 'USD', 'Place Order'],
    ['Precio total\n143,00 €\nExtras opcionales\nDesayuno 9,00 € por persona y día', 14300, 'EUR', 'Pagar 143,00 €'],
    ['Total\n55,00 €\nOtros bonos\nBono 5 sesiones 30,00 €', 5500, 'EUR', 'Comprar bono'],
    ['Total $34.90\nSocks $9.00\nAdd +', 3490, 'USD', 'Pay'],
    ['Total\n$ 389.999\nTotal a pagar en 1 pago $ 389.999\nCFT 0,00%\nGarantía extendida 12 meses $ 58.500\nAgregar', 38999900, 'ARS', 'Finalizar compra'],
    // its names, alone or with a price for less beside them
    ['Conceptos\tImporte\nPrecios públicos por asignaturas\t293,04 €\nTotal matrícula\t319,52 €\nTotal a abonar ahora\t319,52 €', 31952, 'EUR', 'Pagar matrícula'],
    ['Total due now\n$121.75\nDeductible on claims: $500.00', 12175, 'CAD', 'Pay premium'],
    ['4,99 €\nSuma total\n84,98 €', 8498, 'EUR', 'Comprar ahora'],
    ['3er trimestre 2026 · 112,50 € · Abonada\nImporte a abonar\n112,50 €', 11250, 'EUR', 'Abonar cuota'],
    ['Gastos 0,00 €\nTotal a ingresar 12,00 €', 1200, 'EUR', 'Pagar'],
    ['£17.06 x 12 (total £204.75)\nYou have chosen: 12 months, single payment\nAmount to pay: £195.00', 19500, 'GBP', 'Continue'],
    ['Total de enero\n27,50 €\nEl abono anual son 275,00 €, con dos meses de regalo', 2750, 'EUR', 'Pagar este mes'],
    ['Amount £168.21\nBasket total £168.21\nAnnual charge 2026/27: £1,682.10', 16821, 'GBP', 'Pay now'],
    ['$201.93\n$15.95\nYou Pay\n$217.88', 21788, 'USD', 'Place Your Order'],
    ["- $40.32\nTotal\n$403.20\n$362.88\n12.4% TAX\nCity tax\n$4.85\nYou'll be charged the total price of $362.88 now", 36288, 'USD', 'Complete booking'],
    ['Amount outstanding\n£615.00\nInstalment 3\t£615.00\t9 April 2027', 61500, 'GBP', 'Pay now'],
    ['$1,104.62\n$318.40\nMonthly payment\n$1,423.02', 142302, 'USD', 'Make a payment'],
    ["Minimum payment\n£25.00\nYou're paying\n£312.45\nAvailable to spend £2,187.55", 31245, 'GBP', 'Make payment'],
    // what goes between its name and its price
    ['Total\n(2 items)\n45,00 €', 4500, 'EUR', 'Pagar'],
    ['Total\n2 noches, 2 adultos\n45,00 €', 4500, 'EUR', 'Pagar'],
    ['Total\nTaxes and fees included\n$45.00', 4500, 'USD', 'Pay'],
    ['Total\nIVA incl.\n45,00 €', 4500, 'EUR', 'Pagar'],
    // what is charged another day
    ['Total hoy 1,00 €\nA partir del 25 ene se te cobrarán\n9,99 €/mes', 100, 'EUR', 'Suscribirme'],
    ["Total due today $4.99\nThen you'll pay\n$9.99/month", 499, 'USD', 'Subscribe'],
    ['Total hoy 4,99 €\nDespués pagarás\n9,99 €/mes', 499, 'EUR', 'Pagar'],
    ['Total due now $40.00\nAt pick-up you pay\n$180.00', 4000, 'USD', 'Pay'],
    ['Total due today $4.99\nOn Jan 25 you will be charged\n$9.99', 499, 'USD', 'Pay'],
    ['Total due today $1.00\nAfter 3 months you will be charged $9.99 a month unless you cancel', 100, 'USD', 'Subscribe'],
    ['Total hoy 1,00 €\nA los 3 meses se te cobrarán 9,99 € al mes salvo que canceles', 100, 'EUR', 'Suscribirme'],
    // what is paid there
    ['Total $270.00\nPets welcome, $25.00 per stay paid on arrival', 27000, 'USD', 'Book now'],
    ['Total 270,00 €\nCuna 10,00 € al día, a pagar en el alojamiento', 27000, 'EUR', 'Reservar'],
    ['Total a pagar ahora\n201,00 €\nLa tasa turística (1,21 € por persona y noche) se abona en recepción al llegar; no se cobra en esta web.', 20100, 'EUR', 'Pagar 201,00 €'],
    ['Total 270,00 €\nToallas de piscina: 5,00 € en recepción', 27000, 'EUR', 'Reservar'],
    ['Total 270,00 €\nCity tax €6.00 paid at the property', 27000, 'EUR', 'Book now'],
    ['Total CA$287.47\nFirst checked bag: CA$35.00 at the airport, if you bring one', 28747, 'CAD', 'Purchase'],
    ['Total a pagar\n61,98 €\nRecuerda: el check-in online es gratuito. En el aeropuerto se aplica una tarifa de 55 € por pasajero.', 6198, 'EUR', 'Pagar ahora'],
    ['Total\n$360.00\nA security deposit of $500.00 is held at pick-up and returned when the camper comes back', 36000, 'USD', 'Book'],
    ['Total\n$23.60\nOversize vehicle fee: $10 due onsite if applicable', 2360, 'USD', 'Pay $23.60'],
    ['Total\n€ 540\nSe pedirá una fianza de € 200 al llegar. Se devuelve a la salida.', 54000, 'EUR', 'Reservar'],
    // a price that is told and not charged: before it, after it, or for others
    ['Importe de la recarga\n15,00 €\nSaldo actual 6,35 €\nSaldo después de recargar 21,35 €', 1500, 'EUR', 'Recargar'],
    ['Total\n$58.23\nFree 1-3 day shipping over $49', 5823, 'USD', 'Place Order'],
    ['Total\n$53.25\nLow balance alert when under $10.00', 5325, 'USD', 'Place Order'],
    ['Total 34,90 €\nMuestra de regalo por compras de más de 30,00 €', 3490, 'EUR', 'Pagar'],
    ['£214.80\nExcess: £99 per condition\nVet fees covered up to £7,000\nTotal to pay £214.80', 21480, 'GBP', 'Buy policy'],
    ['Total (IVA incluido)\n39,95\u00a0€\nEnvío gratis en pedidos superiores a 25\u00a0€', 3995, 'EUR', 'Pagar'],
    ['Total $34.90\nSeats from just $8.00', 3490, 'USD', 'Pay'],
    ['Valor del pedido\n49,98 €\nTotal\n53,97 €\nLos miembros Plus tienen entrega gratuita a partir de 40 €\nJersey de punto fino\n29,99 €\nFalda plisada\n19,99 €', 5397, 'EUR', 'Completar compra'],
    ["Total\n$47.31\nYou'll earn $0.45 with our card", 4731, 'USD', 'Place your order'],
    ['Total\n52,40 €\nGana 2 € en tu cartera con esta compra\nRecupera el 100 % si no puedes ir, por 3,14 €\nAñadir', 5240, 'EUR', 'Confirmar pago'],
    ['Total\n27,45\u00a0€\nCon esta compra acumulas 1,37\u00a0€ en tu tarjeta de socio', 2745, 'EUR', 'Pagar con tarjeta'],
    ['Total $34.90\nRefer a friend and you both get $10.00', 3490, 'USD', 'Pay'],
    ['Total\n25,00 €\nTu aportación desgrava: te devolverán 20,00 €', 2500, 'EUR', 'Aportar'],
    ['Your donation £20.00\nThe hospice receives £25.00\nTotal to pay £20.00', 2000, 'GBP', 'Donate now'],
    ['Total 34,90 €\nLlévate un cupón de 5,00 € para tu próxima compra', 3490, 'EUR', 'Pagar'],
    ['Total a pagar\n$45.980\nCon Club de Descuentos: $39.980', 4598000, 'CLP', 'Pagar'],
    ['Order total\n$92.14\nYour estimated member reward: $8.49\nJoin for $30, lifetime membership', 9214, 'USD', 'Place your order'],
    ['Order total\n£18.65\nPoints card: collect 42 points worth £0.42', 1865, 'GBP', 'Place order'],
    ['Total 34,90 €\nRegalo valorado en 9,90 €', 3490, 'EUR', 'Pagar'],
    ['Total\n21,20 €\nConsigue 1 sello con este pedido. Te faltan 3 sellos para un vale de 5,00 €', 2120, 'EUR', 'Pagar 21,20 €'],
    ['Your total\n$138.67\n3% Daily Cash $4.16', 13867, 'USD', 'Place Your Order'],
    ['£80.00\nBalance after this payment: £232.44', 8000, 'GBP', 'Make payment'],
    ['Total 270,00 €\nCancelación gratis hasta el 5 ene. Después se cobrarán 90,00 €', 27000, 'EUR', 'Reservar'],
    ['Amount due\n$104.18\nLast month: $97.55\nAbout $3.36 a day', 10418, 'USD', 'Pay $104.18'],
    ['Total a pagar\n$18.350\nÚltima boleta: $17.920, pagada', 1835000, 'CLP', 'Pagar cuenta'],
    ['Total del periodo\n$612.00\nTu recibo pasado: $587.00', 61200, 'MXN', 'Pagar luz'],
    ['Order Total\n$249.99\nMembership expires 06/2027. Renewal $65.00', 24999, 'USD', 'Place Order'],
    ['Total\n$ 125.000,00\n3 cuotas fijas de $ 47.916,67', 12500000, 'ARS', 'Pagar'],
    ['Products price\n$159.98\nTotal\n$214.20\nBookcase white 31 1/2x11x79 1/2\n$79.99\nx2\nAffirm: as low as $36.47/mo', 21420, 'USD', 'Place order'],
    ['$612.00\nCollision deductible: $500', 61200, 'USD', 'Pay in full'],
    ['Total $40.00\nLate check-out available for $25.00', 4000, 'USD', 'Book'],
    ['Total final\nPEN 418,52\nMillas + dinero desde 9.200 millas + PEN 90,52', 41852, 'PEN', 'Finalizar compra'],
    ['Total 120,00 €\nCada km extra 0,20 €', 12000, 'EUR', 'Reservar'],
    ['Total 16,40 €\nTarifa por minuto 0,25 €', 1640, 'EUR', 'Pedir viaje'],
    ['Total $120.00\n200 miles included\nExtra miles $0.25 each', 12000, 'USD', 'Book'],
    ['Total $ 45.999,00\n3 cuotas sin interés de $ 15.333,00\nPrecio sin impuestos nacionales: $ 38.015,70', 4599900, 'ARS', 'Pagar $ 45.999,00'],
    ['Total $34.90\nUpgrade to next-day delivery for $5.99', 3490, 'USD', 'Pay'],
    ['Total 25,40 €\nHazte Unlimited por 15,90 € al mes', 2540, 'EUR', 'Pagar'],
    ['Total de artículo(s):\n61,24€\n-38,31€\nTotal del pedido\n22,93€\nPlanta árboles con nosotros: añade 0,35€', 2293, 'EUR', 'Enviar pedido (3)'],
    ['Total\n22,40 €\nSi recoges el coche más tarde, cada hora de más cuesta 2,10 €.', 2240, 'EUR', 'Pagar reserva'],
    ['Total $34.90\nGet $5.00 off your next order', 3490, 'USD', 'Pay'],
    ['$ 1,299\n$ 149 Gratis', 129900, 'MXN', 'Confirmar compra'],
    ['Total a pagar $ 28.450,33\nVencimiento 04/01/2027\n07/09/2026 $ 31.004,12 Pagada', 2845033, 'ARS', 'Pagar factura'],
    ["Get a $100 gift card instantly upon approval for our credit card. Your order total of $86.48 would be $0.00 and you'd have $13.52 left over.\nTotal before tax:\n$81.48\nOrder total:\n$86.48\nor pay $21.62 every 2 weeks for 6 weeks with Affirm", 8648, 'USD', 'Place your order'],
    ['Item(s):\n$139.99\nGrand Total\n$146.07\nNVMe solid state drive 1 TB\n$139.99\n2 Year Extended Warranty $16.99\nNot added\nStore Credit Card: $13 per month for 12 months', 14607, 'USD', 'Place Order'],
    ['Total $16.40\nWait time $0.25 per min after 2 min', 1640, 'USD', 'Request'],
    ['Total\n27,19 €\nAhorra 1,99 € con Plus, 5,99 €/mes', 2719, 'EUR', 'Hacer pedido'],
    ['Total\n$34.45\nYou could save $5.37 on this order. $9.99/month', 3445, 'USD', 'Place Order'],
    ['Total\n$ 789\nCon Plus tenés envíos gratis ilimitados. $ 249 por mes', 78900, 'UYU', 'Confirmar pedido'],
    ['Importe sin IVA\n200,00 €\nImporte con IVA\n242,00 €\nPrecio para antiguos alumnos: 217,80 €', 24200, 'EUR', 'Pagar inscripción'],
    ['Total 34,90 €\nCon la tarjeta de la tienda habrías pagado 31,41 €', 3490, 'EUR', 'Pagar'],
    ['Total $89.980\nCon Plus $79.980', 8998000, 'CLP', 'Pagar'],
    ['Total $49.90\nMember price $39.90', 4990, 'USD', 'Pay'],
    ['Total Q349.00\nAprox. US$45.20', 34900, 'GTQ', 'Pagar'],
    ['TOTAL\n£103.46\nPay in Euro? €123.74 at a rate of 1.1960', 10346, 'GBP', 'PAY NOW'],
    // what is charged only if something else happens
    ['Total due $168.25\nReturned payment fee: $25.00', 16825, 'USD', 'Pay'],
    ['Total\n98,40 €\nPor cada recibo devuelto se cobrarán 3,00 € de gastos', 9840, 'EUR', 'Pagar recibo'],
    ['TOTAL\n75,90 EUR\nLAS DEVOLUCIONES EN PUNTO DE ENTREGA TIENEN UN COSTE DE 1,95 EUR QUE SE DESCONTARÁ DEL REEMBOLSO. EN TIENDA SON GRATUITAS.', 7590, 'EUR', 'AUTORIZAR PAGO'],
    ['Total 98,40 €\nLa devolución del recibo tendrá un recargo de 3,00 €', 9840, 'EUR', 'Pagar'],
    ['Total $40.00\nNo-shows will be charged $50.00', 4000, 'USD', 'Book'],
    ['Total\n$599.00\nMora por pago tardío $80.00', 59900, 'MXN', 'Pagar ahora'],
    ['Total\n$600.00\nWithdrawals after February 1 are refunded less a $50 admin fee', 60000, 'CAD', 'Register'],
    ['Total 98,40 €\nEn caso de impago, 30,00 € de gastos de reclamación', 9840, 'EUR', 'Pagar'],
    ['Total 98,40 €\nSi no pagas antes del 20/01/2027 se añadirá un recargo de 5,00 €', 9840, 'EUR', 'Pagar'],
    ['Amount to pay\n£164.00\nMissing an instalment can lead to £68.50 in summons costs.', 16400, 'GBP', 'Pay £164.00'],
    ['Total $ 417.800\nCambios: penalidad de $ 120.000 más diferencia de tarifa', 41780000, 'COP', 'Comprar tiquetes'],
    ['Total 98,40 €\nPasado ese plazo se aplicará un recargo de 5,00 €', 9840, 'EUR', 'Pagar'],
    ['Total a ingresar\n146,22 €\nLa presentación fuera de plazo conlleva recargos del 1 % al 15 %.', 14622, 'EUR', 'Pagar con tarjeta'],
    ['£35.00\nIf you pay after 4 January 2027 the full £70.00 is due', 3500, 'GBP', 'Make payment'],
    ['Total $145.60\nChange fee $75.00', 14560, 'USD', 'Pay'],
    ['Total price\n£168.44\nChanges: £60 plus fare difference', 16844, 'GBP', 'Pay now'],
    ['Total de tu viaje\n236,42 €\nCambios con cargo de 60 € por trayecto y pasajero más diferencia de tarifa. No admite reembolso.\nEste importe puede aparecer en tu extracto como TARIFAS LAE.', 23642, 'EUR', 'Pagar 236,42 €'],
    ['Total\n$61.23\nReturn equipment clean to avoid a $20 cleaning fee', 6123, 'USD', 'Complete reservation'],
    ['Total Balance\n$89.25\n$89.25\nLate charges: $20.00 on the 6th day', 8925, 'USD', 'Pay Now'],
    ['Importe concedido 6.000,00 €\nCapital pendiente 3.214,55 €\nTotal a pagar\n128,44 €\nComisión por reclamación de cuota impagada: 35,00 €', 12844, 'EUR', 'Pagar cuota'],
    // what is in it already: the way it is sent, so many of one, its things, its parts
    ['Total 34,90 €\nEntrega estándar gratis\nEntrega al día siguiente 6,90 €', 3490, 'EUR', 'Pagar'],
    ['Total 34,90 €\nCalle Inventada 1\nMétodo de envío\nEnvío estándar 4,90 €', 3490, 'EUR', 'Pagar'],
    ['Total $34.90\n1 Made-up St\nShipping method\nStandard shipping $4.90', 3490, 'USD', 'Place order'],
    ['Order total: $34.90\n1 Made-up St\nDelivery\nStandard delivery $4.90', 3490, 'USD', 'Place order'],
    ['Total £18.00\n£6.00\nQty 3', 1800, 'GBP', 'Pay now'],
    ['Total $25.98\n$12.99\nQuantity: 2', 2598, 'USD', 'Pay'],
    ['Total 12,00 €\n3 artículos\nTaza azul\n4,00 €\nCantidad: 3', 1200, 'EUR', 'Pagar'],
    ['Total 24,00 €\n2x\n12,00 €', 2400, 'EUR', 'Pedir'],
    ['Total 270,00 €\n90,00 €\n3 noches', 27000, 'EUR', 'Pagar'],
    ['Total 24,00 €\n12,00 €\n2 entradas', 2400, 'EUR', 'Pagar'],
    ['Total $24.00\n2 tickets\nGeneral admission\n$12.00', 2400, 'USD', 'Buy tickets'],
    ['Subtotal $53.00\nTotal $57.24\nThrow blanket $53.00', 5724, 'USD', 'Place order'],
    ['Order value\n£45.00\nTotal\n£48.99\nLinen shirt\n£20.00\nArt. no. 1177\n£25.00', 4899, 'GBP', 'Complete purchase'],
    ['$120.00\nPay in 4 installments\n$30.00 every 2 weeks, 0% APR', 12000, 'USD', 'Pay now'],
    ['67,35 €\nPaga en 3 plazos\nHoy 22,45 €. Sin intereses. Sin comisiones.', 6735, 'EUR', 'Pagar'],
  ])
  each('unsure', [
    // another name for all that is charged
    ['Total 40,00 €\nImporte total con gastos incluidos 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total $90.00\nAmount due after tax $97.20\nRoom, 1 night $90.00', 9000, 'USD', 'Pay'],
    ['January payment $50.00\nFebruary payment $50.00', 5000, 'USD', 'Pay now'],
    ['Cuota de enero 35,00 €\nCuota de febrero 35,00 €', 3500, 'EUR', 'Pagar'],
    ['Recibo de octubre\nImporte 50,00 €\nRecibo de noviembre\nImporte 50,00 €', 5000, 'EUR', 'Pagar'],
    ['Total 240,00 €\nTotal con tasas incluidas 262,00 €\nHabitación doble, 2 noches 240,00 €', 24000, 'EUR', 'Reservar'],
    ['Total 40,00 €\nImporte de la operación: 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total $ 40.000\nMonto a debitar $ 44.900', 4000000, 'ARS', 'Pagar'],
    ['Total $ 89.900\nValor a pagar (incluye envío) $ 104.900', 8990000, 'COP', 'Pagar'],
    ['Total 40,00 €\nCargo en tarjeta 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Order total $40.00\nAmount $44.90', 4000, 'USD', 'Pay'],
    ['Total $40.00\nCharge: $44.90', 4000, 'USD', 'Pay'],
    ['Order total $40.00\nPayment amount $44.90', 4000, 'USD', 'Pay'],
    ['Total $40.00\nAll-in price: $44.90', 4000, 'USD', 'Pay'],
    ['Total £40.00\nTo pay: £44.90', 4000, 'GBP', 'Pay now'],
    ['Total $ 40.000\nPor pagar: $ 44.900', 4000000, 'COP', 'Pagar'],
    ['Total 40,00 €\nEn total: 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nCharged to your card today:\n$44.90', 4000, 'USD', 'Pay'],
    ['Total 40,00 €\nSe cargará en tu tarjeta\n44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total 40,00 €\nSe hará un cargo de 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total 40,00 €\nAutorizas un cargo de 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total 40,00 €\nTu pedido asciende a 44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nWe take $44.90 from your card', 4000, 'USD', 'Pay'],
    ['Total $40.00\nYour order comes to $44.90', 4000, 'USD', 'Pay'],
    ['Importe 50,00 €\nSaldo a cargar en tarjeta 62,00 €', 5000, 'EUR', 'Pagar'],
    ['Total 40,00 €\nPagarás\n44,90 €', 4000, 'EUR', 'Pagar'],
    ["Order total\n$486.00\nThe truck won't go out for less than 500 L, so 500 L is what you'd be paying for: $810.00.", 48600, 'CAD', 'Order oil'],
    ['Total $40.00\nYour card will be charged $52.00 today unless you cancel the add-on', 4000, 'USD', 'Pay'],
    // what is still to come or left out
    ['Total desde 120,00 €\nReservar', 12000, 'EUR', 'Reservar'],
    ['Total from $120.00\nBook', 12000, 'USD', 'Book'],
    ['Total so far $40.00\nContinue', 4000, 'USD', 'Continue'],
    ['Total provisional 60,00 €\nPagar', 6000, 'EUR', 'Pagar'],
    ['Total mínimo 60,00 €\nPagar', 6000, 'EUR', 'Pagar'],
    ['Total copias\n15,60€\nManipulado y envío sin incluir', 1560, 'EUR', 'Pagar copias'],
    ['Order total (ex. VAT)\n£148.50', 14850, 'GBP', 'Place order'],
    ['Total S/ 57.50\nTotal sin delivery ni táper: dependen de tu zona y los pagas con este pedido.', 5750, 'PEN', 'Hacer pedido'],
    ['Total 40,00 € (falta el envío)\nPagar', 4000, 'EUR', 'Pagar'],
    ['Importe a pagar: $4,126.00\nTarjeta de crédito terminación 3308\nCon tarjeta de crédito el banco cobra 1.4% más IVA, adicional al importe del impuesto.', 412600, 'MXN', 'Pagar en línea'],
    ['Total\t9,95 €\nIVA aparte', 995, 'EUR', 'Registrar dominio'],
    ['$30.00\nProvincial sales tax and 911 levy extra', 3000, 'CAD', 'Top up'],
    ['Total $40.00 (tax due at checkout)\nPay', 4000, 'USD', 'Pay'],
    ['Total 40,00 € - Envío a pagar en la entrega\nPagar', 4000, 'EUR', 'Pagar'],
    ['Total $40.00 (shipping later)\nPay', 4000, 'USD', 'Pay'],
    ['Total 40,00 € · Envío al finalizar compra\nContinuar', 4000, 'EUR', 'Continuar'],
    ['Free shipping for members\nShipping calculated at next step\nTotal $30.00', 3000, 'USD', 'Pay now'],
    ['Your basket total £62.45\nDelivery slot: Sat 2 Jan, 9-10am\nCarrier bags are added to your basket total at 30p each', 6245, 'GBP', 'Place order'],
    ['Total $34.10\nGST, QST and service fee calculated when the restaurant accepts', 3410, 'CAD', 'Place order'],
    ['Total a pagar $23.990\nEl despacho a regiones se calcula al pesar el bulto y se carga a esta misma tarjeta.', 2399000, 'CLP', 'Ir a Webpay'],
    ['Total*\n70,00 €\nFinalizar compra\n* No incluye gastos de distribución: 3,85 € por entrada.', 7000, 'EUR', 'Finalizar compra'],
    ['Shipping insurance\n$2.98\nTotal\n$32.98\nShipping\nCalculated at next step', 3298, 'USD', 'Continue to payment'],
    ['Shipping protection\n$1.98\nShipping\nCalculated at next step\nTotal\n$31.98', 3198, 'USD', 'Continue'],
    ['Total 40,00 € después 4,90 € de envío\nPagar', 4000, 'EUR', 'Pagar'],
    ['Total 58,32 €\nEl importe de los productos al peso puede variar según el peso final.\nEntrega mañana de 10:00 a 12:00', 5832, 'EUR', 'Finalizar compra'],
    ['Estimated total $86.14\nYour card may be charged a higher amount if weighed items or substitutions cost more.', 8614, 'USD', 'Place your order'],
    ['Precio 16,40 €\nPrecio orientativo: con esperas, peajes o desvíos pagarás más.', 1640, 'EUR', 'Pedir coche'],
    ['386,00 €\nAl aceptar nos autorizas a llegar hasta un 10 % por encima si al desmontar aparece otra avería.', 38600, 'EUR', 'Aceptar y pagar'],
    // what is charged besides
    ["Donate $50.00\nI'd like to cover the transaction costs: $1.75", 5000, 'USD', 'Donate $50.00'],
    ['Total due: $1,892.33\nThe card vendor assesses 2.35% on top of the tax amount.', 189233, 'USD', 'Pay Now'],
    ['Balance to pay: $987.50\nPaying by credit card? PayBridge charges you 1.75% in addition to your bill.', 98750, 'CAD', 'Pay bill'],
    ['60,00 €\nLas tasas e impuestos del trámite van por cuenta del cliente y los pasaremos a esta tarjeta sin nuevo aviso.', 6000, 'EUR', 'Contratar gestión'],
    ['$214.00\nOverruns of up to 5% are normal in print. They ship with your brochures and go on your card at the same unit price.', 21400, 'USD', 'Approve and pay'],
    ['Importe\n25,00 €\nEse importe es por persona. Mandaremos tres tarjetas y las tres van a tu cuenta.', 2500, 'EUR', 'Regalar'],
    ['Total $200.00\nDeposit $300.00', 20000, 'USD', 'Pay'],
    ['Total $12,000.00\nDepósito en garantía $12,000.00', 1200000, 'MXN', 'Pagar'],
    ['Total 900,00 €\nMes de garantía 900,00 €', 90000, 'EUR', 'Firmar y pagar'],
    ['Total 29,90 €\nMatrícula 30,00 €', 2990, 'EUR', 'Hacerme socio'],
    ['Total 160,00 €\nPreautorización en tu tarjeta 900,00 €', 16000, 'EUR', 'Reservar'],
    ['Total $180.00\nAuthorization hold on your card $300.00', 18000, 'USD', 'Reserve'],
    ['Total due $168.25\nIf you do not pay by bank account, a $2.50 charge applies', 16825, 'USD', 'Pay'],
    ['Total 40,00 €\nGastos de gestión con devolución gratis 4,00 €', 4000, 'EUR', 'Pagar'],
    ['Total 98,40 €\nGastos por impago de noviembre 30,00 €', 9840, 'EUR', 'Pagar'],
    ['Total 40,00 €\nSi no pagas por domiciliación, 1,50 € de recargo', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nCredit card payments add 3%', 4000, 'USD', 'Pay'],
    ['Total $40.00\nCredit card payments add $2.50', 4000, 'USD', 'Pay'],
    ['Total 40,00 €\nSi pagas con tarjeta, 1,50 € más', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nIf you pay by card, a $2.50 charge applies', 4000, 'USD', 'Pay'],
    ['Total £64.00\nDiscretionary service 12.5%', 6400, 'GBP', 'Pay bill'],
    ['Total $ 45.000\nServicio voluntario 10 %', 4500000, 'COP', 'Pagar'],
    ['Total $100.00\nGratuity 18%', 10000, 'USD', 'Pay'],
    ['Total $65.00\nDamage waiver 15%', 6500, 'USD', 'Rent'],
    ['Total 80,00 €\nSuplemento terraza 10 %', 8000, 'EUR', 'Pagar'],
    ['Total 30,00 €\nAportación a la plataforma 10 %', 3000, 'EUR', 'Donar'],
    ['Total due $210.00\nCard convenience 2.35%', 21000, 'USD', 'Pay'],
    ['Total $100.00\nPaying by card: 3% extra', 10000, 'USD', 'Pay'],
    ['Subtotal 50,00 €\nTotal 55,00 €\nGarantía 50,00 €', 5500, 'EUR', 'Pagar'],
    // what is added already, or has a button that adds something else
    ['Total £40.00\nOptional tip £2.00 has been added', 4000, 'GBP', 'Pay'],
    ['Total 40,00 €\nSeguro opcional 3,00 € (seleccionado)', 4000, 'EUR', 'Pagar'],
    ['64,90 €\nTus extras\nMenú a bordo\n11,50 €\nTotal\n64,90 €', 6490, 'EUR', 'Pagar vuelo'],
    ['Total 38,00 €\nCobertura total sin franquicia 64,00 €\nSeleccionada', 3800, 'EUR', 'Reservar'],
    ['Total 40,00 €\nRecomendado: protege tu pedido\nSeguro de rotura 6,00 € ✓', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nRecommended for this order\nScreen protector $6.00 in your order', 4000, 'USD', 'Pay'],
    ['Total $31.00\nDasher tip $5.00\nAdd a note for your order', 3100, 'USD', 'Place order'],
    ['Total $40.00\nGift wrap $5.00\nAdd promo code', 4000, 'USD', 'Pay'],
    ['Total 40,00 €\nBolsa isotérmica 6,00 €\nAñadir cupón', 4000, 'EUR', 'Pagar'],
    ['Total 40,00 €\nEnvoltorio 3,50 €\nAñadir instrucciones de entrega', 4000, 'EUR', 'Pagar'],
    // one of several: months, years, people, sellers, ways
    ['Total $7.99 weekly\nBilled every 4 weeks', 799, 'USD', 'Subscribe'],
    ['Total 21,00 € al mes\nSe cobra el año completo al contratar', 2100, 'EUR', 'Contratar'],
    ['Total $9.99/month\nBilled yearly at $119.88 after a free trial', 999, 'USD', 'Subscribe'],
    ['Total primer mes 60,00 €\nSe cobran 3 meses al firmar', 6000, 'EUR', 'Pagar'],
    ['45,00 €\nAdultos: 2', 4500, 'EUR', 'Pagar'],
    ['Entrada general 25,00 €\n− 2 +', 2500, 'EUR', 'Comprar'],
    ['Total this month $50.00\nTotal last month $50.00', 5000, 'USD', 'Pay both'],
    ['Sold by Fernwood\nTotal $20.00\nSold by Kiln & Co\nTotal $20.00', 2000, 'USD', 'Place order'],
    ['Vendido por Casa Luna\nTotal 20,00 €\nVendido por Casa Sol\nTotal 20,00 €', 2000, 'EUR', 'Realizar pago'],
    ['Ida: 5 ene\nTotal 50,00 €\nVuelta: 9 ene\nTotal 50,00 €', 5000, 'EUR', 'Pagar'],
  ])
  each('other', [
    // a surer name with another price
    ['Payment Amount $213.15\nTotal amount due $215.65', 21315, 'USD', 'Submit Payment'],
    ['Total $40.00\nUpdated total $44.90', 4000, 'USD', 'Pay'],
    ['Total $40.00\nActual total $44.90', 4000, 'USD', 'Pay'],
    ['Total $40.00\nTransaction total $44.90', 4000, 'USD', 'Pay'],
  ])
})

// …and every condition, in the order of the judge.
test('approved total: every condition about what goes with a total', () => {
  each('shown', [
    ['Total to pay €160.00\nPay Now\nInspector call-outs: fines of up to €1,000 on conviction', 16000, 'EUR', 'Pay Now'],
    ['Total amount\n$463.00', 46300, 'AUD', 'Pay now'],
    ['24,45 €\nDescuento aplicado\n17,00 €\nTotal\n24,45 €', 2445, 'EUR', 'PAGAR'],
    ['Total $9.99/month\nOr $95.88 billed annually (save 20%)', 999, 'USD', 'Subscribe'],
    ['Total $9.99/month\nSave 20% when billed annually', 999, 'USD', 'Subscribe'],
    ['Total 270,00 €\nImpuestos y tasas 24,55 €', 27000, 'EUR', 'Reservar'],
    ['Total $44.90\nPay $44.90 (you save $5.00)', 4490, 'USD', 'Pay $44.90 (you save $5.00)'],
    ['Pay $842.17\nAvailable credit $6,795.34\nReward dollars: $31.20', 84217, 'USD', 'Pay $842.17'],
    ['Total\n$176.45\nResale Ticket: $72.00 x 2\nService Fee: $14.75 x 2\n$29.50\n$2.95', 17645, 'USD', 'Place Order'],
    ['Total 34,90 €\nTotal 44,90 €\nCupón -10,00 €\nTotal 34,90 €', 3490, 'EUR', 'Pagar'],
    ["Current amount due\n$384.16\nPayment amount\n$384.16\nComprehensive deductible $500\nCollision deductible $500\nIf you'd prefer monthly: 5 payments of $80.83 (includes $5.00 installment fee)", 38416, 'USD', 'Pay $384.16'],
    ['Total 100,00 €\nIVA incluido (21 %): 21,00 €', 10000, 'EUR', 'Pagar'],
    ['Total $108.25\nSales tax (8.25%) $8.25', 10825, 'USD', 'Pay'],
    ['Total a pagar\n36,00 €\nIVA incluido\nSi sales más tarde de la hora reservada se aplicará la tarifa vigente en el aparcamiento', 3600, 'EUR', 'Pagar'],
    ['FSA/HSA eligible items total: $18.49\nSubtotal (3 items)\nDelivery fee\n$5.49\nOrder total\n$27.87\nJoin Plus for free delivery. $5 per month', 2787, 'USD', 'Place order'],
    ['Importe 50,00 €\nBonificación 10 %\nTotal 45,00 €', 4500, 'EUR', 'Pagar'],
    ['Total\nRD$3,895.00\nTransacción procesada en pesos dominicanos', 389500, 'DOP', 'Pagar'],
    ['TOTAL TO PAY\n£36.00\nNext Day Delivery\n£5.95\nUnlimited Next-Day Delivery to the UK for a whole year for £11.95', 3600, 'GBP', 'PLACE ORDER'],
    ['Total paquete 1: 39,95 €\nPaquete 2 de 2\n46,70 €\nEnvío 4,90 €\nTotal paquete 2: 51,60 €\nTotal del pedido: 91,55 €', 9155, 'EUR', 'Confirmar y pagar'],
    ['90,00 €\nGastos de distribución\n5,40 € x 2\n10,80 €\nTotal\n100,80 €', 10080, 'EUR', 'Pagar ahora'],
    ['$57.85\nShipping\n$6.99\nFree\n$4.99\nTotal\n$62.84', 6284, 'USD', 'Place order for $62.84'],
    ['$29.98\nConvenience Fee\n$2.00\n$4.00\nTotal\n$33.98', 3398, 'USD', 'Complete My Purchase'],
    ['389,00 €\nPVP recomendado 479,00 €\nEntrega en planta y retirada del aparato antiguo: gratis\nTotal 389,00 €', 38900, 'EUR', 'Completar compra'],
    ['Order value\n£45.00\nTotal\n£48.99\nLinen shirt\n£25.00\n£20.00\nSize M\nTrousers\n£25.00', 4899, 'GBP', 'Complete purchase'],
    ['Total 24,00 €\n2 Margarita\n12,00 €', 2400, 'EUR', 'Pedir'],
    ['Total 26,00 €\nCantidad: 2\n8,00 €\nPlato hondo\n10,00 €', 2600, 'EUR', 'Pagar'],
    ['Subtotal (3 Items)\n$194.97\nTotal\n$184.37\nStorage bins 6-pack\n$64.99\nItem Total $194.97\nQty 3', 18437, 'USD', 'Place Order'],
    ['Subtotal $53.00\nTotal $57.24\nCandle $18.00\nThrow $35.00', 5724, 'USD', 'Place order'],
    ['Item subtotal\n$201.93\n$15.95\nYou Pay\n$217.88\n$201.93 after instant savings equal to the tax\nTripod head\n$201.93', 21788, 'USD', 'Place Your Order'],
    ['Total 40,00 €\n¿Quieres envolverlo para regalo? 3,50 €', 4000, 'EUR', 'Pagar'],
    ['Total\n55,00 €\nOtros bonos\nBono 5 sesiones 30,00 €\nBono 20 sesiones 98,00 €\nEntrada puntual 7,20 €', 5500, 'EUR', 'Comprar bono'],
    ['Total\n$11.800\nCargo por servicio\n$0', 1180000, 'CLP', 'Comprar'],
    ['Service Fee (2.95%, $1.95 minimum)\nTotal Payment\n$68.87', 6887, 'USD', 'Make Payment'],
    ['Total $34.92\n100% of your tip goes to your courier', 3492, 'USD', 'Place order'],
    ['Total $25.00\nCover the transaction fee: $0.95 (optional)', 2500, 'USD', 'Donate now'],
    ['Subtotal del carrito (con IVA)\t82,30 €\nEnvío (sin IVA)\nIVA (21%)\t15,15 €\nTotal del pedido (sin IVA)\t72,15 €\nTotal del pedido (con IVA)\t87,30 €\n2 artículos en el carrito\n49,90 €\nSérum facial 30 ml\n32,40 €', 8730, 'EUR', 'Realizar pedido'],
    ['Total\n19,99 €\nFondos de la cartera\n0,00 €\nImporte que se añadirá a la cartera\n19,99 €', 1999, 'EUR', 'Confirmar compra'],
  ])
  each('unsure', [
    ['Currency\nUSD\nMXN\nTotal $450.00', 45000, 'MXN', 'Pay now'],
    ['Total 40,00 € (1 de 3)\nPagar', 4000, 'EUR', 'Pagar'],
    ['Total $40.00 now, $40.00 on delivery\nPlace order', 4000, 'USD', 'Place order'],
    ['Total\n$ 1,348\n50', 134800, 'MXN', 'Pagar'],
    ['Total\t$130.00\nPlus applicable service and facility fees', 13000, 'USD', 'Place Order'],
    ['Total 90,00 € noche\n3 noches', 9000, 'EUR'],
    ['Mug $20.00\nTeapot $25.00\nShipping $6.00\nTotal $45.00', 4500, 'USD', 'Place order'],
    ['Total 40,00 €\nSeguro añadido 6,00 €\nJersey 40,00 €', 4000, 'EUR', 'Pagar'],
    ['Order total $40.00\nService fee (added after) $4.00\n$40.00', 4000, 'USD', 'Pay'],
    ['Total £68.00\nImport duties & taxes £13.60', 6800, 'GBP', 'Pay'],
    ['Total $40.00\nPay USD 44.90', 4000, 'USD', 'Pay USD 44.90'],
    ['Total $ 1.800 (U$S 45,00)', 180000, 'USD', 'Pagar'],
    ['Viajero 1\nGranada - Málaga\nTotal 30,00 €\nViajero 2\nGranada - Málaga\nTotal 30,00 €', 3000, 'EUR', 'Pagar'],
    ["I'd like to cover the transaction costs: $1.75\nGive $50.00", 5000, 'USD', 'Donate $50.00'],
    ['Order total $50.00\nGrand total after fees $56.00\n2 x General admission\n$50.00', 5000, 'USD', 'Place order'],
    ['Total a pagar hoy 35,00 €\nPróxima factura: 1 de febrero\nAlta de línea 20,00 € con este pago', 3500, 'EUR', 'Pagar'],
    ['Total 30,00 €\nTotal a pagar 34,90 €\nBono de bienvenida -4,90 €', 3000, 'EUR', 'Pagar'],
    ['$54.90\n4 payments of $54.90', 5490, 'USD', 'Pay'],
    ['Total $50.00\nYour optional contribution: $8.00\nDonate $58.00 now', 5000, 'USD', 'Donate'],
    ['First month $900.00\nSecurity deposit $900.00', 90000, 'USD', 'Pay'],
    ['Total 40,00 €\nClub activado: 5,99 € al mes', 4000, 'EUR', 'Pagar'],
    ['3 noches\nTotal 120,00 €\nCama supletoria 40,00 €', 12000, 'EUR', 'Reservar'],
    ['Total 40,00 €\nCargo por SMS 4,00 €', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\nWorry-free delivery fee $3.50', 4000, 'USD', 'Pay'],
    ['Total 25,40 €\nCon tarjeta 1,20 €', 2540, 'EUR', 'Pagar'],
    ['Total 18,50 €\nPeajes aprox. 4,10 € se cobran al final del viaje', 1850, 'EUR', 'Pedir'],
    ['Total $240.00\nSales tax (8.25%) $19.80', 24000, 'USD', 'Pay'],
    ['Total $150.00\nAirport taxes $20.00', 15000, 'USD', 'Pay now'],
    ['Fare total\n$3.60\nAuto-reload is on. This fare leaves you under $5.00, which triggers a $25.00 reload from your card.', 360, 'USD', 'Pay fare'],
    ['Latte $4.00\nTotal $10.00\nTip $4.00', 1000, 'USD', 'Pay'],
    ['Total 40,00 €\nImporte\n44,90 €', 4000, 'EUR', 'Pagar'],
    ['Total $40.00\n$44.90 in total with delivery', 4000, 'USD', 'Pay'],
    ['Pagar 20,00 €\nSeguro del saldo 3,00 €, se cobra con la recarga', 2000, 'EUR', 'Pagar 20,00 €'],
    ['Total $40.00\nTip\n15%\n$6.00', 4000, 'USD', 'Pay'],
    ['Total 30,00 €\nEnvío estándar 4,90 €\nDirección de envío', 3000, 'EUR', 'Pagar'],
    ['Envío 5,00 €\nTotal\n2 artículos\n59,00 €\nEntrega 3,00 €', 5900, 'EUR', 'Pagar'],
    ['Lubina 25,00 €\nArroz 20,00 €\nCubierto 4,00 €\nTotal 45,00 €', 4500, 'EUR', 'Pagar'],
    ['Entrada adulto 20,00 €\nEntrada adulto con guía 25,00 €\nGastos de gestión 4,50 €\nTotal 45,00 €', 4500, 'EUR', 'Pagar'],
    ['2 menús del día 30,00 €\nVino de la casa 12,00 €\nPan y servicio 4,00 €\nTotal 42,00 €', 4200, 'EUR', 'Pagar la cuenta'],
    ['2 Entrega\n3 Pago\nArmario 3 puertas, roble\nColor: natural\n549,00 €\nTransporte hasta el portal incluido\nMontaje solicitado: 45,00 €, se factura al confirmar\nIMPORTE TOTAL\n549,00 €', 54900, 'EUR', 'Finalizar pedido'],
    ['Vela 30,00 €\nTotal 59,00 €\nMaleta 30,00 €', 5900, 'EUR', 'Pagar'],
    ['Total due today $45.00\nSIM + eSIM setup $30.00\nUpcoming payments', 4500, 'USD', 'Submit order'],
    ['Total $40.00\nRecent orders\nGift box $12.00 will be charged with this order', 4000, 'USD', 'Pay'],
    ['Total $40.00\nGift wrap - $5.00', 4000, 'USD', 'Pay'],
    ['30,00 €\nTotal\n30,00 €\nMétodo de envío\nEnvío estándar 4,90 €', 3000, 'EUR', 'Pagar ahora'],
    ['Vuelo 19,99 €\nMaleta facturada 35,99 €\nTotal 19,99 €', 1999, 'EUR', 'Pagar'],
    ['Total £50.00\nBooking fee, programme included £2.50', 5000, 'GBP', 'Pay'],
    ['Vas a pagar 50,00 €\nRecibos: 2 de 50,00 €', 5000, 'EUR', 'Pagar'],
    ['$12.00 per seat\n5\nTotal $12.00', 1200, 'USD', 'Upgrade'],
    ['Estudiantes: 2\nMatrícula por estudiante\n$185.000 COP', 18500000, 'COP', 'Pagar matrícula'],
  ])
  each('other', [
    ['Total 44,90 €\nCupón -10,00 €\nTotal 34,90 €\nTotal a pagar 44,90 €', 3490, 'EUR', 'Pagar'],
  ])
})

test('no page keeps Faro reading: neither one that sends its sums back and forth nor one of blanks, figures or signs, nor one that repeats a rule without end', () => {
  const long = (s: string, letters = 400_000) => s.repeat(Math.ceil(letters / s.length)), much = (s: string) => long(s, 200_000)
  for (const page of [
    `Total 99,00 €\n${long(`${'Descuento 1,00 €\n'.repeat(11)}Taza 34,90 €\n`)}`,
    `Payment amount${long('\n')}Total amount`, `Total${long(' ')}34,90 €`, long('123 456 '), long('1.'), long("1'"), long('$ '), long('Total 34,90 €\n'), long('Total '),
    long('Total 1,00 € +\n'), long('+ TOTAL 1,00 €\n'), `Total 34,90 €\n+ 1,00 € ${long('(')}`,
    much('Envío 6,00 €\nTotal 34,90 €\n'), much('Ida: 5 ene\nTotal 34,90 €\nVuelta: 9 ene\nTotal 34,90 €\n'), much('Total\n€ 34\n90\n'), much('Precio 34,90 €, gastos, '), much('Otra cantidad\n€\n'),
    `Total 400,00 €\n${much('Depósito 34,90 €\n')}`, `Total 34,90 €\n${much('Total $34.90\n')}`, `Total 34,90 €\n${much('34,90 € ')}`, `Total 34,90 €\n${much('Taza\nCantidad: 2\n1,25 €\n')}`, `Total 34,90 €\n${much('(gastos [')}`,
    `${much('Donativo adicional al pago 1,00 €\n')}Total 34,90 €\n${much('donativo adicional se añade al total. ')}`, `Billete 34,90 €\nTus extras\n${much('Maleta 4,00 €, se cobra ahora\n')}Total 34,90 €`,
    `Total 34,90 €\n1\n${much(`.90 ${'tbd. '.repeat(196)} 1\n`)}`, `Total 1€\n${much('paid 2€\npaid 3€\npaid 4€\npaid 5€\npaid 6€\npaid 7€\npaid 8€\npaid 9€\n')}`, `${long('Taza 34,90 €\n', 100_000)}${much('a\n')}`,
    // Short, but a list that takes the same word in two ways reads it in every way there is.
    ...['payment', 'amount', 'order', 'due', 'pago', 'pedido', 'a pagar', 'total'].map((name) => `Total ${`${name} `.repeat(60)}x 34,90 €`),
    ...[' ', '\u2028', '\r'].map((blank) => `Payment amount\nTotal amount\nAmount due${much(blank)}x`),
  ]) {
    const from = performance.now()
    approvedTotal(page, 3490, 'EUR')
    // Under a second on the Mac it was written on: room for a slow machine, none for one that reads each line against all the rest.
    assert.ok(performance.now() - from < 5_000, page.slice(0, 60))
  }
})
