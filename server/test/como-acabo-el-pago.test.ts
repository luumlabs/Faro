import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { boot, sent, turns } from './support/faro.ts'
import { until } from './support/wait.ts'

/*
 * What came of a payment. Pressing «Pagar» only sends it: whether the shop took it is read next, and Faro writes it down
 * with its order number. Until then nothing says «Pagué», and whatever it is, her limits go on counting it and the same
 * order is never charged twice. Everything here is invented.
 */

const { toolsFor } = await import('../src/tools/registry.ts')
const { orderNumberIn } = await import('../src/tools/payment-result.ts')
const { Untouched } = await import('../src/services/bridge.ts')
const { doneForYou, SAID_TOOLS } = await import('../src/services/today.ts')
const { exportData } = await import('../src/gate/privacy.ts')
const { setLanguage } = await import('../src/i18n/index.ts')

const SHOP = 'libros.example'
const CHECKOUT = `https://${SHOP}/pago`

async function shop(t: TestContext) {
  const f = await boot(t)
  setLanguage('es')
  t.after(async () => setLanguage('auto'))
  const { app } = f
  app.db.setSetting('autonomy', 'auto')
  app.agents.update(f.agent.id, { tools: ['browser', 'credentials', 'payments', 'tasks', 'memory', 'notify'] } as any)
  const agent = app.agents.get(f.agent.id)
  const page = { text: 'Tu pedido\nEl faro, de Lucía Mar 34,90 €\nTotal 34,90 €\nPago: Visa •••• 4242', button: 'Pagar', url: CHECKOUT, lost: false, covered: false, hangs: false, captcha: false, typed: undefined as Record<string, unknown> | undefined }
  const pressed: string[] = []
  let tried = 0
  ;(app.bridge as any).call = async (op: string, p: any) => {
    if (op === 'type') return { url: page.url, title: 'Pago', ...page.typed }
    if (op === 'describe') return { ref: p.ref, ...(page.typed ? { tag: 'input', type: 'text', role: 'textbox', label: 'Código postal', submit: false } : { tag: 'button', type: 'submit', role: 'button', label: page.button, submit: true }), sensitive: false, url: page.url, frameUrl: page.url, frameUrls: [page.url] }
    if (op === 'click') {
      tried++
      if (page.covered) throw new Untouched('lo tapa «Usamos cookies»')
      pressed.push(p.ref)
      if (page.lost) throw new Error('la ventana se cerró')
      return { url: page.url, title: 'Pago' }
    }
    if (op === 'snapshot') {
      if (page.hangs && pressed.length) await new Promise(() => undefined)
      return { url: page.url, title: 'Pago', text: page.text, elements: `[e1] button "${page.button}"${page.captcha && pressed.length ? '\n[f1:e2] checkbox "No soy un robot" ☐' : ''}` }
    }
    return { url: page.url, title: 'Pago', text: page.text, password: false }
  }
  let n = 0
  const conversation = f.chat('Un libro', [])
  /** One step, as the runtime runs it, and its result kept in the conversation as it is after a real one. */
  const step = async (name: string, args: unknown, over: Record<string, unknown> = {}) => {
    const conversationId = String(over.conversationId ?? conversation)
    const ctx: any = { app, agent, conversationId, runId: 'run', tainted: false, signal: new AbortController().signal, background: false, depth: 0, paymentIntentId: 'msg_1', ...over }
    const r = (await (app.runtime as any).execute({ id: `c${++n}`, name, arguments: JSON.stringify(args) }, toolsFor(app, agent), ctx)) as { content: string; outcome?: string }
    app.conversations.add(conversationId, { role: 'tool', toolName: name, toolCallId: `c${n}`, content: r.content })
    return r
  }
  const read = (text: string, conversationId = conversation) => app.conversations.add(conversationId, { role: 'tool', toolName: 'browser_wait', toolCallId: `r${++n}`, content: text })
  const authorize = (over: Partial<Parameters<typeof app.vault.authorize>[0]> = {}) =>
    app.vault.authorize({ agentId: agent.id, conversationId: conversation, approvalId: 'apr_1', ruleId: null, merchant: 'Libros del Puerto', domain: SHOP, amountCents: 3490, currency: 'EUR', description: 'El faro', vaultItem: null, intentId: 'msg_1', ...over })
  /** A payment authorized by her, and its button pressed. */
  const pay = async (over: Record<string, unknown> = {}) => {
    const entry = authorize({ conversationId: String(over.conversationId ?? conversation), intentId: String(over.paymentIntentId ?? 'msg_1') })
    const out = await step('browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar el libro' }, over)
    return { entry, out }
  }
  /** A purchase with no authorization: she approves its press on the page. */
  const buy = async (conversationId: string, button = 'Comprar') => {
    page.button = button
    const before = tried
    await step('browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Comprar el libro' }, { conversationId })
    const card = app.approvals.list('pending')[0]!
    app.approvals.decide(card.id, 'approve', { by: 'desktop', strong: true })
    await until(() => tried > before, 5000, 'the press')
    await f.idle()
    return app.vault.ledger().find((e) => e.approvalId === card.id)
  }
  const day = () => doneForYou(app.activity.said(SAID_TOOLS), 20).filter((d) => d.kind === 'payment').map((d) => d.text.replace(/\u00a0/g, ' '))
  return { ...f, agent, page, pressed, conversation, step, read, authorize, pay, buy, day }
}

