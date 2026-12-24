import { test } from 'node:test'
import assert from 'node:assert/strict'
import { atEndOf, leaving, without, writingIn, type Place, type Trail } from '../src/chat/trail.ts'
import { AGENT, exchange, LINE, openChat, VIEW, type Talk } from './support/chat-page.ts'
import { settle } from './support/dom.ts'
import { until } from '../../server/test/support/wait.ts'

/*
 * Going from one conversation to another, to the very moment something was said, and back to where she was
 * (views/Faro.tsx, api/moment.ts, chat/trail.ts, chat/place.ts, chat/Edge.tsx): the real chat over the real store, in a
 * page whose rows have heights. Faro never moves her by itself; what takes her somewhere leaves a way back; and nothing
 * she is reading moves as the rest of a conversation comes in around it.
 */

const HOUR = 3_600_000
/** Her everyday conversation: today's. */
const faro = (n = 30): Talk => ({ id: 'cnv_faro', title: 'Faro', main: true, said: exchange('f', n, { seq: 5000, hours: 1 / 60 }) })
/** A long one, of months: what she looks for was said once, long ago. */
const viaje = (n = 1000): Talk => ({ id: 'cnv_viaje', title: 'Viaje a Japón', said: exchange('v', n, { seq: 100, hours: 3, says: { 300: '¿Y el ryokan de Kinosaki que me gustó?' } }) })
const cena: Talk = { id: 'cnv_cena', title: 'Cena del sábado', said: exchange('c', 4, { seq: 4000, from: Date.now() - 30 * HOUR }) }

// ── There, and back ──

test('a search leads to the very message, however long ago it was: her words marked, its date over it, and the way back above', async (t) => {
  const c = await openChat(t, [faro(), viaje()])
  assert.deepEqual([c.title(), c.way(), c.atEnd()], ['Faro', '', 0])
  await c.find('kinosaki', 'Viaje a Japón')
  assert.deepEqual([c.title(), c.way()], ['Viaje a Japón', 'Faro'])
  assert.deepEqual(c.lit(), ['found v_300'], 'the light passes over that row alone')
  assert.deepEqual(c.marked(), ['Kinosaki'])
  assert.equal(c.at('v_300'), 80, 'under its date, near the top')
  const day = c.$$('.thread-day').map((d) => d.getBoundingClientRect().top)
  assert.ok(day.includes(c.high('v_300') - 40), 'when it was said, right over it')
  assert.equal(c.rows().length, 120, 'the stretch around it, not the months in between')
  // Back: to the end of «Faro», where she was.
  await c.press(c.$('.way button'))
  assert.deepEqual([c.title(), c.way(), c.atEnd()], ['Faro', '', 0])
  assert.equal(c.state().moment, null)
})

test('she goes from a link in an answer and comes back to the row she was reading, at the height she had it', async (t) => {
  const c = await openChat(t, [faro(80), viaje()])
  await c.scroll(-1500)
  const reading = c.rows().map((id) => [id, c.at(id)!] as const).filter(([, top]) => top >= 0 && top < VIEW)
  await c.follow('f_61', 'r400')
  assert.deepEqual([c.title(), c.way(), c.lit()], ['Viaje a Japón', 'Faro', ['found v_300']])
  // And from there to another one still: each step back is the one before.
  await c.follow('v_301', 'r4002')
  assert.deepEqual([c.title(), c.way()], ['Viaje a Japón', 'Faro'], 'a moment that does not exist takes her nowhere')
  await c.go('cnv_faro', 'f_3')
  assert.deepEqual([c.title(), c.way(), c.lit()], ['Faro', 'Viaje a Japón', ['found f_3']])
  await c.press(c.$('.way button'))
  assert.deepEqual([c.title(), c.way()], ['Viaje a Japón', 'Faro'])
  assert.equal(c.at('v_300'), 80, 'where she had it')
  await c.press(c.$('.way button'))
  assert.deepEqual([c.title(), c.way()], ['Faro', ''])
  assert.deepEqual(reading.map(([id]) => [id, c.at(id)]), reading.map(([id, top]) => [id, top]), 'not a pixel off')
  assert.deepEqual(c.marked(), [], 'coming back marks nothing')
})

