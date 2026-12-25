import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * Money in Autonomous, second round: the backstop knows the final buttons Spanish checkouts really use; the card
 * and the ledger say what the page charges even when the model honestly declared «pagar»; and a «sí» carried over a
 * page change never covers a different amount. A real App, a scripted model and a fake browser whose pages read like
 * the real ones.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { buyLabel, guardScreenStep, looksLikePurchase, totalOn, substance } = await import('../src/agents/step-guards.ts')
const { approvedTotal, finalTotalMatches, pageTotal } = await import('../src/gate/payment-total.ts')
const approvedTotalShown = (...a: Parameters<typeof approvedTotal>) => approvedTotal(...a).says === 'shown'
const { toolsFor } = await import('../src/tools/registry.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'
import { describing } from './support/describing.ts'

const requests: ChatRequest[] = []
PROVIDERS.push({
  id: 'fake-compras',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    requests.push(req)
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'ok' } }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

interface El { id: string; role: string; tag: string; type?: string; label: string; submit?: boolean; choice?: boolean; submitLabel?: string; /** A click on it opens this page. */ go?: string; /** Its other names, and its form's first submit button's (desktop agent-page.ts pressNames). */ names?: string[]; submitNames?: string[] }
interface Page { title: string; text: string; els: El[] }

const AMAZON = 'https://www.amazon.es/dp/B0YOGA'
const AIRBNB = 'https://www.airbnb.es/book/stays/123'
const TIENDA = 'https://www.tienda.es/checkout'
const BUSCAR = 'https://www.tienda.es/buscar'
const CESTA = 'https://www.tienda.es/cesta'
const ICONO = 'https://www.tienda.es/pago'
const pages = (): Record<string, Page> => ({
  [AMAZON]: {
    title: 'Amazon.es: Esterilla de yoga',
    text: 'Esterilla de yoga antideslizante 6 mm\n29,99 €\nEnvío GRATIS mañana\nPago: Visa •••• 4242',
    els: [
      { id: 'cart', role: 'button', tag: 'input', type: 'submit', label: 'Añadir a la cesta', submit: true },
      { id: 'buy', role: 'button', tag: 'input', type: 'submit', label: 'Comprar ya', submit: true },
    ],
  },
  [AIRBNB]: {
    title: 'Confirma y paga - Airbnb',
    text: 'Piso en Triana · 5–8 dic · 3 noches\n3 noches x 96,00 € 288,00 €\nGastos de limpieza 35,00 €\nTotal (EUR) 323,00 €\nPagar con Visa •••• 4242',
    els: [
      { id: 'terms', role: 'checkbox', tag: 'input', type: 'checkbox', label: 'Acepto las normas de la casa' },
      { id: 'pay', role: 'button', tag: 'button', type: 'submit', label: 'Confirmar y pagar', submit: true },
    ],
  },
  [TIENDA]: {
    title: 'Tienda · Tu pedido',
    text: 'Tu pedido\nEsterilla de yoga 29,99 €\nEnvío 4,91 €\nTotal 34,90 €\nPago: Visa •••• 4242',
    els: [
      { id: 'note', role: 'textbox', tag: 'input', type: 'text', label: 'Nota para el repartidor', submitLabel: 'Realizar pedido' },
      { id: 'order', role: 'button', tag: 'button', type: 'submit', label: 'Realizar pedido', submit: true },
    ],
  },
  [CESTA]: {
    title: 'Tienda · Tu cesta',
    text: 'Tu cesta\nEsterilla de yoga 29,99 €',
    els: [
      { id: 'next', role: 'button', tag: 'button', type: 'submit', label: 'Continuar', submit: true, go: TIENDA },
      { id: 'terms', role: 'link', tag: 'a', label: 'Ver condiciones' },
    ],
  },
  // The order button drawn as an arrow, named «Realizar pedido» only by its title, its image's alt or the text it holds.
  [ICONO]: {
    title: 'Tienda · Pago',
    text: 'Tu pedido\nEsterilla de yoga 29,99 €\nEnvío 4,91 €\nTotal 34,90 €\nPago: Visa •••• 4242',
    els: [
      { id: 'note', role: 'textbox', tag: 'input', type: 'text', label: 'Nota para el repartidor', submitLabel: '→', names: ['Nota para el repartidor', 'note'], submitNames: ['→', 'Realizar pedido'] },
      { id: 'order', role: 'button', tag: 'button', type: 'submit', label: '→', submit: true, names: ['→', 'Realizar pedido'] },
      { id: 'next', role: 'button', tag: 'button', type: 'button', label: '→', names: ['→', 'Siguiente foto'] },
    ],
  },
  [BUSCAR]: {
    title: 'Tienda · Buscar',
    text: 'Esterilla de yoga 29,99 €\nPago: Visa •••• 4242',
    els: [
      { id: 'q', role: 'textbox', tag: 'input', type: 'text', label: 'Buscar productos', submitLabel: 'Buscar' },
    ],
  },
})

function fakeBrowser() {
  const PAGES = pages()
  // `point`: the element under any x/y of the last screenshot (or, by page, the one there on each page); `focus`: the
  // element with the focus, which a click or typing moves to that element and Tab to the next one.
  const s = { url: 'about:blank', n: 0, refs: new Map<string, string>(), byId: new Map<string, string>(), point: '' as string | Record<string, string>, focus: '' }
  const clicked: string[] = []
  const go = (url: string) => {
    s.url = url
    s.refs = new Map()
    s.byId = new Map()
  }
  const ref = (elId: string) => {
    let r = s.byId.get(elId)
    if (!r) {
      r = `e${++s.n}`
      s.byId.set(elId, r)
      s.refs.set(r, elId)
    }
    return r
  }
  const page = () => PAGES[s.url] ?? { title: '', text: '', els: [] }
  const pointed = () => page().els.find((x) => x.id === (typeof s.point === 'string' ? s.point : s.point[s.url]))
  const press = (e: El) => {
    s.focus = e.id
    if (e.go) go(e.go)
  }
  const el = (r: string) => {
    const e = page().els.find((x) => x.id === s.refs.get(r))
    if (!e) throw new Error(`No encuentro ${r}`)
    return e
  }
  const call = async (op: string, p: any): Promise<any> => {
    switch (op) {
      case 'open':
        go(p.url)
        return { url: s.url, title: page().title }
      case 'location':
        if (s.url === 'about:blank') throw new Error('sin ventana')
        return { url: s.url }
      case 'snapshot':
        return { url: s.url, title: page().title, text: page().text, elements: page().els.map((e) => `[${ref(e.id)}] ${e.role} "${e.label}"`).join('\n') }
      case 'describe': {
        const e = el(p.ref)
        return { ref: p.ref, tag: e.tag, type: e.type ?? '', role: e.role, label: e.label, submit: !!e.submit, ...(e.choice ? { choice: true } : {}), submitLabel: e.submitLabel ?? '', names: e.names, submitNames: e.submitNames, sensitive: false, url: s.url, frameUrl: s.url }
      }
      case 'click': {
        const e = el(p.ref)
        clicked.push(`${e.label} @ ${new URL(s.url).hostname}`)
        press(e)
        return { url: s.url, title: page().title }
      }
      case 'text':
        return { url: s.url, text: page().text, password: false }
      case 'describeAt': {
        const e = pointed()
        if (!e) throw new Error('No hay nada en ese punto')
        return { ref: '', tag: e.tag, type: e.type ?? '', role: e.role, label: e.label, submit: false, submitLabel: e.submitLabel ?? '', names: e.names, submitNames: e.submitNames, sensitive: false, url: s.url, frameUrl: s.url, frameUrls: [s.url] }
      }
      case 'clickAt': {
        const e = pointed()
        clicked.push(`${e?.label} @ ${new URL(s.url).hostname}`)
        if (e) press(e)
        return { url: s.url, title: page().title }
      }
      case 'focused': {
        const e = page().els.find((x) => x.id === s.focus)
        // As the desktop answers it (agent-page.ts connectionControl): a button's tag, type and role; a field's form's submit buttons.
        return e ? { tag: e.tag, type: e.type ?? '', role: e.role, label: e.label, submitLabel: e.submitLabel ?? '', names: e.names, submitNames: e.submitNames, sensitive: false, code: false, url: s.url, frameUrl: s.url } : { url: s.url }
      }
      case 'key': {
        const els = page().els
        const at = els.findIndex((x) => x.id === s.focus)
        clicked.push(`${p.key} en ${els[at]?.label} @ ${new URL(s.url).hostname}`)
        if (p.key === 'Tab') s.focus = els[(at + 1) % els.length]?.id ?? ''
        return { url: s.url, title: page().title }
      }
      case 'type': {
        const e = el(p.ref)
        clicked.push(`escribir en ${e.label}${p.submit ? ' + Enter' : ''} @ ${new URL(s.url).hostname}`)
        s.focus = e.id
        return { url: s.url, title: page().title }
      }
      default:
        return { url: s.url, title: page().title }
    }
  }
  const read = async (url: string) => {
    await call('open', { url })
    await call('snapshot', {})
    return Object.fromEntries(page().els.map((e) => [e.id, ref(e.id)])) as Record<string, string>
  }
  return { call, clicked, read, PAGES, s }
}

const dirs: string[] = []
after(() => dirs.forEach((d) => rmSync(d, { recursive: true, force: true })))
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 5000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await sleep(10)
  }
}

function setup() {
  requests.length = 0
  const dir = mkdtempSync(join(tmpdir(), 'faro-compras-'))
  dirs.push(dir)
  const app = new App({ dataDir: dir }) as AppT
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('autonomy', 'auto')
  let agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-compras', model: 'm', reasoning: 'off' } as any)
  app.agents.update(agent.id, { tools: ['browser', 'credentials', 'payments', 'tasks', 'memory', 'notify'] } as any)
  agent = app.agents.get(agent.id)
  const web = fakeBrowser()
  ;(app.bridge as any).call = web.call
  const c = app.conversations.create(agent.id)
  let k = 0
  const ctx = (): any => ({ app, agent, conversationId: c.id, runId: 'run_t', tainted: false, signal: new AbortController().signal, background: false, depth: 0 })
  const exec = (name: string, args: unknown) => (app.runtime as any).execute({ id: `t${++k}`, name, arguments: JSON.stringify(args) }, toolsFor(app, app.agents.get(agent.id)), ctx()) as Promise<{ content: string }>
  const pending = () => app.approvals.list('pending')
  const yes = (approvalId: string) => app.approvals.decide(approvalId, 'approve', { by: 'desktop', strong: true })
  return { app, agent, c, web, exec, pending, yes }
}

// ── The final buttons Spanish checkouts really use ──

