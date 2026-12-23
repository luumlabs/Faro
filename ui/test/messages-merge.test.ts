/*
 * Reloading a conversation (audit of 10 Nov 2026, M8). The invariants, for any interface that keeps a message list
 * fed by both a live socket and a reload:
 *
 *  1. Her words that did not go («No se envió») are never taken by a reload — not even when the conversation
 *     already holds the same words — except by their own stored copy (the same requestId: they did reach the Mac).
 *  2. A message that arrives while a reload is on its way is not lost when the (older) reload lands.
 *  3. What the server no longer has is gone; nothing is shown twice.
 *  4. Her words on their way give their place only to their own stored copy.
 */
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { acceptLocal, localFor, mergeLoaded, type Mergeable } from '../src/api/messages-merge.ts'

const user = (id: string, content: string, extra: Partial<Mergeable> = {}): Mergeable => ({ id, role: 'user', content, ...extra })
const agent = (id: string, content = '…'): Mergeable => ({ id, role: 'assistant', content })
const ids = (list: readonly Mergeable[]) => list.map((m) => m.id)

test('a «No se envió» bubble survives a reload, also when she had said the same before', () => {
  const said = [user('m1', 'sí'), agent('m2'), user('m3', 'sí'), agent('m4')]
  const failed = user('local:a', 'sí', { failed: true })
  const onScreen = [...said, failed]
  // The reload on every reconnect, an explicit one, a first one: none takes it.
  assert.deepEqual(ids(mergeLoaded(said, onScreen, onScreen)), ['m1', 'm2', 'm3', 'm4', 'local:a'])
  assert.deepEqual(ids(mergeLoaded([...said, user('m5', 'sí')], onScreen, onScreen)), ['m1', 'm2', 'm3', 'm4', 'm5', 'local:a'], 'not even for a new message with the same words')
  assert.deepEqual(ids(mergeLoaded(said, onScreen, undefined)), ['m1', 'm2', 'm3', 'm4', 'local:a'])
  assert.equal(mergeLoaded(said, onScreen, onScreen).at(-1), failed, 'the same bubble, untouched')
})

test('a message that arrives during a reload is kept when the older reload lands', () => {
  const before = [user('m1', 'hola'), agent('m2')]
  // Asked for the list at [m1, m2]; `message.created` for m3 overtook the answer, which was read before m3 existed.
  const current = [...before, agent('m3', 'tool step')]
  assert.deepEqual(ids(mergeLoaded(before, current, before)), ['m1', 'm2', 'm3'])
  // If the answer does include it, it is there once.
  assert.deepEqual(ids(mergeLoaded([...before, agent('m3')], current, before)), ['m1', 'm2', 'm3'])
})

test('a change that reached the screen while a reload was on its way is not undone by the older page', () => {
  const queued: Mergeable & { queued?: boolean; readAfter?: number } = { ...user('m2', 'y esto'), queued: true }
  const before = [agent('m1'), queued]
  // The agent took hers in during the round trip (`message.updated`), and the page read earlier lands with it still waiting.
  const takenIn = { ...queued, queued: undefined, readAfter: 3 }
  const current = [agent('m1'), takenIn, agent('m3')]
  const merged = mergeLoaded([agent('m1'), queued], current, before)
  assert.equal(merged.find((m) => m.id === 'm2'), takenIn, 'the screen\'s copy, not «En espera»')
  assert.deepEqual(ids(merged), ['m1', 'm2', 'm3'])
  // Taken back meanwhile (hidden): the page still has it, the screen no longer does, and it stays out.
  assert.deepEqual(ids(mergeLoaded([agent('m1'), queued], [agent('m1')], before)), ['m1'])
  // Untouched on screen: the page's copy wins, as ever.
  const fresh = { ...queued, content: 'y esto otro' }
  assert.equal(mergeLoaded([agent('m1'), fresh], before, before).find((m) => m.id === 'm2'), fresh)
  // A screen that was reset meanwhile (no list) takes the page whole.
  assert.deepEqual(ids(mergeLoaded([agent('m1'), queued], undefined, before)), ['m1', 'm2'])
})

