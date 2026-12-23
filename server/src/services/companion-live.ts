import type { App } from '../app.ts'
import type { Agent, ToolGroup } from '../agents/agents.ts'
import { Seen } from '../agents/companion.ts'
import { createConversation } from '../agents/conversations.ts'
import { systemPrompt } from '../agents/prompt.ts'
import { bus } from '../bus.ts'
import { isMoney } from '../gate/policy.ts'
import { say } from '../i18n/index.ts'
import { freezeMemory, memorySection, skillsSection } from '../memory/snapshot.ts'
import type { ChatMessage, ModelInfo, ReasoningLevel } from '../providers/types.ts'
import { chatSpecs } from '../tools/chat-specs.ts'
import { MacToolError, macContextLine, nativeComputerEngine, panelTools, readPanel, type LightAt, type PanelView } from '../tools/computer.ts'
import { toolsFor } from '../tools/registry.ts'
import { defineTool, obj, specs, ToolError, type Tool, type ToolContext, type ToolResult } from '../tools/types.ts'
import { id, log, sleep, UserError } from '../util.ts'
import { looksLikeCard, privateAsWritten } from '../../../shared/as-written.ts'
import { asksHer, asksToStop, atIt, onlyNod } from '../../../shared/companion-words.ts'
import { supportedEfforts } from '../../../shared/model-policy.ts'
import { isVaultSecretText } from '../../../shared/vault-chat.ts'
import { chatCode, herCode } from './codes.ts'
import { assertScreen, latestFrame, stopEyes } from './companion-media.ts'
import { stopCompanionSpeech } from './companion-speech.ts'
import { panelClosed, panelOpened, type There } from './companion-there.ts'

/**
 * Faro beside her: the panel she calls with a key over whatever she has in front (⌃Space). What is said in it is a
 * chat like any other, so it is remembered, seen from her phone, and goes on when she closes the panel. Here is only
 * what is true while it is open, in memory: that she is speaking, that her hands are on a window, what was read of it
 * before she finished, and where the light points.
 */
interface Panel extends There {
  /** Its chat is written with her first words: a panel that opened and closed leaves none behind. */
  born: boolean
  groups: Set<ToolGroup>
  /** Its window as the window server knows it, and where in it its lighthouse is: the light leaves from there. */
  at: { window?: number; x?: number; y?: number }
  /** The newest of what the panel said, by its number: what arrives late says nothing any more. */
  heard: number
  /** The number of her last stop: words said before it and still on their way are part of what she stopped. */
  stopped: number
  /** When the Mac's helper heard her Esc twice: the panel hears it too, a moment later. */
  esc: number
  speaking: number
  hands?: { window: number; at: number }
  look?: Look
  guide?: { mark: string; name: string; human?: string }
  /** Guides that went on because the control went, in a row, with nothing pressed. */
  adrift: number
  /** The helper process that was told to watch her hands. */
  watched?: number
  wakes: Set<() => void>
  gone: AbortController
}
interface Look {
  at: number
  view: PanelView
  read: Promise<ToolResult>
}

/** She has let go of a window once this long has passed without touching it. */
const HANDS_MS = 1200
/** The panel says it again while she speaks: a last word that got lost does not hold Faro for ever. */
const SPEAKING_MS = 8000
/** What was read of the window ahead of her words is still good for them. */
const LOOK_MS = 2500
const LOOK_WAIT_MS = 1500
/** A step waits this long for her hands to leave its window; then the model is told. */
const HOLD_MS = 60_000
/** What an app takes to show what her click did. */
const REACTS_MS = 350
/** What the helper and the panel each hear of one Esc twice comes within this. */
const SAME_ESC_MS = 1000
/** The panel goes on with the chat it had while it is this recent. */
const SAME_CHAT_MS = 30 * 60_000
/** How long a provider keeps the beginning it read, less a margin. */
const WARM_MS = 4 * 60_000

const panels = new WeakMap<App, Panel>()
const lastChat = new WeakMap<App, string>()
const warmed = new WeakMap<App, number>()
const engines = new WeakSet<object>()

const helper = (app: App, cmd: Record<string, unknown>, timeout = 2000): Promise<any> => nativeComputerEngine(app).call('companion', cmd, timeout)
const wake = (panel: Panel) => {
  for (const w of [...panel.wakes]) w()
}