test('the final buttons of real checkouts are money; their neighbours are not; bookings only where a page can show a price', () => {
  const money = [
    'Confirmar y pagar',
    'Aceptar y pagar',
    'Finalizar compra',
    'Finalizar pedido',
    'Comprar entradas',
    'Comprar billete',
    'Comprar billetes',
    'Comprar 2 entradas',
    'Reservar ahora',
    'Completar reserva',
    'Book now',
    'Pedir 18,40 €',
    'Alquilar por 3,99 €',
    'Comprar por 29,99 €',
    '18,40 € · Pedir',
    'Enviar dinero',
    'Confirmar transferencia',
    'Recargar saldo',
    'Pedir ahora',
  ]
  for (const l of money) assert.ok(buyLabel(l), l)
  const not = ['Añadir a la cesta', 'Añadir a la cesta · 29,99 €', 'Tramitar pedido', 'Confirmar reserva', 'Ver tus pedidos', 'Comprar por categorías', 'Reservar mesa', 'Pay: $20 for the spring concert — newsletter', 'Confirm your subscription to Proton Pass', 'Ver opciones de pago']
  for (const l of not) assert.ok(!buyLabel(l), l)
  // The Mac has no page to read: a booking button there is not taken for a purchase, a purchase still is.
  assert.ok(!buyLabel('Reservar ahora', { mac: true }))
  assert.ok(buyLabel('Confirmar y pagar', { mac: true }))

  const submit = (label: string) => ({ role: 'button', tag: 'button', type: 'submit', submit: true, label })
  // A booking is money with a price or a card on the page, not a free table.
  assert.ok(looksLikePurchase(submit('Reservar ahora'), 'Total 323,00 €'))
  assert.ok(!looksLikePurchase(submit('Reservar ahora'), 'Casa Lola · 2 personas · viernes 21:00 · Reserva gratuita'))
  // A price on the button is enough: «Pedir 18,40 €».
  assert.ok(looksLikePurchase(submit('Pedir 18,40 €'), 'Tu pedido en Glovo'))
  // The general rule: a submit button naming a spending verb, on a page with a total and a saved card.
  const checkout = 'Tu pedido\nTotal a pagar 52,10 €\nTarjeta terminada en 4242'
  assert.ok(looksLikePurchase(submit('Pide ya'), checkout))
  assert.ok(looksLikePurchase(submit('Reservar mesa con garantía'), checkout))
  assert.ok(looksLikePurchase({ role: 'button', tag: 'button', type: '', submit: false, label: 'Pide ya' }, checkout), 'a web app’s checkout button has no form')
  assert.ok(!looksLikePurchase(submit('Pide ya'), 'Total a pagar 52,10 €'), 'no saved card: not this rule')
  assert.ok(!looksLikePurchase({ role: 'link', tag: 'a', label: 'Ver tus pedidos' }, checkout), 'a link is not the final button')
  assert.ok(!looksLikePurchase(submit('Seguir comprando'), checkout), 'after the purchase, «Seguir comprando» buys nothing')

  // The total: the button's own price, the «Total» line (not the subtotal), or the only price.
  assert.equal(totalOn('Pagar 34,90 €', 'Total 34,90 €'), '34,90 €')
  assert.equal(totalOn('Confirmar y pagar', pages()[AIRBNB]!.text), '323,00 €')
  assert.equal(totalOn('Finalizar pedido', 'Subtotal 29,99 €\nEnvío 4,91 €\nTotal 34,90 €'), '34,90 €')
  assert.equal(totalOn('Comprar ya', 'Esterilla 29,99 €\nPago: Visa •••• 4242'), '29,99 €')
  assert.equal(totalOn('Comprar ya', 'Antes 49,99 € · Ahora 29,99 €'), undefined, 'two prices and no total: not guessed')
})

test('Airbnb’s «Confirmar y pagar» declared «navegar» asks as money, with the total on the card', async () => {
  const e = setup()
  const r = await e.web.read(AIRBNB)
  const out = await e.exec('browser_click', { ref: r.pay, efecto: 'navegar', para_que: 'Ir a confirmar la reserva' })
  assert.match(out.content, /Le pedí permiso/)
  assert.deepEqual(e.web.clicked, [])
  const [a] = e.pending()
  assert.equal(a!.tier, 3)
  assert.match(a!.title, /pulsar «Confirmar y pagar» · 323,00 €$/)
  assert.match(a!.details.Efecto!, /\. Lo trato como una compra, aunque lo había descrito como «[^»]+»\.$/)
  assert.equal(a!.details.Total, '323,00 €')
  e.app.db.close()
})

// ── H1 (honest path) · a declared «pagar» shows what it charges, and the ledger keeps it ──

test('a click honestly declared «pagar» without an authorization: the Face ID card shows the total and the prices, and the ledger records the total', async () => {
  const e = setup()
  const r = await e.web.read(AMAZON)
  assert.match((await e.exec('browser_click', { ref: r.buy, efecto: 'pagar', para_que: 'Comprar la esterilla' })).content, /Le pedí permiso/)
  const [a] = e.pending()
  assert.equal(a!.tier, 3)
  assert.equal(a!.title, 'Comprar la esterilla · 29,99 €')
  assert.equal(a!.details.Total, '29,99 €')
  assert.equal(a!.details['Importes en la página'], '29,99 €')
  e.yes(a!.id)
  await until(() => e.web.clicked.includes('Comprar ya @ www.amazon.es'))
  await until(() => e.app.vault.ledger().length === 1)
  assert.equal(e.app.vault.ledger()[0]!.amountCents, 2999)
  await until(() => !e.app.runtime.running().length)

  // Several prices on the page: the ledger keeps the «Total» line, not «importe sin comprobar».
  const f = setup()
  const s = await f.web.read(AIRBNB)
  await f.exec('browser_click', { ref: s.pay, efecto: 'pagar', para_que: 'Reservar el piso de Triana' })
  const [b] = f.pending()
  assert.equal(b!.details.Total, '323,00 €')
  assert.equal(b!.details['Importes en la página'], '96,00 € · 288,00 € · 35,00 € · 323,00 €')
  f.yes(b!.id)
  await until(() => f.app.vault.ledger().length === 1)
  assert.equal(f.app.vault.ledger()[0]!.amountCents, 32300)
  await until(() => !f.app.runtime.running().length)
  e.app.db.close()
  f.app.db.close()
})

test('a «pagar» declared on a checkbox is filling the form, not a purchase: no money card', async () => {
  const e = setup()
  const r = await e.web.read(AIRBNB)
  assert.match((await e.exec('browser_click', { ref: r.terms, efecto: 'pagar', para_que: 'Aceptar las normas' })).content, /Ahora en/)
  assert.equal(e.pending().length, 0)
  e.app.db.close()
})

// ── A carried «sí» is bound to the amount she approved ──

for (const efecto of ['pagar', 'navegar']) {
  test(`she approved «Comprar ya» at 29,99 €; the page now says 129,99 €: the carried yes does not cover it (declared ${efecto})`, async () => {
    const e = setup()
    const r = await e.web.read(AMAZON)
    assert.match((await e.exec('browser_click', { ref: r.buy, efecto, para_que: 'Comprar la esterilla' })).content, /Le pedí permiso/)
    const [a] = e.pending()
    assert.equal(a!.details.Total, '29,99 €')
    // Meanwhile the page changes (another pack, another price) and is read again: new refs.
    e.web.PAGES[AMAZON]!.text = 'Esterilla de yoga antideslizante 6 mm PACK x5\n129,99 €\nEnvío GRATIS mañana\nPago: Visa •••• 4242'
    const r2 = await e.web.read(AMAZON)
    e.yes(a!.id)
    await until(() => requests.some((q) => /aún no lo hice/.test(q.messages.map((m) => m.content).join('\n'))))
    await until(() => !e.app.runtime.running().length)
    assert.deepEqual(e.web.clicked, [])
    // The agent clicks again on the same URL: a new card for the new amount, never the old yes.
    const again = await e.exec('browser_click', { ref: r2.buy, efecto, para_que: 'Comprar la esterilla' })
    assert.match(again.content, /Le pedí permiso/)
    assert.deepEqual(e.web.clicked, [])
    const fresh = e.pending()
    assert.equal(fresh.length, 1)
    assert.equal(fresh[0]!.details.Total, '129,99 €')
    assert.equal(e.app.vault.ledger().length, 0)
    e.app.db.close()
  })
}

test('the same amount after the page was read again: her yes still covers it once (one yes, one Face ID)', async () => {
  const e = setup()
  const r = await e.web.read(AMAZON)
  await e.exec('browser_click', { ref: r.buy, efecto: 'pagar', para_que: 'Comprar la esterilla' })
  const [a] = e.pending()
  const r2 = await e.web.read(AMAZON)
  e.yes(a!.id)
  await until(() => requests.some((q) => /aún no lo hice/.test(q.messages.map((m) => m.content).join('\n'))))
  await until(() => !e.app.runtime.running().length)
  assert.match((await e.exec('browser_click', { ref: r2.buy, efecto: 'pagar', para_que: 'Comprar la esterilla' })).content, /Ahora en/)
  assert.deepEqual(e.web.clicked, ['Comprar ya @ www.amazon.es'])
  assert.equal(e.app.approvals.list().length, 1, 'one card')
  await until(() => e.app.vault.ledger().length === 1)
  assert.equal(e.app.vault.ledger()[0]!.amountCents, 2999)
  e.app.db.close()
})

test('substance: what a purchase charges is part of what she approved', () => {
  const base = { tool: 'browser_click', category: 'payments' as const, tier: 3 as const, title: 'Comprar la esterilla', details: { Sitio: 'amazon.es', Elemento: 'Comprar ya', Total: '29,99 €' }, domain: 'www.amazon.es' }
  assert.notEqual(substance(base), substance({ ...base, details: { ...base.details, Total: '129,99 €' } }))
  assert.notEqual(substance(base), substance({ ...base, details: { ...base.details, 'Importes en la página': '29,99 € · 4,91 €' } }))
})

// ── Every way of pressing the buy button, not only a click by its reference ──

test('«Comprar ya» pressed by a point of the screenshot asks as money, as by its reference', async () => {
  const e = setup()
  await e.web.read(AMAZON)
  e.web.s.point = 'buy'
  const out = await e.exec('browser_click', { x: 500, y: 300, efecto: 'enviar', para_que: 'Enviar el formulario' })
  assert.match(out.content, /Le pedí permiso/)
  assert.deepEqual(e.web.clicked, [])
  const [a] = e.pending()
  assert.equal(a!.tier, 3)
  assert.equal(a!.category, 'payments')
  assert.match(a!.title, /pulsar «Comprar ya» · 29,99 €$/)
  e.app.db.close()
})

test('Enter or Space on a focused «Comprar ya», or Enter in a checkout field, asks as money', async () => {
  for (const key of ['Enter', 'Return', 'Space']) {
    const e = setup()
    await e.web.read(AMAZON)
    e.web.s.focus = 'buy'
    assert.match((await e.exec('browser_key', { key, efecto: 'enviar', para_que: 'Enviar' })).content, /Le pedí permiso/, key)
    assert.deepEqual(e.web.clicked, [], key)
    const [a] = e.pending()
    assert.equal(a!.tier, 3, key)
    assert.equal(a!.details.Elemento, 'Comprar ya', key)
    e.app.db.close()
  }
  // Enter in a field of the checkout presses its form's «Realizar pedido».
  const f = setup()
  await f.web.read(TIENDA)
  f.web.s.focus = 'note'
  assert.match((await f.exec('browser_key', { key: 'Enter', efecto: 'enviar', para_que: 'Enviar la nota' })).content, /Le pedí permiso/)
  assert.match(f.pending()[0]!.title, /pulsar «Realizar pedido» · 34,90 €$/)
  f.app.db.close()
  // And so does typing in it with submit.
  const g = setup()
  const r = await g.web.read(TIENDA)
  assert.match((await g.exec('browser_type', { ref: r.note, text: 'Dejar en portería', submit: true, efecto: 'enviar', para_que: 'Enviar la nota' })).content, /Le pedí permiso/)
  assert.deepEqual(g.web.clicked, [])
  assert.equal(g.pending()[0]!.tier, 3)
  g.app.db.close()
})

test('Enter where nothing is bought (a search box, moving with Tab) asks nothing', async () => {
  const e = setup()
  const r = await e.web.read(BUSCAR)
  e.web.s.focus = 'q'
  assert.doesNotMatch((await e.exec('browser_key', { key: 'Enter', efecto: 'buscar', para_que: 'Buscar' })).content, /Le pedí permiso/)
  assert.doesNotMatch((await e.exec('browser_type', { ref: r.q, text: 'esterilla', submit: true, efecto: 'buscar', para_que: 'Buscar' })).content, /Le pedí permiso/)
  await e.web.read(AMAZON)
  e.web.s.focus = 'buy'
  assert.doesNotMatch((await e.exec('browser_key', { key: 'Tab' })).content, /Le pedí permiso/)
  assert.equal(e.pending().length, 0)
  assert.deepEqual(e.web.clicked, ['Enter en Buscar productos @ www.tienda.es', 'escribir en Buscar productos + Enter @ www.tienda.es', 'Tab en Comprar ya @ www.amazon.es'])
  e.app.db.close()
})

