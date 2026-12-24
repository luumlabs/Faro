import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import test from 'node:test'
import type { PanelEvent } from '../../shared/companion-panel.ts'
import type { LineNow } from '../src/components/chat/work.ts'
import { asksHer } from '../../shared/companion-words.ts'
import { askedSince, CLOSED, glassOf, READ_MS, readsFor, staysFor, THINKS_MS, told, type Glass, type Panel } from '../src/components/companion.ts'
import type { QuickTurn } from '../src/components/quick.ts'
import en from '../src/i18n/en/companion.ts'
import es from '../src/i18n/es/companion.ts'

const after = (...events: PanelEvent[]): Panel => events.reduce(told, CLOSED)
const turn = (t: Partial<QuickTurn> = {}): QuickTurn => ({ question: '', queued: false, answers: [], writing: false, working: false, more: false, ...t })
const thinking = turn({ working: true, line: { key: 't', text: 'Pensando', state: 'thinking' } })
const doing = (state: LineNow['state']) => turn({ working: true, line: { key: 's0', text: 'Abriendo el calendario', state, row: {} as LineNow['row'] } })
const step = doing('running')
const answer = (text: string, writing = false) => turn({ answers: [text], writing })
const see = (p: Panel, a: Partial<Parameters<typeof glassOf>[1]> = {}): Glass | undefined => glassOf(p, { mic: 'on', paused: false, waits: false, since: 60_000, silent: false, noted: false, ...a })
const open: PanelEvent = { open: true }
const said: PanelEvent = { said: 'Abre la agenda', id: 'r1', spoken: true }

test('her words are on the glass as she says them, and then until Faro does something with them', () => {
  assert.equal(see(after(open)), undefined)
  assert.equal(see(after(open, { hearing: true })), undefined, 'a sound is not a word')
  assert.deepEqual(see(after(open, { hearing: true }, { partial: 'Abre la' })), { kind: 'hers', text: 'Abre la' })
  const p = after(open, { partial: 'Abre la' }, said)
  assert.deepEqual(see(p, { since: 0 }), { kind: 'hers', text: 'Abre la agenda', said: true })
  assert.deepEqual(see(p, { since: READ_MS + 1, turn: thinking }), { kind: 'hers', text: 'Abre la agenda', said: true }, 'thinking alone says less than they do')
  assert.deepEqual(see(p, { since: THINKS_MS, turn: thinking }), { kind: 'work', line: thinking.line })
  assert.deepEqual(see(p, { since: READ_MS, turn: step }), { kind: 'work', line: step.line })
  const next = doing('thinking')
  assert.deepEqual(see(p, { since: READ_MS, turn: next }), { kind: 'work', line: next.line }, 'and it does not go back to them while it thinks of its next step')
  assert.deepEqual(see(p, { since: READ_MS, turn: answer('Es a las 10.') }), { kind: 'answer', text: 'Es a las 10.', writing: false })
})

test('what she corrects shows for a moment over the work it corrects; a cough leaves everything as it was', () => {
  const p = after(open, said, { hearing: true }, { partial: 'No, la de' })
  assert.deepEqual(see(p, { turn: step }), { kind: 'hers', text: 'No, la de' })
  assert.deepEqual(see(told(p, { hearing: false }), { turn: step }), { kind: 'work', line: step.line })
})

test('what did not get there is hers again, with why; a connection that comes back is not talked about', () => {
  const refused = after(open, said, { refused: 'Falta un modelo.', text: 'Abre la agenda' })
  assert.deepEqual(see(refused, { since: 0 }), { kind: 'say', say: 'refused', text: 'Falta un modelo.' })
  assert.equal(refused.back, 'Abre la agenda')
  assert.equal(told(refused, said).refused, undefined)
  const away = after(open, said, { away: true })
  assert.deepEqual(see(away, { since: 0 }), { kind: 'say', say: 'away' })
  assert.deepEqual(see(told(away, { away: false }), { since: 0 }), { kind: 'hers', text: 'Abre la agenda', said: true })
  assert.deepEqual(see(told(away, { away: true, text: 'Abre la agenda' })), { kind: 'say', say: 'kept' })
})

