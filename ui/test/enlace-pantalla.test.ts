import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import type { Link } from '../src/api/link.ts'
import { t as text } from '../src/i18n/index.ts'
import type { Talk } from './support/chat-page.ts'
import { FakeEvent, settle } from './support/dom.ts'
import { valueOf } from './support/fields.ts'

/*
 * What the screen lets her do while the link to her base is not confirmed (api/link.ts), in the chat of the iPhone, over
 * the real store, drafts and questions and a base the test holds (support/chat-page.ts):
 *  - a control whose effect is on the Mac (a permission's answers, a question's answers, Stop) is there to read, greyed
 *    until the link is live, and no key answers for it meanwhile; live, it answers, once;
 *  - her message is not held back: Send works, its bubble says «Enviando…» at once, its words wait in the field's draft,
 *    and it goes once, after the fresh picture is in; a password or a code neither goes nor waits anywhere.
 * Invented people, sites and keys only.
 */

// The iPhone: a page whose base is somewhere else, and may be out of reach with the chat in front.
Object.assign(globalThis, { webkit: { messageHandlers: { bridge: {} } } })
const { AGENT, dom, openChat, permission, question, view } = await import('./support/chat-page.ts')

const NOT_LIVE: Link[] = ['settling', 'slow', 'away']
const CNV = 'cnv_lucia'
const MESSAGES = `/api/conversations/${CNV}/messages`
const AT = '2026-12-01T09:00:00.000Z'

/** Her conversation on screen. `asks`: what Faro asks her in it. */
async function chat(t: TestContext, asks: ReturnType<typeof question>[] = []) {
  const talk: Talk = { id: CNV, title: 'Cena', main: true, said: [{ id: 'msg_1', seq: 1, role: 'user', content: 'Hola', createdAt: AT }, { id: 'msg_2', seq: 2, role: 'assistant', content: 'Hola, Lucía.', createdAt: AT }] }
  /** What the base is slow to give: it waits for this. */
  const slow = new Map<string, Promise<void>>()
  const c = await openChat(t, [talk], { asks, answer: (method, path) => (method === 'GET' ? slow.get(path.split('?')[0]!) : undefined) })
  /** It is slow to give each of these, until the test lets it. */
  const holds = (...paths: string[]) => paths.map((path) => {
    let lets = () => {}
    slow.set(path, new Promise((done) => { lets = done }))
    return async () => {
      slow.delete(path)
      lets()
      await settle(60)
    }
  })
  const button = (label: string) => c.$$('button').find((b) => c.words(b) === label || b.getAttribute('aria-label') === label)!
  return {
    ...c, button, holds,
    off: (label: string) => button(label).hasAttribute('disabled'),
    posts: (what: RegExp) => c.calls.filter((x) => x.method === 'POST' && what.test(x.path)),
    sent: () => c.calls.filter((x) => x.method === 'POST' && x.path === MESSAGES).map((x) => x.body),
    send: () => c.$('.composer-go button[type="submit"]'),
    /** Her bubbles that wait, and those that did not go. */
    held: () => c.$$('.row.hers.held').map(c.words),
    failed: () => c.$$('.row.hers.failed').map(c.words),
    /** The link goes, as it does for an iPhone that comes back from the background: this screen does not say so yet. */
    goes: async () => {
      await c.loses()
      await c.link('settling')
    },
    /** It is back, and the page of her conversation takes a while to come. */
    returnsSlowly: async () => {
      const [page] = holds(MESSAGES)
      await c.returns()
      await page!()
    },
    /** Meanwhile, on the Mac. */
    saidThere: (role: 'user' | 'assistant', content: string) => talk.said.push({ id: 'msg_3', seq: 3, role, content, createdAt: AT }),
  }
}

// ── A permission ────────────────────────────────────────────────────────────────────────────────────────────

const YES = text('approvalCard.siEnvialo')
const NO = text('approvalCard.ahoraNo')
const key = async (name: string, metaKey = false) => {
  dom.window.dispatchEvent(new FakeEvent('keydown', { key: name, metaKey, bubbles: true, cancelable: true }))
  await settle(20)
}
/** Faro asks her permission for something, and the keys that answer it are armed (components/approval-model.ts KEYS_ARM_MS). */
async function asksToSend(t: TestContext, id: string) {
  const c = await chat(t)
  await c.hears({ type: 'approval.created', approval: permission(id, CNV) })
  await settle(450)
  return { ...c, decided: () => c.posts(/\/decide$/).map((x) => [x.path, x.body.decision]) }
}