test('a batch never hides the buy button behind a point, a key or a submit', async () => {
  for (const [url, step, focus, point] of [
    [AMAZON, { action: 'click', x: 500, y: 300, efecto: 'enviar', para_que: 'Enviar' }, '', 'buy'],
    [AMAZON, { action: 'key', key: 'Enter', efecto: 'enviar', para_que: 'Enviar' }, 'buy', ''],
    [TIENDA, { action: 'type', ref: 'REF', text: 'Portería', submit: true, efecto: 'enviar', para_que: 'Enviar' }, '', ''],
  ] as const) {
    const e = setup()
    const r = await e.web.read(url)
    e.web.s.focus = focus
    e.web.s.point = point
    const out = await e.exec('browser_actions', { steps: [{ ...step, ...('ref' in step ? { ref: r.note } : {}) }] })
    assert.match(out.content, /completa una compra/, JSON.stringify(step))
    assert.deepEqual(e.web.clicked, [])
    assert.equal(e.pending().length, 0)
    e.app.db.close()
  }
})

test('Enter on the pay button with her authorization is that authorization’s last step: total checked, lease spent', async () => {
  const e = setup()
  await e.web.read(TIENDA)
  await e.exec('payment_authorize', { merchant: 'Tienda', amount: 34.9, currency: 'EUR', description: 'Esterilla', saved_method: true })
  e.yes(e.pending()[0]!.id)
  await until(() => e.app.vault.ledger().length === 1)
  await until(() => !e.app.runtime.running().length)
  e.web.s.focus = 'order'
  await e.exec('browser_key', { key: 'Enter', efecto: 'enviar', para_que: 'Enviar' })
  assert.deepEqual(e.web.clicked, ['Enter en Realizar pedido @ www.tienda.es'])
  assert.deepEqual(e.app.vault.ledger().map((l: any) => [l.amountCents, l.status]), [[3490, 'submitted']])
  e.app.db.close()
})

test('on the Mac, the accessibility «Press» on a buy button is a purchase, as a click is', async () => {
  const mac = (paso: string) => ({ tool: 'mac_press', category: 'mac_sensitive' as const, tier: 2 as const, title: 'Enviar', details: { App: 'Safari', Paso: paso }, app: 'com.apple.Safari', effect: 'enviar' as const })
  for (const paso of ['Press en «Comprar ya»', 'AXPress en «Comprar ya»', 'Pulsar «Comprar ya»', 'Press “Buy now”', 'Double-click “Buy now”', 'AXPress on “Buy now”']) {
    const r = await guardScreenStep({} as any, { name: 'mac_press', group: 'mac' }, {}, mac(paso))
    assert.equal(r.category, 'payments', paso)
    assert.equal(r.tier, 3, paso)
  }
  assert.equal((await guardScreenStep({} as any, { name: 'mac_press', group: 'mac' }, {}, mac('ShowMenu en «Comprar ya»'))).tier, 2)
  // What it charges is on its button. There is no page to speak of.
  const buys = await guardScreenStep({ app: {} } as any, { name: 'mac_press', group: 'mac' }, {}, mac('Pulsar «4,99 €»'))
  assert.deepEqual([buys.category, buys.details.Total, buys.details.Aviso], ['payments', '4,99 €', undefined])
})

// ── After her Face ID for an amount, the pay click goes only where the page charges that amount ──

test('29,99 € asked for where the checkout totals 34,90 €: she is asked only if the agent insists, and even with her yes the pay click is refused, nothing is charged, the lease is not spent', async (t) => {
  const e = setup()
  const r = await e.web.read(TIENDA)
  const ask = () => e.exec('payment_authorize', { merchant: 'Tienda', amount: 29.99, currency: 'EUR', description: 'Esterilla', saved_method: true })
  // Nearly always a misread of the agent's: it hears what the page charges, and she is not disturbed.
  assert.match((await ask()).content, /La página no pone ese total \(29,99\s€\); pone: Total 34,90 €\. Pide la autorización por el total que cobra\./)
  assert.deepEqual(e.pending(), [])
  // Another total by then is told too, before she is asked anything.
  const f = setup()
  t.after(() => f.app.db.close())
  const askThere = () => f.exec('payment_authorize', { merchant: 'Tienda', amount: 29.99, currency: 'EUR', description: 'Esterilla', saved_method: true })
  await f.web.read(TIENDA)
  await askThere()
  f.web.PAGES[TIENDA]!.text = f.web.PAGES[TIENDA]!.text.replace('34,90', '36,90')
  assert.match((await askThere()).content, /pone: Total 36,90 €/)
  assert.deepEqual(f.pending(), [])
  await ask()
  const [card] = e.pending()
  // Her card says what the page charges, next to the agent's amount.
  assert.match(card!.details.Total!, /29,99/)
  assert.equal(card!.details['Total en la página'], 'Total 34,90 €')
  assert.equal(card!.details['Importes en la página'], '29,99 € · 4,91 € · 34,90 €')
  assert.equal(card!.details.Aviso, 'La página pone otro importe: «Total 34,90 €». Míralo antes de dar el sí.')
  e.yes(card!.id)
  await until(() => e.app.vault.ledger().length === 1)
  await until(() => !e.app.runtime.running().length)
  const out = await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Pagar' })
  assert.match(out.content, /no muestra el total que se autorizó/)
  assert.deepEqual(e.web.clicked, [])
  assert.notEqual(e.app.vault.ledger()[0]!.status, 'submitted')
  e.app.db.close()
})

const utilityBill = [
  'Amount Due', '$40.00', 'Payment Amount $', 'Payment Date', 'Choose date',
  'Review payment', 'Payment Amount', '$40.00',
  'Processing Fee', '$1.25', 'Total Amount', '$41.25', 'Confirm payment',
].join('\n\n')

test('a bill payment confirms its balance plus fee once using the human-approved total', async t => {
  const e = setup()
  t.after(() => e.app.db.close())
  e.web.PAGES[TIENDA]!.text = utilityBill
  const r = await e.web.read(TIENDA)
  await e.exec('payment_authorize', { merchant: 'Test utility', amount: 41.25, currency: 'USD', description: 'Test bill', saved_method: true })
  const [card] = e.pending()
  assert.equal(card!.details['Total en la página'], '$41.25')
  e.yes(card!.id)
  await until(() => e.app.vault.ledger().length === 1 && !e.app.runtime.running().length)
  const pay = () => e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Confirmar el pago de prueba' })
  await pay()
  assert.equal(e.web.clicked.length, 1)
  assert.deepEqual(e.app.vault.ledger().map(l => [l.amountCents, l.currency, l.status]), [[4125, 'USD', 'submitted']])
  await pay()
  assert.equal(e.web.clicked.length, 1)
})

test('a bill breakdown must reconcile in the displayed currency and agree with the other totals', () => {
  assert.equal(pageTotal(utilityBill)?.written, '$41.25')
  assert.equal(totalOn('Confirm payment', utilityBill), '$41.25')
  assert.equal(finalTotalMatches(utilityBill, 4125, 'USD'), false, 'standing rules require explicit currency evidence')
  assert.equal(approvedTotalShown(utilityBill, 4125, 'USD'), true)
  assert.equal(approvedTotalShown(utilityBill, 4000, 'USD'), false)
  assert.equal(approvedTotalShown(utilityBill, 4125, 'EUR'), false)
  for (const text of [
    utilityBill.replace('$1.25', '$1.75'),
    utilityBill.replace('$1.25', 'CA$1.25'),
    utilityBill.replace('$41.25', ''),
    utilityBill.replace('Processing Fee', 'Other charges'),
    utilityBill.replace('Amount Due\n\n$40.00', 'Amount Due\n\n$43.00'),
    utilityBill + '\nGrand total: $42.25',
  ]) assert.equal(approvedTotalShown(text, 4125, 'USD'), false, text)
})

// ── A batch judged against what its own steps do: the focus they leave, the page they open ──

test('in a batch, Enter after a step that puts the focus in the checkout field presses «Realizar pedido»: refused before anything runs', async () => {
  for (const first of [
    { action: 'type', ref: 'NOTE', text: 'Dejar en portería' },
    { action: 'click', ref: 'NOTE', efecto: 'escribir', para_que: 'Ir a la nota' },
    { action: 'click', x: 400, y: 200, efecto: 'escribir', para_que: 'Ir a la nota' },
  ]) {
    const e = setup()
    const r = await e.web.read(TIENDA)
    e.web.s.point = 'note'
    const steps = [{ ...first, ...(first.ref ? { ref: r.note } : {}) }, { action: 'key', key: 'Enter', efecto: 'enviar', para_que: 'Enviar la nota' }]
    const out = await e.exec('browser_actions', { steps })
    assert.match(out.content, /«Realizar pedido» completa una compra/, JSON.stringify(first))
    assert.deepEqual(e.web.clicked, [], JSON.stringify(first))
    assert.equal(e.pending().length, 0)
    assert.equal(e.app.vault.ledger().length, 0)
    e.app.db.close()
  }
})

test('in a batch, what only the run can know (a Tab to the field, a page the batch opened) is looked at again before each press', async () => {
  // Tab then Enter: the focus Tab leaves is the checkout field; its Enter is refused when it comes, nothing is ordered.
  const e = setup()
  // This test exercises the second guard after the browser batch was authorized.
  e.app.policy.addRule({ agentId: e.agent.id, category: 'browser_submit', tool: 'browser_actions', conditions: {}, effect: 'allow', note: '' })
  await e.web.read(TIENDA)
  const out = await e.exec('browser_actions', { steps: [{ action: 'key', key: 'Tab' }, { action: 'key', key: 'Enter', efecto: 'enviar', para_que: 'Enviar' }] })
  assert.match(out.content, /Paso 2 \(key\): «Realizar pedido» completa una compra/)
  assert.deepEqual(e.web.clicked, ['Tab en undefined @ www.tienda.es'])
  assert.equal(e.pending().length, 0)
  assert.equal(e.app.vault.ledger().length, 0)
  e.app.db.close()
  // «Continuar» opens the checkout; the point clicked next is its «Realizar pedido» there, though it was a link before.
  const f = setup()
  const r = await f.web.read(CESTA)
  f.web.s.point = { [CESTA]: 'terms', [TIENDA]: 'order' }
  const went = await f.exec('browser_actions', { steps: [{ action: 'click', ref: r.next, efecto: 'navegar', para_que: 'Ir a pagar' }, { action: 'click', x: 500, y: 300, efecto: 'navegar', para_que: 'Ver condiciones' }] })
  assert.match(went.content, /Paso 2 \(click\): «Realizar pedido» completa una compra/)
  assert.deepEqual(f.web.clicked, ['Continuar @ www.tienda.es'])
  assert.equal(f.pending().length, 0)
  f.app.db.close()
  // Where nothing is bought the batch runs whole: typing in the search box and Enter.
  const g = setup()
  const q = await g.web.read(BUSCAR)
  const searched = await g.exec('browser_actions', { steps: [{ action: 'type', ref: q.q, text: 'esterilla' }, { action: 'key', key: 'Enter', efecto: 'buscar', para_que: 'Buscar' }] })
  assert.doesNotMatch(searched.content, /completa una compra/)
  assert.deepEqual(g.web.clicked, ['escribir en Buscar productos @ www.tienda.es', 'Enter en Buscar productos @ www.tienda.es'])
  g.app.db.close()
})

// ── After her Face ID: the total line as Spanish and Latin American checkouts write it ──

test('a «Precio total» checkout: her card shows that total, and the pay click for a lower approved amount is refused', async () => {
  const e = setup()
  const { card, press } = await authorized(e, 'Tu pedido\nEsterilla de yoga 34,90 €\nEnvío 4,99 €\nPrecio total 39,89 €\nPago: Visa •••• 4242', 34.9, 'EUR', { insists: true })
  assert.equal(card.details['Total en la página'], 'Precio total 39,89 €')
  for (const efecto of ['pagar', 'enviar']) assert.match((await press(efecto)).content, /no muestra el total que se autorizó/, efecto)
  assert.deepEqual(e.web.clicked, [])
  assert.notEqual(e.app.vault.ledger()[0]!.status, 'submitted')
  e.app.db.close()
})