test('within one conversation the way back is «Donde estabas», and it goes once she is at its end by herself', async (t) => {
  const c = await openChat(t, [viaje(1000)])
  await c.go('cnv_viaje', 'v_40')
  assert.deepEqual([c.title(), c.way(), c.lit()], ['Viaje a Japón', 'Donde estabas', ['found v_40']])
  await c.press(c.$('.round.to-end'))
  assert.equal(c.atEnd(), 0)
  assert.equal(c.way(), '', 'she is there')
  assert.equal(c.rows().at(-1), 'v_999')
  // One in view from its end is right before her eyes: she has gone nowhere.
  await c.go('cnv_viaje', 'v_998')
  assert.deepEqual([c.lit(), c.way()], [['found v_998'], ''])
})

test('what she opens herself from her list is where she wants to be: at its end, with no way back', async (t) => {
  const c = await openChat(t, [faro(), viaje(), cena])
  await c.find('kinosaki', 'Viaje a Japón')
  await c.choose('Cena del sábado')
  assert.deepEqual([c.title(), c.way(), c.atEnd()], ['Cena del sábado', '', 0])
  await c.choose('Viaje a Japón')
  assert.equal(c.atEnd(), 0)
  assert.equal(c.rows().at(-1), 'v_999', 'not where the search left her')
  assert.deepEqual(c.lit(), [])
})

test('Android\'s back button closes what is open, then goes back; with nowhere to go it says so', async (t) => {
  const c = await openChat(t, [faro(), viaje()])
  assert.equal(await c.back(), false, 'the app may leave the screen')
  await c.find('kinosaki', 'Viaje a Japón')
  await c.press(c.$('.who'))
  assert.equal(await c.back(), true)
  assert.equal(c.$$('.sheet').length, 0)
  assert.equal(c.title(), 'Viaje a Japón', 'one step at a time')
  assert.equal(await c.back(), true)
  assert.equal(c.title(), 'Faro')
  assert.equal(await c.back(), false)
})

// ── What is around it ──

test('reading up from there, and down to the end, brings the rest by itself: nothing moves, and it is one conversation again', async (t) => {
  const c = await openChat(t, [faro(), viaje(700)])
  await c.go('cnv_viaje', 'v_300')
  assert.deepEqual([c.rows()[0], c.rows().at(-1)], ['v_241', 'v_360'])
  const steady = async (edge: 'first' | 'last') => {
    const seen = c.rows().map((id) => [id, c.at(id)!] as const).filter(([, top]) => top >= 0 && top < VIEW)
    assert.ok(seen.length)
    const went = await c.near(edge)
    assert.deepEqual(seen.map(([id]) => c.at(id)), seen.map(([, top]) => top), `nothing she reads moves (${edge})`)
    return went
  }
  assert.equal(await steady('first'), true)
  assert.equal(c.rows()[0], 'v_121')
  // She reads up to the very first thing that was said.
  await c.scroll(-60_000)
  assert.equal(await steady('first'), true)
  assert.equal(await steady('first'), true)
  assert.equal(c.rows()[0], 'v_0')
  assert.equal(await c.near('first'), false, 'that is all there is')
  // And down, until it meets the latest: the whole conversation, once, with her still where she was.
  await c.scroll(120_000)
  assert.equal(await steady('last'), true)
  assert.equal(c.state().moment?.stretch, undefined, 'joined')
  assert.deepEqual(c.rows(), Array.from({ length: 700 }, (_, i) => `v_${i}`))
  assert.equal(await c.near('last'), false)
  assert.ok(c.atEnd() > VIEW, 'the last row of the old stretch was not its end')
})

test('what was said before she opened it is simply there; only what comes while she looks rises into the page', async (t) => {
  const talk = viaje(700)
  const c = await openChat(t, [talk, cena])
  await c.choose('Viaje a Japón')
  // The rows that enter with an animation, by their names (the date over one has none).
  const rising = () => c.$$('.thread .row').filter((r) => r.getAttribute('data-there') === null).map((r) => r.getAttribute('data-row') ?? 'fecha')
  assert.equal(c.rows().length, 300)
  assert.deepEqual(rising(), [])
  await c.near('first')
  assert.equal(c.rows().length, 600)
  assert.deepEqual(rising(), [], 'nor what she reads further back')
  // On the day of the last thing said: around midnight a new day would bring its date with it, and rise too.
  const { createdAt } = c.state().messages.cnv_viaje!.at(-1)!
  await c.arrives('cnv_viaje', { id: 'v_new', seq: 9000, role: 'user', content: 'Ya tengo los billetes', createdAt })
  assert.deepEqual(rising(), ['v_new'])
  // A stretch of then, the latest again after it, and another conversation: all of it was there.
  await c.go('cnv_viaje', 'v_20')
  await c.press(c.$('.round.to-end'))
  assert.deepEqual(rising().filter((id) => id !== 'v_new'), [])
  await c.go('cnv_cena')
  assert.deepEqual(rising(), [])
})