test('a payment sent is told as sent; once the shop confirms it, with its order', async (t) => {
  const f = await shop(t)
  const { entry, out } = await f.pay()
  assert.deepEqual(f.pressed, ['e1'])
  assert.match(out.content, /Pago enviado\. .*payment_result/s, 'where it is written down is said with the step that pays')
  assert.equal(f.app.vault.entry(entry.id).status, 'submitted')
  assert.deepEqual(f.day(), ['Envié el pago de 34,90 € en libros.example, sin confirmar'])

  f.read('¡Gracias por tu compra!\nTu número de pedido es LP-2026-00412. Te llegará el jueves.')
  const r = await f.step('payment_result', { resultado: 'confirmado', pedido: 'Pedido n.º LP-2026-00412' })
  assert.equal(r.content, 'Apuntado: el pago de 34.90 EUR en libros.example, confirmado, pedido LP-2026-00412.')
  const ended = f.app.vault.entry(entry.id)
  assert.deepEqual([ended.status, ended.orderNumber, ended.amountCents], ['confirmed', 'LP-2026-00412', 3490])
  assert.deepEqual(f.day(), ['Pagué 34,90 € en libros.example · pedido LP-2026-00412'], 'the same line, not one more')
  setLanguage('en')
  assert.deepEqual(f.day(), ['I paid €34.90 at libros.example · order LP-2026-00412'])
  assert.match(JSON.stringify(exportData(f.app.db)), /"status":"confirmed","orderNumber":"LP-2026-00412"/, 'it goes with her data')
})

