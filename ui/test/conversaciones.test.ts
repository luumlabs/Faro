// Her conversations, one list (chat/conversation-list.ts, chat/Sessions.tsx): «Faro» first, then what waits for her
// and what works, rising with their light, then the rest as the Mac sends them; what runs on a schedule says when,
// with its clock. And the one line at the top for another one at work while she is in this one (chat/Elsewhere.tsx).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { elsewhere, listOrder, notNamedAbove, wholeList, type Pulse } from '../src/chat/conversation-list.ts'
import { SHEET_PAGE } from '../../shared/sheet-page.ts'

const rows = (...ids: string[]) => ids.map((id) => ({ id, ...(id === 'faro' ? { main: true } : {}) }))
const pulses = (map: Record<string, Pulse>) => (id: string) => map[id] ?? 'idle'

test('one list: «Faro» first, then what waits for her, then what works, then the rest in the Mac\'s order', () => {
  const order = listOrder(rows('huerto', 'tiktok', 'japon', 'faro', 'data'), pulses({ tiktok: 'running', data: 'turn', faro: 'running' }))
  assert.deepEqual(order.map((c) => c.id), ['faro', 'data', 'tiktok', 'huerto', 'japon'])
  // Nothing is hidden: an old one only sinks.
  assert.deepEqual(listOrder(rows('a', 'b', 'c'), pulses({})).map((c) => c.id), ['a', 'b', 'c'])
  assert.deepEqual(listOrder(null, pulses({})), [])
})

test('the line at the top names the others that need a look, never the one on screen nor a hold the strip of holds says', () => {
  const list = rows('faro', 'tiktok', 'data', 'vuelos', 'huerto')
  const pulse = pulses({ tiktok: 'running', data: 'turn', vuelos: 'running', faro: 'running' })
  assert.deepEqual(elsewhere(list, 'tiktok', pulse).map((x) => [x.c.id, x.pulse]), [['data', 'turn'], ['faro', 'running'], ['vuelos', 'running']])
  assert.deepEqual(elsewhere(list, 'tiktok', pulse, new Set(['data'])).map((x) => x.c.id), ['faro', 'vuelos'])
  assert.deepEqual(elsewhere(list, 'huerto', pulses({})), [])
  assert.deepEqual(elsewhere(null, 'huerto', pulse), [])
})

test('a watch and the main conversation can run together without a second progress line in Main', () => {
  const sessions = [{ id: 'main', kind: 'chat', main: true }, { id: 'watch', kind: 'task' }, { id: 'topic', kind: 'chat' }]
  const active = pulses({ main: 'running', watch: 'running' })
  assert.deepEqual(elsewhere(sessions, 'main', active), [])
  const waiting = pulses({ main: 'running', watch: 'turn', topic: 'running' })
  assert.deepEqual(elsewhere(sessions, 'main', waiting).map(x => x.c.id), ['watch', 'topic'])
  assert.deepEqual(elsewhere(sessions, 'watch', active).map(x => x.c.id), ['main'])
})

test('each conversation shows its own questions: what another one asks is said by the line at the top, not over the field', () => {
  const owed = [
    { id: 'aqui', conversationId: 'tiktok' },
    { id: 'faro', conversationId: 'faro' },
    { id: 'bitacora', conversationId: null },
    { id: 'rutina', conversationId: 'cnv_de_una_rutina_suya' },
  ]
  // In «TikTok», with «Faro» waiting for her named at the top: its question stays there.
  assert.deepEqual(notNamedAbove(owed, new Set(['faro'])).map((o) => o.id), ['aqui', 'bitacora', 'rutina'], 'what has no conversation she can see is still said here')
  assert.deepEqual(notNamedAbove(owed, new Set()).map((o) => o.id), ['aqui', 'faro', 'bitacora', 'rutina'])
  // The chat reads the others once, for both lines.
  const view = readFileSync(new URL('../src/views/Faro.tsx', import.meta.url), 'utf8')
  assert.match(view, /const others = useElsewhere\(agent\?\.id, id\)/)
  assert.match(view, /<Elsewhere shown=\{others\}/)
  assert.match(view, /<Needs scroller=\{scroller\} namedAbove=\{namedAbove\} \/>/)
  assert.match(readFileSync(new URL('../src/chat/Needs.tsx', import.meta.url), 'utf8'), /notNamedAbove\(asks\.filter\(pendingNow\), namedAbove\)/)
})


test('read again from the top, the list keeps what she had scrolled to; what a full page should have and has not is gone', () => {
  const at = (i: number) => new Date(Date.UTC(2026, 11, 22) - i * 60_000).toISOString()
  const some = (kind: 'chat' | 'task', from: number, to: number) => Array.from({ length: to - from }, (_, i) => ({ id: `${kind}${from + i}`, kind, updatedAt: at(from + i) }))
  const ids = (list: readonly { id: string }[]) => list.map((c) => c.id)
  const page = [...some('chat', 0, SHEET_PAGE), ...some('task', 0, 10)]
  // She had gone on through the chats; the tasks fit in one page.
  const known = [...page, ...some('chat', SHEET_PAGE, 120)]
  assert.deepEqual(ids(wholeList(page, known)), ids(known))
  // One deleted within the page is out; so is a task that is not in a page that has them all.
  const fresh = [...some('chat', 0, 30), ...some('chat', 31, SHEET_PAGE + 1), ...some('task', 0, 9)]
  const now = ids(wholeList(fresh, known))
  assert.equal(now.includes('chat30') || now.includes('task9'), false)
  assert.equal(now.length, 119 + 9)
  assert.equal(new Set(now).size, now.length)
  // Nothing read before: the page is all there is.
  assert.deepEqual(ids(wholeList(page, [])), ids(page))
})