test('something said meanwhile waits at the end: what she reads is of then', async (t) => {
  const c = await openChat(t, [faro(), viaje()])
  await c.go('cnv_viaje', 'v_300')
  await c.arrives('cnv_viaje', { id: 'v_new', seq: 9000, role: 'assistant', content: 'Ya tengo los billetes', createdAt: new Date().toISOString() })
  assert.equal(c.says('billetes'), false)
  assert.equal(c.at('v_300'), 80)
  await c.press(c.$('.round.to-end'))
  assert.match(c.last(), /Ya tengo los billetes$/)
  assert.equal(c.atEnd(), 0)
})

test('more was said while she was away than is read again at once: at its end she sees the latest; reading further up, she goes on from where she was', async (t) => {
  const talk = viaje(300)
  const c = await openChat(t, [talk])
  const work = (from: number, count: number) => talk.said.push(...exchange('w', count, { seq: from }))
  await c.away(() => work(1000, 400))
  assert.deepEqual([c.atEnd(), c.rows()[0], c.rows().at(-1), c.rows().length], [0, 'w_100', 'w_399', 300], 'nothing from before the gap right over what came after it')
  // Reading further up, as she leaves the phone and comes back to it.
  await c.scroll(-9000)
  const reading = c.rows().map((id) => [id, c.at(id)!] as const).filter(([, top]) => top >= 0 && top < VIEW)
  await c.away(() => talk.said.push(...exchange('x', 500, { seq: 2000 })))
  assert.ok(reading.length > 2)
  assert.deepEqual(reading.map(([id]) => c.at(id)), reading.map(([, top]) => top), 'nothing she reads moves')
  assert.equal(c.says('Respuesta 499'), false, 'nor is what came long after put under it')
  assert.equal(c.way(), '', 'she has gone nowhere')
  // On from there, down to the latest, with nothing left out; and back up to the first thing said.
  await c.scroll(120_000)
  while (c.state().moment?.stretch) assert.equal(await c.near('last'), true)
  assert.deepEqual(c.rows(), [...Array.from({ length: 300 }, (_, i) => `w_${i + 100}`), ...Array.from({ length: 500 }, (_, i) => `x_${i}`)])
  await c.near('first')
  assert.equal(c.rows()[0], 'v_100')
})

test('and the arrow takes her from there straight to the latest', async (t) => {
  const talk = viaje(300)
  const c = await openChat(t, [talk])
  await c.scroll(-3000)
  const top = c.at('v_250')
  await c.away(() => talk.said.push(...exchange('w', 400, { seq: 1000 })))
  assert.equal(c.at('v_250'), top)
  await c.press(c.$('.round.to-end'))
  assert.deepEqual([c.atEnd(), c.rows()[0], c.rows().at(-1)], [0, 'w_100', 'w_399'])
})

test('of a conversation she leaves, only its latest stays read: come back to, it does not weigh what she once went through', async (t) => {
  const c = await openChat(t, [faro(), viaje(1000)])
  await c.choose('Viaje a Japón')
  await c.scroll(-60_000)
  await c.near('first')
  await c.near('first')
  assert.equal(c.state().messages.cnv_viaje!.length, 900)
  await c.choose('Faro')
  assert.equal(c.state().messages.cnv_viaje!.length, 300)
})