test('a refused payment says so, goes on counting in her limits, and the same order is not charged again until she says', async (t) => {
  const f = await shop(t)
  const rule = f.app.policy.addRule({ agentId: null, category: 'payments', tool: 'payment_authorize', effect: 'allow', conditions: { domain: SHOP, maxAmountCents: 5000, currency: 'EUR', budget: { amountCents: 10_000, period: 'month' } } } as any)
  const entry = f.app.vault.authorize({ agentId: f.agent.id, conversationId: f.conversation, approvalId: 'apr_1', ruleId: null, merchant: 'Libros', domain: SHOP, amountCents: 3490, currency: 'EUR', description: 'El faro', vaultItem: null, intentId: 'msg_1' })
  f.app.db.run('UPDATE ledger SET rule_id = ? WHERE id = ?', rule.id, entry.id)
  f.app.vault.mark(entry.id, 'submitted')
  const spent = f.app.policy.spentCents(rule.id, 'month')
  assert.equal(spent, 3490)

  f.read('Tu banco ha rechazado el pago. Prueba otra vez con otra tarjeta.')
  const r = await f.step('payment_result', { resultado: 'rechazado', pedido: '123' })
  assert.match(r.content, /^Apuntado: la tienda no aceptó el pago de 34\.90 EUR en libros\.example\. No lo repitas: cuéntale a tu persona/)
  assert.deepEqual([f.app.vault.entry(entry.id).status, f.app.vault.entry(entry.id).orderNumber], ['declined', null])
  assert.deepEqual(f.day(), ['No aceptaron el pago de 34,90 € en libros.example'])
  assert.equal(f.app.policy.spentCents(rule.id, 'month'), spent, 'a page that says «no pasó» gives nothing back')
  assert.equal(f.app.policy.purchaseSpent(rule.id), true)

  const again = { agentId: f.agent.id, conversationId: f.conversation, approvalId: 'apr_2', ruleId: null, merchant: 'Libros', domain: SHOP, amountCents: 3490, currency: 'EUR', description: 'El faro', vaultItem: null }
  assert.throws(() => f.app.vault.authorize({ ...again, intentId: 'msg_1' }), /no aceptó el pago de esta orden.*nueva instrucción tuya/)
  assert.equal(f.app.vault.authorize({ ...again, intentId: 'msg_2' }).status, 'authorized', 'she asked for it again')
})

test('a confirmed one is not charged again for the same order either', async (t) => {
  const f = await shop(t)
  await f.pay()
  await f.step('payment_result', { resultado: 'confirmado' })
  assert.deepEqual(f.day(), ['Pagué 34,90 € en libros.example'])
  assert.throws(() => f.app.vault.authorize({ agentId: f.agent.id, conversationId: f.conversation, approvalId: 'apr_2', ruleId: null, merchant: 'Libros', domain: SHOP, amountCents: 100, currency: 'EUR', description: 'Otro', vaultItem: null, intentId: 'msg_1' }), /ya se hizo y la tienda lo confirmó/)
})

test('an order number is only one Faro has read since it paid, or she has said', async (t) => {
  const f = await shop(t)
  f.read('Tu pedido anterior fue el LP-2025-99.')
  // What was read before the payment was made is not its order.
  f.app.db.run('UPDATE messages SET created_at = ?', new Date(Date.now() - 60_000).toISOString())
  const { entry } = await f.pay()
  for (const pedido of ['LP-2026-00412', 'LP-2025-99', entry.id]) {
    const r = await f.step('payment_result', { resultado: 'confirmado', pedido })
    assert.match(r.content, /no está en lo que has leído desde el pago/, pedido)
  }
  assert.deepEqual([f.app.vault.entry(entry.id).status, f.app.vault.entry(entry.id).orderNumber], ['submitted', null], 'nothing was written')
  f.app.conversations.add(f.conversation, { role: 'user', source: 'mac', content: 'Me ha llegado el correo: es el pedido lp 2026 00412' })
  assert.match((await f.step('payment_result', { resultado: 'confirmado', pedido: '2026 00412' })).content, /pedido 2026 00412\.$/)
})

test('the number is taken out of what the shop writes around it, and nothing that could be a sentence is one', () => {
  for (const [said, number] of [
    ['406-1234567-1234567', '406-1234567-1234567'],
    ['Pedido n.º 406-1234567-1234567', '406-1234567-1234567'],
    ['#1001', '1001'],
    ['Order No. A1B2C3', 'A1B2C3'],
    ['R 123 456 789', '123 456 789'],
    ['tu pedido es FAC/2026/0012.', 'FAC/2026/0012'],
  ] as const) assert.equal(orderNumberIn(said), number, said)
  for (const said of ['', undefined, 'gracias por tu compra', '7', 'x'.repeat(30) + '1'.repeat(30)]) assert.equal(orderNumberIn(said), undefined, String(said))
})

