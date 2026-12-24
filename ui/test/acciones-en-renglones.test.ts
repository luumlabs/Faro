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

const SINCE = 1_000_000
let now = SINCE
let opened = false
let progress: TaskProgress | undefined
let wording: Lang | undefined
let online = true
let paused = false
let syncing = false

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
    '../api/store.ts': { useStore: (f: any) => f({ approvals: [], runStarts: { c: SINCE }, taskProgress: { c: progress }, control: {}, macHeld: null, conn: online ? 'online' : 'offline', settings: { paused }, syncing }) },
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

test('repeated successful steps retain their individual targets', () => {
  const museum = call('web_fetch', { url: 'https://museo.example/pieza' })
  const archive = call('web_fetch', { url: 'https://archivo.example/ficha' })
  opened = true
  try {
    const tree = draw([museum, result(museum, 'Ficha de muestra'), archive, result(archive, 'Otra ficha de muestra')], false)
    const group = every(tree, cls('work-burst'))[0]
    assert.equal(group.type, 'details')
    assert.deepEqual(every(group, n => n.type === 'a').map(n => new URL(n.props.href).hostname), ['museo.example', 'archivo.example'])
  } finally {
    opened = false
  }
})

test('the progress of a task is told by the turn whose steps made it, never by the words of a later one', () => {
  const page = call('web_fetch', { url: 'https://faro.example/horarios' })
  const words = { ...call('web_fetch', {}), toolCalls: undefined, content: 'De nada.' }
  progress = { status: 'done', done: ['Leer los horarios'], pending: ['verify:Apuntar la visita'], lastVerified: 'Leer los horarios', steps: 2, round: 1, updatedAt: at }
  opened = true
  try {
    assert.match(textOf(every(draw([page, result(page, 'Horarios')], false), cls('work-progress'))[0]), /Apuntar la visita/)
    assert.equal(draw([words], false, words.content), null)
    // While its first step is at work, it may be known before its call reaches this screen.
    progress = { ...progress, status: 'running', currentStep: 'Leer la página' }
    assert.match(textOf(lineOf(draw([], true))[0]), /Leer la página|Leyendo/)
  } finally {
    opened = false
    progress = undefined
  }
})

test('a step that says nothing for a minute is heard as waited for, and nothing of it is shown while it works', () => {
  const timestamp = (ms: number) => new Date(SINCE + ms).toISOString()
  const status = (tree: any) => textOf(every(tree, n => n.props?.role === 'status')[0])
  const batch = [call('browser_snapshot', {}), call('mac_ui', {})]
  const steps = { ...batch[0]!, toolCalls: batch.flatMap(one => one.toolCalls) }
  try {
    wording = 'es'
    progress = { status: 'running', currentStep: 'Leyendo la página', updatedAt: timestamp(0), done: [], pending: [], steps: 0, round: 1 }
    now = SINCE + 59_000
    assert.match(status(draw([steps], true)), /En curso/)
    now = SINCE + 60_000
    const spoken = status(draw([steps], true))
    assert.match(spoken, /Esperando al navegador/)
    now = SINCE + 180_000
    const later = draw([steps], true)
    assert.equal(status(later), spoken, 'the live region does not repeat the changing time')
    // The words alone while it works: no minutes without news, no note, no count.
    assert.equal(every(lineOf(later)[0], cls('work-meta')).length, 0)
    // Paused, offline or catching up, the base is not said to wait.
    paused = true
    assert.doesNotMatch(status(draw([steps], true)), /Esperando/)
    paused = false
    online = false
    assert.doesNotMatch(status(draw([steps], true)), /Esperando/)
    online = true
    syncing = true
    assert.doesNotMatch(status(draw([steps], true)), /Esperando/)
    syncing = false

    // The next step has a clock of its own, and names what it waits for.
    const read = result(steps, 'Página leída', { createdAt: timestamp(180_000) })
    progress = { ...progress, currentStep: 'Mirando la app', steps: 1 }
    wording = 'en'
    now = SINCE + 239_000
    assert.doesNotMatch(status(draw([steps, read], true)), /Waiting for/)
    now = SINCE + 240_000
    assert.match(status(draw([steps, read], true)), /Waiting for the Mac/)
    const desktop = call('guest_desktop_observe', {}), notes = call('notes_search', { query: 'faros' })
    assert.match(status(draw([desktop], true)), new RegExp(tIn('en', 'chat.esperandoAlEscritorioDeTrabajo')))
    assert.match(status(draw([notes], true)), new RegExp(tIn('en', 'chat.actividadEsperaResultado')))
  } finally {
    progress = undefined
    wording = undefined
    online = true
    paused = syncing = false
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
  progress = { status: 'running', steps: 1, done: [], pending: [], round: 1, updatedAt: at }
  try {
    wording = 'es'
    now = SINCE + 1000
    assert.deepEqual(updates(), [])
    now = SINCE + 60_000
    assert.deepEqual(updates(), [])
  } finally { progress = undefined; wording = undefined }
})
