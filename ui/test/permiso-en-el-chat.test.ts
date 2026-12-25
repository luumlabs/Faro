/*
 * How Faro asks for her permission (ui/PermissionCard.tsx, ui/SafePermission.tsx, components/approval-words.ts): a
 * question in its own voice with the small drawing of what it is about to do, and under it the thing itself. Once it is
 * answered, here or on another of her devices, it folds away; away from its conversation it says how to get there.
 * Invented people, shops and files only.
 */
import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { createElement } from 'react'
import en from '../src/i18n/en/approvalCard.ts'
import es from '../src/i18n/es/approvalCard.ts'
import { exchange, openChat, permission } from './support/chat-page.ts'
import { FakeEvent, installDom, settle } from './support/dom.ts'
import { load } from './support/render.ts'

const CNV = 'cnv_faro'
const chat = (t: TestContext) => openChat(t, [{ id: CNV, title: 'Faro', main: true, said: exchange('f', 2) }])
type Chat = Awaited<ReturnType<typeof chat>>
const asks = (c: Chat, more: object) => c.hears({ type: 'approval.created', approval: permission('apr_1', CNV, more) })
/** What the card says, each part by its class; a row as «name: value». */
const read = (c: Chat) => {
  const all = (q: string) => c.$$(`.permit ${q}`).map((e) => c.words(e).replace(/\s+/g, ' ').trim())
  return {
    asks: all('.permit-question').join(),
    at: all('.permit-asked .permit-of').join(),
    amount: all('.permit-amount').join(),
    command: all('.permit-command').join(),
    rows: c.$$('.permit .permit-row').map((r) => `${c.words(r.querySelector('dt')!)}: ${c.words(r.querySelector('dd')!)}`),
    letter: all('.permit-letter').join(),
    notes: all('.permit-note'),
    answers: all('.permit-answers button'),
  }
}