test('what did not come as she reads back is asked for again by itself, and nothing she reads moves meanwhile', async (t) => {
  let away = true
  const c = await openChat(t, [faro(), viaje(700)], { answer: (_method, path) => (away && path.includes('before=') ? Promise.reject(new TypeError('Load failed')) : undefined) })
  await c.go('cnv_viaje', 'v_300')
  const asked = () => c.calls.filter((x) => x.path.includes('before=')).length
  await c.near('first')
  assert.deepEqual([asked(), c.rows()[0], c.at('v_300'), c.$$('.thread-edge.reading').length], [1, 'v_241', 80, 1], 'its light stays: it is still on its way')
  away = false
  await new Promise((r) => setTimeout(r, 2600))
  await c.near('first')
  assert.deepEqual([asked(), c.rows()[0], c.at('v_300'), c.$$('.thread-edge.reading').length], [2, 'v_121', 80, 0])
  assert.equal(c.says('Load failed'), false)
})

test('another conversation that starts to work, or ends, says so over the thread and moves nothing she is reading', async (t) => {
  const c = await openChat(t, [faro(80), viaje(), cena])
  /** What is in sight, and how high. */
  const seen = () => c.rows().map((id) => [id, c.high(id)] as const).filter(([, top]) => top > 2 * LINE && top < VIEW)
  const around = async (id: string, look: () => void) => {
    for (const [type, lines] of [['run.started', 1], ['run.finished', 0]] as const) {
      await c.hears({ type, conversationId: id, agentId: AGENT.id })
      await until(() => c.$$('.elsewhere').length === lines)
      await settle(10)
      look()
    }
  }
  const stays = async (where: string) => {
    const was = seen()
    assert.ok(was.length > 2)
    await around('cnv_cena', () => assert.deepEqual(seen(), was, where))
  }
  await stays('at the end')
  await c.scroll(-900)
  await stays('reading further up')
  await c.go('cnv_viaje', 'v_300')
  await stays('at the moment she went to')
  assert.deepEqual(c.glides, [], 'nothing had to move')
  // One too short to scroll cannot make up for it: it goes to its new place gliding, and back.
  await c.go('cnv_cena')
  await around('cnv_viaje', () => undefined)
  assert.deepEqual(c.glides, [`0 ${-LINE}px`, `0 ${LINE}px`])
})

test('a name it gets on another screen is the one at the top, and on the way back to it', async (t) => {
  const c = await openChat(t, [faro(), viaje(700), cena])
  await c.go('cnv_viaje')
  await c.named('cnv_viaje', 'Japón en abril')
  assert.equal(c.title(), 'Japón en abril')
  await c.go('cnv_cena')
  assert.equal(c.way(), 'Japón en abril')
})

// ── What she says from there ──

test('what she writes from far back is said now, at the end; the way to where she came from stays, she may only have come to answer', async (t) => {
  const c = await openChat(t, [faro(), viaje()])
  await c.go('cnv_viaje', 'v_300')
  await c.go('cnv_viaje', 'v_120')
  assert.equal(c.way(), 'Donde estabas')
  await c.write('Reserva ese')
  assert.deepEqual(c.calls.filter((x) => x.method === 'POST' && x.path.endsWith('/messages')).map((x) => [x.path, x.body.text]), [['/api/conversations/cnv_viaje/messages', 'Reserva ese']])
  assert.equal(c.state().moment, null)
  assert.match(c.last(), /^Reserva ese/)
  assert.equal(c.atEnd(), 0)
  assert.equal(c.way(), 'Faro', 'the places within this one are over')
  await c.press(c.$('.way button'))
  assert.equal(c.title(), 'Faro')
})

// ── What is not there ──

test('a moment that is no longer there says so and leaves her where she was', async (t) => {
  const c = await openChat(t, [faro(80), viaje()])
  await c.scroll(-1500)
  const top = c.at('f_60')
  await c.follow('f_61', 'r999999')
  assert.deepEqual([c.title(), c.way(), c.at('f_60')], ['Faro', '', top])
  await c.go('cnv_faro', 'f_de_antes')
  assert.deepEqual([c.title(), c.way(), c.at('f_60')], ['Faro', '', top])
  assert.match(c.words(c.$('.composer').parentElement), /Ya no está/, 'the base\'s own words, over the field')
})

