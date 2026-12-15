import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as plain from '../../shared/plain-title.ts'
import * as listModule from '../src/chat/conversation-list.ts'
import * as concedido from '../src/ajustes/concedido.ts'
import * as steps from '../src/components/chat/steps.ts'

/*
 * What she opens comes out whole, at once (her words: on the iPhone «se demora en salir bien… se abren por partes»,
 * and going back «no sale bien»). The sheet «Conversaciones» draws its list in one change, «Faro» first; opened again,
 * it shows what it read last at once and puts what the Mac says now in its place in one change. A read on its way
 * never undoes a name she gave meanwhile, nor takes away the words that say one did not go. The real modules run;
 * only React and the network are stand-ins.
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

function all(node: any, test: (n: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const child of node) all(child, test, out)
    return out
  }
  if (test(node)) out.push(node)
  for (const child of [node.props?.children].flat(Infinity)) all(child, test, out)
  return out
}
const byClass = (tree: any, name: string) => all(tree, (n) => typeof n.props?.className === 'string' && n.props.className.split(' ').includes(name))
const text = (node: any): string => (node == null || typeof node === 'boolean' ? '' : typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(text).join('') : text(node.props?.children))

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

function sheetModule(client: () => object, state: { versions: { conversation: number } }) {
  const h = hooks()
  const { Sessions, sheetShownLast } = load('chat/Sessions.tsx', {
    react: h.react,
    'react-dom': { createPortal: (child: unknown) => child },
    '../api/store.ts': { useStore: (f: any) => f(state), api: client },
    '../api/failed.ts': { ownWords: (_e: unknown, key: string) => key },
    '../api/link.ts': { useLink: () => 'live' },
    '../i18n/index.ts': { t: (key: string) => key },
    '../fmt.ts': { ago: () => '' },
    './conversation-list.ts': listModule,
    '../ajustes/concedido.ts': concedido,
    '../components/chat/steps.ts': steps,
    '../components/inert.ts': { holdInertOutside: () => () => {} },
    '../../../shared/plain-title.ts': plain,
  }, { window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} }, document: { body: {}, activeElement: null } })
  const element = { focus() {}, querySelector: () => null, contains: () => true }
  const props = { agent: { id: 'agt', role: 'main' }, current: 'cnv_t', onOpen() {}, onNew() {}, onNewIncognito() {}, onDeleted() {}, onClose() {} }
  const draw = () => h.render(() => {
    const tree = Sessions(props)
    for (const n of all(tree, (x) => !!x.props?.ref)) n.props.ref.current ??= element
    return tree
  })
  return { draw, open: () => { h.fresh(); return draw() }, sheetShownLast }
}

const row = (id: string, title: string) => ({ id, agentId: 'agt', title, updatedAt: new Date().toISOString() })
/** «Faro», her everyday conversation, as the Mac lists it (first, with `main`). */
const faro = () => ({ ...row('cnv_t', 'Faro'), main: true })

test('the sheet comes out whole: nothing before the Mac\'s answer, then «Faro» and the rest under it in one change', async () => {
  const list = later<object[]>()
  const client = { get: async () => list.promise }
  const state = { versions: { conversation: 0 } }
  const sheet = sheetModule(() => client, state)
  sheet.open()
  await settle()
  let drawn = sheet.draw()
  assert.equal(byClass(drawn, 'sheet-item').length, 0, 'no rows before the list')
  list.resolve([row('cnv_a', 'Cena del sábado'), faro(), row('cnv_b', 'Vuelo a Lisboa')])
  await settle()
  drawn = sheet.draw()
  assert.deepEqual(byClass(drawn, 'sheet-name').map(text), ['Faro', 'Cena del sábado', 'Vuelo a Lisboa'], '«Faro» first, all in the same change')
  assert.equal(byClass(drawn, 'is-main').length, 1)
})

test('opened again, the sheet shows what it read last at once, and what the Mac says now goes in its place', async () => {
  let title = 'Cena del sábado'
  const rowsNow = later<object[]>()
  let calls = 0
  const client = {
    get: async () => (++calls === 1 ? [faro(), row('cnv_a', title)] : rowsNow.promise),
  }
  const sheet = sheetModule(() => client, { versions: { conversation: 0 } })
  sheet.open()
  await settle()
  assert.deepEqual(byClass(sheet.draw(), 'sheet-name').map(text), ['Faro', 'Cena del sábado'])
  // Closed and opened again: whole on its first frame, before any answer.
  title = 'Cena con Ana'
  const first = sheet.open()
  assert.deepEqual(byClass(first, 'sheet-name').map(text), ['Faro', 'Cena del sábado'], 'what it read last, at once')
  rowsNow.resolve([faro(), row('cnv_a', title)])
  await settle()
  assert.deepEqual(byClass(sheet.draw(), 'sheet-name').map(text), ['Faro', 'Cena con Ana'], 'and what the Mac says now')
})

test('what one base said is never drawn for another', async () => {
  const base = (title: string) => ({ get: async () => [faro(), row('cnv_a', title)] })
  const one = base('Del primer Mac')
  const other = { get: () => new Promise(() => {}) }
  let current: object = one
  const sheet = sheetModule(() => current, { versions: { conversation: 0 } })
  sheet.open()
  await settle()
  assert.deepEqual(byClass(sheet.draw(), 'sheet-name').map(text), ['Faro', 'Del primer Mac'])
  current = other
  assert.equal(sheet.sheetShownLast('agt'), undefined)
  assert.equal(byClass(sheet.open(), 'sheet-name').length, 0, 'nothing of the first base while the second is read')
})