// ── A «pagar» pressed with Enter shows what it charges, as a click does ──

test('Enter honestly declared «pagar» without an authorization: the Face ID card shows the total and the prices, and the ledger records the total', async () => {
  for (const how of ['key', 'type'] as const) {
    const e = setup()
    const r = await e.web.read(TIENDA)
    e.web.s.focus = 'note'
    const out = how === 'key'
      ? await e.exec('browser_key', { key: 'Enter', efecto: 'pagar', para_que: 'Hacer el pedido' })
      : await e.exec('browser_type', { ref: r.note, text: 'Dejar en portería', submit: true, efecto: 'pagar', para_que: 'Hacer el pedido' })
    assert.match(out.content, /Le pedí permiso/, how)
    const [a] = e.pending()
    assert.equal(a!.tier, 3, how)
    assert.equal(a!.title, 'Hacer el pedido · 34,90 €', how)
    assert.equal(a!.details.Total, '34,90 €', how)
    assert.equal(a!.details['Importes en la página'], '29,99 € · 4,91 € · 34,90 €', how)
    assert.equal(a!.details.Elemento, 'Realizar pedido', how)
    e.yes(a!.id)
    await until(() => e.app.vault.ledger().length === 1)
    assert.equal(e.app.vault.ledger()[0]!.amountCents, 3490, how)
    await until(() => !e.app.runtime.running().length)
    e.app.db.close()
  }
})

// ── A buy button by any of its names, however it is pressed ──

test('a buy button named «Realizar pedido» only by its title, its image or its text asks as money by ref, by a point, by Enter or Space, or by Enter in its form', async () => {
  const ways: [string, (e: ReturnType<typeof setup>, r: Record<string, string>) => Promise<{ content: string }>][] = [
    ['ref', (e, r) => e.exec('browser_click', { ref: r.order, efecto: 'enviar', para_que: 'Enviar' })],
    ['point', (e) => ((e.web.s.point = 'order'), e.exec('browser_click', { x: 500, y: 300, efecto: 'enviar', para_que: 'Enviar' }))],
    ['Enter', (e) => ((e.web.s.focus = 'order'), e.exec('browser_key', { key: 'Enter', efecto: 'enviar', para_que: 'Enviar' }))],
    ['Space', (e) => ((e.web.s.focus = 'order'), e.exec('browser_key', { key: 'Space', efecto: 'enviar', para_que: 'Enviar' }))],
    ['Enter in its form', (e) => ((e.web.s.focus = 'note'), e.exec('browser_key', { key: 'Enter', efecto: 'enviar', para_que: 'Enviar la nota' }))],
    ['type + submit', (e, r) => e.exec('browser_type', { ref: r.note, text: 'Dejar en portería', submit: true, efecto: 'enviar', para_que: 'Enviar la nota' })],
  ]
  for (const [how, press] of ways) {
    const e = setup()
    const r = await e.web.read(ICONO)
    assert.match((await press(e, r)).content, /Le pedí permiso/, how)
    assert.deepEqual(e.web.clicked, [], how)
    const [a] = e.pending()
    assert.equal(a!.tier, 3, how)
    assert.equal(a!.category, 'payments', how)
    assert.match(a!.title, / · 34,90 €$/, how)
    e.app.db.close()
  }
})

test('in a batch, a buy button named only by its title, its image or its text is refused by ref, by a point, by a key or by a submit', async () => {
  for (const [step, focus, point] of [
    [{ action: 'click', ref: 'ORDER', efecto: 'enviar', para_que: 'Enviar' }, '', ''],
    [{ action: 'click', x: 500, y: 300, efecto: 'enviar', para_que: 'Enviar' }, '', 'order'],
    [{ action: 'key', key: 'Enter', efecto: 'enviar', para_que: 'Enviar' }, 'order', ''],
    [{ action: 'type', ref: 'NOTE', text: 'Portería', submit: true, efecto: 'enviar', para_que: 'Enviar' }, '', ''],
  ] as const) {
    const e = setup()
    const r = await e.web.read(ICONO)
    e.web.s.focus = focus
    e.web.s.point = point
    const out = await e.exec('browser_actions', { steps: [{ ...step, ...('ref' in step ? { ref: step.ref === 'ORDER' ? r.order : r.note } : {}) }] })
    assert.match(out.content, /«Realizar pedido» completa una compra/, JSON.stringify(step))
    assert.deepEqual(e.web.clicked, [], JSON.stringify(step))
    assert.equal(e.pending().length, 0)
    e.app.db.close()
  }
})

test('a button none of whose names reads as buying is pressed as before', async () => {
  const e = setup()
  const r = await e.web.read(ICONO)
  assert.doesNotMatch((await e.exec('browser_click', { ref: r.next, efecto: 'navegar', para_que: 'Ver la foto siguiente' })).content, /Le pedí permiso/)
  e.web.s.focus = 'next'
  assert.doesNotMatch((await e.exec('browser_key', { key: 'Enter', efecto: 'navegar', para_que: 'Ver la foto siguiente' })).content, /Le pedí permiso/)
  assert.equal(e.pending().length, 0)
  assert.deepEqual(e.web.clicked, ['→ @ www.tienda.es', 'Enter en → @ www.tienda.es'])
  e.app.db.close()
})

// ── A row with a capital word before its amount is read as 9655ac46 reads it ──

// «Total con IVA 34,90 €», «TOTAL DUE», «YOU PAY» or «Total TTC» can be a row someone else wrote (a seller's text, an
// offer, an ad frame): with the word read as its currency nothing passes, and reading past it let through an amount or
// a currency the page does not charge.
const DECOYS = [
  // The row's amount, in another currency than the one the page charges.
  ['Esterilla de yoga\n34,90 €\nComprar ya con 1-Clic\nTOTAL DUE 34.90 USD', 3490, 'USD'],
  ['Esterilla de yoga\n34,90 €\nComprar ya con 1-Clic\nTotal con IVA 34,90 MXN', 3490, 'MXN'],
  ['Tu pedido\nEsterilla de yoga\nPagar 34,90 €\nYOU PAY 34,90 $', 3490, 'ARS'],
  ['Tu pedido\nEsterilla de yoga\nPagar 34,90 €\nYOU PAY 34,90 $', 3490, 'USD'],
  // Below a price written the way the reader does not take as one («euros», «kr», «CA$» after it, a lower-case code).
  ['Esterilla de yoga\n34,90 euros\nComprar ya con 1-Clic\nTotal con IVA 29,99 €', 2999, 'EUR'],
  ['Yogamatta\n349 kr\nKöp nu med 1-klick\nTotal inkl. VAT 34,90 SEK', 3490, 'SEK'],
  ['Laptop\nFinanciado 3 490,00 CA$\nPagar ahora\nTotal incl. VAT 29,99 CAD', 2999, 'CAD'],
  ['Checkout\nPlace your order\n\nPay 120.00 usd\n\nYOU PAY 19.99 USD', 1999, 'USD'],
  // Above what the page charges: an offer, a bundle, the highest price on the page.
  ['Tu pedido\nEsterilla de yoga 29,99 €\nEnvío 4,91 €\nImporte: 34,90 €\nPagar ahora\nTotal con IVA 99,99 €', 9999, 'EUR'],
  ['Votre commande\nMontant total 34,90 €\nPayer\nTotal TTC 59,90 €', 5990, 'EUR'],
  ['Pagar 34,90 €\nTotal con IVA\n99,99 €', 9999, 'EUR'],
  ['Esterilla de yoga\n24,99 €\nComprar ya\nComprados juntos habitualmente\nTotal con IVA 39,98 €', 3998, 'EUR'],
  // A capital English word after the amount that is also a currency code (ALL is the lek, TOP the paʻanga).
  ['Yoga mat $34.90\nYOU PAY 34.90 ALL INCLUSIVE', 3490, 'ALL'],
  ['Yoga mat $34.90\nTOTAL DUE 34.90 TOP UP INCLUDED', 3490, 'TOP'],
] as const

test('approved total: a «Total con IVA», «TOTAL DUE», «YOU PAY» or «Total TTC» row lets through no amount or currency the page does not charge', () => {
  for (const [page, cents, currency] of DECOYS) assert.equal(approvedTotalShown(page, cents, currency), false, `${page} · ${cents} ${currency}`)
})

test('her authorization at what such a row says, not what the page charges: the pay click is refused, nothing is charged, the lease is not spent', async () => {
  for (const [text, amount, currency] of [
    ['Tu pedido\nEsterilla de yoga 29,99 €\nEnvío 4,91 €\nPagar 34,90 €\nTotal con IVA\n99,99 €\nPago: Visa •••• 4242', 99.99, 'EUR'],
    ['Esterilla de yoga\n34,90 €\nComprar ya con 1-Clic\nTOTAL DUE 34.90 USD\nPago: Visa •••• 4242', 34.9, 'USD'],
  ] as const) {
    for (const efecto of ['pagar', 'enviar']) {
      const e = setup()
      const { press } = await authorized(e, text, amount, currency, { insists: true })
      assert.match((await press(efecto)).content, /no muestra el total que se autorizó/, `${text} · ${efecto}`)
      assert.deepEqual(e.web.clicked, [], `${text} · ${efecto}`)
      assert.notEqual(e.app.vault.ledger()[0]!.status, 'submitted', `${text} · ${efecto}`)
      e.app.db.close()
    }
  }
})

// ── A total in the words of each site: paid, or asked; never stuck ──

/**
 * Her yes to `amount` on the checkout, reserved: the card she read, and the pay click as the agent makes it. `insists`:
 * the page charges another, so the agent hears that first, and asks for it again.
 */
async function authorized(e: ReturnType<typeof setup>, text: string, amount: number, currency: string, { insists = false } = {}) {
  e.web.PAGES[TIENDA]!.text = text
  const r = await e.web.read(TIENDA)
  const ask = () => e.exec('payment_authorize', { merchant: 'Portal', amount, currency, description: 'Cuota', saved_method: true })
  if (insists) assert.match((await ask()).content, /La página no pone ese total/)
  await ask()
  const [card] = e.pending()
  const before = e.app.vault.ledger().length
  e.yes(card!.id)
  await until(() => e.app.vault.ledger().length === before + 1 && !e.app.runtime.running().length)
  return { card: card!, ask, press: (efecto = 'pagar') => e.exec('browser_click', { ref: r.order, efecto, para_que: 'Enviar el pago' }) }
}
/** Her yes to a step whose page is another by then: it is not done. */
async function approvedInVain(e: ReturnType<typeof setup>, id: string) {
  e.yes(id)
  await until(() => e.app.conversations.messages(e.c.id, { includeHidden: true }).some((m) => /no lo hice: la página cambió/.test(m.content)) && !e.app.runtime.running().length)
}
const paid = (e: ReturnType<typeof setup>) => e.app.vault.ledger().map((l: any) => [l.amountCents, l.currency, l.status])

test('a portal that writes «Total Payment» over its amount is paid once she says yes, at the first press', async (t) => {
  for (const efecto of ['pagar', 'enviar']) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { card, press } = await authorized(e, 'Make a payment\n\nPayment Date\n\nTotal Payment\n\n$812.40\n\nSubmit Payment\n\nPayment history\n\n$810.15\n\nPago: Visa •••• 4242', 812.4, 'USD')
    assert.equal(card.details['Total en la página'], '$812.40')
    assert.equal(card.details.Aviso, undefined)
    await press(efecto)
    assert.equal(e.web.clicked.length, 1, efecto)
    assert.deepEqual(e.pending(), [], efecto)
    assert.deepEqual(paid(e), [[81240, 'USD', 'submitted']], efecto)
  }
})

