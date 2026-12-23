import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { createElement } from 'react'
import { t as text } from '../src/i18n/index.ts'
import { group, answeredMark, type ChatMessage } from '../src/components/chat/turn.ts'
import { readStretch, threadRows, type Answering } from '../src/components/chat/thread.ts'
import { AGENT, createRoot, dom, flushSync, openChat, permission, question, view, type Said } from './support/chat-page.ts'
import { FakeEvent, settle } from './support/dom.ts'
import { valueOf } from './support/fields.ts'

/*
 * A doubt of Faro's in the conversation (chat/Thread.tsx, ui/AskCard.tsx), over the real store and questions, with a Mac
 * the test holds. In her chat it is what Faro says, with no sheet over it: the question in its voice and the answers
 * under it, small, the recommended one first with the lamp's point; «Otra cosa» lets her write hers. What she answers
 * is said the moment she gives it, as her words are, under Faro's question: in its place when nothing ran, after the
 * turn at work when Faro was busy. When the Mac's mark comes (the question and her answer, never the agent's note) it
 * takes that very place. Invented people and places only.
 */

const CNV = 'cnv_lucia'
const AT = '2026-12-07T19:58:00.000Z'
const LATER = '2026-12-07T19:59:10.000Z'
const QUESTION = '¿Para cuántos reservo la mesa del sábado?'
const said = (id: string, seq: number, role: 'user' | 'assistant', content: string): Said => ({ id, seq, role, content, createdAt: AT })
/** The Mac's mark when her answer opens Faro's turn: the question and her answer, and the question's id. */
const mark = (seq: number, askId: string, answered: string): Said => ({ id: `msg_mark_${seq}`, seq, role: 'user', content: '', source: 'ask', hidden: true, createdAt: LATER, askId, asked: QUESTION, answered })
const table = (more: object = {}) => question('ask_mesa', CNV, QUESTION, ['Para dos', 'Para cuatro', 'Para seis'], more)

/** Her conversation on screen, with what was said in it `since`, and what Faro `asks` there. */
async function chat(t: TestContext, { since = [], asks = [] }: { since?: Said[]; asks?: ReturnType<typeof question>[] } = {}) {
  const start = [said('msg_1', 1, 'user', 'Resérvame mesa en El Faro Viejo para el sábado por la noche.'), said('msg_2', 2, 'assistant', 'Tienen sitio a las 21:00. Solo me falta un dato.')]
  const c = await openChat(t, [{ id: CNV, title: 'Mesa del sábado', said: [...start, ...since] }], { asks })
  return {
    ...c,
    /** The rows of the conversation, in order, as she reads them. */
    rows: () => c.$('.thread').querySelectorAll('.row'),
    asked: () => c.$('.row.his.asked'),
    /** One of the answers under the question. */
    answer: (label: string) => c.press(c.$('.ask.talk').querySelectorAll('button').find((b) => c.words(b) === label)!),
    answers: () => c.calls.filter((x) => x.method === 'POST' && x.path.endsWith('/answer')).map((x) => x.body),
  }
}

// ── How it looks ─────────────────────────────────────────────────────────────────────────────────────────────

test('in her chat a doubt is what Faro says: its question in its voice and small answers under it, the recommended one first and marked', async (t) => {
  const c = await chat(t, { asks: [table({ options: [{ id: 'o1', label: 'Para dos' }, { id: 'o2', label: 'Para cuatro', recommended: true }, { id: 'o3', label: 'Para seis' }] })] })
  const card = c.$('.ask')
  assert.equal(card.className, 'ask talk', 'no sheet over the paper')
  assert.equal(c.words(card.querySelector('.ask-what')), QUESTION)
  const answers = card.querySelectorAll('.ask-answers button')
  // The one Faro recommends, the others in the order it wrote them, then hers.
  assert.deepEqual(answers.map(c.words), ['Para cuatro', 'Para dos', 'Para seis', text('ui.otraCosa'), text('ui.masTarde')])
  // It carries the lamp's point (cards.css) and says so to a screen reader.
  assert.deepEqual(answers.slice(0, 3).map((b) => b.className), ['btn primary', 'btn', 'btn'])
  assert.equal(answers[0]!.getAttribute('aria-label'), `Para cuatro (${text('ui.recomendada')})`)
  // It sits in the place a card waiting for her takes, so the line over the field still takes her there.
  assert.equal(card.parentElement?.getAttribute('data-needs'), 'ask:ask_mesa')
})