test('a read on its way when she renames a conversation does not undo the name; one that lands after a name that did not go leaves the words that say so', async () => {
  const state = { versions: { conversation: 0 } }
  let next: ReturnType<typeof later<object[]>> | null = null
  let patch: (url: string, body: any) => Promise<any> = async (_url, body) => ({ id: 'cnv_a', title: body.title })
  const client = {
    get: async () => (next ? next.promise : [faro(), row('cnv_a', 'Cena')]),
    patch: (url: string, body: any) => patch(url, body),
  }
  const sheet = sheetModule(() => client, state)
  sheet.open()
  await settle()
  let drawn = sheet.draw()
  assert.deepEqual(byClass(drawn, 'sheet-name').map(text), ['Faro', 'Cena'])
  // «Faro» keeps its name: the first pencil is the other one's.
  assert.equal(byClass(drawn, 'sheet-ren').length, 1)
  // Something changed on the Mac: the sheet asks again, and the answer is slow.
  next = later<object[]>()
  state.versions.conversation++
  sheet.draw()
  // Meanwhile she names it.
  byClass(sheet.draw(), 'sheet-ren')[0].props.onClick()
  drawn = sheet.draw()
  byClass(drawn, 'sheet-rename-box')[0].props.onChange({ target: { value: 'Cena del sábado' } })
  drawn = sheet.draw()
  all(drawn, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await settle()
  // The slow answer was asked for before her name went: it still carries the old one.
  next.resolve([faro(), row('cnv_a', 'Cena')])
  await settle()
  assert.deepEqual(byClass(sheet.draw(), 'sheet-name').map(text), ['Faro', 'Cena del sábado'], 'her name stays')
  assert.deepEqual(sheet.sheetShownLast('agt').list.map((c: any) => c.title), ['Faro', 'Cena del sábado'], 'and is what the sheet opens with next')

  // A name that does not go: the words say so, and a read that lands after them does not take them away.
  next = later<object[]>()
  state.versions.conversation++
  sheet.draw()
  patch = async () => { throw new Error('offline') }
  byClass(sheet.draw(), 'sheet-ren')[0].props.onClick()
  drawn = sheet.draw()
  byClass(drawn, 'sheet-rename-box')[0].props.onChange({ target: { value: 'Cena con Ana' } })
  drawn = sheet.draw()
  all(drawn, (n) => n.type === 'form')[0].props.onSubmit({ preventDefault() {} })
  await settle()
  next.resolve([faro(), row('cnv_a', 'Cena del sábado')])
  await settle()
  drawn = sheet.draw()
  assert.ok(all(drawn, (n) => n.props?.role === 'alert').some((n) => text(n) === 'chat.noPudeRenombrarla'), 'the words that say it did not go stay')
  assert.equal(byClass(drawn, 'sheet-rename-box')[0]?.props.value, 'Cena con Ana', 'and what she typed')
})

test('a failed read of the list says so, and the next read that comes in takes those words away', async () => {
  const state = { versions: { conversation: 0 } }
  let fail = true
  const client = {
    get: async () => {
      if (fail) throw new Error('offline')
      return [faro(), row('cnv_a', 'Cena')]
    },
  }
  const sheet = sheetModule(() => client, state)
  sheet.open()
  await settle()
  assert.ok(all(sheet.draw(), (n) => n.props?.role === 'alert').some((n) => text(n) === 'chat.noPudeLasSesiones'))
  fail = false
  state.versions.conversation++
  sheet.draw()
  await settle()
  const drawn = sheet.draw()
  assert.equal(all(drawn, (n) => n.props?.role === 'alert').length, 0)
  assert.deepEqual(byClass(drawn, 'sheet-name').map(text), ['Faro', 'Cena'])
})

test('the chat opens what it knows of where she goes at once, never a blank page first', () => {
  const faro = readFileSync(new URL('../src/views/Faro.tsx', import.meta.url), 'utf8')
  // The row of the sheet she tapped, or the line of another one at work, is on screen in the same change as the tap:
  // each hands over what it knows of it.
  assert.match(faro, /setConversation\(\(c\) => \(conversationId && c\?\.id === conversationId \? c : ahead\)\)/)
  assert.equal(faro.match(/void open\(c\.agentId \|\| agent\.id, c\.id, c\)/g)?.length, 2)
  // An incognito one's words are read only once the base has said it is hers to open.
  assert.match(faro, /const words = ahead && !ahead\.incognito/)
  // The sheet is read ahead when her finger lands, and once the conversation settles.
  assert.match(faro, /onPointerDown=\{\(\) => !sheet && readSheetAhead\(agent, getState\(\)\.versions\.conversation \?\? 0\)\}/)
})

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

  for (const path of ['/api/vault', '/api/vault/uses?item=SYNTHETIC&limit=20', '/api/ledger', '/api/ledger?since=1', '/api/pair/used']) assert.equal(keepsLast(path), false, path)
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
  assert.match(sheet, /readAhead\('\/api\/health\/parts'\)\s*\n\s*if \(platform !== 'desktop'\) readAhead\('\/api\/mac\/access'\)/)
  assert.match(sheet, /useLoad<\{ failing\?: HealthPart\[\] \}>\('\/api\/health\/parts'\)/)
  assert.match(readFileSync(new URL('../src/ajustes/Mac.tsx', import.meta.url), 'utf8'), /useLoad<RemoteMacAccess>\(platform === 'desktop' \? null : '\/api\/mac\/access'/)
})
