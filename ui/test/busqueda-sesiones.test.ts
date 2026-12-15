import { test } from 'node:test'
import assert from 'node:assert/strict'
import { load } from './support/isolated.ts'
import * as reads from '../src/api/read-limit.ts'
import { LiveWatches } from '../src/api/live-watch.ts'
import { MediaCache } from '../src/api/media-cache.ts'
import * as listModule from '../src/chat/conversation-list.ts'
import * as concedido from '../src/ajustes/concedido.ts'
import * as steps from '../src/components/chat/steps.ts'
import * as plain from '../../shared/plain-title.ts'

function later<T>() {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))

test('C105: the actual client forwards caller cancellation and releases its listener after a complete read', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const started = later<AbortSignal>()
  let pending = true
  const { FaroClient } = load('api/client.ts', {
    './platform': { endpointUrl: (e: any, path: string) => e.baseUrl + path },
    './live-watch': { LiveWatches }, './media-cache': { MediaCache }, './read-limit': reads,
  }, {
    fetch: async (_url: string, options: RequestInit) => {
      const signal = options.signal!
      started.resolve(signal)
      if (!pending) return Response.json([])
      return new Promise((_resolve, reject) => {
        const stop = () => reject(signal.reason)
        if (signal.aborted) stop()
        else signal.addEventListener('abort', stop, { once: true })
      })
    },
  })
  const client = new FaroClient({ baseUrl: 'https://fixture.invalid', token: 'synthetic' })
  const cancelled = new AbortController()
  const old = client.get('/api/agents/fixture/conversations?q=old', cancelled.signal)
  const rejecting = assert.rejects(old, { name: 'AbortError' })
  const transported = await started.promise
  cancelled.abort()
  assert.equal(transported.aborted, true)
  await rejecting
  pending = false
  const done = new AbortController()
  let attached = 0, removed = 0
  const add = done.signal.addEventListener.bind(done.signal)
  const remove = done.signal.removeEventListener.bind(done.signal)
  done.signal.addEventListener = ((...args: Parameters<typeof add>) => { attached++; add(...args) }) as typeof add
  done.signal.removeEventListener = ((...args: Parameters<typeof remove>) => { removed++; remove(...args) }) as typeof remove
  assert.equal((await client.get('/api/agents/fixture/conversations?q=new', done.signal)).length, 0)
  assert.equal(attached, 1)
  assert.equal(removed, 1, 'completed requests do not keep caller abort listeners')
})