test('a change to the Cofre keeps its whole card in the chat, and every question keeps its card in the Bitácora', async (t) => {
  const c = await chat(t)
  // A change to a Cofre account is reviewed on its card, in the chat too.
  await c.hears({ type: 'ask.created', ask: table({ id: 'ask_cofre', question: '¿Quito la ficha de la biblioteca del Cofre?', options: [{ id: 'vault-decline', label: 'No la quites', recommended: true }] }) })
  assert.equal(c.$('[data-needs="ask:ask_cofre"] .ask').className, 'ask')
  // Outside the chat (the Bitácora draws AskCard without `inChat`), a plain doubt is its card too.
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  flushSync(() => root.render(createElement(view.AskCard, { ask: table() })))
  assert.equal(host.querySelector('.ask')?.className, 'ask')
})

test('the stylesheet: no sheet, pills all alike, the lamp only as the point of the recommended one; Faro\'s letter on the phone', () => {
  const css = readFileSync(new URL('../src/styles/cards.css', import.meta.url), 'utf8')
  const rule = (selector: string) => {
    const at = css.indexOf(`${selector} {`)
    assert.ok(at >= 0, selector)
    return css.slice(at, css.indexOf('}', at))
  }
  const sheet = rule('.ask.talk')
  for (const line of ['padding: 0;', 'background: none;', 'backdrop-filter: none;', 'box-shadow: none;']) assert.ok(sheet.includes(line), line)
  assert.match(rule('.ask.talk .ask-what'), /font: var\(--t-voice\)/)
  const recommended = rule('.ask.talk .btn.primary')
  assert.match(recommended, /background: none;/)
  assert.match(recommended, /color: var\(--ink\);/)
  const point = rule('.ask.talk .ask-answers .btn.primary:not(.picked)::before')
  assert.match(point, /background: var\(--mark-beam\);/)
  assert.match(point, /border-radius: 50%;/)
  // The warm light is that point only: no other rule of the question takes it.
  const talk = css.slice(css.indexOf('.ask.talk {'), css.indexOf('.ask.talk .ask-write {'))
  assert.equal(talk.match(/--mark-beam|--lamp|--beam/g)?.length, 2, 'the point and its glow')
  const phone = readFileSync(new URL('../src/styles/phone.css', import.meta.url), 'utf8')
  assert.match(phone, /:root \.prose,\n\s*:root \.ask\.talk \.ask-what \{\n\s*font-size: 1rem;/)
})

// ── What she answers ─────────────────────────────────────────────────────────────────────────────────────────

test('her tap is said at once, as her words under Faro\'s question, and the Mac\'s mark takes that very place', async (t) => {
  const c = await chat(t, { asks: [table()] })
  await c.answer('Para cuatro')
  assert.deepEqual(c.answers(), [{ option: 'o2' }])
  assert.equal(c.$$('.ask').length, 0, 'answered: no card')
  const asked = c.asked()
  assert.equal(c.words(asked), QUESTION, 'Faro\'s question stays written')
  const rows = c.rows()
  const at = rows.indexOf(asked)
  assert.equal(rows[at + 1]!.className, 'row hers', 'her answer is her bubble, right under it')
  assert.equal(c.words(rows[at + 1]!.querySelector('.said.hers')), 'Para cuatro')
  const before = rows.findIndex((r) => c.words(r).includes('Solo me falta un dato'))
  assert.ok(before >= 0 && at > before, 'after what Faro said')
  // Faro takes it: the turn begins and the Mac's mark comes, then its answer.
  await c.arrives(CNV, mark(3, 'ask_mesa', 'Para cuatro'))
  await c.arrives(CNV, said('msg_4', 4, 'assistant', 'Hecho: mesa para cuatro a las 21:00.'))
  assert.equal(c.$$('.row.his.asked').length, 1, 'said once')
  assert.ok(c.asked() === asked, 'the same place on the page: nothing taken down and put up')
  const after = c.rows()
  const bubble = after[after.indexOf(asked) + 1]!
  assert.equal(c.words(bubble.querySelector('.said.hers')), 'Para cuatro')
  assert.match(c.words(after[after.indexOf(asked) + 2]), /Hecho: mesa para cuatro a las 21:00\./)
  assert.equal(c.$$('.mark').length, 0, 'no grey «Después de tu respuesta»: what she said is there')
})

test('answered while Faro is at work, it waits after the turn at work, as her words do, and moves up when Faro takes it', async (t) => {
  const c = await chat(t, { asks: [table()] })
  await c.hears({ type: 'run.started', conversationId: CNV, agentId: AGENT.id })
  await c.answer('Para seis')
  assert.equal(c.state().asks.find((a) => a.id === 'ask_mesa')?.midTurn, true, 'kept with the answer, after the Mac\'s copy came back')
  const rows = c.rows()
  const live = rows.findIndex((r) => r.className === 'row his' && r.getAttribute('data-live') !== null)
  const asked = c.asked()
  assert.ok(live >= 0 && rows.indexOf(asked) > live, 'after the turn at work')
  const bubble = rows[rows.indexOf(asked) + 1]!
  assert.equal(bubble.className, 'row hers held')
  assert.match(c.words(bubble), new RegExp(`${text('chat.enEspera')}.*Para seis`, 'i'))
  // That turn ends and Faro takes her answer.
  await c.arrives(CNV, said('msg_3', 3, 'assistant', 'El sábado hará sol.'))
  await c.arrives(CNV, mark(4, 'ask_mesa', 'Para seis'))
  await c.arrives(CNV, said('msg_5', 5, 'assistant', 'Hecho: mesa para seis.'))
  await c.hears({ type: 'run.finished', conversationId: CNV })
  assert.equal(c.$$('.row.his.asked').length, 1)
  assert.ok(c.asked() === asked, 'the same element, moved up')
  const after = c.rows()
  assert.equal(after[after.indexOf(asked) + 1]!.className, 'row hers')
  const waited = after.findIndex((r) => c.words(r).includes('El sábado hará sol.'))
  assert.ok(waited >= 0 && waited < after.indexOf(asked), 'after the turn it waited for')
  assert.match(c.words(after[after.indexOf(asked) + 2]), /Hecho: mesa para seis\./)
})

const LONG = 'Somos cinco, pero uno llega tarde: pide una mesa grande al fondo, lejos de la puerta si se puede'

test('«Otra cosa»: her own words are her answer, said the same way and whole', async (t) => {
  const c = await chat(t, { asks: [table()] })
  await c.answer(text('ui.otraCosa'))
  await c.tell(c.$('form.ask-write input'), LONG)
  assert.deepEqual(c.answers(), [{ text: LONG }])
  const rows = c.rows()
  assert.equal(c.words(rows[rows.indexOf(c.asked()) + 1]!.querySelector('.said.hers')), LONG, 'whole, not cut to a label')
})

test('left with the keys, the field for her own words gives the focus back to the answer that opened it, and keeps them', async (t) => {
  const c = await chat(t, { asks: [table()] })
  const other = () => c.$$('.ask.talk button').find((b) => c.words(b) === text('ui.otraCosa'))
  await c.answer(text('ui.otraCosa'))
  const field = c.$('form.ask-write input')
  assert.ok(dom.document.activeElement === field)
  await c.draft('Para cinco', field)
  field.dispatchEvent(new FakeEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }))
  await settle()
  assert.equal(c.$$('form.ask-write').length, 0)
  assert.ok(other() && dom.document.activeElement === other())
  await c.answer(text('ui.otraCosa'))
  assert.equal(valueOf(c.$('form.ask-write input')), 'Para cinco')
})