test('what the server no longer has goes away; the server\'s order and copies win', () => {
  const before = [user('m1', 'a'), agent('m2', 'old words'), agent('m3')]
  const loaded = [user('m1', 'a'), agent('m3', 'new words')]
  const out = mergeLoaded(loaded, before, before)
  assert.deepEqual(ids(out), ['m1', 'm3'], 'm2 was here before and the server dropped it: gone')
  assert.equal(out[1], loaded[1], 'the stored copy is the server\'s')
  assert.equal(new Set(ids(out)).size, out.length)
})

test('words on their way are not taken by an older message that says the same', () => {
  const before = [user('m1', 'ok'), agent('m2'), user('local:a', 'ok', { pending: true })]
  assert.deepEqual(ids(mergeLoaded([user('m1', 'ok'), agent('m2')], before, before)), ['m1', 'm2', 'local:a'])
})

test('words on their way give their place to their stored copy: the one the Mac named', () => {
  const stored = [user('m1', 'ok'), agent('m2')]
  // Accepted as m9; its `message.created` was missed (the socket was down).
  const tagged = acceptLocal([...stored, user('local:a', 'ok', { pending: true })], 'local:a', 'm9')
  assert.equal(tagged.at(-1)!.storedId, 'm9')
  assert.deepEqual(ids(mergeLoaded(stored, tagged, tagged)), ['m1', 'm2', 'local:a'], 'a reload read before it was stored: still waiting')
  assert.deepEqual(ids(mergeLoaded([...stored, user('m7', 'ok')], tagged, tagged)), ['m1', 'm2', 'm7', 'local:a'], 'another device said the same: not its copy')
  assert.deepEqual(ids(mergeLoaded([...stored, user('m9', 'ok')], tagged, tagged)), ['m1', 'm2', 'm9'], 'its copy: once, in the list')
})

test('before the Mac names it, only a same-worded message that was not here before can be its copy', () => {
  const before = [user('m1', 'ok'), user('local:a', 'ok', { pending: true })]
  assert.deepEqual(ids(mergeLoaded([user('m1', 'ok'), user('m2', 'ok')], before, before)), ['m1', 'm2'])
  assert.deepEqual(ids(mergeLoaded([user('m1', 'ok'), user('m2', 'otra cosa')], before, before)), ['m1', 'm2', 'local:a'])
  // A first load has no «before»: nothing can be told apart, so nothing of hers is dropped.
  assert.deepEqual(ids(mergeLoaded([user('m1', 'ok')], [user('local:a', 'ok', { pending: true })], undefined)), ['m1', 'local:a'])
  // Pictures count: the same words with a picture is another message.
  const withPicture = [user('m1', 'mira'), user('local:b', 'mira', { pending: true, images: [{}] })]
  assert.deepEqual(ids(mergeLoaded([user('m1', 'mira'), user('m2', 'mira')], withPicture, withPicture)), ['m1', 'm2', 'local:b'])
})

test('accepting: the bubble remembers its id, or leaves if its copy is already on screen; anything else is untouched', () => {
  const list = [user('m1', 'ok'), user('local:a', 'ok', { pending: true })]
  assert.deepEqual(ids(acceptLocal([...list, user('m9', 'ok')], 'local:a', 'm9')), ['m1', 'm9'])
  assert.equal(acceptLocal(list, 'local:gone', 'm9'), list)
  assert.equal(acceptLocal(list, 'local:a', 'm9')[0], list[0])
})

test('a stored message replaces the bubble the Mac named for it, else one on its way with the same words — never a failed one', () => {
  const failed = user('local:f', 'sí', { failed: true })
  const named = user('local:n', 'sí', { pending: true, storedId: 'm9' })
  const flying = user('local:p', 'sí', { pending: true })
  assert.equal(localFor([failed, named, flying], user('m9', 'sí')), named)
  assert.equal(localFor([failed, named, flying], user('m8', 'sí')), flying, 'named for another id: not that one')
  assert.equal(localFor([failed, named], user('m8', 'sí')), undefined)
  assert.equal(localFor([flying], agent('m8', 'sí')), undefined, 'only her own messages')
})