function panelOf(app: App): Panel {
  const panel = panels.get(app)
  if (!panel) throw new UserError(say('computer.companionEnded'), 409, 'companion_ended')
  // Deleted from another screen while it was open: what she says next begins another.
  if (panel.born && !app.conversations.find(panel.chat)) {
    panel.chat = id('cnv')
    panel.born = false
    watch(app, panel)
  }
  return panel
}

const mainAgent = (app: App) => {
  const agent = app.agents.main()
  if (!agent || !toolsFor(app, agent).some((t) => t.name === 'mac_ui')) throw new UserError(say('computer.companionControl'), 409)
  return agent
}

/** The panel is on screen. What it will need is on its way before she has said a word. */
export function openPanel(app: App, body: Record<string, unknown> = {}) {
  assertScreen(app)
  const agent = mainAgent(app)
  leavePanel(app)
  const before = lastChat.get(app)
  const row = before && app.conversations.find(before)
  const going = !!row && row.agentId === agent.id && (app.runtime.isRunning(row.id) || Date.now() - Date.parse(app.conversations.lastActivity(row.id) ?? '') < SAME_CHAT_MS)
  const lamp = body.lamp as { x?: unknown; y?: unknown } | undefined
  const at = Number.isInteger(body.window) && Number.isFinite(lamp?.x) && Number.isFinite(lamp?.y) ? { window: body.window as number, x: lamp!.x as number, y: lamp!.y as number } : {}
  const panel: Panel = { chat: going ? row.id : id('cnv'), born: going, groups: new Set(), at, heard: 0, stopped: 0, esc: -Infinity, speaking: 0, her: performance.now(), adrift: 0, wakes: new Set(), gone: new AbortController() }
  panels.set(app, panel)
  panelOpened(app, panel)
  watch(app, panel)
  panel.look = look(app, panel)
  void app.memory.warm().catch(() => undefined)
  return state(app, panel)
}

const state = (app: App, panel: Panel) => ({
  id: panel.chat,
  running: app.runtime.isRunning(panel.chat),
  // Faro cannot read or press anything yet: the panel says so, and where it is given.
  ...(macContextLine(app, app.agents.main()) && { needs: 'accessibility' as const }),
})

/** She closed it, or the Mac locked. What Faro was doing goes on, as in any chat. */
export function leavePanel(app: App) {
  const panel = panels.get(app)
  if (!panel) return
  panels.delete(app)
  panelClosed(app)
  if (panel.born) lastChat.set(app, panel.chat)
  panel.gone.abort()
  stopEyes(app)
  stopCompanionSpeech(app, 'panel')
  if (panel.watched !== undefined) helper(app, { op: 'unwatch' }).catch(() => undefined)
  wake(panel)
}

/** She is speaking or writing (`on`), or it was nothing. Nothing is pressed meanwhile, and what she will need is read. */
export function listenPanel(app: App, body: Record<string, unknown>) {
  const panel = panelOf(app)
  if (!newer(panel, body.n)) return { ok: false }
  panel.speaking = body.on === true ? performance.now() + SPEAKING_MS : 0
  if (body.on === true) {
    panel.her = performance.now()
    if (!fresh(panel)) panel.look = look(app, panel)
    void prime(app, panel).catch((e) => log.info('warming the model for the panel failed:', e?.message ?? e))
  }
  wake(panel)
  return { ok: true }
}

function newer(panel: Panel, n: unknown): boolean {
  if (typeof n !== 'number' || !Number.isInteger(n) || n <= panel.heard) return false
  panel.heard = n
  return true
}