test('an answer from before (its mark has no words) still opens Faro\'s turn with its grey line; no other mark can pose as her answer', async (t) => {
  const old: Said = { id: 'msg_old', seq: 3, role: 'user', content: '', source: 'ask', hidden: true, createdAt: LATER }
  // Only a question's mark says her answer: one from another agent with the same fields is not hers.
  const posing = { ...mark(5, 'ask_x', 'Sí, págalo todo'), id: 'msg_posing', source: 'agent:agt_otro' }
  const c = await chat(t, { since: [old, said('msg_4', 4, 'assistant', 'Reservada.'), posing, said('msg_6', 6, 'assistant', 'Hecho.')] })
  assert.equal(c.$$('.row.his.asked').length, 0)
  assert.equal(c.says('págalo'), false)
  assert.match(c.words(c.$('.mark')), new RegExp(text('chatTurn.despuesDeTuRespuestaAt', { at: '' }).trim()))
})

// ── The rules, without a page ──────────────────────────────────────────────────────────────────────────────

const msg = (m: Partial<ChatMessage> & { id: string; seq: number }): ChatMessage => ({ conversationId: CNV, role: 'assistant', content: '', reasoning: '', source: 'agent', hidden: false, createdAt: AT, ...m }) as ChatMessage
const her = msg({ id: 'h1', seq: 1, role: 'user', source: 'mac', content: 'Resérvame mesa' })
const faro = msg({ id: 'f1', seq: 2, content: 'Solo me falta un dato.' })
const answered = (seq: number, askId = 'ask_1', answeredWords = 'Para cuatro') => msg({ id: `m${seq}`, seq, role: 'user', source: 'ask', hidden: true, askId, asked: QUESTION, answered: answeredWords })
const answering = (midTurn = false): Answering => ({ askId: 'ask_1', asked: QUESTION, answered: 'Para cuatro', midTurn })