test('what it needs from her comes before what it does, and what has just happened before both', () => {
  const p = after(open, said)
  assert.deepEqual(see(p, { need: 'permission', turn: step }), { kind: 'permission' })
  assert.deepEqual(see(told(p, { stopped: true }), { turn: answer('A medias') }), { kind: 'say', say: 'stopped', text: undefined })
  assert.deepEqual(see(told(p, { stopped: false }), { turn: answer('Hecho.') }), { kind: 'answer', text: 'Hecho.', writing: false })
  assert.deepEqual(see(told(told(p, { stopped: true }), said), { since: 0 }), { kind: 'hers', text: 'Abre la agenda', said: true })
  assert.deepEqual(see(p, { turn: turn({ failed: 'No hay saldo.' }) }), { kind: 'say', say: 'failed', text: 'No hay saldo.' })
  assert.deepEqual(see(p, { paused: true, turn: answer('De antes.') }), { kind: 'say', say: 'paused' }, 'and nothing will be done while it is on hold')
})

test('a note about the microphone is read, and then covers nothing that Faro needs of her, does or answers', () => {
  const lost = { kind: 'say', say: 'lost', text: undefined }
  for (const note of [{ lost: true }, { deaf: 'failed' }, { deaf: 'idle' }] satisfies PanelEvent[]) {
    const p = after(open, said, note), noted = true
    assert.equal(see(p, { turn: step })?.kind, 'say', 'she corrected it, and was not heard')
    assert.deepEqual(see(p, { noted, turn: step }), { kind: 'work', line: step.line })
    for (const need of ['permission', 'question', 'handoff'] as const) assert.deepEqual(see(p, { noted, need, turn: step }), { kind: need })
    assert.deepEqual(see(p, { noted, waits: true, turn: answer('Es a las 10.') }), { kind: 'permission' })
    assert.deepEqual(see(p, { noted, turn: turn({ failed: 'No hay saldo.' }) }), { kind: 'say', say: 'failed', text: 'No hay saldo.' })
    assert.deepEqual(see(p, { noted, turn: answer('Hecho.') }), { kind: 'answer', text: 'Hecho.', writing: false })
    assert.deepEqual(see(p, { paused: true }), { kind: 'say', say: 'paused' })
    assert.deepEqual(see(told(p, { eyes: 'ask', to: 'Cloud' }), { noted }), { kind: 'eyes', to: 'Cloud' })
  }
  const p = after(open, said, { lost: true })
  assert.deepEqual(see(p, { noted: true, covered: 'De antes.', turn: answer('De antes.') }), lost, 'an answer she had already is no answer to what was lost')
  assert.deepEqual(see(told(p, { stopped: true }), { noted: true, turn: step }), { kind: 'say', say: 'stopped', text: undefined })
})

test('leave for a step gives way to what she says next, and comes back once there has been time to read its answer', () => {
  const p = after(open, said), then = answer('Es a las 10.')
  assert.deepEqual(see(p, { turn: step }), { kind: 'work', line: step.line })
  assert.deepEqual(see(p, { waits: true, turn: step }), { kind: 'work', line: step.line })
  assert.deepEqual(see(p, { turn: then }), { kind: 'answer', text: 'Es a las 10.', writing: false })
  assert.deepEqual(see(p, { waits: true, turn: then }), { kind: 'permission' })
  assert.deepEqual(see(after(open), { waits: true, silent: true }), { kind: 'permission' }, 'opened again, it is what there is to say')
  assert.ok(readsFor('Es a las 10.') < readsFor('Es a las 10. '.repeat(20)))
  assert.ok(readsFor('Es a las 10. ¿La cambio?') > readsFor('Es a las 10. '.repeat(20)), 'what it asks her is answered first')
  for (const text of ['Es a las 10.', '¿Lo mando?', 'Es a las 10. '.repeat(400)]) assert.ok(readsFor(text) < staysFor({ kind: 'answer', text, writing: false }, false)!, 'it does not go before')
  const at = (conversationId: string | null, createdAt: string) => ({ conversationId, createdAt })
  const asked = [at('c', '2026-12-22T10:00:01.200Z'), at('c', '2026-12-22T10:00:00.900Z'), at('other', '2026-12-22T10:00:02.000Z'), at(null, '2026-12-22T10:00:02.000Z')]
  assert.deepEqual(asked.filter(askedSince('c', '2026-12-22T10:00:01.000Z')), [asked[0]])
  assert.equal(asked.filter(askedSince('c', '')).length, 2, 'while her words have not been read, all of them count')
})