test('a «No se envió» bubble that reached the Mac after all gives its place to its stored copy (same requestId), and only to it', () => {
  // The answer to her message was lost on the way back (the iPhone suspended): the Mac stored it and answered.
  const failed = user('local:f', 'manda el correo a Juan', { failed: true, requestId: 'r1' })
  const said = [user('m1', 'manda el correo a Juan', { requestId: 'r1' }), agent('m2', 'Enviado.')]
  assert.deepEqual(ids(mergeLoaded(said, [failed], [failed])), ['m1', 'm2'], 'a reload: once, as stored')
  assert.deepEqual(ids(mergeLoaded(said, [failed], undefined)), ['m1', 'm2'], 'a first load too')
  assert.equal(localFor([failed], said[0]!), failed, 'its `message.created` takes its place')
  // Another message with the same words but another key (she wrote it again herself), or none: the bubble stays.
  const other = [user('m3', 'manda el correo a Juan', { requestId: 'r2' }), user('m4', 'manda el correo a Juan')]
  assert.deepEqual(ids(mergeLoaded(other, [failed], [failed])), ['m3', 'm4', 'local:f'])
  assert.equal(localFor([failed], other[0]!), undefined)
  assert.equal(localFor([failed], other[1]!), undefined)
  // On its way, the same: its stored copy is the one with its key.
  const flying = user('local:p', 'sí', { pending: true, requestId: 'r5' })
  assert.deepEqual(ids(mergeLoaded([user('m5', 'sí', { requestId: 'r5' })], [flying], [flying])), ['m5'])
})

test('every try of a bubble carries the same key, and the Mac hears it', () => {
  const src = readFileSync(new URL('../src/api/store.ts', import.meta.url), 'utf8')
  const send = src.slice(src.indexOf('export async function sendMessage('), src.indexOf('/** The payload a bubble that did not go'))
  assert.match(send, /const requestId = payload\.requestId \?\? \(retryOf \? list\.find\(\(m\) => m\.id === retryOf\)\?\.requestId : undefined\) \?\? crypto\.randomUUID\(\)/)
  assert.match(send, /pending: true,\n\s+requestId,\n/)
  assert.match(send, /files: payload\.files\.map\(\(\{ name, data \}\) => \(\{ name, data \}\)\) \} : \{\}\),\n(?:\s+\.\.\.\(payload\.cards === false \? \{ cards: false \} : \{\}\),\n)?\s+requestId,\n\s+\}\)/)
})

// ── This interface's wiring (api/store.ts) ───────────────────────────────────────────────────────────────────

test('the store reconciles on reload (with what it held when it asked) instead of replacing the list', () => {
  const src = readFileSync(new URL('../src/api/store.ts', import.meta.url), 'utf8')
  const load = src.slice(src.indexOf('export async function loadMessages('), src.indexOf('function upsertMessage('))
  assert.ok(load.indexOf('const before = state.messages[conversationId]') < load.indexOf('await api().get('), 'the baseline is taken before the request')
  // What changed meanwhile goes over a reload's page; a first load takes all that arrived.
  assert.match(load, /const loaded = before \? overPage\(list, wait\.got, wait\.gone, wait\.changed\) : withArrivals\(list, \[\.\.\.wait\.got\.values\(\)\], wait\.gone, wait\.changed\)/)
  assert.match(load, /mergeLoaded\(loaded, s\.messages\[conversationId\], before, reach\?\.from \|\| alone \? Infinity : PAGE, list\)/)
  assert.ok(src.includes('localFor(list, m)') && src.includes('acceptLocal('))
})

// ── What arrives while a conversation's first page is on its way ─────────────────────────────────────────

import { withArrivals, withChange } from '../src/api/messages-merge.ts'

