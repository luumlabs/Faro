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
  ] as [string, number, string, string?][]) assert.equal(approvedTotal(page, cents, currency, button).says, 'other', page)
  assert.deepEqual(approvedTotal('Esterilla 29,99 €\nTotal\n34,90 €', 2999, 'EUR').totals, ['Total 34,90 €'])
})

test('approved total: what the page leaves open is neither let through nor refused', () => {
  for (const [name, page, cents, currency, button] of [
    ['no currency', 'Total a pagar 6,00', 600, 'USD'],
    ['a total in words nobody knows, among other prices', 'Esterilla 29,99 €\nEnvío 5,20 €\nTotal garantizado 34,90 €', 3490, 'EUR'],
    ['a total and a lower one that nothing explains', 'Total 34,90 €\nImporte total 29,90 €', 3490, 'EUR'],
    ['a lower total, by a discount in another currency', 'Total 34,90 €\nDescuento -$5.00\nImporte total 29,90 €', 2990, 'EUR'],
    ['the labels in one column and the amounts in the next', 'Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3500, 'USD'],
    ['…so the first of them is not the total either', 'Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3000, 'USD'],
    ['…also when they do not add up', 'Items\nTax\nTotal\n$30.00\n$2.10\n$35.00', 3000, 'USD'],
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
    'Total {p} + {f}', 'Total {p} + {f} de gastos', 'Total {p} (+{f} fee)', 'Total {p} más {f} de envío', 'Total {p} plus {f} tax', 'Total {p} y {f} de gastos', 'Total {p} & {f} fee', 'Total {p} + envío {f}', 'Total: {p} + gastos de envío: {f}',
    'Total {p} + {f} = {t}', 'Total {p} + envío {f} = {t}', 'Total {t} = {p} + {f}', 'Total {t} ({p} + {f} de envío)', 'Total ({p} + {f}): {t}', 'Total|{p}|+ {f}', 'Total {p}|+ {f}', 'Total {p}|+|{f}', 'Total {p}|+ envío {f}', 'Total {p}|+ {f} de envío', 'Total {p} (con envío {t})',
  ]],
  [(p, _n, f) => p - f, ['Total {p} - {f}', 'Total {p} − {f} = {t}', 'Total {p} - descuento {f} = {t}', 'Total {p} – {f} de descuento = {t}', 'Total|{p}|- {f}|{t}', 'Total antes {p} ahora {t}']],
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
    // What each pays, paying in parts, the same in other money, what comes back, or nothing.
    ['Total 69,80 € / 2 = 34,90 €', 6980, 'EUR'],
    ['Total 34,90 € o 3 x 11,63 €', 3490, 'EUR'],
    ['Total $34.90 or 4 x $8.73', 3490, 'USD'],
    ['Total 44,00 € = 40,00 € + 4,00 €', 4400, 'EUR'],
    ['Total 44,00 € (40,00 € + 4,00 € de envío)', 4400, 'EUR'],
    ['Total 44,00 € = 2 x 20,00 € + 4,00 €', 4400, 'EUR'],
    ['Total 900,00 €, 450,00 € por persona', 90000, 'EUR'],
    ['Total 3 box $34.90', 3490, 'USD'],
    ['Total 40,00 € (- 4,00 € de descuento)', 4000, 'EUR'],
    ['Total 34,90 € Ahorras 50,00 €', 3490, 'EUR'],
    ['Total 34,90 € Cashback 1,05 €', 3490, 'EUR'],
    ['Total 34,90 € (comisión 1,20 €)', 3490, 'EUR'],
    ['Total 34,90 € Tarifa de servicio 1,20 € incluida', 3490, 'EUR'],
    ['Total 34,90 € PVP 49,99 €', 3490, 'EUR'],
    ['Total 34,90 € (antes 49,99 €)', 3490, 'EUR'],
    ['Total 34,90 € Envío gratis desde 49,00 €', 3490, 'EUR'],
    ['Total 34,90 € y ahorras 5,00 €', 3490, 'EUR'],
    ['Total 34,90 € Tarifa de servicio incluida 1,20 €', 3490, 'EUR'],
    ['Total 34,90 € en 3 x 11,63 €', 3490, 'EUR'],
    ['Total 34,90 € o 29,90 € con Prime', 3490, 'EUR'],
    ['Total 69,80 € · 2 × 34,90 €', 6980, 'EUR'],
    ['Total 1 x 34,90 €', 3490, 'EUR'],
    ['Total $34.90 USD = $700.00 MXN', 3490, 'USD'],
    ['Total 34,90 € + info', 3490, 'EUR'],
    ['Total 34,90 € + 35 puntos', 3490, 'EUR'],
    ['Total 34,90 € Más información', 3490, 'EUR'],
    ['Total 34,90 €\n+ Añadir garantía 9,99 €', 3490, 'EUR'],
    ['Total 34,90 € + 1,05 € de cashback', 3490, 'EUR'],
    ['Total 40,00 € + 0,00 € de gastos', 4000, 'EUR'],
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
    ['Total 30,00 € (con envío 34,90 €)', 3000, 'EUR'],
    ['Total 30,00 € (IVA 6,06 €) + 4,90 € de envío', 3490, 'EUR'],
    ['Total 34,90 € Gastos de envío 4,91 €', 3490, 'EUR'],
    ['Total 34,90 € Gastos de envío 4,91 €', 3981, 'EUR'],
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
    ['Total 29,99 €\nGastos de envío 4,91 €\nTotal con gastos de envío 34,90 €', 2999, 'EUR'],
    ['Total $25.00\nProcessing fee $1.35\nTotal with fee $26.35', 2500, 'USD'],
    ['Total $20.00\nTip $4.00\nTotal with tip $24.00', 2000, 'USD'],
    ['Total 80,00 €\nRecargo 1,20 €\nTotal con recargo 81,20 €', 8000, 'EUR'],
    ['Total $20.00\nFees $4.00\nAll-in total $24.00', 2000, 'USD'],
    ['Total 80,00 €\nGestión 1,20 €\nEn tu tarjeta 81,20 €', 8000, 'EUR'],
    ['Total $120.00\nTotal for 2 travelers $240.00', 12000, 'USD'],
    ['Total ida 45,00 €\nTotal vuelta 52,00 €\nTotal billetes 97,00 €', 4500, 'EUR'],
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
    ['Total $25.00\nProcessing fee $1.35\nTotal with fee $26.35', 2635, 'USD'],
    ['Rent $1,900.00\nService fee (2.95%) $56.05\nTotal $1,956.05', 195605, 'USD'],
  ])
})

