// The live activity line, its expanded receipts and the status words read by assistive technology.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as work from '../src/components/chat/work.ts'
import * as steps from '../src/components/chat/steps.ts'
import * as stepKindModule from '../src/components/chat/step-kind.ts'
import * as actionArt from '../src/components/chat/action-art.ts'
import { readStretch } from '../src/components/chat/thread.ts'
import * as motion from '../src/components/explore/motion.ts'
import { t as say, tIn, type Key, type Lang, type Params } from '../src/i18n/index.ts'
import type { TaskProgress } from '../../shared/task-progress.ts'
import * as taskProgress from '../../shared/task-progress.ts'

const SINCE = 1_000_000
let now = SINCE
let opened = false
let progress: TaskProgress | undefined
let wording: Lang | undefined
let online = true
let paused = false
let syncing = false
/** Who runs the base (the store's host). */
let host: 'app' | 'server' = 'app'

function load() {
  const jsx = (type: unknown, props: any) => ({ type, props })
  const react = {
    memo: (f: unknown) => f,
    // Its steps open or folded, as the test says (the only state that starts false).
    useState: (value: unknown) => [value === false ? opened : value, () => {}],
    useContext: () => undefined,
    useId: () => 'work',
    useRef: (current: unknown) => ({ current }),
    useMemo: (f: () => unknown) => f(),
    useEffect: () => {},
    useLayoutEffect: () => {},
  }
  const dependencies: Record<string, unknown> = {
    '../../../shared/task-progress.ts': taskProgress,
    '../api/store.ts': { useStore: (f: any) => f({ approvals: [], runStarts: { c: SINCE }, taskProgress: { c: progress }, control: {}, macHeld: null, conn: online ? 'online' : 'offline', settings: { paused }, syncing, host }) },
    '../api/live-preview.ts': { turnSurface: () => undefined, windowShown: () => false },
    '../components/chat/live.ts': { takenSurface: () => undefined, turnLive: () => undefined },
    '../components/chat/turn.ts': { heardDone: () => '', noteLine: (s: string) => s },
    '../components/chat/work.ts': work,
    '../components/chat/steps.ts': { ...steps, pendingHandoff: () => undefined },
    '../components/chat/step-kind.ts': stepKindModule,
    '../components/chat/action-art.ts': actionArt,
    '../fmt.ts': { elapsed: (ms: number) => `${Math.round(ms / 1000)} s` },
    '../i18n/index.ts': { t: (key: Key, params?: Params) => wording ? tIn(wording, key, params) : params?.n !== undefined ? `${key}:${params.n}` : key },
    '../art/ActionArt.tsx': { ActionArt: (p: any) => ({ type: 'ActionArt', props: p }) },
    '../art/StepArt.tsx': { StepArt: (p: any) => ({ type: 'StepArt', props: p }) },
    '../ui/Icon.tsx': { Icon: (p: any) => ({ type: 'Icon', props: p }) },
    './follow.ts': { FollowContext: {} },
    './hooks.ts': { useNow: () => now, useSteady: (v: unknown) => v, useLiveShown: () => undefined },
    './Live.tsx': { LiveView: () => null },
  }
  const run = (file: string) => {
    const module = { exports: {} as any }
    const code = transformSync(readFileSync(new URL(`../src/chat/${file}`, import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
    runInNewContext(code, { module, exports: module.exports, require: (name: string) => (name === 'react' ? react : name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'Fragment' } : dependencies[name] ?? {}) })
    return module.exports
  }
  // The phrase itself, as it is with no page to move in: plain words (its wave and its changes: frase-de-trabajo.test.ts).
  dependencies['../components/explore/motion.ts'] = motion
  dependencies['./WorkPhrase.tsx'] = run('WorkPhrase.tsx')
  return run('WorkLine.tsx').WorkLine as (props: any) => any
}
const WorkLine = load()

/** The tree with every component of the line drawn out (its art stays a marker). */
function deep(node: any): any {
  if (Array.isArray(node)) return node.map(deep)
  if (!node || typeof node !== 'object') return node
  if (typeof node.type === 'function') return deep(node.type(node.props))
  return { ...node, props: { ...node.props, children: deep(node.props?.children) } }
}
function every(node: any, pick: (n: any) => boolean, out: any[] = []): any[] {
  if (Array.isArray(node)) node.forEach((n) => every(n, pick, out))
  else if (node && typeof node === 'object') {
    if (pick(node)) out.push(node)
    every(node.props?.children, pick, out)
  }
  return out
}
const cls = (name: string) => (n: any) => typeof n.props?.className === 'string' && n.props.className.split(' ').includes(name)
const textOf = (node: any): string => (Array.isArray(node) ? node.map(textOf).join('') : node && typeof node === 'object' ? textOf(node.props?.children) : node === undefined || node === null || node === false ? '' : String(node))

let seq = 0
const at = new Date(SINCE).toISOString()
const call = (name: string, args: Record<string, unknown>) => ({ id: `m${++seq}`, seq, conversationId: 'c', role: 'assistant', content: '', reasoning: '', source: 'agent', hidden: false, createdAt: at, toolCalls: [{ id: `k${seq}`, name, arguments: JSON.stringify(args) }] })
const result = (of: any, content: string, over: Record<string, unknown> = {}) => ({ id: `m${++seq}`, seq, conversationId: 'c', role: 'tool', content, reasoning: '', source: 'tool', hidden: false, createdAt: at, toolCallId: of.toolCalls[0].id, toolName: of.toolCalls[0].name, ...over })
const draw = (messages: any[], live: boolean, answer = '') => deep(WorkLine({ conversationId: 'c', view: readStretch({ messages } as any, 'c', { live, draft: live ? { text: answer, tools: [] } : undefined }), live, isLast: true, names: new Map() }))

const lineOf = (tree: any) => every(tree, n => cls('work-line')(n) || cls('work-static')(n))

test('while it works, the line is its painted mark and the words alone; a screen reader also hears the state', () => {
  now = SINCE + 4_000
  const search = call('web_search', { query: 'faros visitables' })
  const page = call('web_fetch', { url: 'https://revistaatlas.example/faros' })
  const tree = draw([search, result(search, '- Faros — https://revistaatlas.example/faros'), page], true)
  // Nothing piles up: no line for each step done, no list under it.
  assert.equal(every(tree, cls('ws')).length, 0)
  const lines = lineOf(tree)
  assert.equal(lines.length, 1)
  const [line] = lines
  const mark = every(line, cls('work-mark'))[0]
  assert.deepEqual(every(mark, (n) => n.type === 'ActionArt').map((n: any) => n.props.kind), ['read'])
  // The words alone while it works (the person asked for them so): no state, note, count or clock after them.
  assert.equal(every(line, cls('work-meta')).length, 0)
  assert.match(textOf(line), /revistaatlas\.example/)
  assert.match(textOf(every(tree, (n) => n.props?.role === 'status')[0]), /chat\.actividadEnCurso/)
  // One phrase: its drawing, its words and what goes with them, and the way to open it last, outside the words.
  assert.equal(every(line, cls('work-title')).length, 1)
  assert.equal(line.props.children.props.children.at(-1).type, 'Icon')
  assert.equal(every(every(line, cls('work-text'))[0], (n) => n.type === 'Icon').length, 0)
  assert.equal(every(line, (n) => n.type === 'StepArt' || (n.type === 'Icon' && n.props.name === 'check')).length, 0)
  // A screen reader hears the step too.
  assert.match(textOf(every(tree, (n) => n.props?.role === 'status')[0]), /revistaatlas\.example/)
  assert.equal(every(tree, n => n.props?.id === line.props['aria-controls'])[0].props.hidden, true)
})

test('between steps, the words and the drawing of the last one stay; the lighthouse is for when it only thinks', () => {
  const search = call('web_search', { query: 'faros visitables' })
  now = SINCE + 3_000
  const after = draw([search, result(search, '- Faros — https://revistaatlas.example/faros')], true)
  assert.equal(every(after, cls('ws')).length, 0)
  const [line] = lineOf(after)
  assert.ok(line)
  assert.equal(textOf(every(line, cls('work-title'))[0]), 'Buscando «faros visitables»')
  assert.deepEqual(every(line, (n) => n.type === 'ActionArt').map((n: any) => n.props.kind), ['look'])
  now = SINCE + 500
  assert.equal(lineOf(draw([], true))[0].type, 'div', 'an empty drawer is not an action')
  assert.equal(textOf(every(lineOf(draw([], true))[0], cls('work-title'))[0]), say('chat.leyendoTuMensaje'))
  now = SINCE + 3_000
  assert.equal(textOf(every(lineOf(draw([], true))[0], cls('work-title'))[0]), say('chat.pensando'))
  assert.deepEqual(every(lineOf(draw([], true))[0], (n) => n.type === 'ActionArt').map((n: any) => n.props.kind), ['think'])
})

test('a long task is still one line: the words alone while it works, how many steps once it is done', () => {
  now = SINCE + 4_000
  const messages: any[] = []
  for (const q of ['a', 'b', 'c', 'd', 'e', 'f']) {
    const c = call(q === 'c' ? 'memory_search' : 'web_search', { query: `faro ${q}` })
    messages.push(c, result(c, 'ok'))
    const p = call('web_fetch', { url: `https://${q}.example/x` })
    messages.push(p, result(p, `# ${q}\nhttps://${q}.example/x\n\ntexto`))
  }
  messages.push(call('web_fetch', { url: 'https://g.example/x' }))
  const tree = draw(messages, true)
  assert.equal(every(tree, cls('ws')).length, 0)
  const [line] = lineOf(tree)
  assert.match(textOf(line), /g\.example/)
  assert.doesNotMatch(textOf(line), /chat\.nPasos|pasos/)
  const last = messages.at(-1)
  const [done] = lineOf(draw([...messages, result(last, '# g\nhttps://g.example/x\n\ntexto')], false))
  assert.match(textOf(done), /chat\.nPasos:13/)
})

test('completed work with a failed step names the issue on the closed line', () => {
  const search = call('web_search', { query: 'faros visitables' })
  const save = call('shell_run', { command: 'cp faros.md ~/Documentos' })
  const tree = draw([search, result(search, '- Faros — https://revistaatlas.example/faros'), save, result(save, 'Error: Falta «efecto»: di qué hace de verdad este paso.')], false)
  assert.equal(every(tree, cls('ws')).length, 0, 'no step under the line')
  const [line] = lineOf(tree)
  assert.equal(every(line, n => n.type === 'StepArt').length, 1)
  // The words say it («… y un paso no salió»); «Con incidencias» beside them would only repeat it, so only a screen
  // reader hears the state.
  assert.match(textOf(line), new RegExp(say('chat.sumPasosNoSalieron', { n: 1 })))
  assert.equal(textOf(every(line, cls('work-state'))[0]), 'chat.actividadIncidencia')
  assert.equal(every(line, cls('work-state'))[0].props.className, 'work-state sr', 'words that say what went wrong need no state word in sight')
  assert.match(textOf(line), /faros visitables/)
  assert.doesNotMatch(textOf(tree), /Falta «efecto»/, 'the words for the model never reach her')
})

test('a refusal the words do not tell still says its state in sight', () => {
  const send = call('imessage_send', { to: 'Lucía', text: 'Llego a las dos' })
  const tree = draw([send, result(send, 'Tu persona dijo que no')], false)
  const [line] = lineOf(tree)
  assert.equal(textOf(every(line, cls('work-state'))[0]), 'chat.actividadIncidencia')
  assert.equal(every(line, cls('work-state'))[0].props.className, 'work-state', 'a state that is news is said in sight')
})

test('repeated successful steps retain their individual targets and only notes for this turn are shown', () => {
  const museum = call('web_fetch', { url: 'https://museo.example/pieza' })
  const archive = call('web_fetch', { url: 'https://archivo.example/ficha' })
  const messages = [museum, result(museum, 'Ficha de muestra'), archive, result(archive, 'Otra ficha de muestra')]
  opened = true
  progress = {
    status: 'done', done: [], pending: [], steps: 2, round: 1, updatedAt: at, notesMessageId: archive.id,
    notes: [
      { id: 'prn_step1', group: 'research', kind: 'started', at },
      { id: 'prn_step2', group: 'research', kind: 'verified', at },
      { id: 'prn_step3', group: 'browser', kind: 'unverified', at },
    ],
  }
  try {
    const tree = draw(messages, false)
    const group = every(tree, cls('work-burst'))[0]
    assert.equal(group.type, 'details')
    assert.deepEqual(every(group, n => n.type === 'a').map(n => new URL(n.props.href).hostname), ['museo.example', 'archivo.example'])
    const notes = every(tree, cls('work-updates-list'))[0]
    assert.deepEqual(every(notes, cls('work-updates-group')).map(textOf), ['chat.actividadInvestigacion', 'chat.actividadNavegador'])
    assert.equal(every(draw(messages.slice(0, 2), false), cls('work-updates-list')).length, 0)
  } finally {
    opened = false
    progress = undefined
  }
})

test('while it works, its verified evidence is heard, not shown: the title alone names the live step', () => {
  const reading = call('mac_ui', {})
  progress = {
    status: 'running', done: [], pending: [], steps: 1, round: 1, updatedAt: at,
    notes: [
      { id: 'prn_browser', group: 'browser', kind: 'verified', at },
      { id: 'prn_mac', group: 'computer', kind: 'still-working', operation: 'inspect-screen', at },
      { id: 'prn_browser_old', group: 'browser', kind: 'still-working', operation: 'read-page', at },
    ],
  }
  try {
    now = SINCE + 32_000
    const tree = draw([reading], true)
    const [line] = lineOf(tree)
    const status = (tree: any) => textOf(every(tree, node => node.props?.role === 'status')[0])
    assert.doesNotMatch(textOf(line), /chat\.actividadNavegador/)
    assert.match(status(tree), /chat\.actividadNavegador · chat\.actividadNotaVerificada/)
    assert.doesNotMatch(status(tree), /chat\.actividadContinuaOperacion/)
    assert.equal(every(line, cls('work-meta')).length, 0)
    now += 1000
    assert.equal(status(tree), status(draw([reading], true)))
  } finally {
    progress = undefined
  }
})

test('actual silence changes the state a screen reader hears, and nothing of it is shown while it works', () => {
  const browser = call('browser_snapshot', {})
  const computer = call('mac_ui', {})
  const batch = { ...browser, toolCalls: [...browser.toolCalls, ...computer.toolCalls] }
  const timestamp = (ms: number) => new Date(SINCE + ms).toISOString()
  const quietAt = 20_000
  const notes: NonNullable<TaskProgress['notes']> = [
    { id: 'prn_browser_long', group: 'browser', operation: 'read-page', kind: 'still-working', at: timestamp(quietAt) },
  ]
  progress = { status: 'running', currentStep: 'Leyendo la página', updatedAt: timestamp(quietAt), done: [], pending: [], steps: 0, round: 1, notes }
  // Nothing after the words while it works: no minutes without news, no note, no count.
  const shown = (tree: any) => every(lineOf(tree)[0], cls('work-meta')).length
  const status = (tree: any) => textOf(every(tree, n => n.props?.role === 'status')[0])
  try {
    wording = 'es'
    const savedProgress = progress
    progress = { ...progress, notes: [] }
    now = SINCE + quietAt - 1
    assert.match(status(draw([batch], true)), /En curso/)
    progress = savedProgress
    now = SINCE + quietAt
    assert.match(status(draw([batch], true)), /Esperando al navegador/)
    const spoken = status(draw([batch], true))
    for (const n of [1, 2, 3]) {
      now = SINCE + quietAt + n * 60_000
      const browserWorking = draw([batch], true)
      assert.equal(shown(browserWorking), 0)
      assert.doesNotMatch(textOf(lineOf(browserWorking)[0]), /\bmin\b/)
      assert.equal(status(browserWorking), spoken, 'the live region does not repeat the changing time')
    }
    // Paused, offline or catching up, the base is not said to wait for its browser.
    paused = true
    assert.doesNotMatch(status(draw([batch], true)), /Esperando al navegador/)
    paused = false
    online = false
    assert.doesNotMatch(status(draw([batch], true)), /Esperando al navegador/)
    online = true
    syncing = true
    assert.doesNotMatch(status(draw([batch], true)), /Esperando al navegador/)
    syncing = false

    const finished = quietAt + 180_001
    const browserReceipt = result(browser, 'Página ficticia leída', { createdAt: timestamp(finished) })
    const browserDone = { ...notes[0]!, id: 'prn_browser_done', kind: 'observed' as const, at: timestamp(finished) }
    progress = { ...progress, currentStep: 'Revisando la pantalla', notes: [...notes, browserDone], steps: 1 }
    now = SINCE + finished
    const next = draw([batch, browserReceipt], true)
    assert.equal(shown(next), 0)
    assert.match(status(next), /Revisó la página/)

    wording = 'en'
    const macQuietAt = finished + quietAt
    const macQuiet = { id: 'prn_mac_long', group: 'computer' as const, operation: 'inspect-screen' as const, kind: 'still-working' as const, at: timestamp(macQuietAt) }
    progress = { ...progress, updatedAt: timestamp(macQuietAt), notes: [...notes, browserDone, macQuiet] }
    for (const n of [1, 2, 3]) {
      now = SINCE + macQuietAt + n * 60_000
      const macWorking = draw([batch, browserReceipt], true)
      assert.equal(shown(macWorking), 0)
      assert.match(status(macWorking), /Waiting for the Mac/)
      assert.match(status(macWorking), /Reviewed the page/)
      assert.doesNotMatch(status(macWorking), /without an update/)
    }
    const macDone = { ...macQuiet, id: 'prn_mac_done', kind: 'observed' as const, at: timestamp(now - SINCE) }
    progress = { ...progress, currentStep: undefined, notes: [...notes, browserDone, macQuiet, macDone] }
    const settling = draw([batch, browserReceipt], true)
    assert.equal(shown(settling), 0)
    assert.match(status(settling), /Reviewed the screen/)
    const macReceipt = result(computer, 'Vista ficticia', { createdAt: timestamp(now - SINCE) })
    const completed = [batch, browserReceipt, macReceipt]
    assert.doesNotMatch(textOf(lineOf(draw(completed, false))[0]), /\bmin\b/)

    // The host limits stored notes by phase within the turn. A repeated read can still have a live wait, heard only.
    const repeated = { ...call('browser_snapshot', {}), createdAt: timestamp(now - SINCE) }
    progress = { ...progress, updatedAt: repeated.createdAt, currentStep: 'Leyendo de nuevo la página', steps: 2 }
    assert.doesNotMatch(status(draw([...completed, repeated], true)), /Waiting for the browser/, 'the previous read does not supply its clock')
    now += 180_000
    assert.match(status(draw([...completed, repeated], true)), /Waiting for the browser/)
    assert.equal(shown(draw([...completed, repeated], true)), 0)
  } finally {
    progress = undefined
    wording = undefined
    online = true
    paused = false
    syncing = false
  }
})

test('an earlier turn keeps its stored activity after the next turn and deduplicates a matching snapshot', () => {
  const first = call('browser_open', { url: 'https://museo.example/pieza' })
  const last = call('mac_ui', {})
  const notes: NonNullable<TaskProgress['notes']> = [
    { id: 'prn_saved', group: 'browser', kind: 'observed', operation: 'open-page', at },
  ]
  const before = [{ ...first, progressNotes: notes }, result(first, 'Vista de la entrada')]
  opened = true
  try {
    progress = { status: 'done', done: [], pending: [], steps: 1, round: 1, updatedAt: at, notesMessageId: last.id, notes }
    const earlier = draw(before, false)
    const receipt = every(earlier, cls('work-updates-list'))[0]
    assert.match(textOf(receipt), /chat\.actividadPaginaAbierta/)
    progress = { ...progress, notesMessageId: first.id }
    const repeated = every(draw(before, false), cls('work-updates-list'))[0]
    assert.equal(textOf(repeated), textOf(receipt))
  } finally {
    opened = false
    progress = undefined
  }
})

test('the expanded history uses past wording while VoiceOver names the current wait', () => {
  const browsing = call('browser_open', { url: 'https://museo.example/pieza' })
  const reading = call('mac_ui', {})
  const notes: NonNullable<TaskProgress['notes']> = [
    { id: 'prn_research', group: 'research', kind: 'started', operation: 'search-sources', at },
    { id: 'prn_opening', group: 'browser', kind: 'started', operation: 'open-page', at },
    { id: 'prn_opened', group: 'browser', kind: 'observed', operation: 'open-page', at },
    { id: 'prn_work', group: 'work', kind: 'still-working', at },
    { id: 'prn_reading', group: 'computer', kind: 'still-working', operation: 'inspect-screen', at },
  ]
  opened = true
  try {
    const history = (tree: any) => textOf(every(tree, cls('work-updates-list'))[0])
    const status = (tree: any) => textOf(every(tree, node => node.props?.role === 'status')[0])
    for (const [lang, pastStart, pastQuiet, genericQuiet, currentState, resultText] of [
      ['es', 'Empezó a consultar fuentes', 'Seguía revisando la pantalla', 'Seguía trabajando', 'Esperando al Mac', 'Se abrió la página'],
      ['en', 'Began to consult sources', 'Was still reviewing the screen', 'Was still working', 'Waiting for the Mac', 'The page opened'],
    ] as const) {
      wording = lang
      now = SINCE + 76_000
      progress = { status: 'running', currentStep: 'Revisando la pantalla', done: [], pending: [], steps: 2, round: 1, updatedAt: at, notes }
      const live = draw([browsing, result(browsing, 'Vista de la entrada'), reading], true)
      const past = draw([{ ...browsing, progressNotes: notes }, result(browsing, 'Vista de la entrada')], false)
      for (const tree of [live, past]) {
        const receipt = history(tree)
        for (const sentence of [pastStart, pastQuiet, genericQuiet, resultText]) assert.ok(receipt.includes(sentence), receipt)
        assert.ok(!receipt.includes(currentState), receipt)
        assert.doesNotMatch(receipt, /Empezó a abrir|Began to open|Sigue revisando|Still reviewing/)
      }
      assert.ok(status(live).includes(currentState))
      assert.equal(status(past), '')
    }
  } finally {
    opened = false
    progress = undefined
    wording = undefined
  }
})

test('on a Faro Server base the desktop group is its workspace desktop, in the line and in its history; the Mac app keeps «Mac»', () => {
  // Steps on the guest desktop: their tool group is «mac», so their notes are of the computer group (with no operation).
  const looking = call('guest_desktop_observe', {})
  const acting = call('guest_desktop_act', { action: 'click' })
  const notes: NonNullable<TaskProgress['notes']> = [{ id: 'prn_desk', group: 'computer', kind: 'verified', at }]
  const groups = (tree: any) => every(tree, cls('work-updates-group')).map(textOf)
  const status = (tree: any) => textOf(every(tree, n => n.props?.role === 'status')[0])
  opened = true
  try {
    for (const [base, lang, group] of [['app', 'es', 'Mac'], ['server', 'es', 'Escritorio de trabajo'], ['app', 'en', 'Mac'], ['server', 'en', 'Workspace desktop']] as const) {
      host = base
      wording = lang
      now = SINCE + 1000
      progress = { status: 'running', currentStep: 'Pulsando en el escritorio', done: [], pending: [], steps: 2, round: 1, updatedAt: at, notes }
      // While it works: what the last step showed, under its group, heard; and the history, when open.
      const live = draw([looking, result(looking, 'Vista ficticia'), acting], true)
      assert.ok(status(live).includes(`${group} · `), `${base}, ${lang}: ${status(live)}`)
      assert.deepEqual(groups(live), [group], `${base}, ${lang}`)
      // Once done, its history keeps the same group.
      assert.deepEqual(groups(draw([{ ...looking, progressNotes: notes }, result(looking, 'Vista ficticia')], false)), [group], `${base}, ${lang}: once done`)
    }
    // The wait word of the computer group is chosen by host too. Only a step progressSource knows reaches it (mac_*,
    // which a Faro Server base does not offer); a mac_ui step stands in for one here.
    const reading = call('mac_ui', {})
    for (const [base, words] of [['app', 'Esperando al Mac'], ['server', 'Esperando al escritorio de trabajo']] as const) {
      host = base
      wording = 'es'
      now = SINCE + 76_000
      progress = { status: 'running', currentStep: 'Revisando la pantalla', done: [], pending: [], steps: 1, round: 1, updatedAt: at, notes: [{ id: 'prn_quiet', group: 'computer', kind: 'still-working', operation: 'inspect-screen', at }] }
      assert.ok(status(draw([reading], true)).includes(words), `${base}: ${status(draw([reading], true))}`)
    }
  } finally {
    host = 'app'
    opened = false
    progress = undefined
    wording = undefined
  }
})

test('behind the line, a step that did not come out or could not be confirmed is said quietly, its reason on hover', () => {
  opened = true
  try {
    const page = call('web_fetch', { url: 'https://faro.example/caido' })
    const click = call('browser_click', { ref: 'e12', para_que: 'abrir los horarios' })
    const tree = draw([
      page, result(page, 'Error: Falta «efecto»: di qué hace de verdad este paso.'),
      click, result(click, 'No pude confirmar el resultado de este paso. Ahora en: Horarios — https://faro.example/horarios\n\nLa página todavía carga.', { outcome: 'unverified' }),
    ], false)
    const steps = every(tree, cls('ws'))
    assert.deepEqual(steps.map((n: any) => n.props['data-state']), ['failed', 'unverified'])
    const [failed, unsure] = steps
    assert.ok(failed.props.className.split(' ').includes('off'))
    assert.equal(every(failed, cls('ws-mark')).filter((n: any) => n.props.className.includes('off')).length, 1, 'its own quiet mark')
    assert.match(textOf(failed), new RegExp(say('chat.noSePudoAbrir')))
    assert.doesNotMatch(textOf(failed), /Falta «efecto»/, 'its reason is not in the line')
    assert.match(failed.props.title ?? '', /Falta «efecto»/, 'it is there on hover')
    assert.ok(unsure.props.className.split(' ').includes('unsure'))
    assert.match(textOf(unsure), new RegExp(say('chat.sinConfirmar')))
    assert.doesNotMatch(textOf(unsure), /No pude confirmar/)
    for (const step of steps) assert.equal(every(step, (n) => n.type === 'Icon' && n.props.name === 'check').length, 0, 'never drawn as done')
  } finally {
    opened = false
  }
})

test('the agent’s short update is visible with the steps collapsed and goes away at the answer', () => {
  const sentence = 'Encontré dos opciones. Voy a comparar los horarios.'
  const first = { ...call('web_search', { query: 'x' }), content: sentence, reasoning: 'private thoughts' }
  const second = call('web_fetch', { url: 'https://example.org' })
  const messages = [first, result(first, 'raw tool content'), second]
  const updates = (tree: any) => every(tree, cls('work-comment')).map(textOf)
  now = SINCE + 6000
  assert.deepEqual(updates(draw(messages, true)), [sentence])
  assert.deepEqual(updates(draw(messages, false)), [])
  assert.deepEqual(updates(draw([call('memory_search', {})], true)), [])
  try {
    online = false
    assert.deepEqual(updates(draw(messages, true)), [])
  } finally { online = true }
})

test('over the line there is only what Faro said: a step that says nothing gets no sentence made up for it', () => {
  const search = call('web_search', { query: 'x' })
  const steps = [search, result(search, 'raw tool content')]
  const updates = () => every(draw(steps, true), cls('work-comment')).map(textOf)
  const note = { id: 'prn_found', group: 'research', operation: 'search-sources', kind: 'observed', at } as const
  progress = { status: 'running', steps: 1, done: [], pending: [], round: 1, updatedAt: at, notes: [note] }
  try {
    wording = 'es'
    now = SINCE + 1000
    assert.deepEqual(updates(), [])
    now = SINCE + 60_000
    assert.deepEqual(updates(), [])
    // Heard all the same, by whoever cannot see the line.
    assert.match(textOf(every(draw(steps, true), n => n.props?.role === 'status')[0]), new RegExp(tIn('es', 'chat.actividadFuentesConsultadas')))
  } finally { progress = undefined; wording = undefined }
})