test('it asks in its own voice, and under the question lies the thing itself', async (t) => {
  const c = await chat(t)
  const says = async (more: object) => {
    await asks(c, more)
    return read(c)
  }
  const mail = await says({ title: 'Enviar correo a ines@correo.example: «Cena»', details: { Para: 'ines@correo.example', CC: 'pablo@correo.example', Asunto: 'Cena', Mensaje: 'Hola, Inés:\n\n¿Te va bien el viernes?' } })
  assert.equal(mail.asks, '¿Puedo enviar este correo?')
  assert.deepEqual(mail.rows, ['Para: ines@correo.example', 'CC: pablo@correo.example', 'Asunto: Cena'], 'everyone it goes to, whatever the title said')
  assert.match(mail.letter, /^Hola, Inés: ¿Te va bien el viernes\?$/)

  const message = await says({ tool: 'imessage_send', title: 'Enviar mensaje a Inés', details: { Para: 'Inés', Mensaje: 'Llego a las ocho.' } })
  assert.deepEqual([message.asks, message.rows, message.letter], ['¿Puedo enviar este mensaje?', ['Para: Inés'], 'Llego a las ocho.'])

  const command = await says({ tool: 'shell_run', category: 'shell', title: 'Ejecutar un comando en la terminal', details: { Comando: 'mv a.pdf b.pdf', Carpeta: '~/Documentos', Internet: 'no' } })
  assert.deepEqual([command.asks, command.command, command.rows], ['¿Puedo ejecutar este comando?', 'Comando: mv a.pdf b.pdf', ['Carpeta: ~/Documentos', 'Internet: Sin internet']])

  const press = await says({ tool: 'browser_click', category: 'browser_submit', title: 'Enviar la reserva de dos plazas', details: { Sitio: 'naviera.example', Elemento: 'Reservar', Efecto: 'Envía algo' } })
  assert.deepEqual([press.asks, press.at, press.rows], ['¿Puedo enviar la reserva de dos plazas?', 'Reservar · naviera.example', []], 'what is really pressed, in the page’s own words, and where')

  const pay = await says({ tool: 'payment_authorize', category: 'payments', tier: 3, title: 'Pagar 34,90 € en Libros del Puerto', details: { Sitio: 'libros.example', Tienda: 'Libros del Puerto', Total: '34,90 €', Concepto: 'Un atlas', Tarjeta: 'Visa ·· 4242' }, action: { amountCents: 3490, currency: 'EUR', domain: 'libros.example' } })
  assert.deepEqual([pay.asks, pay.amount, pay.rows], ['¿Puedo pagarlo?', '34,90 €', []])
  assert.match(c.words(c.$('.permit-sum')), /Libros del Puerto · libros\.example.*Un atlas · Visa ·· 4242/)
  await says({ tool: 'payment_authorize', category: 'payments', tier: 3, title: 'Pagar 34,90 €', details: { Sitio: 'libros.example', Tarjeta: 'Visa ·· 4242' }, action: { amountCents: 3490, currency: 'EUR', domain: 'libros.example' } })
  assert.match(c.$('.permit-sum').textContent, /Visa\u00a0··\u00a04242$/, 'which card, also when the purchase has no description')

  // What it warns of is read without opening anything, under the amount and over the answers.
  const warns = 'No puedo confirmar en la página que el total sea ese: también dice «Gastos de gestión 12,00 €». Míralo antes de dar el sí.'
  const unclear = await says({ tool: 'payment_authorize', category: 'payments', tier: 3, title: 'Pagar 34,90 €', details: { Sitio: 'libros.example', Total: '34,90 €', Tarjeta: 'Visa ·· 4242', Aviso: warns }, action: { amountCents: 3490, currency: 'EUR', domain: 'libros.example' } })
  assert.deepEqual([unclear.amount, unclear.notes, unclear.rows], ['34,90 €', [warns], []])
  const purchase = await says({ tool: 'browser_click', category: 'payments', tier: 3, title: 'Hacer el pedido · 34,90 €', details: { Sitio: 'libros.example', Elemento: 'Realizar pedido', Total: '34,90 €', Aviso: warns } })
  assert.deepEqual([purchase.asks, purchase.notes], ['¿Puedo hacer el pedido · 34,90 €?', [warns]])

  const buy = await says({ tool: 'purchase_authorize', category: 'payments', tier: 3, title: 'Comprar «una cafetera» por hasta 60,00 € sin volver a preguntarte', details: { Compra: 'Una cafetera de seis tazas', 'Tope por compra': '60,00 €', Moneda: 'EUR', Sitio: 'La tienda que lo tenga', Pagos: 'Una sola compra', Caduca: '25 de diciembre' } })
  assert.deepEqual([buy.asks, buy.amount, buy.rows], ['¿Puedo comprarlo sin volver a preguntarte?', '60,00 €', ['Sitio: La tienda que lo tenga', 'Pagos: Una sola compra', 'Caduca: 25 de diciembre']])
  assert.match(c.words(c.$('.permit-sum')), /^Tope por compra.*Una cafetera de seis tazas$/)
})

test('without the thing under it, the question says what its title said; a title that is no deed stays as it came', async (t) => {
  const c = await chat(t)
  for (const [title, question] of [
    ['Enviar correo a Inés', '¿Puedo enviar correo a Inés?'],
    ['Crear el evento «Cena»', '¿Puedo crear el evento «Cena»?'],
    ['Cena del viernes', 'Cena del viernes'],
    // In another language than the one on screen, nothing is put before it.
    ['Send the booking', 'Send the booking'],
    // What cannot be seen in it is shown.
    ['Enviar a pay\u202Epal', '¿Puedo enviar a pay\u2423pal?'],
  ] as const) {
    await asks(c, { title, details: {} })
    assert.equal(read(c).asks, question)
  }
})