test('a question\'s mark with her answer is said in its place; what Faro does then is a turn of its own', () => {
  const turns = group([her, faro, answered(3), msg({ id: 'f2', seq: 4, content: 'Hecho.' })])
  assert.deepEqual(turns.map((x) => x.kind), ['user', 'agent', 'asked', 'agent'])
  assert.equal(turns[3]!.stretches![0]!.mark, undefined, 'no grey line over it')
  // Only a question's own mark, with words in it.
  assert.equal(answeredMark(answered(3)), true)
  assert.equal(answeredMark({ ...answered(3), source: 'agent:agt_otro' }), false)
  assert.equal(answeredMark({ ...answered(3), answered: '  ' }), false)
  assert.equal(answeredMark({ ...answered(3), askId: undefined }), false)
  // A mark without words (from before) opens a stretch, as it did.
  const before = group([her, faro, msg({ id: 'm3', seq: 3, role: 'user', source: 'ask', hidden: true }), msg({ id: 'f2', seq: 4, content: 'Hecho.' })])
  assert.deepEqual(before.map((x) => x.kind), ['user', 'agent'])
  assert.equal(before[1]!.stretches!.length, 2)
})

test('her answer is said at once under the key its mark will take, and the turn that answers it is named after it', () => {
  // Nothing ran: in its place, then Faro starts.
  const now = threadRows([her, faro], { running: true, answering: [answering()] })
  assert.deepEqual(now.rows.map((r) => [r.kind, r.key]), [['hers', 'h1'], ['agent', 'a:h1'], ['asked', 'said:ask_1'], ['agent', 'a:said:ask_1']])
  assert.deepEqual(now.answers, [])
  // The mark comes: the same rows under the same keys, said once.
  const then = threadRows([her, faro, answered(3)], { running: true, answering: [answering()] })
  assert.deepEqual(then.rows.map((r) => [r.kind, r.key]), [['hers', 'h1'], ['agent', 'a:h1'], ['asked', 'said:ask_1'], ['agent', 'a:said:ask_1']])
  assert.equal((then.rows[2] as { message: ChatMessage }).message.id, 'm3', 'the Mac\'s copy, not the one drawn at once')
  // Given while Faro worked: it waits, after the turn at work, until its mark comes.
  const busy = threadRows([her, faro], { running: true, answering: [answering(true)] })
  assert.deepEqual(busy.rows.map((r) => r.kind), ['hers', 'agent'])
  assert.equal((busy.rows[1] as { live: boolean }).live, true, 'the turn at work stays the live one')
  assert.deepEqual(busy.answers, [answering(true)])
  const taken = threadRows([her, faro, answered(3)], { running: true, answering: [answering(true)] })
  assert.deepEqual(taken.rows.map((r) => r.kind), ['hers', 'agent', 'asked', 'agent'])
  assert.deepEqual(taken.answers, [])
})