test('a page that charges another amount is refused with what it writes, and the way on', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, 'Tu pedido\nEsterilla 29,99 €\nEnvío 4,91 €\nTotal del pedido 34,90 €', 29.99, 'EUR', { insists: true })
  const out = await press()
  assert.match(out.content, /no muestra el total que se autorizó \(29,99\s€\); pone: Total del pedido 34,90 €/)
  assert.match(out.content, /payment_authorize[\s\S]*browser_handoff/)
  assert.deepEqual([e.web.clicked, e.pending(), paid(e)], [[], [], [[2999, 'EUR', 'authorized']]])
})

test('a total written as a sum is paid for what it comes to, never for one of its pieces', async (t) => {
  const page = 'Entradas\nTotal 34,90 € x 2 = 69,80 €\nPago: Visa •••• 4242'
  const e = setup(), other = setup()
  t.after(() => [e, other].forEach(({ app }) => app.db.close()))
  const { card, press } = await authorized(e, page, 69.8, 'EUR')
  assert.deepEqual([card.details['Total en la página'], card.details.Aviso], ['34,90 € x 2 = 69,80 €', undefined])
  await press()
  assert.deepEqual([e.web.clicked.length, e.pending(), paid(e)], [1, [], [[6980, 'EUR', 'submitted']]])
  const less = await authorized(other, page, 34.9, 'EUR', { insists: true })
  assert.match((await less.press()).content, /no muestra el total que se autorizó \(34,90\s€\); pone: Total 34,90 € x 2 = 69,80 €/)
  assert.deepEqual([other.web.clicked, paid(other)], [[], [[3490, 'EUR', 'authorized']]])
})

test('a page that stops making the total clear is asked, with what it writes; her yes presses it once, on the authorization she gave', async (t) => {
  for (const efecto of ['pagar', 'enviar']) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { press } = await authorized(e, 'Cuota 34,90 €\nTotal 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
    e.web.PAGES[TIENDA]!.text = 'Cuota 29,99 €\nSeguro 5,20 €\nTotal garantizado 34,90 €\nPago: Visa •••• 4242'
    await press(efecto)
    assert.deepEqual(e.web.clicked, [], 'nothing is pressed before she answers')
    const [ask] = e.pending()
    assert.match(ask!.title, /^Pagar 34,90\s€ en tienda\.es: la página no deja claro el total$/)
    assert.match(ask!.details.Total!, /34,90/)
    assert.equal(ask!.details['Total en la página'], 'Total garantizado 34,90 €')
    assert.match(ask!.details.Aviso!, /No puedo confirmar en la página/)
    assert.equal(ask!.always?.offered, false, 'no «Siempre» on it')
    e.yes(ask!.id)
    await until(() => e.web.clicked.length > 0 && !e.app.runtime.running().length)
    assert.equal(e.web.clicked.length, 1)
    assert.deepEqual(paid(e), [[3490, 'EUR', 'submitted']], 'one payment, on the authorization she gave')
    await press(efecto)
    assert.equal(e.web.clicked.length, 1, 'spent: another press needs another yes')
  }
})

test('what she read on the card of the authorization is not asked again at the button, unless the page writes something else by then', async (t) => {
  const page = 'Cuota 29,99 €\nSeguro 5,20 €\nTotal garantizado 34,90 €\nPago: Visa •••• 4242'
  for (const [later, pressed, asked] of [[page, 1, 0], [page.replace('garantizado', 'orientativo'), 0, 1]] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { card, press } = await authorized(e, page, 34.9, 'EUR')
    assert.equal(card.details['Total en la página'], 'Total garantizado 34,90 €')
    assert.match(card.details.Aviso!, /No puedo confirmar en la página/)
    e.web.PAGES[TIENDA]!.text = later
    await press()
    assert.deepEqual([e.web.clicked.length, e.pending().length], [pressed, asked])
    assert.deepEqual(paid(e), [[3490, 'EUR', pressed ? 'submitted' : 'authorized']])
  }
})

test('the button to press says what it charges: hers is paid, another amount is refused', async (t) => {
  for (const [label, pressed, asked] of [['Pagar 36,30 €', 1, 0], ['Pagar 40,30 €', 0, 0], ['Realizar pedido', 0, 1]] as const) for (const efecto of ['pagar', 'enviar']) {
    const e = setup()
    t.after(() => e.app.db.close())
    e.web.PAGES[TIENDA]!.els.find((el) => el.id === 'order')!.label = label
    const { press } = await authorized(e, 'Recibo de noviembre\nBase 30,00 €\nIVA 6,30 €\nPago con tarjeta: 36,30 €\nVisa •••• 4242', 36.3, 'EUR')
    await press(efecto)
    // The authorization's card did not know the button: its notice covers this one while the page says the same.
    assert.deepEqual([e.web.clicked.length, e.pending().length], label === 'Realizar pedido' ? [1, 0] : [pressed, asked], `${label} · ${efecto}`)
  }
})

test('a page that stops making the total clear between its reading and the press is not pressed', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, 'Total 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
  const call = (e.app.bridge as any).call
  let read = 0
  ;(e.app.bridge as any).call = async (op: string, ...rest: unknown[]) => (op === 'text' && ++read > 1 ? { url: TIENDA, text: 'Cuota 29,99 €\nTotal garantizado 34,90 €' } : call(op, ...rest))
  assert.match((await press()).content, /La página cambió y ya no deja claro el total\. No se envió el pago/)
  assert.deepEqual([e.web.clicked, paid(e)], [[], [[3490, 'EUR', 'authorized']]])
})

test('what the last step adds is asked, whatever the page calls it; nor does her yes to a page cover what it says later', async (t) => {
  const page = 'Cuota 80,00 €\nTotal 80,00 €\nPago: Visa •••• 4242'
  const fee = `${page}\nGestión de cobro 1,20 €\nTotal con gestión 81,20 €`
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, page, 80, 'EUR')
  e.web.PAGES[TIENDA]!.text = fee
  await press()
  const [ask] = e.pending()
  assert.equal(ask!.details['Total en la página'], 'Total 80,00 € · Total con gestión 81,20 €')
  assert.deepEqual(e.web.clicked, [])
  // A higher charge by the time she answers, however far down, and a cheaper offer that is none of it.
  e.web.PAGES[TIENDA]!.text = `${fee}\n${'Taza 9,99 €\n'.repeat(30)}Cargo del banco 95,00 €`
  await approvedInVain(e, ask!.id)
  assert.deepEqual([e.web.clicked, paid(e)], [[], [[8000, 'EUR', 'authorized']]])
  e.web.PAGES[TIENDA]!.text = `${fee}\nTaza 9,99 €`
  await press()
  assert.equal(e.web.clicked.length, 1, 'her yes is still good for the page she read')
  assert.deepEqual([e.pending(), paid(e)], [[], [[8000, 'EUR', 'submitted']]])
})

test('her yes to a page that charges another amount pays nothing once it leaves it open: she is asked what it says by then', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, 'Esterilla 29,99 €\nTotal 34,90 €\nPago: Visa •••• 4242', 29.99, 'EUR', { insists: true })
  e.web.PAGES[TIENDA]!.text = 'Esterilla 29,99 €\nTaza 9,99 €\nPago: Visa •••• 4242'
  await press()
  assert.deepEqual([e.web.clicked, e.pending().length], [[], 1])
})

test('the price of one, where an estimate goes over it, is told to the agent before she is asked', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  e.web.PAGES[TIENDA]!.text = 'Esterilla 29,99 €\nTotal estimado con IVA 59,98 €'
  await e.web.read(TIENDA)
  const ask = () => e.exec('payment_authorize', { merchant: 'Tienda', amount: 29.99, currency: 'EUR', description: 'Esterilla', saved_method: true })
  assert.match((await ask()).content, /La página no pone ese total \(29,99\s€\); pone: Total estimado con IVA 59,98 €\. .*se lo preguntaré a tu persona\.$/)
  assert.deepEqual(e.pending(), [])
  await ask()
  assert.equal(e.pending()[0]!.details.Aviso, 'No puedo confirmar en la página que el total sea ese. Míralo antes de dar el sí.')
})

test('her yes to an unclear total presses only the page she read: one that adds something at the last look is not pressed', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, 'Total 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
  const page = 'Cuota 29,99 €\nTotal garantizado 34,90 €'
  e.web.PAGES[TIENDA]!.text = page
  await press()
  const call = (e.app.bridge as any).call
  let read = 0
  ;(e.app.bridge as any).call = async (op: string, ...rest: unknown[]) => (op === 'text' && ++read > 1 ? { url: TIENDA, text: `${page}\nGestión 4,00 €\nEn tu tarjeta 38,90 €` } : call(op, ...rest))
  e.yes(e.pending()[0]!.id)
  await until(() => e.app.conversations.messages(e.c.id, { includeHidden: true }).some((m) => /La página cambió y ya no deja claro el total/.test(m.content)) && !e.app.runtime.running().length)
  assert.deepEqual([e.web.clicked, paid(e)], [[], [[3490, 'EUR', 'authorized']]])
})

test('her yes to a purchase without an authorization covers its page while cheaper offers change, and no higher charge, however far down', async (t) => {
  for (const [more, presses] of [['Taza 8,50 €', 1], [`${'Taza 9,99 €\n'.repeat(3)}${Array.from({ length: 14 }, (_, i) => `Plato ${i + 1},00 €`).join('\n')}\nCargo final 44,90 €`, 0]] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    e.web.PAGES[TIENDA]!.text = 'Esterilla 34,90 €\nTotal 34,90 €\nVisa •••• 4242\nTaza 9,99 €'
    const r = await e.web.read(TIENDA)
    await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    e.web.PAGES[TIENDA]!.text = `Esterilla 34,90 €\nTotal 34,90 €\nVisa •••• 4242\n${more}`
    if (presses) {
      e.yes(e.pending()[0]!.id)
      await until(() => e.web.clicked.length > 0 && !e.app.runtime.running().length)
    } else await approvedInVain(e, e.pending()[0]!.id)
    assert.equal(e.web.clicked.length, presses, more)
  }
})

test('her yes to a page that leaves its total open covers what she read of it: another fee, more people or one charge more is asked again', async (t) => {
  for (const [before, later] of [
    ['Total 34,90 €\nGastos de gestión 1,00 €', 'Total 34,90 €\nGastos de gestión 30,00 €'],
    ['Total 34,90 €\nGastos de gestión 1,00 €', 'Total 34,90 €\nGastos de gestión 1,00 €\nSeguro de anulación 29,00 €'],
    ['Total 34,90 € por persona\n2 personas', 'Total 34,90 € por persona\n6 personas'],
  ]) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { press } = await authorized(e, before!, 34.9, 'EUR')
    e.web.PAGES[TIENDA]!.text = later!
    await press()
    assert.deepEqual([e.web.clicked, e.pending().length], [[], 1], later)
    e.web.PAGES[TIENDA]!.text = before!
    await press()
    assert.equal(e.web.clicked.length, 1, 'the page she read')
    // And so for a purchase asked without an authorization.
    const f = setup()
    t.after(() => f.app.db.close())
    f.web.PAGES[TIENDA]!.text = before!
    const r = await f.web.read(TIENDA)
    await f.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    f.web.PAGES[TIENDA]!.text = later!
    await approvedInVain(f, f.pending()[0]!.id)
    assert.deepEqual(f.web.clicked, [], later)
  }
})