test('words from outside are told before what is behind «Detalles», and beside the thing when it is on screen', async (t) => {
  const c = await chat(t)
  await asks(c, { tool: 'browser_click', title: 'Guardar el filtro', details: { Sitio: 'naviera.example', Efecto: 'Cambia algo' }, tainted: true })
  const parts = () => c.$('.permit').children.map((e) => e.className)
  assert.deepEqual(parts(), ['permit-asks', 'permit-note', 'permit-thing selectable', 'permit-answers'])
  assert.equal(c.$('.permit-thing').getAttribute('data-bare'), '')
  await asks(c, { details: { Para: 'ines@correo.example' }, tainted: true })
  assert.deepEqual(parts(), ['permit-asks', 'permit-thing selectable', 'permit-note', 'permit-answers'])
})

test('answered, it folds away and can no longer be pressed; another that waits takes its place at once', async (t) => {
  const c = await chat(t)
  const two = [permission('apr_1', CNV, { title: 'Guardar el primero' }), permission('apr_2', CNV, { title: 'Guardar el segundo', createdAt: new Date(Date.now() + 1000).toISOString() })]
  for (const approval of two) await c.hears({ type: 'approval.created', approval })
  const stack = () => c.$('.permit-stack')
  await c.hears({ type: 'approval.decided', approval: two[0] })
  assert.deepEqual([stack().getAttribute('data-needs'), stack().getAttribute('data-folds')], ['apr:apr_2', null])
  assert.match(read(c).asks, /el segundo/)
  // The last one: it goes slowly, out of reach and pointed at by nothing.
  await c.hears({ type: 'approval.decided', approval: two[1] })
  assert.deepEqual([stack().getAttribute('data-needs'), stack().getAttribute('data-folds'), stack().hasAttribute('inert')], [null, '', true])
  assert.match(read(c).asks, /el segundo/, 'with its words, while it goes')
  for (let i = 0; i < 60 && c.$$('.permit').length; i++) await settle(20)
  assert.equal(c.$$('.permit').length, 0)
})

test('in the Bitácora it says how to get to where it was asked; one of Faro’s own passes has no page to open', async (t) => {
  const { document } = installDom()
  const { createRoot } = await import('react-dom/client')
  const { flushSync } = await import('react-dom')
  const went: unknown[] = []
  Object.assign(globalThis, { permitWent: went })
  t.after(() => delete (globalThis as { permitWent?: unknown }).permitWent)
  const { SafePermission } = await load<{ SafePermission: any }>('src/ui/SafePermission.tsx', {
    'api/store.ts': `
      const state = { agents: [{ id: 'agt_faro', name: 'Faro' }], messages: {} }
      export const useStore = (pick) => pick(state)
      export const getState = () => state
      export const refreshState = async () => {}
      export const toast = () => {}
      export const plain = (a) => a
    `,
    'api/asks.ts': `export const isBackground = (id) => id === 'cnv_pass'`,
    'api/link.ts': `export const useLink = () => 'live'`,
    'api/notifications.ts': `export const goTo = (tap) => globalThis.permitWent.push(tap)`,
    'api/platform.ts': `
      export const platform = 'web'
      export const haptic = async () => {}
      export const approvalProof = () => ''
      export const parseMoney = () => undefined
      export const pairedBase = () => ''
      export const signWithDevice = async () => ''
    `,
  })
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  t.after(() => root.unmount())
  const draw = (conversationId: string | null, inChat = false) => {
    flushSync(() => root.render(createElement(SafePermission, { approvals: [permission('apr_1', conversationId as string)], inChat })))
    return host.querySelector('.permit-from')
  }
  assert.equal(draw(CNV, true), null)
  assert.equal(draw('cnv_pass'), null)
  assert.equal(draw(null), null)
  const link = draw(CNV)!
  assert.ok([es.verConversacion, en.verConversacion].includes(link.textContent.trim()))
  flushSync(() => link.dispatchEvent(new FakeEvent('click', { bubbles: true })))
  assert.deepEqual(went, [{ approvalId: 'apr_1', target: { kind: 'conversation', agentId: 'agt_faro', conversationId: CNV } }])
})