test('C105: the actual Sessions search aborts its predecessor on changed words, clearing and unmount', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slots: any[] = []
  const effects: (() => void)[] = []
  let at = 0
  const react = {
    useCallback: (f: unknown) => f,
    useRef: (value: unknown) => (slots[at++] ??= { current: value }),
    useState: (initial: unknown) => {
      const n = at++
      slots[n] ??= { value: initial }
      return [slots[n].value, (value: unknown) => { slots[n].value = value }]
    },
    useEffect: (f: () => unknown, deps: unknown[]) => {
      const n = at++
      if (!slots[n] || deps.some((v, i) => !Object.is(v, slots[n].deps[i]))) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: f() } })
    },
  }
  const requests: { q: string; signal?: AbortSignal; answer: ReturnType<typeof later<any>> }[] = []
  const state = { agents: [], versions: { conversation: 0 } }
  const { Sessions } = load('chat/Sessions.tsx', {
    react, 'react-dom': { createPortal: (child: unknown) => child },
    '../api/store.ts': { useStore: (f: any) => f(state), api: () => ({ get: (url: string, signal?: AbortSignal) => {
      const q = new URL(url, 'https://fixture.invalid').searchParams.get('q')
      if (!q) return Promise.resolve(Array.from({ length: 7 }, (_, i) => ({ id: String(i), title: 'Synthetic', updatedAt: new Date().toISOString() })))
      const answer = later<any>()
      requests.push({ q, signal, answer })
      return answer.promise
    } }) },
    '../api/failed.ts': { ownWords: () => 'failed' }, '../api/link.ts': { useLink: () => 'live' }, '../i18n/index.ts': { t: (key: string) => key }, '../fmt.ts': { ago: () => '' }, './conversation-list.ts': listModule, '../ajustes/concedido.ts': concedido, '../components/chat/steps.ts': steps,
  }, { window: { setTimeout }, document: { body: {} } })
  const props = { agent: { id: 'agt_fixture' }, current: undefined, onClose() {} }
  const draw = () => {
    at = 0
    const tree = Sessions(props)
    for (const effect of effects.splice(0)) effect()
    return tree
  }
  const find = (node: any, kind: string): any => {
    if (!node || typeof node !== 'object') return undefined
    if (node.type === kind) return node
    for (const child of [node.props?.children].flat(Infinity)) {
      const match = find(child, kind)
      if (match) return match
    }
  }
  const type = (q: string) => { find(draw(), 'input').props.onChange({ target: { value: q } }); draw() }
  const unmount = () => slots.forEach((s) => s?.cleanup?.())
  try {
    draw(); await settle()
    type('old'); t.mock.timers.tick(250)
    assert.ok(requests[0]!.signal)
    assert.equal(requests[0]!.signal!.aborted, false)
    type('new')
    assert.equal(requests[0]!.signal!.aborted, true, 'do not wait for the next debounce before cancelling old work')
    t.mock.timers.tick(250)
    assert.equal(requests[1]!.q, 'new')
    requests[0]!.answer.resolve([{ id: 'stale' }]); await settle()
    type('')
    assert.equal(requests[1]!.signal!.aborted, true)
    type('last'); t.mock.timers.tick(250)
    unmount()
    assert.equal(requests[2]!.signal!.aborted, true)
  } finally { unmount() }
})