/** Her words, whole. Said while Faro works, they reach the work under way. */
export function sayPanel(app: App, body: Record<string, unknown>) {
  const panel = panelOf(app)
  const text = String(body.text ?? '').trim().slice(0, 20_000)
  const requestId = typeof body.requestId === 'string' && body.requestId ? body.requestId.slice(0, 100) : undefined
  // The answer to this one got lost on the way: it is in already.
  const kept = requestId && panel.born ? app.runtime.accepted(panel.chat, requestId) : undefined
  if (kept) return { ...state(app, panel), sent: true, messageId: kept.messageId }
  if (typeof body.n === 'number' && body.n < panel.stopped) return { ...state(app, panel), sent: false }
  newer(panel, body.n)
  panel.speaking = 0
  panel.her = performance.now()
  wake(panel)
  const decided = decideAsked(app, panel, body.answers, text, requestId)
  if (decided) return decided
  const running = app.runtime.isRunning(panel.chat)
  if (!text || (running ? onlyNod(text) : panel.guide && atIt(text) && !asksHer(lastSaid(app, panel)))) return { ...state(app, panel), sent: false }
  if (asksToStop(text, !running && !awaits(app, panel))) return { ...stopPanel(app, body), sent: false }
  // What a page or an app of this chat waits for goes to its field, as from the chat itself: the model never reads it.
  const code = panel.born ? chatCode(panel.chat, text) : undefined
  if (code) {
    herCode(app, panel.chat, code)
    return { ...state(app, panel), sent: true }
  }
  if (privateAsWritten(text) || isVaultSecretText(text) || looksLikeCard(text)) throw new UserError(say('computer.companionSecret'), 400, 'companion_secret')
  const agent = mainAgent(app)
  if (!panel.born) {
    createConversation(app.db, agent.id, 'chat', '', false, { bank: 0, tainted: false, id: panel.chat })
    panel.born = true
  }
  dim(app, panel)
  panel.adrift = 0
  const sent = app.runtime.send(panel.chat, { text, requestId, source: 'mac', delivery: 'queue' })
  if (sent.queued && sent.messageId) app.runtime.steer(panel.chat, sent.messageId)
  warmed.set(app, performance.now())
  return { ...state(app, panel), sent: true, messageId: sent.messageId }
}

const lastSaid = (app: App, panel: Panel) =>
  app.db.get<{ content: string }>("SELECT content FROM messages WHERE conversation_id = ? AND role = 'assistant' AND content <> '' ORDER BY seq DESC LIMIT 1", panel.chat)?.content ?? ''

/**
 * Her yes or her no to what the panel shows her that Faro asks leave for. Money and what needs her finger are not a
 * word: the panel takes her to where that is given.
 */
function decideAsked(app: App, panel: Panel, answers: unknown, text: string, requestId?: string) {
  const { approval: asked, yes } = (answers ?? {}) as { approval?: unknown; yes?: unknown }
  if (typeof asked !== 'string' || typeof yes !== 'boolean') return undefined
  // Decided meanwhile from another of her screens: these are words like any other.
  if (!app.db.get("SELECT 1 FROM approvals WHERE id = ? AND conversation_id = ? AND status = 'pending'", asked, panel.chat)) return undefined
  const approval = app.approvals.get(asked)
  if (yes && (approval.tier >= 3 || isMoney(approval.action))) return { ...state(app, panel), sent: false, review: approval.id }
  app.approvals.decide(approval.id, yes ? 'approve' : 'deny', { by: 'desktop', strong: false })
  const message = app.conversations.add(panel.chat, { role: 'user', source: 'mac', content: text, meta: { verificationReply: approval.id, ...(requestId ? { requestId } : {}) } })
  return { ...state(app, panel), sent: true, messageId: message.id }
}

/** With its turn over, it still waits for something of hers: leave for a step, or her press where the light is. */
const awaits = (app: App, panel: Panel) => !!panel.guide || !!app.db.get("SELECT 1 FROM approvals WHERE conversation_id = ? AND status = 'pending'", panel.chat)

/** Esc twice, the button, or «para»: everything it was doing here ends. */
export function stopPanel(app: App, body: Record<string, unknown> = {}) {
  const panel = panelOf(app)
  if (newer(panel, body.n)) panel.stopped = panel.heard
  panel.speaking = 0
  const waited = awaits(app, panel)
  dim(app, panel)
  const stopped = (panel.born && app.runtime.stop(panel.chat, 'her')) || waited || performance.now() - panel.esc < SAME_ESC_MS
  wake(panel)
  return { ...state(app, panel), stopped }
}

/** The light goes out, and with it the step of a guide it was waiting on. */
function dim(app: App, panel: Panel) {
  panel.guide = undefined
  lit()
  if (panel.watched !== undefined) helper(app, { op: 'clear' }).catch(() => undefined)
}