test('a permission is there to read while the link comes back, its answers greyed and its keys quiet; live, it answers once', async (t) => {
  const c = await asksToSend(t, 'apr_1')
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.match(c.words(c.$('.permit')), /Cena del viernes/, 'what it asks is on screen')
    assert.deepEqual([c.off(YES), c.off(NO)], [true, true], `both wait (${link})`)
    await c.press(c.button(YES))
    await c.press(c.button(NO))
    await key('Enter', true)
    await key('Escape')
    assert.deepEqual(c.decided(), [], `nothing decided while ${link}`)
  }
  await c.link('live')
  assert.deepEqual([c.off(YES), c.off(NO)], [false, false], 'live: both answer')
  await c.press(c.button(NO))
  assert.deepEqual(c.decided(), [['/api/approvals/apr_1/decide', 'deny']])
})

test('live, the keys answer again: Esc says no, once', async (t) => {
  const c = await asksToSend(t, 'apr_2')
  await c.link('slow')
  await key('Escape')
  assert.deepEqual(c.decided(), [])
  await c.link('live')
  await key('Escape')
  assert.deepEqual(c.decided(), [['/api/approvals/apr_2/decide', 'deny']])
})

// ── A question ──────────────────────────────────────────────────────────────────────────────────────────────

test('a question waits for the link to be answered, but she can start writing her own answer', async (t) => {
  const c = await chat(t, [question('ask_1', CNV, '¿Reservo en el italiano de la plaza o en el de siempre?', ['El de la plaza', 'El de siempre'])])
  const OTHER = text('ui.otraCosa')
  const REPLY = text('ui.responder')
  for (const link of NOT_LIVE) {
    await c.link(link)
    // «Otra cosa» only opens her field here.
    assert.deepEqual(['El de la plaza', 'El de siempre', text('ui.masTarde'), OTHER].map(c.off), [true, true, true, false], link)
    await c.press(c.button('El de la plaza'))
    assert.equal(c.posts(/\/answer$/).length, 0, `nothing answered while ${link}`)
  }
  // Her own words: the field opens and she writes; the answer itself waits for the link.
  await c.press(c.button(OTHER))
  const field = c.$('form.ask-write input')
  await c.tell(field, 'En el de la plaza, a las nueve')
  assert.deepEqual([valueOf(field), c.off(REPLY), c.posts(/\/answer$/).length], ['En el de la plaza, a las nueve', true, 0])
  await c.link('live')
  assert.equal(c.off(REPLY), false)
  await c.tell(field, 'En el de la plaza, a las nueve')
  assert.deepEqual(c.posts(/\/answer$/).map((x) => [x.path, x.body.text]), [['/api/asks/ask_1/answer', 'En el de la plaza, a las nueve']])
})

// ── Her message ─────────────────────────────────────────────────────────────────────────────────────────────

test('her message while the link comes back: «Enviando…» at once, its words kept, and it goes once, after the picture is in', async (t) => {
  const c = await chat(t)
  await c.goes()
  const order = 'Reserva mesa para cuatro a las nueve'
  await c.draft(order)
  assert.equal(c.send().hasAttribute('disabled'), false, 'Send works while the link comes back')
  await c.write(order)
  const waiting = [text('chat.enviando') + order]
  assert.deepEqual(c.held(), waiting, 'her bubble is there at once, waiting')
  assert.equal(c.field(), '', 'the field is hers for what comes next')
  assert.equal(view.readDraft(CNV), order, 'its words wait in the draft, in case the app is closed meanwhile')
  // Slow, and then out of reach for a moment: still waiting.
  await c.link('slow')
  await c.link('away')
  assert.deepEqual(c.held(), waiting)
  // The base is back, but the picture is not read yet, nor her questions: still waiting.
  const picture = c.holds(MESSAGES, '/api/state', '/api/asks')
  await c.returns()
  for (const comes of picture) {
    assert.deepEqual(c.sent(), [], 'not before the return has read the picture again')
    await comes()
  }
  // It is in, and nothing new came: it goes, under the key its bubble had, to the conversation she wrote it in.
  const bubble = c.state().messages[CNV]!.find((m) => m.content === order)
  assert.ok(bubble?.requestId)
  assert.deepEqual(c.sent().map((x) => [x.text, x.requestId]), [[order, bubble.requestId]])
  await c.link('live')
  await settle(60)
  assert.equal(c.sent().length, 1, 'once')
  assert.equal(view.readDraft(CNV), '', 'gone, its words leave the draft')
})