test('without a payment that went out there is nothing to write down', async (t) => {
  const f = await shop(t)
  assert.match((await f.step('payment_result', { resultado: 'confirmado' })).content, /no hay un pago reciente/)
  const authorized = f.app.vault.authorize({ agentId: f.agent.id, conversationId: f.conversation, approvalId: 'apr_1', ruleId: null, merchant: 'Libros', domain: SHOP, amountCents: 3490, currency: 'EUR', description: 'El faro', vaultItem: null, intentId: 'msg_1' })
  assert.match((await f.step('payment_result', { resultado: 'confirmado' })).content, /autorizado, pero no lo has enviado.*Si la página dice que ya está hecho, no pulses pagar/)
  assert.equal(f.app.vault.entry(authorized.id).status, 'authorized', 'its permission is still good')
  // An old one is not what a shop speaks of now.
  f.app.vault.mark(authorized.id, 'submitted')
  f.app.db.run('UPDATE ledger SET created_at = ?', new Date(Date.now() - 3 * 86_400_000).toISOString())
  assert.match((await f.step('payment_result', { resultado: 'confirmado' })).content, /no hay un pago reciente/)
  // Another conversation's is that conversation's.
  const other = f.chat('Otra', [])
  await f.pay({ paymentIntentId: 'msg_2' })
  assert.match((await f.step('payment_result', { resultado: 'confirmado' }, { conversationId: other })).content, /no hay un pago reciente/)
  assert.deepEqual(f.app.approvals.list('pending'), [], 'writing it down never asks her anything')
})

test('what a shop says goes on its own payment: with two waiting it is asked which, and one authorized and never sent hides none', async (t) => {
  const f = await shop(t)
  const stationery = (intentId: string) => f.authorize({ merchant: 'Papelería Sol', domain: 'papeleria.example', amountCents: 1200, intentId })
  const { entry: book } = await f.pay()
  const pens = stationery('msg_2')
  f.app.vault.mark(pens.id, 'submitted')
  const ended = () => [book, pens].map((p) => f.app.vault.entry(p.id)).map((p) => [p.status, p.orderNumber])
  f.read('Libros del Puerto: tu pedido LP-2026-00412 está confirmado.')
  const said = { resultado: 'confirmado', pedido: 'LP-2026-00412' }
  for (const tienda of [undefined, 'Café Luna', 'EUR']) {
    assert.match((await f.step('payment_result', { ...said, tienda })).content, /de cuál de estos pagos se trata: papeleria\.example, 12\.00 EUR · libros\.example, 34\.90 EUR\.$/)
  }
  assert.deepEqual(ended(), [['submitted', null], ['submitted', null]], 'nothing was written')
  await f.step('payment_result', { ...said, tienda: 'Libros del Puerto (34,90 €)' })
  assert.deepEqual(ended(), [['confirmed', 'LP-2026-00412'], ['submitted', null]])
  stationery('msg_3')
  await f.step('payment_result', { resultado: 'rechazado' })
  assert.deepEqual(ended(), [['confirmed', 'LP-2026-00412'], ['declined', null]])
})

test('an Enter that was never pressed pays nothing: nothing is told, and its permission is still good; without knowing, it may have paid', async (t) => {
  const f = await shop(t)
  const entry = f.authorize()
  const enter = () => f.step('browser_type', { ref: 'e1', text: '28001', submit: true, efecto: 'pagar', para_que: 'Pagar el libro' })
  f.page.typed = { unconfirmed: true, unsent: true, holds: '28' }
  const out = await enter()
  assert.match(out.content, /No pulsé Enter: no se envió nada\..* No se pagó nada: la autorización de este pago sigue valiendo\./)
  assert.doesNotMatch(out.content, /No sé si|payment_result/)
  assert.deepEqual([f.app.vault.entry(entry.id).status, f.day()], ['authorized', []])
  // A Mac app from before does not say whether it pressed it.
  f.page.typed = { unconfirmed: true, holds: '28' }
  assert.match((await enter()).content, /No sé si el cambio llegó a hacerse.*payment_result/s)
  assert.deepEqual([f.app.vault.entry(entry.id).status, f.day()], ['submitted', ['Envié el pago de 34,90 € en libros.example, sin confirmar']])
})

