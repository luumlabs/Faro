import { test } from 'node:test'
import assert from 'node:assert/strict'
import { t as text } from '../src/i18n/index.ts'
import { exchange, openChat, type Said, type Talk } from './support/chat-page.ts'
import { valueOf } from './support/fields.ts'

/*
 * What she says from a card of the thread instead of from the field below it (chat/say.ts): the line under «Te toca»,
 * with a page in her hands, and the answer of a question slide with no card of its own. A code goes to the page that
 * waits for it and a password to its private way, never on screen as she wrote them; what did not go stays in the
 * card, which says so, and goes once. The real chat over the real store, in a page. Invented people and sites only.
 */

const FARO = 'cnv_faro'
const MESSAGES = `/api/conversations/${FARO}/messages`
const PASSWORD = 'mi contraseña de Cuadernia es Gato2024'
const WHOLE = 'sitio: cuadernia.example, usuario: marta@correo.example, contraseña: Gato2024'
const OPTIONS = ['Con el enlace del correo', 'Con contraseña']
const slide: Said = {
  id: 'f_slide', seq: 104, role: 'tool', content: '', createdAt: new Date().toISOString(), toolName: 'show_slides',
  visual: { v: 1, kind: 'deck', locale: 'es', deck: { title: 'Entrar', slides: [{ layout: 'choice', title: '¿Cómo entramos en Cuadernia?', options: OPTIONS.map((label) => ({ label })) }] } },
}
const talks = (...more: Said[]): Talk[] => [
  { id: FARO, title: 'Faro', main: true, said: [...exchange('f', 4, { seq: 100 }), ...more] },
  { id: 'cnv_cena', title: 'Cena del sábado', said: exchange('c', 4, { seq: 50 }) },
]

type Chat = Awaited<ReturnType<typeof openChat>>
const posted = (c: Chat) => c.calls.filter((call) => call.method === 'POST')
const messages = (c: Chat) => posted(c).filter((call) => call.path === MESSAGES).map((call) => call.body)
/** Her bubbles that are only on this screen: on their way, or not sent. */
const bubbles = (c: Chat) => (c.state().messages[FARO] ?? []).filter((m) => m.id.startsWith('local:')).map((m) => m.content)
const alert = (c: Chat, card: string) => c.words(c.$$(`${card} [role="alert"]`)[0])

/** The page is in her hands, and its card on screen. `code`: it asks for a verification code. */
async function herTurn(c: Chat, code = false) {
  await c.hears({ type: 'run.started', conversationId: FARO, agentId: 'agt_faro' })
  await c.hears({ type: 'browser.control', sessionKey: FARO, holder: 'person', controlId: 'ctl_1', reason: 'handoff', waiting: true, why: 'Entra tú en Cuadernia', site: 'cuadernia.example' })
  if (code) await c.hears({ type: 'code.waiting', conversationId: FARO, wait: { id: 'cod_1', kind: 'handoff', surface: 'browser', place: 'cuadernia.example', web: true } })
  return c.$$('.handoff .ask-say input').at(-1)!
}
const givenBack = (c: Chat) => posted(c).filter((call) => /\/browser\/.*return/.test(call.path)).length

test('what she tells Faro with the page in her hands is her message, and the page goes back after it', async (t) => {
  const c = await openChat(t, talks())
  const line = await herTurn(c)
  await c.tell(line, 'No me llega el correo')
  assert.deepEqual(messages(c).map((m) => m.text), ['No me llega el correo'])
  assert.equal(givenBack(c), 1)
  const order = posted(c).map((call) => call.path)
  assert.ok(order.indexOf(MESSAGES) < order.findIndex((path) => path.includes('return')))
  assert.equal(valueOf(line), '')
})

test('a code said there goes to the page that waits for it, and back goes the page: no message, nothing in clear', async (t) => {
  const c = await openChat(t, talks(), { answer: (method, path) => (method === 'POST' && path.endsWith('/code') ? { id: 'cod_1', kind: 'handoff', surface: 'browser', place: 'cuadernia.example', web: true } : undefined) })
  const line = await herTurn(c, true)
  await c.tell(line, '482913')
  assert.deepEqual(posted(c).find((call) => call.path.endsWith('/code'))?.body, { code: '482913', wait: 'cod_1' })
  assert.deepEqual([messages(c), bubbles(c), givenBack(c), valueOf(line)], [[], [], 1, ''])
})

test('one the Mac knows for the code before this screen does leaves no bubble with it', async (t) => {
  const c = await openChat(t, talks(), { answer: (method, path) => (method === 'POST' && path === MESSAGES ? { code: true, queued: false } : undefined) })
  const line = await herTurn(c)
  await c.tell(line, '482913')
  assert.deepEqual([messages(c).length, bubbles(c), givenBack(c), c.says('482913')], [1, [], 1, false])
})