test('what arrived during a first load goes in when the page lands: newer copies win, new ones follow, taken back ones leave', () => {
  const page = [user('m1', 'hola'), agent('m2', 'paso'), agent('m3', 'viejo')]
  // The page was read before the step's result and the answer were stored; m3 changed and m2 was taken back meanwhile.
  const result = { id: 'm4', role: 'tool', content: 'resultado' }
  const answer = agent('m5', 'La respuesta')
  const m3 = agent('m3', 'nuevo')
  const out = withArrivals(page, [result, m3, answer], new Set(['m2']), new Set(['m3']))
  assert.deepEqual(ids(out), ['m1', 'm3', 'm4', 'm5'])
  assert.equal(out[1], m3, 'the newer copy')
  // Arrived and already on the page (the page was read after it): once.
  assert.deepEqual(ids(withArrivals([...page, answer], [answer], new Set(), new Set())), ['m1', 'm2', 'm3', 'm5'])
  assert.deepEqual(withArrivals(page, [], new Set(), new Set()), page)
})

test('hers, sent from the other device and taken in by the agent while the first page was on its way, does not stay «En espera»', () => {
  type Hers = Mergeable & { queued?: boolean; readAfter?: number }
  const created: Hers = { ...user('m7', 'y mira esto también'), queued: true }
  // The agent took it in: `message.updated` has no `queued` at all (the server only says it while it holds).
  const takenIn: Hers = { ...user('m7', 'y mira esto también'), readAfter: 12 }
  const got = new Map<string, Hers>([[created.id, created]])
  got.set(takenIn.id, withChange(got.get(takenIn.id), takenIn))
  const changed = new Set([takenIn.id])
  // The page was read after it was taken in, or before it was stored: either way it lands taken in, at its place.
  for (const page of [[user('m6', 'hola'), takenIn], [user('m6', 'hola')]]) {
    const out = withArrivals(page, [...got.values()], new Set(), changed)
    assert.deepEqual(ids(out), ['m6', 'm7'])
    assert.equal((out[1] as Hers).queued, undefined)
    assert.equal((out[1] as Hers).readAfter, 12)
  }
  // The page holds it taken in, and only its creation arrived so far (the change is still on its way): the page's row stays.
  const out = withArrivals([user('m6', 'hola'), takenIn], [created], new Set(), new Set())
  assert.equal(out[1], takenIn)
  // An open list takes a change the same way.
  assert.equal(withChange(created, takenIn).queued, undefined)
})

test('a picture the Mac took back leaves the open screen with the change, not at the next reload', () => {
  interface Shown { id: string; role: string; content: string; visual?: unknown }
  const shown: Shown = { id: 'm9', role: 'tool', content: 'Te mostré una imagen', visual: { v: 1, kind: 'gallery', images: [{ id: 'img_1' }] } }
  // The capture was swept (a key was on the page it pictured): the message comes again without its visual.
  const swept: Shown = { id: 'm9', role: 'tool', content: 'Te mostré una imagen' }
  assert.equal(withChange(shown, swept).visual, undefined)
  // A change that still carries it keeps it, and one that brings another shows the new one.
  const other: Shown = { ...swept, visual: { v: 1, kind: 'gallery', images: [{ id: 'img_2' }] } }
  assert.deepEqual(withChange(shown, { ...shown }).visual, shown.visual)
  assert.deepEqual(withChange(shown, other).visual, other.visual)
})

