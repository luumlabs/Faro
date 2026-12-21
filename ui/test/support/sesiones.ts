import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import * as plain from '../../../shared/plain-title.ts'
import type { TaskProgress } from '../../../shared/task-progress.ts'
import * as listModule from '../../src/chat/conversation-list.ts'
import type { Schedule } from '../../src/ajustes/concedido.ts'

/*
 * The sheet «Conversaciones» (chat/Sessions.tsx) drawn by its own code with the interface's own words: what each
 * conversation says about itself («Te toca», «En marcha»), from what the app knows (who runs, what waits for her, how
 * each task stands), and in which order they come. React's hooks are stand-ins that keep their state between two
 * draws; nothing else is replaced but the server's answer (the list) and the store.
 */

const read = (path: string) => readFileSync(new URL(`../../src/${path}`, import.meta.url), 'utf8')

export interface Row {
  id: string
  title: string
  kind?: 'chat' | 'task'
  progress?: TaskProgress
  main?: boolean
  schedule?: Schedule
}

export interface Pulse {
  running?: Record<string, string>
  approvals?: { conversationId?: string | null; agentId?: string | null }[]
  taskProgress?: Record<string, TaskProgress>
  codes?: Record<string, unknown>
}

const AGENT = { id: 'agt_1', name: 'Faro', glyph: 'lighthouse', tagline: '' }

function all(node: any, pred: (n: any) => boolean, out: any[] = []): any[] {
  if (!node || typeof node !== 'object') return out
  if (Array.isArray(node)) {
    for (const c of node) all(c, pred, out)
    return out
  }
  if (pred(node)) out.push(node)
  for (const c of [node.props?.children].flat(Infinity)) all(c, pred, out)
  return out
}

const hasClass = (n: any, cls: string) => typeof n.props?.className === 'string' && n.props.className.split(/\s+/).includes(cls)

const textOf = (node: any): string =>
  node == null || typeof node === 'boolean'
    ? ''
    : typeof node === 'string' || typeof node === 'number'
      ? String(node)
      : Array.isArray(node)
        ? node.map(textOf).join('')
        : textOf(node.props?.children)