test('approved total: what goes next to a total and is not charged with it does not get in the way', () => {
  each('shown', [
    ['Item(s) total $30.00\nShipping $4.90\nTotal (2 items) $34.90', 3490, 'USD'],
    ['Total $34.90 or 4 interest-free payments of $8.73', 3490, 'USD'],
    ['Total 300,00 € en 3 plazos de 100,00 €', 30000, 'EUR'],
    ['Total 34,90 € Te faltan 15,10 € para el envío gratis', 3490, 'EUR'],
    ['Total $119.88 billed annually, $9.99 per month', 11988, 'USD'],
    ['Total $300.00 for 3 nights at $100.00 per night', 30000, 'USD'],
    ['Order total $29.99\nTotal with 2-year protection plan $39.98', 2999, 'USD'],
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
    ['Total $4.99\nAnnual plan: $59.88 billed annually', 499, 'USD'],
    // What the total is made of, under it, or told again there; and other ways to have it sent.
    ['Total 44,90 €\nTaza 20,00 € x 2\nGastos de gestión 4,90 €', 4490, 'EUR'],
    ['Total 39,90 €\nTazas 40,00 €\nDescuento 5,00 €\nGastos de envío 4,90 €', 3990, 'EUR'],
    ['Total 39,90 €\nTazas 40,00 €\nNavidad -5,00 €\nGastos de envío 4,90 €', 3990, 'EUR'],
    ['Total 34,90 €\n+ Añadir 2 años de garantía 9,99 €', 3490, 'EUR'],
    ['Tazas 40,00 €\nEnvío 4,90 €\nTotal 44,90 €\nGastos de envío 4,90 €', 4490, 'EUR'],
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
  each('shown', [
    ['Total S/ 34.90', 3490, 'PEN'], ['Total S/.34.90', 3490, 'PEN'], ['Total ¥3,490', 349000, 'JPY'], ['Order total\nUS $34.90', 3490, 'USD'],
    ['Total C$34.90', 3490, 'CAD'], ['Total A$34.90', 3490, 'AUD'], ['Total R$ 34,90', 3490, 'BRL'], ['Total $34.90 MXN', 3490, 'MXN'], ['Total $ 34.900', 3490000, 'COP'],
  ])
  each('other', [
    ['Total C$34.90', 3490, 'USD'], ['Total A$34.90', 3490, 'USD'], ['Total HK$34.90', 3490, 'USD'], ['Total R$34,90', 3490, 'USD'],
    ['Total $34.90 CAD', 3490, 'USD'], ['Total $34.90 (CAD)', 3490, 'USD'], ['Order total US $34.90', 3490, 'MXN'], ['Total S/134.90', 3490, 'PEN'],
  ])
  // Signs Faro does not know, and pages that name other money than hers.
  each('unsure', [
    ['Total ₹3,490.00', 349000, 'INR'], ['Total 349,00 zł', 34900, 'PLN'], ['Totalt 349 kr', 34900, 'SEK'],
    ['All prices are in AUD\nTotal $34.90', 3490, 'USD'], ['Total $34.90 US dollars', 3490, 'MXN'], ['Total US$34.90 ≈ MXN 700.00', 3490, 'USD'],
    ['Total US$34.90 MXN', 3490, 'USD'], ['Total US$34.90 MXN', 3490, 'MXN'],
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

test('the prices of a page are told as it writes them, and one is kept in its own currency', () => {
  assert.deepEqual(pricesIn('Taza US$ 12.50\nPlato 34,90 €\nCena S/ 45.00\nVuelo $450.00 MXN\nOtro plato 34,90 €\n2 tazas, 20/12/2026'), ['US$ 12.50', '34,90 €', 'S/ 45.00', '$450.00 MXN'])
  for (const [text, cents, currency] of [['$450.00 MXN', 45000, 'MXN'], ['S/ 45.00', 4500, 'PEN'], ['¥3,490', 349000, 'JPY'], ['$12.50', 1250, 'USD'], ['CA$12.50', 1250, 'CAD'], ['1.234,56 €', 123456, 'EUR']] as const) {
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

test('no page keeps Faro reading: neither one that sends its sums back and forth nor one of blanks, figures or signs', () => {
  const long = (s: string) => s.repeat(Math.ceil(400_000 / s.length))
  const from = performance.now()
  for (const page of [
    `Total 99,00 €\n${long(`${'Descuento 1,00 €\n'.repeat(11)}Taza 34,90 €\n`)}`,
    `Payment amount${long('\n')}Total amount`, `Total${long(' ')}34,90 €`, long('123 456 '), long('1.'), long("1'"), long('$ '), long('Total 34,90 €\n'), long('Total '),
  ]) approvedTotal(page, 3490, 'EUR')
  assert.ok(performance.now() - from < 20_000)
})