test('a password said there opens its private form, and the page stays in her hands', async (t) => {
  const c = await openChat(t, talks())
  const line = await herTurn(c)
  await c.tell(line, PASSWORD)
  assert.equal(c.$$('.private-card').length, 1)
  assert.deepEqual([messages(c), bubbles(c), givenBack(c), valueOf(line), c.says('Gato2024')], [[], [], 0, '', false])
})

test('a login the Mac will not take from there says why, and its form opens', async (t) => {
  const refuse = Object.assign(new Error('un texto del servidor'), { status: 409 })
  const c = await openChat(t, talks(), { answer: (method, path) => { if (method === 'POST' && path === MESSAGES) throw refuse } })
  const line = await herTurn(c)
  await c.tell(line, WHOLE)
  assert.equal(c.words(c.$('.composer-note')), text('chat.secretoAhoraNo'))
  assert.equal(c.$$('.private-card').length, 1)
  assert.deepEqual([bubbles(c), givenBack(c), c.says('Gato2024')], [[], 0, false])
})

test('words that did not go stay in the line, which says so; sent again they are the same message, once', async (t) => {
  let up = false
  const c = await openChat(t, talks(), { answer: (method, path) => { if (!up && method === 'POST' && path === MESSAGES) throw new TypeError('Load failed') } })
  const line = await herTurn(c)
  await c.tell(line, 'Pide otra cosa')
  assert.deepEqual([valueOf(line), bubbles(c), givenBack(c)], ['Pide otra cosa', [], 0])
  assert.equal(alert(c, '.handoff'), text('chat.noSeEnvio'))
  assert.equal(c.says('Reintentar'), false)
  up = true
  await c.tell(line, 'Pide otra cosa')
  const [first, second] = messages(c)
  assert.equal(second.requestId, first.requestId)
  assert.deepEqual([messages(c).length, bubbles(c).length, givenBack(c), valueOf(line)], [2, 1, 1, ''])
  assert.equal(alert(c, '.handoff'), '')
})

test('a slide remembers that a private answer was given, never what it said', async (t) => {
  const c = await openChat(t, talks(slide))
  const say = () => c.$$('.slide-choice-input')[0]
  await c.tell(say()!, PASSWORD)
  assert.equal(c.$$('.private-card').length, 1, 'half a login: its form has it now')
  assert.ok(say(), 'and the question is still open')
  assert.deepEqual([valueOf(say()!), c.says('Gato2024'), messages(c)], ['', false, []])
  await c.tell(say()!, WHOLE)
  assert.equal(messages(c).length, 1, 'a whole one goes to the Cofre')
  assert.equal(c.words(c.$('.slide-choice-done')), text('visual.respondida'))
  // Nor when she comes back to it.
  await c.choose('Cena del sábado')
  await c.choose('Faro')
  assert.equal(c.words(c.$('.slide-choice-done')), text('visual.respondida'))
  assert.equal(c.says('Gato2024'), false)
})

test('an option that did not go is offered again, with no bubble beside it that would send it too', async (t) => {
  let up = false
  const c = await openChat(t, talks({ ...slide, id: 'f_again' }), { answer: (method, path) => { if (!up && method === 'POST' && path === MESSAGES) throw new TypeError('Load failed') } })
  const option = () => c.$$('button.slide-choice-opt').find((o) => c.words(o).includes(OPTIONS[0]!))
  await c.press(option()!)
  assert.equal(alert(c, '.slide-choice'), text('chat.noPudeResponder'))
  assert.deepEqual([bubbles(c), c.says('Reintentar')], [[], false])
  up = true
  await c.press(option()!)
  const [first, second] = messages(c)
  assert.deepEqual([second.text, second.requestId], [OPTIONS[0], first.requestId])
  assert.equal(option(), undefined, 'answered')
})

test('a question that takes only its buttons says so in the card, and is asked for', async (t) => {
  const c = await openChat(t, talks({ ...slide, id: 'f_locked' }), { answer: (method, path) => { if (method === 'POST' && path === MESSAGES) throw Object.assign(new Error('x'), { status: 422 }) } })
  const asked = () => c.calls.filter((call) => call.path.startsWith('/api/asks')).length
  const before = asked()
  await c.tell(c.$('.slide-choice-input'), 'Con el móvil')
  assert.equal(alert(c, '.slide-choice'), text('choiceCard.respuestaPrivada'))
  assert.deepEqual([bubbles(c), asked()], [[], before + 1])
})

test('words that did not go wait in their bubble, not in the field as well', async (t) => {
  const c = await openChat(t, talks(), { answer: (method, path) => { if (method === 'POST' && path === MESSAGES) throw Object.assign(new Error('No hay sitio'), { status: 507 }) } })
  await c.write('Compra las entradas')
  assert.match(c.last(), /Compra las entradas.*No se envió/)
  await c.choose('Cena del sábado')
  await c.choose('Faro')
  assert.match(c.last(), /Compra las entradas.*No se envió/)
  assert.equal(c.field(), '')
})