test('a base from before moments gives its last page instead: she is told, not left wondering', async (t) => {
  const old = viaje()
  let arrives!: (rows: unknown) => void
  const later = new Promise<unknown>((resolve) => { arrives = resolve })
  const c = await openChat(t, [faro(), old], { answer: (_method, path) => (!path.startsWith('/api/conversations/cnv_viaje/messages') ? undefined : path.includes('around=') ? Promise.resolve(old.said.slice(-60)) : later) })
  await c.go('cnv_viaje', 'v_300')
  arrives(old.said.slice(-60))
  await until(() => c.rows().length > 0, 2000, 'its last page')
  assert.equal(c.title(), 'Viaje a Japón')
  assert.match(c.words(c.$('.composer').parentElement), /No pude ir a ese momento/)
})

test('a conversation that is gone gives way to «Faro»; one that could not be read says so, and «Reintentar» asks for that one again', async (t) => {
  let fail = false
  const c = await openChat(t, [faro(), cena], { answer: (_method, path) => (fail && path === '/api/conversations/cnv_cena' ? Promise.reject(new TypeError('Load failed')) : undefined) })
  await c.go('cnv_borrada', 'v_1')
  assert.deepEqual([c.title(), c.way(), c.$$('.chat-problem').length], ['Faro', '', 0])
  fail = true
  await c.go('cnv_cena')
  assert.equal(c.words(c.$('.chat-problem')), 'No pude abrir la conversación.')
  assert.equal(c.says('Load failed'), false, 'never in the browser\'s words')
  fail = false
  await c.press(c.$('.chat-empty .btn'))
  assert.deepEqual([c.title(), c.way(), c.atEnd()], ['Cena del sábado', 'Faro', 0])
})

test('one she has read before stays on screen though it cannot be read now, and is brought up to date behind; nothing she does meanwhile is undone', async (t) => {
  let fail = false
  const talk = viaje(40)
  const c = await openChat(t, [faro(), talk], { answer: (_method, path) => (fail && path.startsWith('/api/conversations/cnv_viaje') ? Promise.reject(new TypeError('Load failed')) : undefined) })
  await c.choose('Viaje a Japón')
  await c.choose('Faro')
  fail = true
  await c.choose('Viaje a Japón')
  assert.deepEqual([c.title(), c.$$('.chat-problem').length, c.rows().at(-1)], ['Viaje a Japón', 0, 'v_39'])
  // The same where she already is: a notice of the conversation in front of her takes nothing from her.
  await c.go('cnv_viaje')
  assert.deepEqual([c.$$('.chat-problem').length, c.rows().length], [0, 40])
  await c.press(c.$('.who'))
  talk.said.push(...exchange('w', 2, { seq: 9000 }))
  fail = false
  await settle(1700)
  assert.equal(c.rows().at(-1), 'w_1')
  assert.equal(c.$$('.sheet').length, 1, 'the list she opened meanwhile stays open')
})

test('its words are asked for with it, once; an incognito one\'s only when the base has said it is hers to open', async (t) => {
  const order: string[] = []
  const c = await openChat(t, [faro(), cena, { id: 'cnv_i', title: '', incognito: true, said: exchange('i', 2, { seq: 7000 }) }], { answer: (method, path) => void (method === 'GET' && path.startsWith('/api/conversations/') && order.push(path.split('?')[0]!)) })
  order.length = 0
  await c.choose('Cena del sábado')
  assert.deepEqual(order, ['/api/conversations/cnv_cena/messages', '/api/conversations/cnv_cena'])
  order.length = 0
  await c.choose('Efímero')
  assert.deepEqual(order, ['/api/conversations/cnv_i', '/api/conversations/cnv_i/messages'])
})

test('a notice opens one she has read before with its words on screen at once, and all of it is read together, once', async (t) => {
  let hold: Promise<void> | undefined
  const asked: string[] = []
  const c = await openChat(t, [faro(), cena], { answer: (method, path) => {
    if (method !== 'GET' || !path.startsWith('/api/conversations/')) return undefined
    asked.push(path.split('?')[0]!)
    // The base takes its time from here on.
    return hold?.then(() => (path.includes('/messages') ? cena.said.map((m) => ({ ...m, conversationId: cena.id, reasoning: '', source: 'agent', hidden: false })) : { ...cena, said: undefined, agentId: 'agt_faro', updatedAt: cena.said.at(-1)!.createdAt }))
  } })
  await c.choose('Cena del sábado')
  await c.choose('Faro')
  // Something of one changed since the app opened: from then on their titles are followed, and her list read ahead again.
  await c.named('cnv_faro', 'Faro de siempre')
  await settle(500)
  let answers = () => {}
  hold = new Promise((r) => { answers = r })
  asked.length = 0
  await c.go(cena.id)
  assert.deepEqual([c.title(), c.rows().length, c.$$('.chat-problem').length], ['Cena del sábado', cena.said.length, 0])
  assert.deepEqual(asked.toSorted(), ['/api/conversations/cnv_cena', '/api/conversations/cnv_cena/messages'])
  answers()
  await settle(40)
  assert.equal(c.rows().length, cena.said.length)
  assert.equal(asked.length, 2)
})