// ── Her hands, and the light ──

function watch(app: App, panel: Panel) {
  const engine = nativeComputerEngine(app)
  if (!engines.has(engine)) {
    engines.add(engine)
    engine.on('event', (e: any) => {
      const open = panels.get(app)
      if (!open) return
      // A helper that started again knows nothing of the panel.
      if (e.event === 'ready' && open.watched !== engine.generation) watch(app, open)
      if (e.event === 'cancelled' && e.reason === 'esc') open.esc = performance.now()
      if (e.event !== 'companion') return
      if (e.touch && Number.isInteger(e.windowId)) {
        open.hands = { window: e.windowId, at: open.her = performance.now() }
        wake(open)
      } else if (typeof e.mark === 'string') {
        lit()
        void followGuide(app, open, e.mark, e.pressed === true).catch((err) => log.warn('the guide could not go on:', err?.message ?? err))
      }
    })
  }
  const asked = helper(app, { op: 'watch', conversationId: panel.chat, ...panel.at }, 10_000)
  panel.watched = engine.generation
  asked.catch(() => undefined)
}

/** Where the light is, for the panel: it looks that way, and steps aside from what it would cover. Only this Mac hears it. */
const lit = (at?: { x: number; y: number; w: number; h: number }, passing = false) => bus.publish({ type: 'companion.light', at, passing })

/** She pressed what it showed her, or it is no longer there: the guide goes on from how the window is now. */
async function followGuide(app: App, panel: Panel, mark: string, pressed: boolean) {
  const guide = panel.guide
  if (guide?.mark !== mark) return
  panel.guide = undefined
  panel.adrift = pressed ? 0 : panel.adrift + 1
  if (panel.adrift > 2) return
  await sleep(REACTS_MS, panel.gone.signal)
  panel.look = undefined
  const what = guide.name ? `«${guide.name}»` : 'lo que le señalaste'
  app.runtime.resume(panel.chat, pressed ? `[Tu persona pulsó ${what}. Sigue con lo que toca.]` : `[${what[0]!.toUpperCase()}${what.slice(1)} ya no está a la vista. Mira cómo está ahora y sigue con lo que toca.]`, 'mac', true, false, guide.human)
}

async function light(app: App, panel: Panel, at: LightAt, why: 'press' | 'show', guide?: { name: string; human?: string }): Promise<boolean> {
  if (panels.get(app) !== panel) return false
  const shown = await helper(app, { op: 'mark', why, ...at })
  if (why === 'show') panel.guide = shown?.mark && guide ? { mark: shown.mark, ...guide } : undefined
  if (typeof shown?.mark !== 'string') {
    lit()
    return false
  }
  if (shown.at) lit(shown.at, why === 'press')
  return true
}

/**
 * Until she stops speaking and, for a step on a window, until her hands leave it. Her new words end the wait too:
 * the step they find is never the one she wants (`waitsBehind`, and runtime.ts holdForCorrection).
 */
export async function settled(app: App, ctx: ToolContext, windowId?: number): Promise<void> {
  const until = performance.now() + HOLD_MS
  for (;;) {
    ctx.signal.throwIfAborted()
    const panel = panels.get(app)
    if (panel?.chat !== ctx.conversationId || ctx.waitsBehind?.() === 'her') return
    const now = performance.now()
    const hands = windowId !== undefined && panel.hands?.window === windowId ? panel.hands.at + HANDS_MS : 0
    const rest = Math.max(panel.speaking, hands) - now
    if (rest <= 0) return
    if (now > until) throw new ToolError('Tu persona está usando esa ventana. No hice este paso. Si puede esperar, dile que sigues cuando termine; si no, hazlo de otro modo.')
    await new Promise<void>((done) => {
      const end = () => {
        clearTimeout(timer)
        panel.wakes.delete(end)
        ctx.signal.removeEventListener('abort', end)
        done()
      }
      const timer = setTimeout(end, rest)
      panel.wakes.add(end)
      ctx.signal.addEventListener('abort', end, { once: true })
    })
  }
}

// ── What it sees before she has finished ──

const fresh = (panel: Panel) => !!panel.look && performance.now() - panel.look.at < LOOK_MS && !(panel.hands && panel.hands.at > panel.look.at)