test('what this Mac does not let it do is said once there is nothing better to say', () => {
  const p = after(open, { chat: 'c', running: false, needs: 'accessibility' }, { eyes: 'denied' })
  assert.deepEqual(see(p), { kind: 'say', say: 'needs' })
  assert.deepEqual(see(p, { turn: answer('Hola.') }), { kind: 'answer', text: 'Hola.', writing: false })
  const can = told(p, { chat: 'c', running: false })
  assert.deepEqual(see(can, { mic: 'denied' }), { kind: 'say', say: 'denied' })
  assert.deepEqual(see(can), { kind: 'say', say: 'blind' })
  assert.deepEqual(see(told(can, { eyes: 'ask', to: 'Cloud' })), { kind: 'eyes', to: 'Cloud' })
  assert.equal(see(told(told(can, { eyes: 'ask', to: 'Cloud' }), { eyes: 'open' })), undefined)
  assert.deepEqual(see(after(open), { silent: true }), { kind: 'say', say: 'hint' })
  assert.equal(see(after(open), { silent: true, mic: 'off' }), undefined, 'it does not say it hears with the microphone closed')
})

test('opened again, nothing of the time before is left on it', () => {
  const p = after(open, said, { stopped: true }, { open: false })
  assert.deepEqual(told(p, open), { ...CLOSED, open: true })
})

test('it stays while there is something to wait for, longer where she reads or follows a guide, and never for good', () => {
  assert.equal(staysFor({ kind: 'hers', text: 'Abre' }, false), undefined)
  assert.equal(staysFor({ kind: 'work', line: step.line! }, false), undefined)
  const short = staysFor({ kind: 'answer', text: 'Hecho.', writing: false }, false)!
  assert.ok(short < staysFor({ kind: 'answer', text: 'Hecho. '.repeat(40), writing: false }, false)!)
  assert.ok(short < staysFor({ kind: 'answer', text: '¿Lo mando?', writing: false }, false)!)
  assert.ok(staysFor({ kind: 'answer', text: 'Hecho.', writing: false }, true)! > 120_000)
  assert.ok(staysFor({ kind: 'say', say: 'stopped' }, false)! < staysFor(undefined, false)!)
  assert.ok(staysFor({ kind: 'permission' }, false)! < Infinity)
})

test('it asks her something only when that is how it ends', () => {
  assert.ok(!asksHer('¿Ves el menú Formato? Está ahí.'))
  assert.ok(asksHer('Son tres. ¿Los borro?'))
  assert.ok(asksHer('¿Lo mando **ya?**'))
})

test('the panel’s words exist in both languages, key for key, and it says all of them', () => {
  // `companion.light` is an event of the base's, and not something it says.
  const view = readFileSync(new URL('../src/views/Companion.tsx', import.meta.url), 'utf8').replaceAll("'companion.light'", '')
  assert.deepEqual(Object.keys(en).sort(), Object.keys(es).sort())
  for (const [, key] of view.matchAll(/'companion\.([A-Za-z]+)'/g)) assert.ok(key! in es, `companion.${key}`)
  for (const key of Object.keys(es)) assert.match(view, new RegExp(`'companion\\.${key}'`), `companion.${key} is not used`)
})