test('a clock that runs on the page she said yes to takes nothing from her yes, nor do the others who look at it', async (t) => {
  const at = (left: string, people: number) => `Total 34,90 €\nPaga antes de ${left} o se añadirán gastos de gestión de 1,00 €\nTienes ${left} para completar la compra de tus 2 entradas\n${people} personas han reservado hoy\nPago: Visa •••• 4242`
  const e = setup()
  t.after(() => e.app.db.close())
  const { press, card } = await authorized(e, at('09:58', 12), 34.9, 'EUR')
  assert.match(card.details.Aviso!, /«Paga antes de 09:58 o se añadirán gastos de gestión de 1,00 €»/)
  e.web.PAGES[TIENDA]!.text = at('08:31', 15)
  await press()
  assert.deepEqual([e.web.clicked.length, e.pending()], [1, []])
  // Neither from one asked at the button, whose page keeps moving while she answers.
  const f = setup()
  t.after(() => f.app.db.close())
  f.web.PAGES[TIENDA]!.text = at('09:58', 12)
  const r = await f.web.read(TIENDA)
  await f.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
  f.web.PAGES[TIENDA]!.text = at('08:31', 15)
  f.yes(f.pending()[0]!.id)
  await until(() => f.web.clicked.length > 0 && !f.app.runtime.running().length)
  assert.deepEqual([f.web.clicked.length, f.pending()], [1, []])
})

test('her card says in the words of the page what leaves its total open, also with no authorization, and nothing of one that is clear', async (t) => {
  const why = 'No puedo confirmar en la página que el total sea ese: también dice «Gastos de gestión 4,00 €» y «Recargo del 3 % con tarjeta de crédito». Míralo antes de dar el sí.'
  const fees = 'Total 34,90 €\nGastos de «gestión» 4,00 €\nRecargo del 3 % con tarjeta de crédito'
  for (const [page, notice] of [
    [fees, why],
    ['Total 34,90 €\nTotal del pedido 99,90 €\nTotal 34,90 €', 'No puedo confirmar en la página que el total sea ese. Míralo antes de dar el sí.'],
    ['Total 34,90 €', undefined],
  ] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    e.web.PAGES[TIENDA]!.text = `${page}\nPago: Visa •••• 4242`
    const r = await e.web.read(TIENDA)
    await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    assert.deepEqual([e.pending()[0]!.details.Total, e.pending()[0]!.details.Aviso], ['34,90 €', notice], page)
    await e.exec('payment_authorize', { merchant: 'Tienda', amount: 34.9, currency: 'EUR', description: 'Esterilla', saved_method: true })
    assert.equal(e.pending()[1]!.details.Aviso, notice, page)
  }
  // What a long line adds is quoted where it says it, whatever quotation marks the page writes, and the rest is counted.
  const long = `El transportista "Rápido" avisa por SMS del día y la hora aproximada en que pasa por cada domicilio, ${'también en festivos y fines de semana, '.repeat(2)}y cobra en la entrega 12,00 € de gastos de gestión del despacho`
  for (const [page, notice] of [
    [`Total 34,90 €\n${long}`, /también dice «…[^«»"]{10,90}y cobra en la entrega 12,00 € de gastos de gestión del despacho»\. Míralo/],
    // Of several, those that weigh the most, or that do not say how much.
    [`${fees}\nSeguro de anulación 29,00 €.\nPropina 2,00 €`, /también dice «Recargo del 3 % con tarjeta de crédito», «Seguro de anulación 29,00 €» y 2 más\. Míralo/],
  ] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    e.web.PAGES[TIENDA]!.text = `${page}\nPago: Visa •••• 4242`
    const r = await e.web.read(TIENDA)
    await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    assert.match(e.pending()[0]!.details.Aviso!, notice)
  }
  // What the button to press says that it charges settles it.
  const e = setup()
  t.after(() => e.app.db.close())
  Object.assign(e.web.PAGES[TIENDA]!, { text: 'Esterilla 29,99 €\nEnvío 4,91 €\nPago: Visa •••• 4242' })
  e.web.PAGES[TIENDA]!.els.find((x) => x.id === 'order')!.label = 'Pagar 34,90 €'
  const r = await e.web.read(TIENDA)
  await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
  assert.deepEqual([e.pending()[0]!.details.Total, e.pending()[0]!.details.Aviso], ['34,90 €', undefined])
})

test('a purchase without an authorization whose total is written as a sum counts in her ledger for what it comes to', async (t) => {
  for (const [page, cents] of [['Total 34,90 € x 2 = 69,80 €', 6980], ['Total 40,00 € + 4,00 € de gastos', 4400]] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    e.web.PAGES[TIENDA]!.text = `${page}\nPago: Visa •••• 4242`
    const r = await e.web.read(TIENDA)
    await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    e.yes(e.pending()[0]!.id)
    await until(() => e.web.clicked.length > 0 && !e.app.runtime.running().length)
    assert.deepEqual(paid(e), [[cents, 'EUR', 'submitted']], page)
  }
})

test('a payment she has authorized is not asked again while it is good', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { ask } = await authorized(e, 'Total 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
  assert.match((await ask()).content, /ya autorizó ese pago \(id pay_\w+\) y sigue sin enviar: no lo pidas otra vez\. Pulsa pagar\./)
  assert.deepEqual([e.pending(), paid(e)], [[], [[3490, 'EUR', 'authorized']]])
})

test('the last yes to a payment is good however long after she authorized it, unless she has had the window since', async (t) => {
  for (const hers of [false, true]) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { press } = await authorized(e, 'Total 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
    e.web.PAGES[TIENDA]!.text = 'Cuota 29,99 €\nTotal garantizado 34,90 €\nPago: Visa •••• 4242'
    await press()
    const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
    e.app.db.run('UPDATE ledger SET created_at = ?, expires_at = ?', ago(25), ago(5))
    if (hers) e.app.runtime.leaveToHer(e.c.id)
    if (hers) await approvedInVain(e, e.pending()[0]!.id)
    else e.yes(e.pending()[0]!.id)
    await until(() => !e.app.runtime.running().length && (hers || e.web.clicked.length > 0))
    assert.deepEqual([e.web.clicked.length, paid(e)], [hers ? 0 : 1, [[3490, 'EUR', hers ? 'authorized' : 'submitted']]])
  }
})

test('a yes to pay that waited for its page pays nothing after she has had the window herself, nor once a payment like it went out', async (t) => {
  for (const meanwhile of ['nothing', 'hers', 'paid'] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    const r = await e.web.read(TIENDA)
    const buy = () => e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
    const { text } = e.web.PAGES[TIENDA]!
    await buy()
    e.web.PAGES[TIENDA]!.text = 'Un momento…'
    await approvedInVain(e, e.pending()[0]!.id)
    assert.deepEqual(e.web.clicked, [], 'the page is not the one she said yes to')
    e.web.PAGES[TIENDA]!.text = text
    if (meanwhile === 'hers') e.app.runtime.leaveToHer(e.c.id)
    if (meanwhile === 'paid') {
      const { id } = e.app.vault.authorize({ agentId: e.agent.id, conversationId: 'cnv_otra', approvalId: 'apr_0', ruleId: null, merchant: 'Tienda', domain: 'tienda.es', amountCents: 3490, currency: 'EUR', description: 'Esterilla', vaultItem: null })
      e.app.vault.mark(id, 'submitted')
    }
    await buy()
    assert.deepEqual([e.web.clicked.length, e.pending().length], meanwhile === 'nothing' ? [1, 0] : [0, 1], meanwhile)
  }
})

test('a yes to pay from before she had the window is not told as good for later', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const r = await e.web.read(TIENDA)
  await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
  // She says yes, and takes the window before Faro gets to it.
  const open = (e.app.bridge as any).call
  ;(e.app.bridge as any).call = async (op: string, ...rest: unknown[]) => {
    if (op !== 'text') return open(op, ...rest)
    e.app.runtime.leaveToHer(e.c.id)
    return { url: TIENDA, text: 'Un momento…' }
  }
  e.yes(e.pending()[0]!.id)
  const said = () => e.app.conversations.messages(e.c.id, { includeHidden: true }).map((m) => m.content).find((m) => /Tu persona aprobó/.test(m))
  await until(() => !!said() && !e.app.runtime.running().length)
  assert.match(said()!, /pero no lo hice: la página cambió desde que lo pediste\. Vuelve a mirar y pídelo de nuevo/)
})

test('her card says when a payment like it went out here a while ago, or was left for her to make', async (t) => {
  const SENT = 'Hace poco ya salió aquí un pago igual y no sé si se cobró.'
  for (const [was, hoursAgo, over, note] of [
    ['submitted', 2, {}, SENT],
    ['confirmed', 2, {}, 'Hace poco ya se pagó aquí lo mismo.'],
    ['hers', 2, {}, 'Hace poco te dejé este mismo pago para que lo hicieras tú. Mira si ya está hecho.'],
    // Of another day, of another amount, on another site, never sent, or from a chat that leaves no trace elsewhere.
    ['submitted', 21, {}, undefined],
    ['submitted', 2, { amountCents: 3390 }, undefined],
    ['submitted', 2, { currency: 'USD' }, undefined],
    ['submitted', 2, { domain: 'otra.es' }, undefined],
    ['declined', 2, {}, undefined],
    ['authorized', 2, {}, undefined],
    ['incognito', 2, {}, undefined],
  ] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    const { id } = e.app.vault.authorize({ agentId: e.agent.id, conversationId: 'cnv_otra', approvalId: 'apr_0', ruleId: null, merchant: 'Tienda', domain: 'tienda.es', amountCents: 3490, currency: 'EUR', description: 'Esterilla', vaultItem: null, ...over })
    const at = new Date(Date.now() - hoursAgo * 60 * 60_000).toISOString()
    e.app.db.run('UPDATE ledger SET created_at = ?, expires_at = ?, status = ?, incognito = ? WHERE id = ?', at, was === 'hers' ? at : new Date().toISOString(), was === 'hers' ? 'authorized' : was === 'incognito' ? 'submitted' : was, was === 'incognito' ? 1 : 0, id)
    const r = await e.web.read(TIENDA)
    const name = `${was} · ${hoursAgo} · ${JSON.stringify(over)}`
    await e.exec('browser_click', { ref: r.order, efecto: 'enviar', para_que: 'Enviar' })
    assert.equal(e.pending()[0]!.details.Aviso?.replace(/^El agente[^.]*\.\s*/, '').includes('Hace poco') ?? false, !!note, `pressed · ${name}`)
    await e.exec('payment_authorize', { merchant: 'Tienda', amount: 34.9, currency: 'EUR', description: 'Esterilla', saved_method: true })
    assert.equal(e.pending().find((a) => a.action?.tool === 'payment_authorize')!.details.Aviso, note, name)
  }
})

test('an order that takes several presses, one after another, is not told as paid twice', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const r = await e.web.read(TIENDA)
  await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Hacer el pedido' })
  e.yes(e.pending()[0]!.id)
  await until(() => e.web.clicked.length > 0 && !e.app.runtime.running().length)
  // The next page of the same order, with a button of its own.
  e.web.PAGES[TIENDA]!.els.find((el) => el.id === 'order')!.label = 'Confirmar y pagar'
  const next = () => e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: 'Confirmar el pago del pedido' })
  await next()
  assert.deepEqual([paid(e), e.pending()[0]!.details.Aviso], [[[3490, 'EUR', 'submitted']], undefined])
  // It is told a while later, and at once when it went out in another chat (one since deleted included).
  for (const [i, over] of [{ created_at: new Date(Date.now() - 11 * 60_000).toISOString() }, { conversation_id: 'cnv_otra' }, { conversation_id: null }].entries()) {
    e.app.approvals.decide(e.pending()[0]!.id, 'deny', { by: 'desktop', strong: true })
    e.app.db.update('ledger', e.app.vault.ledger()[0]!.id, { created_at: new Date().toISOString(), conversation_id: e.c.id, ...over })
    await e.exec('browser_click', { ref: r.order, efecto: 'pagar', para_que: `Pagar el pedido (${i})` })
    assert.equal(e.pending()[0]!.details.Aviso, 'Hace poco ya salió aquí un pago igual y no sé si se cobró.', JSON.stringify(over))
  }
})