function look(app: App, panel: Panel): Look {
  const view: PanelView = {}
  const agent = app.agents.main()!
  const ctx: ToolContext = { app, agent, conversationId: panel.chat, runId: 'panel', signal: AbortSignal.any([panel.gone.signal, AbortSignal.timeout(5000)]), depth: 0, tainted: true }
  if (panel.watched !== nativeComputerEngine(app).generation) watch(app, panel)
  const read = readPanel(ctx, view, { pointer: () => helper(app, { op: 'pointer' }) })
  read.catch(() => undefined)
  return { at: performance.now(), view, read }
}

/** The beginning every request of the panel shares, sent while she still speaks: her words find it read, and the line open. */
async function prime(app: App, panel: Panel) {
  if (performance.now() - (warmed.get(app) ?? -Infinity) < WARM_MS || app.runtime.isRunning(panel.chat)) return
  warmed.set(app, performance.now())
  const agent = app.agents.main()
  if (!agent) return
  const [cfg, info] = await Promise.all([app.providers.config(agent.provider), app.providers.modelInfo(agent.provider, agent.model).catch(() => undefined)])
  const tools = new Beside(app, panel).tools(toolsFor(app, agent), info?.vision ?? false)
  const chat = panel.born ? app.conversations.get(panel.chat) : undefined
  const memory = chat ? freezeMemory(app, chat, agent, tools, app.conversations.lastActivity(chat.id)) : { text: memorySection(app, agent).text, skills: skillsSection(app, agent, tools) }
  const history: ChatMessage[] = chat ? await app.conversations.providerHistory(chat, false, Infinity, agent.provider, 'work', new Map()) : []
  const request = {
    model: agent.model,
    system: systemPrompt(app, agent, tools, memory.text, memory.skills, { conversationId: panel.chat, bank: 0, beside: true }),
    messages: [...history, { role: 'user' as const, content: '…' }],
    tools: chatSpecs(specs(tools, app.host), { storeWeb: app.storeWeb, attachments: false, incognito: false, privateSearch: app.db.setting('web.privateSearchOnly', false), parallelWork: false }),
    reasoning: quick(agent, app.runtime.reasoningFor(agent, info, false), info),
    cacheKey: `agent:${agent.id}`, agentId: agent.id, userId: app.installId, host: app.host,
    signal: AbortSignal.any([panel.gone.signal, AbortSignal.timeout(30_000)]),
  }
  if (panel.gone.signal.aborted) return
  // Only its beginning is wanted: the answer is let go of at its first word.
  for await (const _ of app.providers.get(agent.provider).chat(request, cfg)) break
}

// ── One turn beside her ──

/** What a turn has of the panel. It keeps what it saw when the panel closes, and goes on with everything it can do. */
export class Beside {
  private seen = new Seen()
  private view: PanelView = {}
  private all: Tool[] = []
  /** Why the window in front could not be read, as the model was last told. */
  private unread?: string
  private app: App
  private panel: Panel

  constructor(app: App, panel: Panel) {
    this.app = app
    this.panel = panel
  }

  get here(): boolean {
    return panels.get(this.app) === this.panel
  }

  /** Moves when what it can use here does. */
  get reach(): string {
    return this.here ? [...this.panel.groups].join() : 'away'
  }

  /** What acts on the window they are in, and the rest of what it can do a step away: a short list answers sooner. */
  tools(all: Tool[], vision: boolean): Tool[] {
    this.all = all
    if (!this.here) return all
    const { app, panel } = this
    const mine = panelTools(all, {
      view: this.view, vision,
      settled: (ctx, windowId) => settled(app, ctx, windowId),
      hers: () => panel.hands?.window,
      light: (at, why, guide) => light(app, panel, at, why, guide),
    })
    const others = [...new Set(all.map((t) => t.group))].filter((g) => g !== 'mac')
    const closed = others.filter((g) => !panel.groups.has(g))
    return [...mine, ...all.filter((t) => t.group !== 'mac' && panel.groups.has(t.group)), ...(closed.length ? [moreTools(panel, closed)] : [])]
  }