test('the store keeps what reaches a conversation with no list yet while its first page is on its way, and still resets the reply in flight', () => {
  const src = readFileSync(new URL('../src/api/store.ts', import.meta.url), 'utf8')
  const upsert = src.slice(src.indexOf('function upsertMessage('), src.indexOf('function replaceMessage('))
  // The draft is reset before the missing list is looked at; the message waits for the page.
  assert.ok(upsert.indexOf("drafts[m.conversationId] = { text: '', reasoning: '', tools: []") < upsert.indexOf('if (!list) {'))
  assert.match(upsert, /if \(!list\) \{[\s\S]{0,400}wait\.got\.set\(m\.id, m\)[\s\S]{0,40}return \{ drafts \}/)
  const replace = src.slice(src.indexOf('function replaceMessage('), src.indexOf('let localN = 0'))
  assert.match(replace, /if \(m\.hidden\) \{\n\s+wait\.got\.delete\(m\.id\)\n\s+wait\.gone\.add\(m\.id\)/)
  // Every read keeps what reaches the screen meanwhile (a reload too: a change can overtake its page).
  assert.match(src, /const wait = arriving\.get\(conversationId\) \?\? \{ loads: 0, got: new Map\(\), gone: new Set\(\), changed: new Set\(\) \}\n\s+wait\.loads\+\+/)
  // A change waits as one (it can be newer than the page); an open list takes it the same way.
  assert.match(replace, /wait\.got\.set\(m\.id, withChange\(wait\.got\.get\(m\.id\) \?\? state\.messages\[m\.conversationId\]\?\.find\(\(x\) => x\.id === m\.id\), m\)\)\n\s+wait\.gone\.delete\(m\.id\)\n\s+wait\.changed\.add\(m\.id\)/)
  assert.match(replace, /list\.map\(\(x\) => \(x\.id === m\.id \? withChange\(x, m\) : x\)\)/)
})

import { overPage } from '../src/api/messages-merge.ts'

test('a reload\'s page read before a change: the change goes over it, what was taken back leaves, nothing is added', () => {
  type Hers = Mergeable & { queued?: boolean }
  const waiting: Hers = { ...user('m2', 'y que tenga piscina'), queued: true }
  const page = [user('m1', 'Busca hotel'), waiting, agent('m3', 'Mirando…')]
  const taken: Hers = { ...user('m2', 'y que tenga piscina'), queued: undefined }
  const out = overPage<Hers>(page, new Map([['m2', taken], ['m9', agent('m9', 'otro')]]), new Set(['m3']), new Set(['m2', 'm9']))
  assert.deepEqual(ids(out), ['m1', 'm2'], 'm3 was taken back; m9 is not on the page, so not added here')
  assert.equal(out[1], taken, 'the copy taken in, not the page\'s «En espera»')
  assert.deepEqual(overPage(page, new Map(), new Set(), new Set()), page)
})

// ── What came before the first page ───────────────────────────────────────────────────────────────────────

import { PAGE, RELOAD_MAX, reachAfterLoad, reloadQuery, withEarlier } from '../src/api/messages-merge.ts'

test('a long conversation opens on its last page and says there is more; what came earlier goes before it, once, and a reload does not take it away', () => {
  const stored = (seq: number) => ({ id: `m${seq}`, seq, role: 'assistant', content: '…' })
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => stored(from + i))
  // First load: a full page means there may be more before it; a short one, that this is all.
  assert.equal(reloadQuery(undefined), `limit=${PAGE}`)
  assert.deepEqual(reachAfterLoad(undefined, PAGE), { more: true })
  assert.deepEqual(reachAfterLoad(undefined, 12), { more: false })
  // She asks for what came earlier: before the first row, never a row twice (one of them was already here).
  const last = page(301, PAGE)
  const first = withEarlier([...page(1, 300), stored(301)], last, { more: true })
  assert.equal(first.list.length, 600)
  assert.deepEqual([first.list[0]!.seq, first.list[299]!.seq, first.list[300]!.seq, first.list.at(-1)!.seq], [1, 300, 301, 600])
  assert.deepEqual(first.reach, { more: true, from: 1 })
  // Nothing before that: the way back closes, and where she went back to is remembered.
  const none = withEarlier([], first.list, first.reach)
  assert.deepEqual(none.reach, { more: false, from: 1 })
  assert.equal(none.list.length, 600)
  // A reload (every reconnect) asks for that same stretch, so what she is reading stays; and keeps what it knew.
  assert.equal(reloadQuery(none.reach), `after=0&limit=${RELOAD_MAX}`)
  assert.equal(reloadQuery({ more: true, from: 41 }), `after=40&limit=${RELOAD_MAX}`)
  assert.deepEqual(reachAfterLoad({ more: true, from: 41 }, 3), { more: true, from: 41 })
  // Read again, a full page changes nothing of where what is held began (a day of messages may be before it); one that
  // is not full is all there is.
  assert.deepEqual(reachAfterLoad(undefined, PAGE, 1001), { more: true, cursor: 1001 })
  assert.deepEqual(reachAfterLoad({ more: true, cursor: 1001 }, PAGE, 1900), { more: true, cursor: 1001 })
  assert.deepEqual(reachAfterLoad({ more: false }, PAGE, 1900), { more: false }, 'held from the very first')
  assert.deepEqual(reachAfterLoad({ more: true, cursor: 1001 }, 120, 1001), { more: false })
  // recargas-solapadas.test.ts verifies these requests through the live store.
})

import { reloadBefore } from '../src/api/messages-merge.ts'

test('a reload of more than one page after where she went back to asks for the pages before, until it gets there', () => {
  const stored = (seq: number) => ({ id: `m${seq}`, seq, role: 'assistant', content: '…' })
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => stored(from + i))
  // She went back to seq 101 and 2,400 messages came after: the server answers the last 1,000 first.
  const reach = { more: true, from: 101 }
  const last = page(1501, RELOAD_MAX)
  assert.equal(reloadBefore(reach, last), `after=100&before=1501&limit=${RELOAD_MAX}`)
  const middle = page(501, RELOAD_MAX)
  assert.equal(reloadBefore(reach, middle), `after=100&before=501&limit=${RELOAD_MAX}`)
  // The page that reaches it, or one that is not full, is the last one asked for.
  assert.equal(reloadBefore(reach, page(101, 400)), undefined)
  assert.equal(reloadBefore(reach, page(90, RELOAD_MAX)), undefined)
  // Without going back, a reload is one page, as before.
  assert.equal(reloadBefore(undefined, last), undefined)
  assert.equal(reloadBefore({ more: true }, last), undefined)
  // Put together, nothing she was reading is missing, so none of it counts as gone.
  const merged = mergeLoaded([...page(101, 400), ...middle, ...last], page(101, 2400), page(101, 2400))
  assert.equal(merged.length, 2400)
})