test('a purchase she approved on the page itself is told and written down the same way, also when its press may have been lost', async (t) => {
  const f = await shop(t)
  for (const lost of [false, true]) {
    f.page.lost = lost
    const conversationId = f.chat(`Compra ${lost}`, [])
    const bought = await f.buy(conversationId)
    assert.deepEqual([bought?.status, bought?.amountCents], ['submitted', 3490], `lost: ${lost}`)
    const told = f.app.conversations.messages(conversationId, { includeHidden: true }).map((m) => m.content).join('\n')
    assert.match(told, /payment_result/)
  }
  assert.deepEqual(f.day(), Array(2).fill('Envié el pago de 34,90 € en libros.example, sin confirmar'))
})

test('an order that takes two presses is one payment, for what it came to in the end; the next order is another', async (t) => {
  const f = await shop(t)
  const conversationId = f.chat('Compra', [])
  const kept = () => f.app.vault.ledger().map((e) => [e.amountCents, e.status]).sort()
  f.page.text = 'El faro, de Lucía Mar\n34,90 €'
  await f.buy(conversationId, 'Comprar ya')
  f.page.text = 'Revisa tu pedido\nEl faro, de Lucía Mar\nTotal 39,80 €'
  await f.buy(conversationId, 'Realizar pedido')
  assert.deepEqual(kept(), [[3980, 'submitted']])
  assert.deepEqual(f.day(), ['Envié el pago de 39,80 € en libros.example, sin confirmar'])
  await f.step('payment_result', { resultado: 'confirmado' }, { conversationId })
  assert.deepEqual(f.day(), ['Pagué 39,80 € en libros.example'])
  // The shop has answered that one. What costs less is not it going on either, and her limits count both.
  f.page.text = 'El faro, de Lucía Mar\nTotal 39,80 €'
  await f.buy(conversationId, 'Comprar otra vez')
  f.page.text = 'Un marcapáginas\nTotal 5,00 €'
  await f.buy(conversationId, 'Añadir y pagar')
  assert.deepEqual(kept(), [[3980, 'confirmed'], [3980, 'submitted'], [500, 'submitted']])
})

test('a purchase she approved is written before its press: stopped while its page is read, it may have gone out; not pressed, it never was', async (t) => {
  const f = await shop(t)
  const conversationId = f.chat('Compra', [])
  const kept = () => f.app.vault.ledger().filter((e) => e.status !== 'void').map((e) => [e.amountCents, e.status])
  f.page.covered = true
  await f.buy(conversationId, 'Comprar ya')
  assert.deepEqual([kept(), f.day()], [[], []])
  Object.assign(f.page, { covered: false, hangs: true })
  const buying = f.buy(conversationId, 'Comprar')
  await until(() => f.pressed.length > 0, 5000, 'the press')
  assert.deepEqual(kept(), [[3490, 'submitted']], 'also if Faro never gets to say how it ended')
  f.app.runtime.stop(conversationId)
  await buying
  assert.deepEqual([kept(), f.day()], [[[3490, 'submitted']], ['Envié el pago de 34,90 € en libros.example, sin confirmar']])
  assert.equal(f.app.conversations.messages(conversationId).at(-1)!.content.replace(/\u00a0/g, ' '), 'Detenido. «Comprar el libro · 34,90 €» quedó a medias: puede que llegara a hacerse.', 'and it was not withdrawn')
  // The next press of that order, for more, does not reach the page either: it stays as it was.
  Object.assign(f.page, { covered: true, hangs: false, text: 'Total 39,80 €' })
  await f.buy(conversationId, 'Realizar pedido')
  assert.deepEqual([kept(), f.day()], [[[3490, 'submitted']], ['Envié el pago de 34,90 € en libros.example, sin confirmar']])
})

