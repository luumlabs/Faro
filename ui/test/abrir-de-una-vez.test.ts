import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/*
 * What she opens comes out whole, at once (her words: on the iPhone «se demora en salir bien… se abren por partes»):
 * «Ajustes» opened again starts from what each list said last, and its first opening from what was read ahead, never
 * her vault nor her payments. The conversations' own sheet: hoja-de-conversaciones.test.ts. The real modules run; only
 * React and the network are stand-ins.
 */

function load(file: string, dependencies: Record<string, unknown>, globals: Record<string, unknown> = {}) {
  const module = { exports: {} as any }
  const code = transformSync(readFileSync(new URL('../src/' + file, import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  runInNewContext(code, { module, exports: module.exports, AbortController, Date, setTimeout, clearTimeout, Promise, require: (name: string) => (name === 'react/jsx-runtime' ? { jsx, jsxs: jsx } : dependencies[name] ?? {}), ...globals })
  return module.exports
}
const settle = () => new Promise<void>((resolve) => setImmediate(resolve))
const later = <T,>() => {
  let resolve!: (value: T) => void
  let reject!: (error: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}

/** A small React: state, refs, callbacks and effects that run again only when what they depend on changed. */
function hooks() {
  let slots: any[] = []
  let at = 0
  const effects: (() => void)[] = []
  const changed = (n: number, deps?: unknown[]) => !slots[n] || !deps || deps.some((v, i) => !Object.is(v, slots[n].deps[i]))
  const react = {
    Fragment: 'fragment',
    useState: (initial: unknown) => {
      const n = at++
      slots[n] ??= { value: typeof initial === 'function' ? (initial as () => unknown)() : initial }
      return [slots[n].value, (value: unknown) => { slots[n].value = typeof value === 'function' ? (value as (v: unknown) => unknown)(slots[n].value) : value }]
    },
    useRef: (value: unknown) => (slots[at++] ??= { current: value }),
    useCallback: (f: unknown, deps: unknown[]) => {
      const n = at++
      if (changed(n, deps)) slots[n] = { f, deps }
      return slots[n].f
    },
    useMemo: (f: () => unknown, deps: unknown[]) => {
      const n = at++
      if (changed(n, deps)) slots[n] = { value: f(), deps }
      return slots[n].value
    },
    useEffect: (f: () => unknown, deps?: unknown[]) => {
      const n = at++
      if (changed(n, deps)) {
        const before = slots[n]
        slots[n] = { deps, cleanup: undefined }
        effects.push(() => { before?.cleanup?.(); slots[n].cleanup = f() })
      }
    },
  }
  const render = <T,>(draw: () => T): T => {
    at = 0
    const out = draw()
    for (const effect of effects.splice(0)) effect()
    return out
  }
  /** A new mount: nothing of the last one's state. */
  const fresh = () => { slots = []; at = 0 }
  return { react, render, fresh }
}

test('Ajustes opened again starts whole from what each list said last, and the read on opening corrects it; her vault and her payments are never kept', async () => {
  const h = hooks()
  const replies = new Map<string, ReturnType<typeof later<any>>>()
  const server = () => ({ get: (path: string) => { const reply = later<any>(); replies.set(path, reply); return reply.promise }, on: () => () => undefined })
  let client: object = server()
  const state = { connectionEpoch: 1 }
  const { useLoad, keepsLast } = load('ajustes/acts.ts', {
    react: h.react,
    '../api/store.ts': { api: () => client, useStore: (f: any) => f(state), getState: () => state, setState: () => undefined },
    '../i18n/index.ts': { t: (key: string) => key, lang: () => 'es' },
    './logic.ts': { sentence: () => 'FAILED' },
  })
  const draw = () => ({ health: useLoad('/api/health/parts'), vault: useLoad('/api/vault', ['vault.updated']) })
  let seen = h.render(draw)
  assert.equal(seen.health.data, undefined, 'the very first opening has nothing to start from')
  replies.get('/api/health/parts')!.resolve({ failing: [{ id: 'mac' }] })
  replies.get('/api/vault')!.resolve([{ id: 'SYNTHETIC', label: 'SYNTHETIC' }])
  await settle()
  seen = h.render(draw)
  assert.deepEqual(seen.health.data, { failing: [{ id: 'mac' }] })
  assert.equal(seen.vault.data.length, 1)

  // Closed and opened again: whole at once, with what it said last; the read on opening corrects it in place.
  h.fresh()
  seen = h.render(draw)
  assert.deepEqual(seen.health.data, { failing: [{ id: 'mac' }] }, 'drawn whole from the first frame')
  assert.equal(seen.vault.data, undefined, 'the names in her vault live only while their screen is open')
  replies.get('/api/health/parts')!.resolve({ failing: [] })
  await settle()
  assert.deepEqual(h.render(draw).health.data, { failing: [] })

  // What one base said is never drawn for another.
  client = server()
  h.fresh()
  assert.equal(h.render(draw).health.data, undefined)

  for (const path of ['/api/vault', '/api/vault/uses?item=SYNTHETIC&limit=20', '/api/ledger', '/api/ledger?since=1', '/api/pair/used', '/api/agents/agt_1/browser']) assert.equal(keepsLast(path), false, path)
  for (const path of ['/api/health/parts', '/api/mac/access', '/api/devices', '/api/vaulted', '/api/providers/local/catalog']) assert.equal(keepsLast(path), true, path)
})

test('the first opening of Ajustes comes out whole too: what adds rows to its list is read once, when its file arrives', async () => {
  const h = hooks()
  const reads: string[] = []
  const replies = new Map<string, ReturnType<typeof later<any>>>()
  const client = { get: (path: string) => { reads.push(path); const reply = later<any>(); replies.set(path, reply); return reply.promise }, on: () => () => undefined }
  const state = { connectionEpoch: 1 }
  const { useLoad, readAhead } = load('ajustes/acts.ts', {
    react: h.react,
    '../api/store.ts': { api: () => client, useStore: (f: any) => f(state), getState: () => state, setState: () => undefined },
    '../i18n/index.ts': { t: (key: string) => key, lang: () => 'es' },
    './logic.ts': { sentence: () => 'FAILED' },
  })
  readAhead('/api/health/parts')
  readAhead('/api/vault')
  assert.deepEqual(reads, ['/api/health/parts'], 'her vault is never read ahead')
  replies.get('/api/health/parts')!.resolve({ failing: [{ id: 'mac' }] })
  await settle()
  readAhead('/api/health/parts')
  assert.equal(reads.length, 1, 'what is already known is not read again ahead')
  assert.deepEqual(h.render(() => useLoad('/api/health/parts')).data, { failing: [{ id: 'mac' }] }, 'the first opening draws it at once')
  assert.equal(reads.length, 2, 'and reads it again on opening, to correct it')

  // Read when the sheet's file arrives, and the very lists that add rows to it.
  const app = readFileSync(new URL('../src/App.tsx', import.meta.url), 'utf8')
  assert.match(app, /import\('\.\/views\/Ajustes\.tsx'\)\.then\(\(m\) => \(m\.readAjustesAhead\(\), m\.Ajustes\)\)/)
  const sheet = readFileSync(new URL('../src/views/Ajustes.tsx', import.meta.url), 'utf8')
  assert.match(sheet, /readAhead\('\/api\/health\/parts'\)\s*\n\s*if \(platform !== 'desktop'\) for \(const path of \['\/api\/mac\/access', '\/api\/mac\/update'\]\) readAhead\(path\)/)
  assert.match(sheet, /useLoad<\{ failing\?: HealthPart\[\] \}>\('\/api\/health\/parts', MENDS\)/)
  assert.match(readFileSync(new URL('../src/ajustes/Mac.tsx', import.meta.url), 'utf8'), /useLoad<RemoteMacAccess>\(platform === 'desktop' \? null : '\/api\/mac\/access'/)
})