test('one she has not read yet has its name at once, while its words come', async (t) => {
  let hold: Promise<void> | undefined
  const c = await openChat(t, [faro(), cena], { answer: (method, path) => (hold && method === 'GET' && path.startsWith('/api/conversations/cnv_cena') ? hold : undefined) })
  await settle(500)
  hold = new Promise(() => {})
  await c.go(cena.id)
  assert.deepEqual([c.title(), c.rows()], ['Cena del sábado', []])
})

// ── A page nothing has been said on ──

test('a new page begins with what they have in hand, each leading to where it was left; an incognito one knows of none', async (t) => {
  const hand = (id: string, over: object = {}) => ({ id, title: `Asunto ${id}`, state: 'Falta elegir hotel', turn: 'person', dueAt: null, status: 'open', newsAt: new Date().toISOString(), resting: false, agentId: 'agt_faro', conversationId: 'cnv_viaje', at: 'r400', ...over })
  const talks: Talk[] = [faro(), viaje(), { id: 'cnv_nueva', title: '', said: [] }, { id: 'cnv_i', title: '', incognito: true, said: [] }]
  const c = await openChat(t, talks, { matters: [hand('a'), hand('b', { resting: true }), hand('c', { turn: 'faro', state: '' }), hand('d'), hand('e')] })
  await c.go('cnv_nueva')
  assert.deepEqual(c.$$('.chat-hands .idea').map((b) => c.words(b)), ['Asunto aTe toca · Falta elegir hotel', 'Asunto cLo lleva Faro', 'Asunto dTe toca · Falta elegir hotel'])
  await c.press(c.$('.chat-hands .idea'))
  assert.deepEqual([c.title(), c.lit()], ['Viaje a Japón', ['found v_300']])
  await c.go('cnv_i')
  assert.equal(c.$$('.chat-hands').length, 0)
  assert.equal(c.says('Asunto'), false)
  assert.equal(c.$$('.chat-ideas .idea').length, 3)
})

// ── The way back, without a page ──

test('the way back: as many places as anyone goes back through, never one that leads to where she already is', () => {
  const at = (id: string, messageId?: string): Place => ({ agentId: 'agt', conversation: { id, agentId: 'agt', title: id, updatedAt: '' }, ...(messageId ? { at: { messageId, offset: 0 } } : {}) })
  const names = (t: Trail) => t.map((p) => p.conversation.id + (p.at ? `@${p.at.messageId}` : ''))
  assert.deepEqual(leaving([], undefined), [], 'from nowhere')
  let way: Trail = []
  for (let i = 0; i < 12; i++) way = leaving(way, at(`c${i}`))
  assert.deepEqual(names(way), ['c4', 'c5', 'c6', 'c7', 'c8', 'c9', 'c10', 'c11'])
  // At the end of the one it leads to: that step is over. A place further up in it is somewhere else.
  assert.deepEqual(names(atEndOf([at('a'), at('b')], 'b')), ['a'])
  assert.deepEqual(names(atEndOf([at('b', 'm1')], 'b')), ['b@m1'])
  assert.deepEqual(atEndOf([], undefined), [], 'nothing open yet')
  // She writes in one: the places within it are over, down to the last that leads to another.
  assert.deepEqual(names(writingIn([at('a'), at('b', 'm1'), at('b', 'm2')], 'b')), ['a'])
  assert.deepEqual(names(writingIn([at('b', 'm1'), at('a')], 'b')), ['b@m1', 'a'])
  assert.deepEqual(names(without([at('a'), at('b'), at('a', 'm1')], 'a')), ['b'], 'one that was deleted leads nowhere')
})