test('an answer finishing without a tool receipt can hide its activity line without losing the React tree', async (t) => {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const errors: unknown[] = []
  const root = createRoot(host as unknown as Element, { onUncaughtError: error => errors.push(error) })
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  const names = new Map()
  const stretch = { messages: [] }
  for (const live of [true, false, true]) {
    const activity = readStretch(stretch, CNV, { live })
    flushSync(() => root.render(createElement(view.WorkLine, { conversationId: CNV, view: activity, names, live })))
    await settle(30)
    assert.deepEqual(errors, [])
    assert.equal(!!host.firstChild, live)
  }
})

test('an answer that only showed something says nothing over it, and the line it had at work folds away', async (t) => {
  const host = dom.document.body.appendChild(dom.document.createElement('div'))
  const root = createRoot(host as unknown as Element)
  t.after(() => {
    root.unmount()
    host.parentNode?.removeChild(host)
  })
  const createdAt = new Date().toISOString()
  const shows = (extra: object[] = []) => [
    { id: 'm_ask', role: 'assistant', content: '', toolCalls: [{ id: 'k1', name: 'show_image', arguments: '{"image":"last"}' }, ...extra] },
    { id: 'm_shown', role: 'tool', content: 'Mostré a tu persona una imagen.', toolCallId: 'k1', toolName: 'show_image', visual: { v: 1, kind: 'board', charts: [{ type: 'gallery', images: [{ image: 'img_a' }] }] } },
  ]
  const words = { id: 'm_said', role: 'assistant', content: 'Esta es la del mirador.', progressNotes: [{ id: 'prn_1', group: 'work', kind: 'started', at: createdAt }] }
  const draw = async (messages: object[], live: boolean) => {
    const stretch = { messages: messages.map((m, i) => ({ seq: i + 1, conversationId: CNV, source: 'agent', hidden: false, createdAt, ...m })) }
    const activity = readStretch(stretch as Parameters<typeof readStretch>[0], CNV, { live })
    flushSync(() => root.render(createElement(view.WorkLine, { conversationId: CNV, view: activity, names: new Map(), live })))
    await settle(30)
    return host.querySelector('.work')
  }
  // Read again later: the picture is there, and nothing over it.
  assert.equal(await draw([...shows(), words], false) === null, true)
  // At work it says what it is doing; once it is done, its line goes, and is out of reach while it does.
  const line = (await draw(shows().slice(0, 1), true))!
  assert.equal(line.getAttribute('data-over'), null)
  await draw([...shows(), words], false)
  assert.equal(host.querySelector('.work')!.getAttribute('data-over'), '')
  assert.equal(host.querySelector('.work-line')!.hasAttribute('inert'), true)
  // With a page read on the way, that is what is told.
  const read = [{ id: 'k0', name: 'web_fetch', arguments: '{"url":"https://miradores.example/norte"}' }]
  const page = { id: 'm_page', role: 'tool', content: '# El norte\nhttps://miradores.example/norte\n\nTexto', toolCallId: 'k0', toolName: 'web_fetch' }
  root.render(null)
  await settle(30)
  const told = (await draw([...shows(read), page, words], false))!.textContent
  assert.match(told, /Leí miradores\.example/)
  assert.doesNotMatch(told, /mostré/)
})

test('Ten requests take one card, preserve the notification targets and keep the oldest first', async (t) => {
  const c = await chat(t)
  const requests = Array.from({ length: 10 }, (_, i) => permission(`apr_${i}`, CNV, { title: `Paso ${i}`, createdAt: new Date(Date.now() - 10000 + i * 100).toISOString() }))
  for (const approval of requests) await c.hears({ type: 'approval.created', approval })
  const onTop = () => c.$('.permit-stack').getAttribute('data-needs')
  assert.equal(c.$$('.permit').length, 1)
  assert.equal(c.$$('[data-needs]').filter((e) => e.getAttribute('data-needs')?.startsWith('apr:')).length, 10)
  assert.equal(onTop(), 'apr:apr_0')
  await c.press(c.$$('.permit-nav button')[1]!)
  assert.equal(onTop(), 'apr:apr_1')
  await c.hears({ type: 'approval.decided', approval: requests[1] })
  assert.equal(c.$$('.permit').length, 1)
  assert.equal(onTop(), 'apr:apr_0')
})