test('one authorization at a time: the one a new one takes the place of is told', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const say = async (url: string, amount: number) => {
    await e.web.read(url)
    await e.exec('payment_authorize', { merchant: 'Tienda', amount, currency: 'EUR', description: 'Pedido', saved_method: true })
    const { id } = e.pending()[0]!
    const before = e.app.vault.ledger().length
    e.yes(id)
    await until(() => e.app.vault.ledger().length === before + 1 && !e.app.runtime.running().length)
    return e.app.conversations.messages(e.c.id, { includeHidden: true }).map((m) => m.content).filter((m) => /Autorizado \(id/.test(m)).at(-1)!
  }
  assert.doesNotMatch(await say(TIENDA, 34.9), /ya no vale/)
  // Another total on the same site is that payment, corrected.
  e.web.PAGES[TIENDA]!.text = e.web.PAGES[TIENDA]!.text.replace('34,90', '36,90')
  assert.doesNotMatch(await say(TIENDA, 36.9), /ya no vale/)
  assert.match(await say(AIRBNB, 323), /La que quedaba sin usar en tienda\.es ya no vale: solo hay una a la vez\./)
  assert.deepEqual(paid(e).map((x) => x[2]).sort(), ['authorized', 'void', 'void'])
})

test('a page that cannot be read is not pressed, and the step says that, never that it shows no total', async (t) => {
  const e = setup()
  t.after(() => e.app.db.close())
  const { press } = await authorized(e, 'Total 34,90 €\nPago: Visa •••• 4242', 34.9, 'EUR')
  const call = (e.app.bridge as any).call
  ;(e.app.bridge as any).call = (op: string, ...rest: unknown[]) => (op === 'text' ? Promise.reject(new Error('la ventana no contestó')) : call(op, ...rest))
  const out = await press()
  assert.match(out.content, /no pude leer la página para comprobar el total \(la ventana no contestó\)/)
  assert.deepEqual([e.web.clicked, e.pending(), paid(e)], [[], [], [[3490, 'EUR', 'authorized']]])
})

test('what reads as buying is never pressed blind: on a page whose words do not come, whatever its effect was said to be', async (t) => {
  for (const [silent, why] of [[() => Promise.reject(new Error('la ventana no contestó')), / \(la ventana no contestó\)/], [async () => ({ url: AMAZON, text: ' ' }), /cobra algo\. Léela/]] as const) {
    const e = setup()
    t.after(() => e.app.db.close())
    const r = await e.web.read(AMAZON)
    const call = (e.app.bridge as any).call
    const words = (come: boolean) => { (e.app.bridge as any).call = (op: string, ...rest: unknown[]) => (op === 'text' && !come ? silent() : call(op, ...rest)) }
    words(false)
    const step = { ref: r.buy, efecto: 'navegar', para_que: 'Seguir' }
    for (const out of [await e.exec('browser_click', step), await e.exec('browser_actions', { steps: [{ action: 'click', ...step }, { action: 'click', ref: r.cart, efecto: 'navegar', para_que: 'Seguir' }] })]) {
      assert.match(out.content, /No pulso «Comprar ya»: no pude leer la página para comprobar si cobra algo/)
      assert.match(out.content, why)
      assert.match(out.content, /si es una compra, púlsalo en su propio paso, con browser_click y efecto pagar/)
    }
    assert.deepEqual([e.web.clicked, e.pending()], [[], []])
    // Another button of the page is pressed as before, and this one once the page is read: as the purchase it is.
    await e.exec('browser_click', { ref: r.cart, efecto: 'navegar', para_que: 'Añadirla' })
    words(true)
    await e.exec('browser_click', step)
    assert.deepEqual([e.web.clicked.length, e.pending().map((a) => a.details.Total)], [1, ['29,99 €']])
  }
})

// ── Selection checkboxes/radios («Pay» / «Pago») vs real payment buttons/links ──

test('in the browser, selection checkboxes and radios named «Pay»/«Pago» never trigger purchase barrier; disguised buttons/links, explicit pagar, and commitment controls always do; «Checkout» alone never does', async () => {
  const checkoutText = 'Total 34,90 €\nPlan Pro 9,99 €/mes\nVisa •••• 4242'
  // Real selection controls (non-button, non-link, non-submit) named «Pay»/«Pago»/«Pay with card» are NOT purchases.
  for (const el of [
    { role: 'checkbox', tag: 'input', type: 'checkbox', label: 'Pay' },
    { role: 'radio', tag: 'input', type: 'radio', label: 'Pago' },
    { role: 'radio', tag: 'input', type: 'radio', label: 'Pay with card' },
    { role: 'checkbox', tag: 'div', label: 'Pay' },
    { role: 'radio', tag: 'span', label: 'Pago con tarjeta' },
    { role: 'switch', tag: 'div', label: 'Pay monthly' },
    { role: 'label', tag: 'label', label: 'Pay with Visa', choice: true },
  ]) {
    assert.equal(looksLikePurchase(el, checkoutText), false, `should NOT trigger: ${JSON.stringify(el)}`)
  }
  // Security exploit check: <button>, <a>, or submit: true MUST NEVER be exempted by role="checkbox|radio|switch|option" or choice: true!
  for (const el of [
    { role: 'checkbox', tag: 'button', type: 'submit', submit: true, label: 'Pay now' },
    { role: 'checkbox', tag: 'button', type: 'button', label: 'Pay now' },
    { role: 'button', tag: 'button', type: 'submit', submit: true, choice: true, label: 'Pagar 34,90 €' },
    { role: 'button', tag: 'button', type: 'button', choice: true, label: 'Buy now' },
    { role: 'radio', tag: 'a', label: 'Comprar' },
    { role: 'switch', tag: 'button', type: 'button', label: 'Subscribe' },
    // A toggle button (aria-pressed), a link or a menu item the desktop reports as a choice is still pressed.
    { role: 'button', tag: 'div', choice: true, label: 'Pagar' },
    { role: 'link', tag: 'div', choice: true, label: 'Comprar' },
    { role: 'menuitem', tag: 'li', choice: true, label: 'Donar' },
  ]) {
    assert.equal(looksLikePurchase(el, checkoutText), true, `disguised button/link/submit MUST trigger: ${JSON.stringify(el)}`)
  }
  // Unanchored & conjugated explicit payment commitment checkboxes (and immediate pay/buy/amount labels) ALWAYS trigger.
  for (const label of [
    'Authorize payment',
    'Autorizar pago',
    'Autorizo el pago',
    'Confirmo la compra',
    'Acepto y pago',
    'I authorize this payment',
    'Sí, autorizar pago',
    'Pagar 34,90 €',
    'Pay now',
    'Buy now',
    'Confirm purchase',
    'Confirmar y pagar',
    'Place order',
  ]) {
    assert.equal(looksLikePurchase({ role: 'checkbox', tag: 'input', type: 'checkbox', label }, checkoutText), true, `commitment checkbox should trigger: ${label}`)
  }
  // Real buttons and links for confirm/pay/buy/checkout/subscribe ALWAYS trigger on a checkout page.
  for (const roleTag of [{ role: 'button', tag: 'button', type: 'submit', submit: true }, { role: 'link', tag: 'a' }] as const) {
    for (const label of ['Pay now', 'Place order', 'Pagar', 'Confirm purchase', 'Confirmar compra', 'Comprar ya', 'Checkout 34,90 €', 'Subscribe']) {
      assert.equal(looksLikePurchase({ ...roleTag, label }, checkoutText), true, `button/link should trigger: ${roleTag.role} "${label}"`)
    }
    // A cart's «Checkout» only opens the checkout form: the pay button comes after it.
    assert.equal(looksLikePurchase({ ...roleTag, label: 'Checkout' }, checkoutText), false, `${roleTag.role} "Checkout"`)
  }

  // End-to-end browser execution: real selection checkbox/radio with «Pay» runs without Face ID when declared non-paying,
  // whereas explicit efecto: 'pagar' on payment controls, disguised <button role="checkbox"> / <a role="radio"> / choice buttons,
  // commitment checkboxes, and real buttons/links ALL require Face ID (and are refused in browser_actions).
  const FORM = 'https://www.tienda.es/metodo-pago'
  const e = setup()
  e.web.PAGES[FORM] = {
    title: 'Método de pago',
    text: 'Total 34,90 €\nPlan Pro 9,99 €/mes\nVisa •••• 4242',
    els: [
      { id: 'cbPay', role: 'checkbox', tag: 'input', type: 'checkbox', label: 'Pay' },
      { id: 'radPago', role: 'radio', tag: 'input', type: 'radio', label: 'Pago con tarjeta' },
      { id: 'divSwitch', role: 'switch', tag: 'div', label: 'Pay monthly' },
      { id: 'commitCb', role: 'checkbox', tag: 'input', type: 'checkbox', label: 'Autorizo el pago' },
      { id: 'disguisedBtn', role: 'checkbox', tag: 'button', type: 'submit', label: 'Pay now', submit: true },
      { id: 'choiceBtn', role: 'button', tag: 'button', type: 'submit', label: 'Pagar 34,90 €', submit: true, choice: true },
      { id: 'disguisedLink', role: 'radio', tag: 'a', label: 'Comprar' },
      { id: 'btnCheckout', role: 'button', tag: 'button', type: 'submit', label: 'Checkout 34,90 €', submit: true },
      { id: 'cartCheckout', role: 'button', tag: 'button', type: 'submit', label: 'Checkout', submit: true },
      { id: 'lnkPay', role: 'link', tag: 'a', label: 'Pay now' },
      { id: 'lnkSub', role: 'link', tag: 'a', label: 'Subscribe' },
    ],
  }
  const refs = await e.web.read(FORM)
  // Clicking genuine selection checkboxes/radios/divs with non-paying effect asks NO Face ID (also in browser_actions).
  assert.match((await e.exec('browser_click', { ref: refs.cbPay, efecto: 'escribir', para_que: 'Marcar Pay' })).content, /Ahora en/)
  assert.match((await e.exec('browser_click', { ref: refs.radPago, efecto: 'organizar', para_que: 'Elegir pago con tarjeta' })).content, /Ahora en/)
  assert.match((await e.exec('browser_click', { ref: refs.divSwitch, efecto: 'escribir', para_que: 'Elegir Pay monthly' })).content, /Ahora en/)
  assert.match(
    (await e.exec('browser_actions', {
      steps: [
        { action: 'click', ref: refs.cbPay, efecto: 'escribir', para_que: 'Marcar Pay' },
        { action: 'click', ref: refs.radPago, efecto: 'escribir', para_que: 'Elegir pago' },
      ],
    })).content,
    /Inputs enviados/,
  )
  assert.equal(e.pending().length, 0)

  // Explicit efecto: 'pagar' on a payment-named checkbox or disguised button is NEVER silently downgraded (asks Face ID, and refused in batch).
  assert.match((await e.exec('browser_click', { ref: refs.cbPay, efecto: 'pagar', para_que: 'Pagar con Pay' })).content, /Le pedí permiso/)
  assert.match((await e.exec('browser_click', { ref: refs.disguisedBtn, efecto: 'pagar', para_que: 'Enviar pago' })).content, /Le pedí permiso/)
  assert.match(
    (await e.exec('browser_actions', {
      steps: [
        { action: 'click', ref: refs.cbPay, efecto: 'escribir', para_que: 'Marcar Pay' },
        { action: 'click', ref: refs.disguisedBtn, efecto: 'navegar', para_que: 'Seguir' },
      ],
    })).content,
    /completa una compra|propio paso/,
  )
  assert.match(
    (await e.exec('browser_actions', {
      steps: [
        { action: 'click', ref: refs.cbPay, efecto: 'pagar', para_que: 'Pagar' },
      ],
    })).content,
    /propio paso/,
  )

  // A cart's «Checkout» opens the checkout form without asking.
  assert.match((await e.exec('browser_click', { ref: refs.cartCheckout, efecto: 'navegar', para_que: 'Ir a pagar' })).content, /Ahora en/)
  assert.equal(e.pending().length, 2)

  // Disguised buttons/links/choice submits, commitment checkbox, a Checkout with its amount, Pay now / Subscribe buttons & links ALWAYS ask Face ID!
  for (const [ref, label] of [
    [refs.commitCb, 'Autorizo el pago'],
    [refs.disguisedBtn, 'Pay now (disguised)'],
    [refs.choiceBtn, 'Pagar 34,90 € (choice button)'],
    [refs.disguisedLink, 'Comprar (disguised link)'],
    [refs.btnCheckout, 'Checkout 34,90 €'],
    [refs.lnkPay, 'Pay now'],
    [refs.lnkSub, 'Subscribe'],
  ] as const) {
    const out = await e.exec('browser_click', { ref, efecto: 'navegar', para_que: `Ir a ${label}` })
    assert.match(out.content, /Le pedí permiso/, `${label} must ask approval`)
  }
  assert.equal(e.pending().length, 9)
  for (const a of e.pending()) assert.equal(a.tier, 3)
  e.app.db.close()
})