  /** One it knows by its name and calls before asking for its group: it is there, like any of its own. */
  named(tools: Tool[], name: string): Tool[] {
    const tool = this.here && !tools.some((t) => t.name === name) ? this.all.find((t) => t.name === name && t.group !== 'mac') : undefined
    if (!tool) return tools
    this.panel.groups.add(tool.group)
    return [...tools, tool]
  }

  /** The window she has in front, as a line that stays in the chat. Nothing when it is as the model already knows it. */
  async front(signal: AbortSignal): Promise<string | undefined> {
    if (!this.here) return undefined
    if (!fresh(this.panel)) this.panel.look = look(this.app, this.panel)
    const { read, view } = this.panel.look!
    const r = await Promise.race([read.catch((e) => (e instanceof MacToolError ? e : undefined)), sleep(LOOK_WAIT_MS, signal).catch(() => undefined)])
    if (r instanceof MacToolError) {
      // A private one, or one that does not answer: what it can do about it, without going to look again.
      if (this.unread === r.message) return undefined
      this.unread = r.message
      return `No pudiste leer la ventana que tiene delante. ${r.message}`
    }
    this.unread = undefined
    if (!r?.seen) return undefined
    const known = this.view.now
    if (known && view.now && known.windowId === view.now.windowId && known.tree === view.now.tree) return undefined
    Object.assign(this.view, { at: view.at, now: view.now, told: view.now })
    return this.keep(r.content.replace('Ventana leída', 'Tiene delante'), r)
  }

  /** What the chat keeps of a step's result. */
  keep(content: string, r: ToolResult): string {
    return r.seen ? this.seen.keep(content, r.seen) : content
  }

  /** What was seen, laid over what was kept of it. */
  over(history: ChatMessage[]): ChatMessage[] {
    return this.seen.over(history)
  }

  /** The model has just answered: its steps go to what it had read when it did. */
  answered() {
    this.view.told = this.view.now
    this.view.halted = false
  }

  picture(agent: { provider: string; model: string }, vision: boolean) {
    return this.here ? latestFrame(this.app, this.panel.chat, agent, vision) : undefined
  }
}

const GROUPS: Partial<Record<ToolGroup, string>> = {
  memory: 'memoria', tasks: 'agenda, recordatorios y rutinas', notify: 'avisos y preguntas', web: 'buscar y leer en la web', browser: 'tu propio navegador',
  credentials: 'Cofre', payments: 'pagos', files: 'archivos', apps: 'calendario y recordatorios de Apple', mail: 'correo', contacts: 'contactos', notes: 'notas',
  shortcuts: 'atajos', messages: 'mensajes', images: 'crear imágenes', visuals: 'gráficas y presentaciones', plugins: 'extensiones', shell: 'terminal', mcp: 'conectores',
}
const moreTools = (panel: Panel, closed: ToolGroup[]) => defineTool<{ groups: ToolGroup[] }>({
  name: 'more_tools', group: 'mac',
  description: `Trae otras herramientas tuyas, para lo que no se hace en la ventana: ${closed.map((g) => `${g} (${GROUPS[g] ?? g})`).join(', ')}.`,
  parameters: obj({ groups: { type: 'array', minItems: 1, items: { type: 'string', enum: closed } } }, ['groups']),
  describe: () => ({ tool: 'more_tools', category: 'mac', tier: 0, title: say('computer.companionMore'), details: {} }),
  async run({ groups }) {
    const wanted = closed.filter((g) => Array.isArray(groups) && groups.includes(g))
    for (const g of wanted) panel.groups.add(g)
    return { content: wanted.length ? 'Ya las tienes.' : `Elige entre: ${closed.join(', ')}.` }
  },
})

/** The panel, for a turn of the chat it is on. */
export function beside(app: App, conversationId: string): Beside | undefined {
  const panel = panels.get(app)
  return panel?.chat === conversationId ? new Beside(app, panel) : undefined
}

/** She is there and waits for each step: in «Automático», no more thought than that allows. A level she chose is hers. */
export const quick = (agent: Agent, level: ReasoningLevel, info: ModelInfo | undefined): ReasoningLevel =>
  agent.reasoning === 'auto' && !['off', 'minimal', 'low'].includes(level) && supportedEfforts(agent.provider, agent.model, info).includes('low') ? 'low' : level