test('a purchase whose press lands on a human check may have gone out: Faro is told so, and her day too', async (t) => {
  const f = await shop(t)
  const conversationId = f.chat('Compra', [])
  f.page.captcha = true
  await f.buy(conversationId)
  assert.deepEqual(f.pressed, ['e1'])
  const told = f.app.conversations.messages(conversationId, { includeHidden: true }).map((m) => m.content).join('\n')
  assert.match(told, /No pude confirmar el resultado de este paso\. La página está bloqueada por una verificación humana.*Pago enviado\. .*payment_result/s)
  assert.doesNotMatch(told, /No pude completar|No se completó/)
  assert.deepEqual(f.day(), ['Envié el pago de 34,90 € en libros.example, sin confirmar'])
})

test('from an incognito chat it is written in the ledger and nowhere in her day', async (t) => {
  const f = await shop(t)
  const conversationId = f.chat('', [], { incognito: true })
  const { entry } = await f.pay({ conversationId })
  await f.step('payment_result', { resultado: 'confirmado' }, { conversationId })
  assert.equal(f.app.vault.entry(entry.id).status, 'confirmed')
  assert.deepEqual(f.day(), [])
  assert.equal(f.app.db.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity WHERE kind = 'payment'")!.n, 0)
})

test('one already sent for this order is refused before she is asked for it, not after her Face ID', async (t) => {
  const f = await shop(t)
  const ask = () => f.step('payment_authorize', { merchant: 'Libros del Puerto', amount: 34.9, currency: 'EUR', description: 'El faro', saved_method: true })
  await f.pay()
  assert.match((await ask()).content, /Ya se envió un intento/)
  assert.deepEqual(f.app.approvals.list('pending'), [])
})

// ── When the window was hers ──

/** Her window, as the desktop hands it over and as she gives it back. */
function hands(f: Awaited<ReturnType<typeof shop>>) {
  const { app, conversation } = f
  const bridge = app.bridge as any
  const call = bridge.call
  bridge.call = async (op: string, p: any) => {
    if (op === 'location') return { url: f.page.url, documentId: 'doc_1' }
    if (op !== 'takeover') return call(op, p)
    bridge.personHolds(conversation, 'handoff', 'ctrl_1')
    return { controlId: 'ctrl_1' }
  }
  const message = app.conversations.add(conversation, { role: 'user', source: 'mac', content: 'Págalo; si no puedes, me lo pasas y lo hago yo.' })
  return {
    handOver: (motivo: string) => f.step('browser_handoff', { reason: 'Pulsar «Pagar»', motivo }, { humanMessageId: message.id }),
    give: () => until(() => !!app.bridge.control(conversation), 5000, 'the hand-over').then(() => bridge.ended(conversation, 'done', 'ctrl_1', 'live')),
  }
}

test('she paid it herself in the window it handed her: it is not pressed again without her, and what the shop says is written down', async (t) => {
  const f = await shop(t)
  const { handOver, give } = hands(f)
  const entry = f.authorize()
  const [back] = await Promise.all([handOver('persona'), give()])
  assert.match(back.content, /^\[Había un pago autorizado y sin enviar \(34\.90 EUR, libros\.example\): puede que lo haya hecho tu persona\./)

  // The button is still there: pressing it is a new payment, and hers to approve.
  await f.step('browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar el libro' })
  assert.deepEqual(f.pressed, [])
  assert.equal(f.app.approvals.list('pending').length, 1)

  f.read('Pago programado. Tu número de pedido es LP-2026-00412.')
  assert.equal((await f.step('payment_result', { resultado: 'confirmado', pedido: 'LP-2026-00412' })).content, 'Apuntado: el pago de 34.90 EUR en libros.example, confirmado, pedido LP-2026-00412.')
  assert.equal(f.app.vault.entry(entry.id).status, 'confirmed')
  assert.deepEqual(f.day(), ['Pagué 34,90 € en libros.example · pedido LP-2026-00412'])
  assert.throws(() => f.authorize({ approvalId: 'apr_2' }), /ya se hizo y la tienda lo confirmó/, 'and the same order is not paid twice')
})

test('she had the window and did not pay: Faro asks for it again, and pays once', async (t) => {
  const f = await shop(t)
  const { handOver, give } = hands(f)
  f.authorize()
  await Promise.all([handOver('persona'), give()])
  const { entry } = await f.pay()
  assert.deepEqual([f.pressed, f.app.vault.entry(entry.id).status], [['e1'], 'submitted'])
  assert.deepEqual(f.app.vault.ledger().map((e) => e.status).sort(), ['submitted', 'void'])
})

test('a code, a CAPTCHA or her fingerprint on the way leaves the payment to Faro, and the window she took herself does not', async (t) => {
  for (const [motivo, pressed] of [['codigo', ['e1']], ['huella', ['e1']], ['captcha', ['e1']], ['persona', []]] as const) {
    const f = await shop(t)
    const { handOver, give } = hands(f)
    f.authorize()
    await Promise.all([handOver(motivo), give()])
    await f.step('browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar el libro' })
    assert.deepEqual(f.pressed, pressed, motivo)
  }
  const f = await shop(t)
  f.authorize()
  const bridge = f.app.bridge as any
  bridge.personHolds(f.conversation, 'person', 'ctrl_2')
  bridge.ended(f.conversation, 'done', 'ctrl_2', 'live')
  await f.step('browser_click', { ref: 'e1', efecto: 'pagar', para_que: 'Pagar el libro' })
  assert.deepEqual([f.pressed, f.app.approvals.list('pending').length], [[], 1])
})