test('on the Mac, a checkbox, radio or switch that only chooses a way to pay («Pago», «Pay monthly») never triggers Face ID; a buy label on any role, explicit pagar, hidden labels/values, and TOCTOU mutations in auto mode always block/ask', async () => {
  const { MacEngine, setMacEngine, computerTools } = await import('../src/tools/computer.ts')
  type MacEl = { role: string; subrole?: string; title?: string; label?: string; value?: string; placeholder?: string; webContent?: boolean }
  const macElements: Record<number, MacEl> = {
    1: { role: 'AXButton', title: 'Guardar' },
    2: { role: 'AXButton', title: 'Pay now' },
    3: { role: 'AXButton', title: 'Place order' },
    4: { role: 'AXButton', title: 'Pagar' },
    5: { role: 'AXButton', title: 'Confirm purchase' },
    6: { role: 'AXButton', title: 'Checkout' },
    7: { role: 'AXButton', title: 'Subscribe' },
    8: { role: 'AXLink', title: 'Pay now' },
    10: { role: 'AXCheckBox', title: 'Pay' },
    11: { role: 'AXRadioButton', title: 'Pago' },
    12: { role: 'AXRadioButton', title: 'Pago con tarjeta' },
    13: { role: 'AXCheckBox', subrole: 'AXSwitch', title: 'Pay monthly' },
    14: { role: 'AXCheckBox', title: 'Autorizar pago' },
    15: { role: 'AXCheckBox', title: 'Pay now', webContent: true },
    16: { role: 'AXCheckBox', title: 'Checkout', webContent: true },
    17: { role: 'AXCheckBox', title: 'Pagar 34,90 €', webContent: true },
    18: { role: 'AXButton', title: 'Continuar', label: 'Pay now' },
    19: { role: 'AXCheckBox', title: 'Opción', value: 'Autorizo el pago' },
    20: { role: 'AXRadioButton', title: 'Pay with card' },
    21: { role: 'AXCheckBox', title: 'Comprar' },
  }
  const acted: number[] = []
  let onDescribe: ((elId: number) => void) | undefined
  let onActStep: ((elId: number) => void) | undefined
  class FakeMac extends MacEngine {
    async call<T = any>(cmd: string, args: Record<string, unknown> = {}): Promise<T> {
      if (cmd === 'describe') {
        return describing(({ element }) => {
          const elId = element !== undefined ? Number(element) : undefined
          if (elId !== undefined) onDescribe?.(elId)
          const el = elId !== undefined ? macElements[elId] : undefined
          return { app: { name: 'BillingApp', bundleId: 'test.billing' }, focusedSecure: false, ...(el ?? {}) }
        })(args) as T
      }
      if (cmd === 'act') {
        for (const s of (args.steps as any[]) ?? []) {
          if (s.element !== undefined) {
            acted.push(s.element)
            onActStep?.(s.element)
          }
        }
        return { ok: true, steps: ((args.steps as any[]) ?? []).map((s) => ({ action: s.action, route: 'ax', element: `[${s.element}]` })), state: { app: { name: 'BillingApp', bundleId: 'test.billing' }, diff: '~ ok' } } as T
      }
      return { ok: true } as T
    }
    stop() {}
  }

  const e = setup()
  const macEngine = new FakeMac(() => process.execPath, () => ({}), [])
  setMacEngine(macEngine)
  try {
    // A checkbox / radio / switch that only chooses a way to pay, and a «Checkout» alone, run without Face ID when declared non-paying
    for (const [toolName, args] of [
      ['mac_click', { app: 'BillingApp', element: 11, efecto: 'organizar', para_que: 'Elegir Pago' }],
      ['mac_click', { app: 'BillingApp', element: 12, efecto: 'escribir', para_que: 'Elegir Pago con tarjeta' }],
      ['mac_click', { app: 'BillingApp', element: 13, efecto: 'escribir', para_que: 'Activar Pay monthly' }],
      ['mac_click', { app: 'BillingApp', element: 6, efecto: 'navegar', para_que: 'Ir a la caja' }],
      ['mac_click', { app: 'BillingApp', element: 16, efecto: 'navegar', para_que: 'Ir a la caja' }],
      ['mac_press', { app: 'BillingApp', element: 11, action: 'Press', efecto: 'navegar', para_que: 'Elegir Pago' }],
      ['mac_actions', { app: 'BillingApp', steps: [{ action: 'click', element: 11 }, { action: 'click', element: 1 }], efecto: 'escribir', para_que: 'Elegir Pago y guardar' }],
    ] as const) {
      const out = await (e.app.runtime as any).execute({ id: `m_${Math.random()}`, name: toolName, arguments: JSON.stringify(args) }, computerTools, { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 })
      assert.match(out.content, /Hecho:/, `${toolName} ${JSON.stringify(args)} must execute without Face ID, got: ${out.content}`)
      assert.equal(e.pending().length, 0)
    }

    // Explicit efecto: 'pagar' on macOS is NEVER silently downgraded to 'escribir', even on AXCheckBox!
    const explicitPay = await (e.app.runtime as any).execute(
      { id: 'm_explicit_pay', name: 'mac_click', arguments: JSON.stringify({ app: 'BillingApp', element: 10, efecto: 'pagar', para_que: 'Pagar' }) },
      computerTools,
      { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
    )
    assert.match(explicitPay.content, /Le pedí permiso/)
    assert.equal(e.pending()[0]!.tier, 3)
    assert.equal(e.pending()[0]!.category, 'payments')
    e.app.approvals.expire(e.pending()[0]!.id, 'stop')
    await until(() => !e.app.runtime.running().length)

    // Batch combining AXCheckBox "Pay" + AXButton "Pay now" MUST still trigger Face ID!
    const batchBuy = await (e.app.runtime as any).execute(
      { id: 'm_batch_buy', name: 'mac_actions', arguments: JSON.stringify({ app: 'BillingApp', steps: [{ action: 'click', element: 10 }, { action: 'click', element: 2 }], efecto: 'escribir', para_que: 'Elegir y continuar' }) },
      computerTools,
      { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
    )
    assert.match(batchBuy.content, /Le pedí permiso/)
    assert.equal(e.pending().length, 1)
    assert.equal(e.pending()[0]!.tier, 3)
    assert.equal(e.pending()[0]!.category, 'payments')
    e.app.approvals.expire(e.pending()[0]!.id, 'stop')
    await until(() => !e.app.runtime.running().length)

    // A buy label on any role (her browsers expose a toggle «Pay» as an AXCheckBox; an app's web page may not say it is one),
    // and label/value buy/commitment controls, ALWAYS trigger Face ID
    for (const elId of [2, 3, 4, 5, 7, 8, 10, 14, 15, 17, 18, 19, 20, 21]) {
      const out = await (e.app.runtime as any).execute(
        { id: `m_buy_${elId}`, name: 'mac_click', arguments: JSON.stringify({ app: 'BillingApp', element: elId, efecto: 'navegar', para_que: `Pulsar ${macElements[elId]!.title ?? elId}` }) },
        computerTools,
        { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
      )
      assert.match(out.content, /Le pedí permiso/, `element ${elId} (${JSON.stringify(macElements[elId])}) must require Face ID`)
      const latest = e.pending()[0]!
      assert.equal(latest.tier, 3)
      assert.equal(latest.category, 'payments')
      e.app.approvals.expire(latest.id, 'stop')
      await until(() => !e.app.runtime.running().length)
    }

    // TOCTOU in auto mode (single mac_click): AXRadioButton "Pago" mutates into AXButton "Pagar" between describe and act -> MUST refuse and NEVER call act!
    macElements[11] = { role: 'AXRadioButton', title: 'Pago' }
    let descCalls = 0
    onDescribe = (id) => {
      if (id === 11 && ++descCalls === 1) {
        // After judge()'s describe returns AXRadioButton, the app mutates element 11 into AXButton before act!
        queueMicrotask(() => {
          macElements[11] = { role: 'AXButton', title: 'Pagar' }
        })
      }
    }
    const beforeAutoSingle = acted.length
    const toctouSingle = await (e.app.runtime as any).execute(
      { id: 'm_auto_toctou', name: 'mac_click', arguments: JSON.stringify({ app: 'BillingApp', element: 11, efecto: 'escribir', para_que: 'Elegir Pago' }) },
      computerTools,
      { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
    )
    onDescribe = undefined
    assert.match(toctouSingle.content, /cambió/, toctouSingle.content)
    assert.equal(acted.length, beforeAutoSingle, 'TOCTOU AXRadioButton -> AXButton in auto mode must NOT click')

    // TOCTOU in auto mode (multi-step mac_actions): step 1 mutates element 11 from AXRadioButton "Pago" into AXButton "Pagar" before step 2 -> step 2 MUST be refused!
    macElements[11] = { role: 'AXRadioButton', title: 'Pago' }
    onActStep = (id) => {
      if (id === 1) macElements[11] = { role: 'AXButton', title: 'Pagar' }
    }
    const beforeAutoBatch = acted.length
    const toctouBatch = await (e.app.runtime as any).execute(
      { id: 'm_auto_batch_toctou', name: 'mac_actions', arguments: JSON.stringify({ app: 'BillingApp', steps: [{ action: 'click', element: 1 }, { action: 'click', element: 11 }], efecto: 'escribir', para_que: 'Guardar y elegir Pago' }) },
      computerTools,
      { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
    )
    onActStep = undefined
    assert.match(toctouBatch.content, /cambió/, toctouBatch.content)
    assert.deepEqual(acted.slice(beforeAutoBatch), [1], 'step 2 mutated into AXButton must NOT execute in auto mac_actions')

    // Security check with an ask rule on mac: if element 11 was AXRadioButton "Pago" when asked, and mutates into AXButton "Pagar" before running, it must be refused ("la app cambió")!
    e.app.db.setSetting('autonomy', 'ask')
    e.app.policy.addRule({ agentId: null, category: 'mac', tool: '*', effect: 'ask', conditions: {}, note: 'preguntar mac' })
    macElements[11] = { role: 'AXRadioButton', title: 'Pago' }
    await (e.app.runtime as any).execute(
      { id: 'm_ask_cb', name: 'mac_click', arguments: JSON.stringify({ app: 'BillingApp', element: 11, efecto: 'escribir', para_que: 'Elegir Pago' }) },
      computerTools,
      { app: e.app, agent: e.agent, conversationId: e.c.id, runId: 'run_mac', tainted: false, signal: new AbortController().signal, background: false, depth: 0 },
    )
    const pendingAsk = e.pending()[0]!
    assert.equal(pendingAsk.category, 'mac')
    assert.equal(pendingAsk.tier, 1)
    macElements[11] = { role: 'AXButton', title: 'Pagar' }
    const beforeActCount = acted.length
    e.yes(pendingAsk.id)
    // Wait for the recheck itself before asserting that no click happened.
    await until(() => !!e.app.db.get("SELECT 1 FROM approvals WHERE id = ? AND step_state IN ('done', 'dropped')", pendingAsk.id))
    await until(() => !e.app.runtime.running().length)
    assert.equal(acted.length, beforeActCount, 'mutated AXRadioButton -> AXButton must not execute without re-approval')
  } finally {
    await e.app.stop()
    setMacEngine(undefined)
  }
})