/** The module's own exports, with the stand-ins for what is not under test. */
export async function openSessions(pulse: Pulse, rows: Row[], current?: string) {
  // Read here, not on top: a test in English sets the language before the words are loaded.
  const { t } = await import('../../src/i18n/index.ts')
  const concedido = await import('../../src/ajustes/concedido.ts')
  const steps = await import('../../src/components/chat/steps.ts')
  const slots: any[] = []
  const effects: (() => void)[] = []
  let at = 0
  const react = {
    useCallback: (f: unknown) => f,
    useRef: (v: unknown) => (slots[at++] ??= { current: v }),
    useState: (init: unknown) => {
      const i = at++
      slots[i] ??= { v: init }
      return [slots[i].v, (val: unknown) => { slots[i].v = typeof val === 'function' ? (val as any)(slots[i].v) : val }]
    },
    useEffect: (f: () => unknown, deps: unknown[]) => {
      const i = at++
      if (!slots[i] || deps.some((v, k) => !Object.is(v, slots[i].deps[k]))) effects.push(() => { slots[i]?.cleanup?.(); slots[i] = { deps, cleanup: f() } })
    },
  }
  const state = { agents: [AGENT], versions: { conversation: 0 }, approvals: [], asks: [], handoffs: [], control: {}, macHeld: null, running: {}, taskProgress: {}, codes: {}, ...pulse }
  const module = { exports: {} as any }
  const jsx = (type: unknown, props: unknown) => ({ type, props })
  const dependencies: Record<string, unknown> = {
    react,
    'react-dom': { createPortal: (child: unknown) => child },
    '../api/store.ts': { useStore: (f: any) => f(state), api: () => ({ get: async () => rows.map((r) => ({ id: r.id, kind: r.kind, agentId: AGENT.id, title: r.title, updatedAt: new Date().toISOString(), ...(r.progress ? { taskProgress: r.progress } : {}), ...(r.main ? { main: true } : {}), ...(r.schedule ? { schedule: r.schedule } : {}) })) }) },
    '../api/failed.ts': { ownWords: (_e: unknown, k: string) => k },
    '../api/link.ts': { useLink: () => 'live' },
    '../components/inert.ts': { holdInertOutside: () => () => {} },
    '../components/agent-mark.ts': { agentMark: () => 'lighthouse' },
    '../art/Marks.tsx': { Mark: () => null },
    '../fmt.ts': { ago: () => 'hace 2 min' },
    './conversation-list.ts': listModule,
    '../ajustes/concedido.ts': concedido,
    '../components/chat/steps.ts': steps,
    '../art/Lighthouse.tsx': { Lighthouse: () => null },
    '../i18n/index.ts': { t },
    '../ui/Icon.tsx': { Icon: () => null },
    '../../../shared/plain-title.ts': plain,
  }
  const code = transformSync(read('chat/Sessions.tsx'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  runInNewContext(code, {
    module,
    exports: module.exports,
    AbortController,
    Date,
    Promise,
    setTimeout,
    clearTimeout,
    window: { setTimeout, clearTimeout, addEventListener() {}, removeEventListener() {} },
    document: { body: {}, activeElement: null },
    require: (name: string) => (name === 'react/jsx-runtime' ? { jsx, jsxs: jsx, Fragment: 'Fragment' } : (dependencies[name] ?? {})),
  })
  const { Sessions, sessionStatus, agentStatus } = module.exports
  const opened: string[] = []
  const draw = () => {
    at = 0
    const tree = Sessions({ agent: AGENT, current, onOpen(c: Row) { opened.push(c.id) }, onNew() {}, onNewIncognito() {}, onDeleted() {}, onClose() {} })
    for (const ef of effects.splice(0)) ef()
    return tree
  }
  draw()
  await new Promise<void>((resolve) => setImmediate(resolve))
  const tree = draw()
  const rowsOf = all(tree, (n) => hasClass(n, 'sheet-row'))
  const nameOf = (row: any) => textOf(all(row, (n) => hasClass(n, 'sheet-name'))[0])
  const section = (kind: 'chat' | 'task') => {
    const switches = all(draw(), n => n.type === 'button' && typeof n.props?.['aria-pressed'] === 'boolean')
    switches[kind === 'task' ? 1 : 0].props.onClick()
    return all(draw(), n => hasClass(n, 'sheet-row')).map(row => ({
      name: nameOf(row), sub: textOf(all(row, n => hasClass(n, 'sheet-sub'))[0]),
      open: all(row, n => hasClass(n, 'sheet-item'))[0].props.onClick,
    }))
  }
  /** What each conversation of the list says about itself, by its title: the words of its state, or nothing. */
  const said = Object.fromEntries(rowsOf.map((row) => [nameOf(row), all(row, (n) => hasClass(n, 'sheet-state')).map(textOf)]))
  /** The whole line under each name, by its title («Te toca · pide un código», «Cada día a las 8:00»). */
  const subs = Object.fromEntries(rowsOf.map((row) => [nameOf(row), textOf(all(row, (n) => hasClass(n, 'sheet-sub'))[0])]))
  /** The names in the order the sheet lists them. */
  const order = rowsOf.map(nameOf)
  /** The mark before each name: «faro», «dot», «clock» or nothing. */
  const marks = Object.fromEntries(rowsOf.map((row) => {
    const mark = all(row, (n) => hasClass(n, 'sheet-mark'))[0]
    const inner = [mark?.props?.children].flat().find((c: any) => c && typeof c === 'object')
    return [nameOf(row), !inner ? '' : hasClass(inner, 'sheet-dot') ? 'dot' : inner.props?.name === 'clock' ? 'clock' : 'faro']
  }))
  const listed = rows.map((r) => ({ id: r.id, agentId: AGENT.id, title: r.title, updatedAt: '' }))
  return { said, subs, order, marks, section, opened, sessionStatus: (id: string) => sessionStatus(id, state), agentStatus: () => agentStatus(AGENT.id, state, listed) }
}