test('a search finds «Faro» like any other conversation: listed with the line that has her words, left out when they are not there', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] })
  const slots: any[] = []
  const effects: (() => void)[] = []
  let at = 0
  const react = {
    useCallback: (f: unknown) => f,
    useRef: (value: unknown) => (slots[at++] ??= { current: value }),
    useState: (initial: unknown) => {
      const n = at++
      slots[n] ??= { value: typeof initial === 'function' ? initial() : initial }
      return [slots[n].value, (value: unknown) => { slots[n].value = value }]
    },
    useEffect: (f: () => unknown, deps: unknown[]) => {
      const n = at++
      if (!slots[n] || deps.some((v, i) => !Object.is(v, slots[n].deps[i]))) effects.push(() => { slots[n]?.cleanup?.(); slots[n] = { deps, cleanup: f() } })
    },
  }
  const updatedAt = new Date().toISOString()
  // Invented conversations: «Faro», and seven others of hers.
  const conversations = [
    { id: 'viaje', title: 'El viaje', updatedAt },
    { id: 'faro', title: 'Faro', updatedAt, main: true },
    { id: 'taller', title: 'El taller', updatedAt },
    ...Array.from({ length: 5 }, (_, i) => ({ id: `otra-${i}`, title: `Otra ${i}`, updatedAt })),
  ]
  const answers: Record<string, unknown[]> = {
    volcan: [{ ...conversations[1], match: 'subir al volcán pide un permiso', matchId: 'msg_1' }, { ...conversations[0], match: 'el volcán en marzo', matchId: 'msg_2' }],
    torno: [{ ...conversations[2], match: 'clase de torno los jueves' }],
  }
  const state = { agents: [], versions: { conversation: 0 } }
  const late = later<unknown[]>()
  const passages: AbortSignal[] = []
  const { Sessions } = load('chat/Sessions.tsx', {
    react, 'react-dom': { createPortal: (child: unknown) => child },
    '../api/store.ts': { useStore: (f: any) => f(state), api: () => ({ get: (url: string, signal: AbortSignal) => {
      if (url.includes('/passage/')) {
        passages.push(signal)
        if (url.includes('/viaje/passage/msg_2')) return late.promise
        assert.match(url, /\/faro\/passage\/msg_1\?q=volcan$/)
        return Promise.resolve([{ role: 'user', hit: true, text: '🌅 ¿El volcán está abierto?' }])
      }
      const q = new URL(url, 'https://fixture.invalid').searchParams.get('q')
      return Promise.resolve(q ? answers[q] ?? [] : conversations)
    } }) },
    '../api/failed.ts': { ownWords: () => 'failed' }, '../api/link.ts': { useLink: () => 'live' }, '../i18n/index.ts': { t: (key: string) => key }, '../fmt.ts': { ago: () => '' },
    './conversation-list.ts': listModule, '../ajustes/concedido.ts': concedido, '../components/chat/steps.ts': steps, '../../../shared/plain-title.ts': plain,
  }, { window: { setTimeout }, document: { body: {} } })
  const props = { agent: { id: 'agt_fixture', role: 'main' }, current: undefined, onClose() {} }
  const draw = () => {
    at = 0
    const tree = Sessions(props)
    for (const effect of effects.splice(0)) effect()
    return tree
  }
  const all = (node: any, is: (node: any) => boolean, into: any[] = []): any[] => {
    if (!node || typeof node !== 'object') return into
    if (is(node)) into.push(node)
    for (const child of [node.props?.children].flat(Infinity)) all(child, is, into)
    return into
  }
  const words = (node: any): string => typeof node === 'string' ? node : !node || typeof node !== 'object' ? '' : [node.props?.children].flat(Infinity).map(words).join('')
  const rows = () => all(draw(), (n) => typeof n.props?.className === 'string' && n.props.className.startsWith('sheet-row')).map(words)
  const search = async (q: string) => {
    all(draw(), (n) => n.type === 'input')[0].props.onChange({ target: { value: q } })
    draw()
    t.mock.timers.tick(250)
    await settle()
  }
  const unmount = () => slots.forEach((s) => s?.cleanup?.())
  try {
    draw(); await settle()
    // Without a search «Faro» is the first row, with what it is; the others under it, in the Mac's order.
    assert.equal(rows().length, 8)
    assert.match(rows()[0]!, /Faro.*chat\.tuConversacion/)
    assert.match(rows()[1]!, /El viaje/)
    // Her words are in «Faro» and in another one: both are listed, each with the line that has them, in the Mac's order.
    await search('volcan')
    assert.equal(rows().length, 2)
    assert.match(rows()[0]!, /Faro.*subir al volcán pide un permiso/)
    assert.match(rows()[1]!, /El viaje.*el volcán en marzo/)
    const peek = (i: number) => all(draw(), n => n.props?.className === 'sheet-peek')[i].props.onClick()
    assert.equal(passages.length, 0, 'the surrounding exchange is only read on demand')
    peek(0); draw(); await settle()
    const marks = () => all(draw(), n => n.type === 'mark').map(words)
    assert.deepEqual(marks(), ['volcán', 'volcán', 'volcán'])
    peek(1); draw()
    assert.equal(passages[0]?.aborted, true)
    assert.deepEqual(marks(), ['volcán', 'volcán'])
    all(draw(), n => n.type === 'input')[0].props.onChange({ target: { value: 'torno' } })
    assert.equal(rows().length, 0, 'an old result cannot be selected during the debounce')
    assert.equal(passages[1]?.aborted, true)
    late.resolve([{ role: 'assistant', hit: true, text: 'obsolete' }]); await settle()
    assert.doesNotMatch(words(draw()), /obsolete/)
    // Only in another: «Faro» is not a result, so it is not shown as one.
    await search('torno')
    assert.equal(rows().length, 1)
    assert.match(rows()[0]!, /El taller/)
    // Nothing has them: the sheet says so.
    await search('nada')
    assert.equal(rows().length, 0)
    assert.ok(all(draw(), (n) => n.props?.['aria-live'] === 'polite').some((n) => words(n).includes('chat.nadaCon')))
  } finally { unmount() }
})
