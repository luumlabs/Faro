import { test } from 'node:test'
import assert from 'node:assert/strict'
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
    // The six seconds it is said for are a moment here.
    const later = globalThis.window.setTimeout
    globalThis.window.setTimeout = ((f: () => void, ms: number) => later(f, ms === 6000 ? 120 : ms)) as typeof later
    t.after(() => void (globalThis.window.setTimeout = later))
    const waiting = [ask()]
    const c = await openChat(t, talks(), { answer: base(waiting) })
    await c.tell(secret(c), kind.secret)
    assert.deepEqual([!!form(c), lines(c)], [false, [kind.said]])
    waiting[0] = ask()
    await c.hears({ type: kind.event, request: waiting[0] })
    assert.deepEqual([!!form(c), lines(c)], [true, [kind.said]], 'the form she is waited for in, whatever is said of the one before')
    await new Promise((r) => setTimeout(r, 120))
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
