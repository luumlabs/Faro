import { createHmac } from 'node:crypto'
import type { TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { WebSocket } from 'ws'
import type { ChatMessage, ChatRequest, StreamEvent } from '../../src/providers/types.ts'
import { until } from './wait.ts'

process.env.FARO_SECRETS = 'file'
const { App } = await import('../../src/app.ts')
const { Auth } = await import('../../src/api/auth.ts')
const { createApi } = await import('../../src/api/http.ts')
const { attachSockets } = await import('../../src/api/ws.ts')
const { PROVIDERS } = await import('../../src/providers/catalog.ts')
const { EngineError, MacEngine, setMacEngine } = await import('../../src/tools/computer.ts')

const PNG = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=', 'base64')
export const ADMIN = 'a'.repeat(32)
const STRONG = 's'.repeat(32)
export const MAIN_PROOF = createHmac('sha256', STRONG).update('faro:companion:v1').digest('hex')

export interface Control {
  id: number
  role: string
  title: string
  /** Where it is on the invented screen, in points. */
  at?: { x: number; y: number }
  press?: (w: Window) => void
}
export interface Window {
  /** 0: its app has none open. */
  id: number
  title: string
  app: { pid: number; name: string; bundleId: string }
  controls: Control[]
  pages?: string[]
  focused?: string
}

/** A Mac that is not there: its windows, the front one first, and all that was asked of its helper. */
export class FakeMac extends MacEngine {
  windows: Window[]
  pointer = { x: 0, y: 0 }
  calls: { cmd: string; args: any; at: number }[] = []
  /** The steps that were not refused. */
  done: any[] = []
  /** What each command takes, in ms. */
  takes: Record<string, number> = {}
  before?: (cmd: string, args: any) => void | Promise<void>
  /** Whether the light can be put on a control. */
  lit = true
  /** What an answer to a step says besides that it was done. */
  adds: object = {}
  private marks = 0

  constructor(windows: Window[]) {
    super(() => undefined)
    this.windows = windows
  }

  did(cmd: string, op?: string) {
    return this.calls.filter((c) => c.cmd === cmd && (op === undefined || c.args.op === op))
  }

  /** What the helper says by itself: her hands on a window, a mark of the light that she pressed or that went. */
  says(event: Record<string, unknown>) {
    this.emit('event', { event: 'companion', ...event })
  }

  /** The windows of an app, the one that has its keyboard first. */
  private of(app: unknown): Window[] {
    const its = this.windows.filter((x) => [String(x.app.pid), x.app.name, x.app.bundleId].includes(String(app)))
    if (!its.length) throw new EngineError('no running app matches', 'app_not_found')
    return its
  }

  /** What a control says, in short: told with a reading, and held to by whoever acts on it (native/macctl ControlMark). */
  private said = (c: Control) => `${c.role}/${c.title}`

  private keyboard = (w?: Window) => ({ window: w?.id || undefined, element: Number(/^\[(\d+)\]/.exec(w?.focused ?? '')?.[1]) || undefined })

  private read(w: Window, args: any = {}) {
    return {
      app: w.app, ...(w.id ? { windowId: w.id, window: w.title } : {}), pages: w.pages, focused: w.focused, keyboard: this.keyboard(w),
      text: w.controls.map((c) => `[${c.id}] ${c.role} "${c.title}"`).join('\n'),
      marks: Object.fromEntries(w.controls.map((c) => [c.id, this.said(c)])),
      ...(args.screenshot ? { screenshot: { path: args.out, windowId: w.id, width: 840, height: 600, scale: 2, scaleY: 2, origin: { x: 0, y: 0 } } } : {}),
    }
  }

  /** What a step is on: its control, wherever in its app it is, or what is at its point. */
  private under(its: Window[], s: any): { w: Window; c?: Control } {
    if (s.element === undefined) return { w: its[0]!, c: its[0]!.controls.find((x) => x.at && x.at.x === s.x && x.at.y === s.y) }
    const w = its.find((x) => x.controls.some((c) => c.id === s.element)), c = w?.controls.find((x) => x.id === s.element)
    if (!w || !c) throw new EngineError('the element is gone', 'ref_not_found')
    if (s.mark && s.mark !== this.said(c)) throw new EngineError('it is not what was read any more', 'ref_changed', 0, [], { now: c.title })
    return { w, c }
  }

  override async call<T>(cmd: string, args: any = {}): Promise<T> {
    this.calls.push({ cmd, args, at: performance.now() })
    await this.before?.(cmd, args)
    if (this.takes[cmd]) await new Promise((r) => setTimeout(r, this.takes[cmd]))
    if (cmd === 'config') return {} as T
    if (cmd === 'companion') {
      if (args.op === 'pointer') return this.pointer as T
      if (args.op === 'mark') return (this.lit ? { mark: `m${++this.marks}`, at: { x: 400, y: 300, w: 90, h: 24 } } : {}) as T
      return {} as T
    }
    if (cmd === 'open') {
      const at = this.windows.findIndex((x) => [x.app.name, x.app.bundleId].includes(String(args.app)))
      if (at < 0) throw new EngineError('no installed app matches', 'app_not_found')
      if (args.activate) this.windows.unshift(...this.windows.splice(at, 1))
      return { ...this.windows[args.activate ? 0 : at]!.app, active: !!args.activate, accessibility: true } as T
    }
    const its = args.frontOnly || !args.app ? [this.windows[0]!] : this.of(args.app)
    if (cmd === 'state') {
      if (args.screenshot) writeFileSync(args.out, PNG)
      return this.read(its.find((x) => x.id === args.windowId) ?? its[0]!, args) as T
    }
    if (cmd === 'describe') {
      const told = (s: any) => {
        const { w, c } = this.under(its, s)
        return c ? { window: w.title, windowId: w.id, pages: w.pages, id: String(c.id), role: `AX${c.role}`, title: c.title, line: `[${c.id}] ${c.role} "${c.title}"` } : null
      }
      return { app: its[0]!.app, ...(args.steps ? { steps: args.steps.map((s: any) => (s.element === undefined && s.x === undefined ? null : told(s))) } : told(args)) } as T
    }
    if (cmd === 'act') {
      const had = this.keyboard(its[0]), { keyboard } = args
      if (keyboard && (keyboard.window !== had.window || (keyboard.writes && keyboard.element !== had.element))) throw new EngineError('the keyboard is not where it was read', 'ref_changed', undefined, undefined, { keyboard: true })
      let shown = its[0]!
      const steps = args.steps.map((s: any) => {
        const { w, c } = this.under(its, s)
        this.done.push(s)
        c?.press?.(w)
        shown = w
        return { action: s.action, route: 'ax', ...(c ? { element: `[${c.id}] ${c.role} "${c.title}"` } : {}) }
      })
      // The window it was done in, unless another took the keyboard with it.
      const now = this.of(its[0]!.app.pid)[0]!
      return { ok: true, steps, state: this.read(now.id === had.window && this.windows.includes(shown) ? shown : now), ...this.adds } as T
    }
    throw new Error('Unexpected request to the helper: ' + cmd)
  }
}

export const textEdit = (): Window => ({ id: 6, title: 'Proyecto A', app: { pid: 9, name: 'TextEdit', bundleId: 'com.apple.TextEdit' },
  controls: [{ id: 12, role: 'Button', title: 'Crear', at: { x: 40, y: 60 } }, { id: 13, role: 'Button', title: 'Exportar', at: { x: 90, y: 60 } }, { id: 14, role: 'StaticText', title: 'Renglón privado del documento' }] })

export const call = (name: string, args = {}) => ({ name, id: crypto.randomUUID(), arguments: JSON.stringify(args) })
export const click = (element: number) => call('mac_click', { element, efecto: 'organizar', para_que: 'Seguir' })
export const reply = (content: string | ReturnType<typeof call>, ...toolCalls: ReturnType<typeof call>[]): ChatMessage => {
  const calls = typeof content === 'string' ? toolCalls : [content, ...toolCalls]
  return { role: 'assistant', content: typeof content === 'string' ? content : '', ...(calls.length ? { toolCalls: calls } : {}) }
}
/** A model that has not answered yet. */
export const pending = async (request: ChatRequest): Promise<never> => {
  const signal = request.signal!
  if (!signal.aborted) await new Promise<void>((resolve) => signal.addEventListener('abort', () => resolve(), { once: true }))
  throw signal.reason
}
type Answer = ChatMessage | ((request: ChatRequest) => ChatMessage | Promise<ChatMessage>)

/** Faro with an invented Mac, an invented model and its API, all within this process. */
export async function panelFixture(t: Pick<TestContext, 'after'>, opts: { vision?: boolean; windows?: Window[]; pace?: number } = {}) {
  const requests: (ChatRequest & { at: number })[] = []
  const primes: ChatRequest[] = []
  const script: Answer[] = []
  const mac = new FakeMac(opts.windows ?? [textEdit()])
  setMacEngine(mac)
  const provider = 'panel-test-' + crypto.randomUUID()
  PROVIDERS.push({
    id: provider, label: 'Test', description: '', auth: 'none', defaultBaseUrl: 'http://fake.invalid', cacheStrategy: '',
    async *chat(req): AsyncGenerator<StreamEvent> {
      // What only warms the beginning asks for nothing.
      if (req.messages.at(-1)?.content === '…') {
        primes.push(req)
        yield { type: 'text', delta: '…' }
        return
      }
      requests.push(Object.assign(req, { at: performance.now() }))
      if (opts.pace) await new Promise((r) => setTimeout(r, opts.pace))
      const next = script.shift() ?? reply('Listo')
      const message = typeof next === 'function' ? await next(req) : next
      if (message.content) yield { type: 'text', delta: message.content }
      yield { type: 'done', message, usage: { input: 1, output: 1, cachedInput: 0 }, finishReason: message.toolCalls ? 'tool_calls' : 'stop' }
    },
    async models() { return [{ id: 'fake', vision: opts.vision ?? false, tools: true }] },
  })
  const dir = mkdtempSync(join(tmpdir(), 'faro-panel-'))
  const app = new App({ dataDir: dir, realMac: true })
  await app.providers.configure(provider, { enabled: true })
  const agent = app.agents.create({ template: 'main', provider, model: 'fake' })
  const main = app.conversations.ensureMain(agent.id)
  const auth = new Auth(app.db, { admin: ADMIN, bridge: 'b'.repeat(32), strong: STRONG })
  const phone = auth.completePairing({ secret: auth.startPairing('direct').secret, name: 'Test', platform: 'ios' }, 'test').token
  const api = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void api(req, res))
  const sockets = attachSockets(server, app, auth)
  const port = await new Promise<number>((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))
  t.after(async () => {
    sockets.close()
    server.close()
    await app.stop()
    setMacEngine(undefined)
    PROVIDERS.splice(PROVIDERS.findIndex((x) => x.id === provider), 1)
    rmSync(dir, { recursive: true, force: true })
  })
  const localFetch = globalThis.fetch
  const http = async (path: string, body?: unknown, { token = ADMIN, method = body ? 'POST' : 'GET', status = 200, proof = MAIN_PROOF } = {}) => {
    const r = await localFetch('http://127.0.0.1:' + port + '/api/' + path, {
      method, headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json', ...(proof && path.startsWith('companion/') ? { 'x-faro-companion': proof } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    })
    const data: any = await r.json()
    assert.equal(r.status, status, path + ' ' + JSON.stringify(data))
    return data
  }
  const connect = async (token = ADMIN) => {
    const socket = new WebSocket('ws://127.0.0.1:' + port + '/api/events')
    const events: any[] = []
    socket.on('open', () => socket.send(JSON.stringify({ type: 'auth', token })))
    socket.on('message', (data) => events.push(JSON.parse(String(data))))
    await until(() => events.some((e) => e.type === 'ready'))
    return Object.assign(events, { socket })
  }
  let n = 0
  const panel = {
    id: '',
    async open() {
      const r = await http('companion/open', { window: 77, lamp: { x: 198, y: 30 } })
      panel.id = r.id
      n = 0
      return r
    },
    listen: (on: boolean) => http('companion/listen', { n: ++n, on }),
    say: (text: string, requestId: string = crypto.randomUUID(), status = 200) => http('companion/say', { n: ++n, text, requestId }, { status }),
    /** Her yes or no to a request the panel shows her. */
    answer: (text: string, approval: string, yes: boolean, requestId: string = crypto.randomUUID()) => http('companion/say', { n: ++n, text, requestId, answers: { approval, yes } }),
    stop: () => http('companion/stop', {}),
    leave: () => http('companion/leave', {}),
    done: () => until(() => !app.runtime.isRunning(panel.id)),
    /** What the chat keeps, as any screen reads it. */
    kept: () => JSON.stringify(app.db.all('SELECT content, context, meta FROM messages WHERE conversation_id = ? ORDER BY seq', panel.id)),
    last: () => app.conversations.messages(panel.id).at(-1)?.content,
  }
  return { app, agent, main, requests, primes, script, mac, phone, http, connect, panel, provider }
}

/** All the text a request carries, its newest message last. */
export const read = (request: ChatRequest) => request.messages.map((m) => m.content).join('\n')
