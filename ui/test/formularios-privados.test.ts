import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFormAnswer, readPrivateForm, type PrivateForm } from '../../shared/private-form.ts'
import { formFailure, formOutcome, formPending, newerForm } from '../src/components/chat/private-form.ts'
import { t as text } from '../src/i18n/index.ts'
import { AGENT, exchange, openChat, RELOAD_WAITS, type Talk } from './support/chat-page.ts'
import { typeInto, valueOf } from './support/fields.ts'

/*
 * What the three private forms of a conversation have in common (chat/Private.tsx `useRequests`): the account Faro
 * prepared, a model provider's key and the password of Proton's Bridge. The Mac holds what waits; the form comes when
 * it is asked for and leaves when it is answered, here or anywhere, and a secret does not outlast its request in the
 * field. The real chat over the real store, in a page. Invented people, sites and keys only.
 */

RELOAD_WAITS.splice(0, 2, 20, 40)

const FARO = 'cnv_faro'
const talks = (): Talk[] => [{ id: FARO, title: 'Faro', main: true, said: exchange('f', 4, { seq: 100 }) }]
const at = (ms: number) => new Date(Date.now() + ms).toISOString()

let opened = 0
/** Each kind: where the Mac keeps it, what its event is called, one of them, its secret, and how a save ends. */
const KINDS = {
  'an account': {
    path: '/api/vault/create-requests', event: 'vault.create.updated', field: 'password', secret: 'Gato2024',
    own: { agentId: AGENT.id, agentName: 'Faro', fields: { domain: 'cuadernia.example', username: 'marta@correo.example', authMethod: 'password' }, itemId: null },
    waits: (r: object[]) => r,
    saved: (request: object) => ({ vaultSaved: true, itemId: 'vlt_1', request: { ...request, status: 'saved', itemId: 'vlt_1' } }),
    said: text('chat.cuentaGuardada', { name: 'cuadernia.example' }), refused: text('chat.cuentaNoPude'),
  },
  'a provider’s key': {
    path: '/api/provider-key', event: 'provider.key.updated', field: 'apiKey', secret: `gsk_${'k7'.repeat(20)}`,
    own: { provider: 'groq', label: 'Groq' },
    waits: (r: object[]) => ({ request: r[0] ?? null }),
    saved: (request: object) => ({ saved: true, request: { ...request, status: 'saved' } }),
    said: text('chat.llaveGuardada', { name: 'Groq' }), refused: text('chat.llaveNoPude', { name: 'Groq' }),
  },
  'Proton’s password': {
    path: '/api/connectors/proton/key-request', event: 'proton.key.updated', field: 'password', secret: 'abcd-efgh-ijkl',
    own: { email: 'marta@correo.example' },
    waits: (r: object[]) => ({ request: r[0] ?? null }),
    saved: (request: object) => ({ saved: true, request: { ...request, status: 'saved' } }),
    said: text('chat.protonClaveGuardada'), refused: text('chat.protonClaveNoPude'),
  },
}

for (const [name, kind] of Object.entries(KINDS)) {
  const ask = () => ({ ...kind.own, id: `req_${++opened}`, conversationId: FARO, status: 'pending', token: '0f8fad5b-d9cb-469f-a165-70867728950e', createdAt: at(opened), updatedAt: at(opened), expiresAt: at(3_600_000) })
  type Chat = Awaited<ReturnType<typeof openChat>>
  const form = (c: Chat) => c.$$('form.private').at(-1)
  const secret = (c: Chat) => form(c)!.querySelectorAll('input').find((i) => i.getAttribute('name') === kind.field)!
  const lines = (c: Chat) => c.$$('.private-line').map(c.words)
  /** A base with these waiting in it; `save`: how it answers one. */
  const base = (waiting: object[], save: (request: object) => unknown = kind.saved) => (method: string, path: string) => {
    if (method === 'GET' && path.startsWith(`${kind.path}?conversation=${FARO}`)) return kind.waits(waiting)
    if (method === 'POST' && path.startsWith(kind.path) && path.endsWith('/save')) return save(waiting[0]!)
    return undefined
  }

  test(`${name}: once saved, the next one Faro asks for shows its form, and what was said of the first leaves by itself`, async (t) => {
    // The six seconds it is said for pass when the test says so.
    const { setTimeout: later, clearTimeout: drop } = globalThis.window
    const held = new Map<unknown, () => void>()
    globalThis.window.setTimeout = ((f: () => void, ms: number) => (ms === 6000 ? held.set(f, f) && f : later(f, ms))) as typeof later
    globalThis.window.clearTimeout = ((id: Parameters<typeof drop>[0]) => void (held.delete(id) || drop(id))) as typeof drop
    t.after(() => void Object.assign(globalThis.window, { setTimeout: later, clearTimeout: drop }))
    const waiting = [ask()]
    const c = await openChat(t, talks(), { answer: base(waiting) })
    await c.tell(secret(c), kind.secret)
    assert.deepEqual([!!form(c), lines(c)], [false, [kind.said]])
    waiting[0] = ask()
    await c.hears({ type: kind.event, request: waiting[0] })
    assert.deepEqual([!!form(c), lines(c)], [true, [kind.said]], 'the form she is waited for in, whatever is said of the one before')
    for (const over of [...held.values()]) over()
    await new Promise((r) => setTimeout(r, 20))
    assert.deepEqual([!!form(c), lines(c)], [true, []])
  })

  test(`${name}: what was said of it goes with her next message`, async (t) => {
    const c = await openChat(t, talks(), { answer: base([ask()]) })
    await c.tell(secret(c), kind.secret)
    assert.deepEqual(lines(c), [kind.said])
    await c.arrives(FARO, { id: 'f_gracias', seq: 900, role: 'user', content: 'Gracias', createdAt: at(0) })
    assert.deepEqual(lines(c), [])
  })

  test(`${name}: a save that does not get there says so, and leaves no secret in its field`, async (t) => {
    const c = await openChat(t, talks(), { answer: base([ask()], () => { throw Object.assign(new Error(`no sirve ${kind.secret}`), { status: 500 }) }) })
    await c.tell(secret(c), kind.secret)
    assert.equal(c.words(c.$('.private-card [role="alert"]')), kind.refused)
    assert.deepEqual([valueOf(secret(c)), c.says(kind.secret)], ['', false])
  })

  test(`${name}: a form that could not be read comes by itself, as soon as it can be`, async (t) => {
    let fails = 2
    const waiting = [ask()]
    const c = await openChat(t, talks(), { answer: (method, path) => {
      if (method === 'GET' && path.startsWith(kind.path) && fails-- > 0) throw new TypeError('Load failed')
      return base(waiting)(method, path)
    } })
    await new Promise((r) => setTimeout(r, 100))
    assert.equal(!!form(c), true)
    assert.equal(c.$$('.private-line').length, 0)
  })

  test(`${name}: one answered somewhere else while the link was gone is not asked for again`, async (t) => {
    const waiting = [ask()]
    const c = await openChat(t, talks(), { answer: base(waiting) })
    typeInto(secret(c), kind.secret)
    await c.away(() => void waiting.pop())
    assert.equal(!!form(c), false)
  })
}