// ── A reconnect ──────────────────────────────────────────────────────────────────────────────────────────

import { apart, joined, onlyLatest, readAgain } from '../src/api/messages-merge.ts'

test('a reconnect reads again the conversation on screen, one at work and one with a bubble of hers unsettled; the rest wait to be shown', () => {
  const lists = {
    shown: [user('m1', 'hola'), agent('m2')],
    working: [user('m3', 'busca')],
    sending: [user('m4', 'ok'), user('local:a', 'y esto', { pending: true })],
    unsent: [user('local:b', 'manda el correo', { failed: true })],
    old: [user('m5', 'ayer'), agent('m6')],
    older: [user('m7', 'antes')],
  }
  assert.deepEqual(readAgain(lists, ['shown'], ['working', 'elsewhere']), ['shown', 'working', 'sending', 'unsent'])
  const { shown, ...other } = lists
  assert.deepEqual(readAgain({ ...other, shown }, ['shown'], ['working']), ['shown', 'working', 'sending', 'unsent'], 'visible thread is first even when cached later')
  assert.deepEqual(readAgain({}, ['first-open'], []), ['first-open'], 'the first read was interrupted before creating its list')
  assert.deepEqual(readAgain(lists, [''], []), ['sending', 'unsent'], 'nothing on screen')
  // The store marks the rest, the panel asks before it uses one, and a deleted conversation is not kept.
  const store = readFileSync(new URL('../src/api/store.ts', import.meta.url), 'utf8')
  assert.match(store, /export const needsLoad = \(conversationId: string\) => !state\.messages\[conversationId\] \|\| stale\.has\(conversationId\)/)
  assert.match(store, /if \(s\.connectionEpoch === epoch\) stale\.delete\(conversationId\)/)
  assert.match(store, /case 'conversation\.updated':[\s\S]*?if \(typeof e\.deleted === 'string'\) forgetConversation\(e\.deleted\)/)
  assert.match(readFileSync(new URL('../src/views/Quick.tsx', import.meta.url), 'utf8'), /if \(needsLoad\(c\.id\)\) await loadMessages\(c\.id\)/)
})

test('a page that does not reach back to what was held may leave something out between them; one that is not full never does', () => {
  const page = (from: number, n: number) => Array.from({ length: n }, (_, i) => ({ seq: from + i }))
  assert.equal(apart(page(601, PAGE), 300), true)
  assert.equal(apart(page(301, PAGE), 300), false, 'the very next one')
  assert.equal(apart(page(120, PAGE), 300), false)
  assert.equal(apart(page(601, PAGE - 1), 300), false, 'all there is')
  assert.equal(apart(page(601, PAGE), undefined), false, 'nothing was missed')
  assert.equal(apart([], 300), false)
})