test('given back once its turn had ended, the one that goes on is told of the payment too', async (t) => {
  const f = await shop(t)
  const bridge = f.app.bridge as any
  for (const reason of ['handoff', 'person'] as const) {
    f.app.conversations.add(f.conversation, { role: 'user', source: 'mac', content: 'Págalo.' })
    f.authorize({ intentId: `msg_${reason}` })
    if (reason === 'handoff') f.app.vault.leaveToHer(f.conversation)
    bridge.personHolds(f.conversation, reason, `ctrl_${reason}`)
    bridge.handoff(f.conversation, { why: 'Pulsar «Pagar»', site: SHOP })
    bridge.ended(f.conversation, 'done', `ctrl_${reason}`, 'live')
    await f.idle()
    assert.match(String(sent(turns().at(-1)).match(/\[Tu persona terminó en el navegador[\s\S]*$/)?.[0]), /\n\[Había un pago autorizado y sin enviar \(34\.90 EUR, libros\.example\)/, reason)
  }
})

test('with one sent and another she had the window for, it is asked which of the two the shop speaks of', async (t) => {
  const f = await shop(t)
  const first = f.authorize({ merchant: 'Taller', domain: 'taller.example', amountCents: 1200 })
  f.app.vault.mark(first.id, 'submitted')
  const hers = f.authorize({ intentId: 'msg_2' })
  f.app.vault.leaveToHer(f.conversation)
  assert.match((await f.step('payment_result', { resultado: 'confirmado' })).content, /Di en tienda de cuál de estos pagos se trata: .*libros\.example.* · .*taller\.example/)
  await f.step('payment_result', { resultado: 'confirmado', tienda: 'libros' })
  assert.deepEqual([f.app.vault.entry(first.id).status, f.app.vault.entry(hers.id).status], ['submitted', 'confirmed'])
})