test('the form for a key: the server’s request, of this conversation, and one that closed does not open again', () => {
  const on = (ms: number) => new Date(Date.UTC(2026, 10, 11) + ms).toISOString()
  const now = Date.parse(on(1000))
  const request = (patch: Partial<PrivateForm> = {}): PrivateForm => ({ id: 'req_1', conversationId: FARO, status: 'pending', token: '0f8fad5b-d9cb-469f-a165-70867728950e', createdAt: on(0), updatedAt: on(0), expiresAt: on(3_600_000), ...patch })
  const shown = (current: PrivateForm | undefined, next: PrivateForm | undefined) => newerForm(current, next, FARO)
  assert.equal(shown(undefined, request())?.id, 'req_1')
  assert.equal(shown(undefined, request({ conversationId: 'cnv_2' })), undefined, 'another conversation’s form is not shown here')
  assert.equal(shown(undefined, undefined), undefined)
  const saved = request({ status: 'saved', updatedAt: on(5000) })
  assert.equal(shown(saved, request({ updatedAt: on(9000) })), saved, 'a late «pending» does not reopen it')
  assert.equal(shown(request({ updatedAt: on(9000) }), request({ status: 'cancelled', updatedAt: on(2000) }))?.status, 'pending', 'an older word about it is not news')
  assert.equal(shown(saved, request({ id: 'req_2', updatedAt: on(100) }))?.id, 'req_2', 'a new form Faro opened takes its place')
  assert.equal(shown(request({ id: 'req_2', createdAt: on(100) }), request())?.id, 'req_2', 'and an answer that still speaks of the one before does not bring it back')
  assert.equal(formPending(request(), FARO, now), true)
  assert.equal(formPending(request(), 'cnv_2', now), false)
  for (const status of ['saved', 'cancelled', 'expired'] as const) assert.equal(formPending(request({ status }), FARO, now), false)
  assert.equal(formPending(request(), FARO, Date.parse(on(3_600_001))), false, 'past its time on this clock')
  assert.equal(formPending(undefined, FARO, now), false)
  // How a save ended: «saved» only for the very form she filled in; anything else the server said is «no pude».
  const ended = (answer: unknown) => formOutcome(readFormAnswer(answer, request(), readPrivateForm, ['wrong']))
  assert.equal(ended({ saved: true, request: request({ status: 'saved' }) }), 'saved')
  assert.equal(ended({ saved: false, problem: 'wrong', detail: 'abcd-efgh' }), 'wrong')
  const another = '1f8fad5b-d9cb-469f-a165-70867728950e'
  for (const answer of [null, { saved: true }, { saved: false, problem: 'otra' }, ...[{}, { status: 'saved', id: 'req_2' }, { status: 'saved', token: another }, { status: 'saved', conversationId: 'cnv_2' }].map((x) => ({ saved: true, request: request(x as Partial<PrivateForm>) }))]) assert.equal(ended(answer), 'failed', JSON.stringify(answer))
  assert.deepEqual([422, 400, 409, 404, 403, 502, undefined].map((status) => formFailure(status)), ['missing', 'missing', 'gone', 'gone', 'gone', 'failed', 'failed'])
  assert.equal(formFailure(403, 'FaceIdError'), 'unproven', 'Face ID cancelled: nothing was sent')
})
