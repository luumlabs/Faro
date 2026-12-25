import assert from 'node:assert/strict'
import test from 'node:test'
import { approvedTotal, finalTotalMatches, pageTotal } from '../src/gate/payment-total.ts'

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
    // The same figure, in another currency.
    ['Total 25,00 €', 2500, 'USD'],
    ['Total (CAD) $25.00', 2500, 'USD'],
    ['Total\nCAD\n$25.00', 2500, 'USD'],
    // An estimate, and the button that charges.
    ['Total estimado 30,00 €\nPagar 36,30 €', 3000, 'EUR'],
    // The two are apart by a discount in another currency: nothing the page adds up.
    ['Total 34,90 €\nDescuento -$5.00\nImporte total 29,90 €', 2990, 'EUR'],
  ] as [string, number, string, string?][]) assert.equal(approvedTotal(page, cents, currency, button).says, 'other', page)
  assert.deepEqual(approvedTotal('Esterilla 29,99 €\nTotal\n34,90 €', 2999, 'EUR').totals, ['Total 34,90 €'])
})

test('approved total: what the page leaves open is neither let through nor refused', () => {
  for (const [name, page, cents, currency, button] of [
    ['no currency', 'Total a pagar 6,00', 600, 'USD'],
    ['a total in words nobody knows, among other prices', 'Esterilla 29,99 €\nEnvío 5,20 €\nTotal garantizado 34,90 €', 3490, 'EUR'],
    ['a total and a lower one that nothing explains', 'Total 34,90 €\nImporte total 29,90 €', 3490, 'EUR'],
    ['the labels in one column and the amounts in the next', 'Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3500, 'USD'],
    ['…so the first of them is not the total either', 'Subtotal\nShipping\nTotal\n$30.00\n$5.00\n$35.00', 3000, 'USD'],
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