test('held, it meets something she had not seen: it does not go, and her words come back to the field with one line', async (t) => {
  const c = await chat(t)
  await c.goes()
  const yes = 'Sí, la de las nueve'
  await c.write(yes)
  assert.equal(c.held().length, 1)
  // While she was away, Faro asked something else on the Mac: her «sí» was not written under it. The page of her
  // conversation is slow to come back: the message waits for it too, and only then compares.
  c.saidThere('assistant', '¿Pido la mesa de la terraza o la de dentro?')
  await c.returnsSlowly()
  assert.deepEqual([c.sent(), c.held()], [[], []], 'it never went, and its bubble left')
  assert.equal(c.field(), yes, 'her words are back in the field')
  assert.equal(c.words(c.$('.composer-note')), text('chat.llegoAlgo'))
  assert.equal(view.readDraft(CNV), yes, 'and in the draft, should the app close now')
  // She reads it and sends again, with it before her.
  await c.link('live')
  await c.write(yes)
  assert.deepEqual(c.sent().map((x) => x.text), [yes])
})

test('held, her own words that reached the Mac meanwhile are no news: it goes', async (t) => {
  const c = await chat(t)
  await c.goes()
  const more = 'Y que sea en la terraza'
  await c.write(more)
  assert.equal(c.held().length, 1)
  // Meanwhile she wrote on the Mac too: hers, nothing for her to read first (api/held.ts newestStored).
  c.saidThere('user', 'Pide también una botella de vino')
  await c.returnsSlowly()
  assert.deepEqual(c.sent().map((x) => x.text), [more], 'it went, once')
  assert.equal(c.$$('.composer-note').length, 0)
})

test('held, it meets something new while she writes on: it stays «No se envió» with its words, and her new words stay hers', async (t) => {
  const c = await chat(t)
  await c.goes()
  const yes = 'Sí, la de las nueve'
  await c.write(yes)
  // She goes on writing the next one while the first waits.
  const next = 'Y avisa a Marta'
  await c.draft(next)
  c.saidThere('assistant', '¿Pido la mesa de la terraza o la de dentro?')
  await c.returnsSlowly()
  assert.equal(c.sent().length, 0, 'it never went')
  assert.equal(c.field(), next, 'what she is writing stays as it is')
  assert.match(c.failed()[0]!, new RegExp(`${yes}.*${text('chat.noSeEnvio')}`), 'its bubble stays, with her words')
  assert.equal(c.words(c.$('.composer-note')), text('chat.llegoAlgo'))
  // Live, «Reintentar» sends it, once.
  await c.link('live')
  await c.press(c.button(text('ui.reintentar')))
  assert.deepEqual(c.sent().map((x) => x.text), [yes])
})

test('two held meet something new: the first comes back to the field, the second stays «No se envió»; nothing is lost', async (t) => {
  const c = await chat(t)
  await c.goes()
  const first = 'Sí'
  const second = 'A las nueve, si puede ser'
  await c.write(first)
  await c.write(second)
  assert.equal(c.held().length, 2)
  c.saidThere('assistant', '¿Pido la mesa de la terraza o la de dentro?')
  await c.returnsSlowly()
  assert.equal(c.sent().length, 0, 'neither went')
  assert.equal(c.field(), first, 'the first, in the order she sent them, is back in the field')
  assert.equal(c.failed().length, 1)
  assert.match(c.failed()[0]!, new RegExp(`${second}.*${text('chat.noSeEnvio')}`), 'the second stays on screen')
})

test('a password or a code written while the link comes back does not go and is not held: Send waits, nothing is kept', async (t) => {
  const c = await chat(t)
  await c.goes()
  await c.link('slow')
  for (const secret of ['mi contraseña de Cuadernia es Gato2024', 'el código de verificación es 482913']) {
    await c.write(secret)
    assert.equal(c.send().hasAttribute('disabled'), true, `Send waits for the link: ${secret}`)
    assert.equal(c.field(), secret, 'it stays in the field')
    assert.equal(c.state().messages[CNV]!.length, 2, 'no bubble with it')
    assert.doesNotMatch(c.kept(), /Gato2024|482913/, 'and nothing of it is kept in the page')
  }
  await c.draft('')
  await c.returnsSlowly()
  assert.deepEqual(c.posts(/./), [], 'nothing went anywhere')
})

test('Stop waits for the link: it acts on the Mac', async (t) => {
  const c = await chat(t)
  await c.hears({ type: 'run.started', conversationId: CNV, agentId: AGENT.id })
  const stop = text('chat.detener')
  assert.equal(c.off(stop), false, 'live: Stop is there')
  for (const link of NOT_LIVE) {
    await c.link(link)
    assert.equal(c.off(stop), true, `Stop waits (${link})`)
  }
  await c.link('live')
  assert.equal(c.off(stop), false)
})