test('same words and attachments on another device cannot acknowledge our request', () => {
  const bubble = user('local:phone', 'sí', { requestId: 'phone', pending: true, images: ['phone.png'] })
  const other = user('m2', 'sí', { requestId: 'mac', images: ['mac.png'] })
  const ours = user('m3', 'sí', { requestId: 'phone', images: ['phone.png'] })
  assert.equal(localFor([bubble], other), undefined)
  assert.equal(localFor([bubble], { ...other, requestId: undefined }), undefined)
  assert.deepEqual(mergeLoaded([other], [bubble], [bubble]), [other, bubble])
  assert.deepEqual(mergeLoaded([other, ours], [other, bubble], [bubble]), [other, ours])
  assert.equal(localFor([bubble], ours), bubble)
})

test('first read merges unordered socket messages into the page by sequence', () => {
  const m = (seq: number) => ({ id: 'm' + seq, seq })
  assert.deepEqual(withArrivals([m(1), m(3)], [m(5), m(4), m(2)], new Set(), new Set()), [1, 2, 3, 4, 5].map(m))
})

test('paging up restores the order when one older row has arrived early over the socket', () => {
  const row = (seq: number) => ({ id: 'm' + seq, seq })
  const arriving = [96, 97, 98, 99].map(row)
  const current = [...[97, 100, 101].map(row), { id: 'local:sent', seq: 100 }]
  const page = withEarlier(arriving, current, { more: true, from: 100 })
  assert.deepEqual(page.list.map(m => m.id), ['m96', 'm97', 'm98', 'm99', 'm100', 'm101', 'local:sent'])
})

// ── A stretch of long ago (api/moment.ts) ────────────────────────────────────────────────────────────────

test('the stretch around a moment and the latest messages are one list once nothing is missing between them', () => {
  const rows = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `m${from + i}`, seq: from + i }))
  const stretch = (from: number, to: number, over: object = {}) => ({ rows: rows(from, to), before: true, end: false, ...over })
  const seqs = (list?: { seq: number }[]) => list && [list[0]!.seq, list.at(-1)!.seq, list.length]
  assert.equal(joined(stretch(100, 200), rows(500, 799), { more: true }), undefined, 'months in between')
  const met = joined(stretch(100, 520), rows(500, 799), { more: true, cursor: 500 })!
  assert.deepEqual(seqs(met.list), [100, 799, 700], 'each once')
  assert.deepEqual(met.reach, { more: true, from: 100 }, 'what comes earlier is asked for from there')
  // It reached its end by itself, or began before the latest were read.
  assert.deepEqual(seqs(joined(stretch(700, 799, { end: true }), rows(500, 799), { more: true, cursor: 500 })!.list), [500, 799, 300], 'all of it was there already')
  assert.deepEqual(joined(stretch(1, 40, { before: false, end: true }), [], undefined), { list: rows(1, 40), reach: { more: false, from: 1 } })
  // Hers still on its way has no place among them: it stays last.
  assert.deepEqual(joined(stretch(1, 5, { end: true }), [...rows(4, 6), { id: 'local:a', seq: 0 }], undefined)!.list.map((m) => m.id), ['m1', 'm2', 'm3', 'm4', 'm5', 'm6', 'local:a'])
})

test('of what she once went back to read, only the latest page is kept when she leaves', () => {
  const rows = Array.from({ length: PAGE + 40 }, (_, i) => ({ id: `m${i + 1}`, seq: i + 1 }))
  assert.deepEqual(onlyLatest(rows, { more: false, from: 1 }), { list: rows.slice(40), reach: { more: true, cursor: 41 } })
  assert.equal(onlyLatest(rows, { more: true, cursor: 1 }), undefined, 'one she never went back in')
  assert.equal(onlyLatest(rows.slice(0, PAGE), { more: false, from: 1 }), undefined, 'one that is only a page long')
})
