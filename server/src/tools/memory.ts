import { MEMORY_KINDS, containedIn, detectStoredSecret, terms } from '../memory/memory.ts'
import { forgetSummary } from '../memory/forget.ts'
import { memoryProvenance, type MemorySource } from '../memory/provenance.ts'
import { howItStands, type Matter } from '../memory/matters.ts'
import { inHand, recollect } from '../memory/recollect.ts'
import { quotedFrom } from '../memory/reflect.ts'
import { open } from '../memory/reread.ts'
import { CATEGORY_LABEL, decideScope, isCategory, mayKeepSensitive, SENSITIVE_CATEGORIES } from '../memory/sensitive.ts'
import { handsBlock, recollectionBlock } from '../memory/told.ts'
import { bankCarried, notebookMarks, saveNotebook } from '../services/bank-context.ts'
import { currentHumanInstruction } from '../services/payment-trust.ts'
import { language, say } from '../i18n/index.ts'
import { herWord } from '../../../shared/her-words.ts'
import { bool, defineTool, num, obj, str, ToolError, type Tool, type ToolContext, type ToolResult } from './types.ts'

/*
 * Her memory in the agent's hands: remember, search, open what was found, correct or forget, and its own notebook. What
 * a turn is told without asking is memory/recollect.ts; the rules on what is delicate, in memory/sensitive.ts.
 */

/** What these memories carry of her bank data: the run that reads them carries it too (services/bank-context.ts). */
const banked = (memories: { bank?: number }[]) => Math.max(0, ...memories.map((m) => m.bank ?? 0))

/** Sharing is an instruction in this turn; a later settings change wins over an earlier chat grant. */
function validateMemoryShare(ctx: ToolContext, quote: string) {
  const human = currentHumanInstruction(ctx)
  if (!quotedFrom(quote, [human.content])) throw new ToolError('Para compartir un recuerdo necesito tus palabras literales en el mensaje actual.')
  const changes = ctx.app.db.all<{ changed_at: string; preceding_message_ids: string }>('SELECT changed_at, preceding_message_ids FROM memory_scope_changes WHERE changed_at >= ?', human.createdAt)
  if (changes.some(r => r.changed_at > human.createdAt || JSON.parse(r.preceding_message_ids).includes(human.id))) throw new ToolError('Cambiaste los permisos después de esa petición. La configuración actual se conserva; compartir requiere una instrucción nueva.')
}

/** "Ana, su hermana" → { name: "Ana", relation: "hermana" }. */
function parseSubject(about?: string, kind?: string) {
  if (!about?.trim()) return null
  const [name, relation] = about.split(/,|\(|\)/).map((x) => x.trim()).filter(Boolean)
  return { name, relation: relation?.replace(/^(mi|su|tu|sus|mis|tus)\s+/i, ''), kind }
}

const shortDate = (iso: string) => new Date(iso).toLocaleDateString(language().locale, { day: 'numeric', month: 'short', year: 'numeric' })

/** Approval titles read as one question («¿Guardar en tu memoria «…»?»): what they quote stays short. */
export const clipTitle = (text: string, max = 90) => {
  // «Vive en Valencia.» inside a question reads better without its own full stop.
  const s = String(text ?? '').replace(/\s+/g, ' ').trim().replace(/(?<!\.)\.$/, '')
  return s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`
}

/** The full text in the details only when the title had to shorten it. */
const whole = (text: string): Record<string, string> => (clipTitle(text).endsWith('…') ? { Texto: String(text) } : {})

/**
 * A memory this agent may know, or nothing: an id it was never shown (another agent's own, one she kept for others,
 * a sensitive one it may not know here) is answered as if it did not exist, and is never changed through it.
 */
function visibleMemory(ctx: { app: any; agent?: any; tainted?: boolean }, memoryId: string, opts: { forget?: boolean } = {}): any {
  let m
  try {
    m = ctx.app.memory.get(memoryId)
  } catch {
    throw new ToolError('No encontré ese recuerdo.')
  }
  // Forgetting is always allowed on what it may know of hers, even a sensitive one after reading something untrusted.
  if (ctx.agent && !ctx.app.memory.canSee(ctx.agent, m, { clean: opts.forget || !ctx.tainted })) throw new ToolError('No encontré ese recuerdo.')
  return m
}

/** Before asking her to approve: a memory that exists but this agent may not know is refused as «not found». */
function hiddenFrom(ctx: { app: any; agent?: any; tainted?: boolean }, memoryId: string, opts: { forget?: boolean } = {}) {
  let exists = false
  try {
    exists = !!ctx.app?.memory?.get(memoryId)
  } catch {}
  if (exists) visibleMemory(ctx, memoryId, opts)
}

/** A memory by what it says, never by its id. */
function memoryText(ctx: { app: any; agent?: any; tainted?: boolean }, memoryId: string): string {
  try {
    return `«${clipTitle(visibleMemory(ctx, memoryId).content, 70)}»`
  } catch {
    return 'un recuerdo'
  }
}

/**
 * Incognito: nothing from this conversation is kept, not even what the agent would save on purpose; nor from work
 * that came from an incognito chat (a task, a routine, a message: ctx.incognito).
 */
function refuseInIncognito(ctx: { app: any; conversationId: string; incognito?: boolean }) {
  let incognito = !!ctx.incognito
  try {
    incognito ||= !!ctx.app.conversations.get(ctx.conversationId).incognito
  } catch {}
  if (incognito) throw new ToolError('Esta conversación es de incógnito: tu persona pidió que no se guarde nada de ella. No lo guardes ni digas que lo guardaste.')
}

/** Whether this run's work comes from an incognito chat (its own conversation, or what it works on). */
export function fromIncognito(ctx: { app: any; conversationId: string; incognito?: boolean }): boolean {
  try {
    refuseInIncognito(ctx)
    return false
  } catch {
    return true
  }
}

/** The person's own words in this conversation (shared/her-words.ts). */
function personTexts(ctx: { app: any; conversationId: string }): string[] {
  return ctx.app.conversations
    .messages(ctx.conversationId, { limit: 30 })
    .filter(herWord)
    .map((m: any) => m.content)
}

/**
 * Whether this run may know delicate things: a chat with her that read nothing untrusted (not a delegated task, not a
 * routine). The same rule recall uses (agents/runtime.ts).
 */
function cleanRun(ctx: { app: any; conversationId: string; tainted?: boolean; task?: unknown }): boolean {
  if (ctx.tainted || ctx.task) return false
  let kind: string | undefined
  try {
    kind = ctx.app.conversations?.get(ctx.conversationId)?.kind
  } catch {
    // No such conversation (a run with no stored chat): only its taint and its task decide.
  }
  return kind === undefined || kind === 'chat'
}

/** «Faro y Compras»: the agents that know one memory now (in a clean chat with her). */
function whoKnows(ctx: { app: any }, m: any): string {
  const names = ctx.app.agents
    .list()
    .filter((a: any) => ctx.app.memory.canSee(a, m, { clean: true }))
    .map((a: any) => a.name)
  return names.length > 1 ? `${names.slice(0, -1).join(', ')} y ${names.at(-1)}` : (names[0] ?? 'ningún agente')
}

/** Who knows a delicate one, said to the agent that saved it: «solo lo sabes tú», «lo sabéis tú y Faro». */
function youAndWho(ctx: { app: any; agent: any }, m: any): string {
  const others = ctx.app.agents
    .list()
    .filter((a: any) => a.id !== ctx.agent.id && ctx.app.memory.canSee(a, m, { clean: true }))
    .map((a: any) => a.name)
  const mine = ctx.app.memory.canSee(ctx.agent, m, { clean: true })
  const list = others.length > 1 ? `${others.slice(0, -1).join(', ')} y ${others.at(-1)}` : others[0]
  if (mine) return list ? `lo sabéis tú y ${list}` : 'solo lo sabes tú'
  return list ? `lo sabe${others.length > 1 ? 'n' : ''} ${list}, tú no` : 'no lo sabrá ningún agente'
}

const SENSIBLE = ['no', ...SENSITIVE_CATEGORIES] as const

const memoryRemember = defineTool<{ content: string; kind?: string; importance?: number; para?: string; sensible?: string; share?: string; con?: string[]; valid_until?: string; about?: string; about_kind?: string } & MemorySource>({
  name: 'memory_remember',
  group: 'memory',
  description: 'Recuerda lo duradero que ella pida o sea esencial (identidad, personas, reglas); el resto se aprende solo. Breve, tercera persona; cambios: memory_update. evidence literal; source_message_id identifica humano/tool. Sin soporte, inferencia. Delicado sólo si pidió recordarlo o cambia la ayuda. Nunca secretos.',
  parameters: obj(
    {
      content: str('Una oración autocontenida'),
      evidence: str('Cita literal de la fuente'),
      source_message_id: str('Mensaje fuente de este chat (humano/tool)'),
      kind: str('person: humano concreto; fact: identidad', { enum: [...MEMORY_KINDS] }),
      importance: num('1 = trivial … 5 = esencial', { minimum: 1, maximum: 5 }),
      para: str('todos: su vida, útil a cualquiera de sus agentes; mí: solo tu trabajo', { enum: ['todos', 'mí'] }),
      sensible: str('Si es delicado, su tema; si no, no', { enum: [...SENSIBLE] }),
      share: str('Solo si pide que otros agentes lo sepan: sus palabras literales'),
      con: { type: 'array', items: { type: 'string' }, description: 'Con share: los agentes que nombró (vacío = todos)' },
      valid_until: str('Si solo vale hasta una fecha: ISO 8601'),
      about: str('De quién o qué trata, si no es de ella: "Ana, su hermana"'),
      about_kind: str('Tipo de about (no supongas que es una persona)', { enum: ['person', 'place', 'pet', 'organization', 'thing'] }),
    },
    ['content'],
  ),
  // After reading untrusted content, any durable memory is what an injection would aim for: she approves it.
  describe: (a, ctx) => (refuseInIncognito(ctx), { tool: 'memory_remember', category: 'memory', tier: ctx.tainted ? 2 : 0, title: say('core.guardarEnTuMemoriaCliptitle', { clipTitle: clipTitle(a.content) }), details: whole(a.content) }),
  async run(a, ctx) {
    refuseInIncognito(ctx)
    const mine = a.para === 'mí' || a.para === 'mi'
    const theirWords = personTexts(ctx)
    // Sharing is hers to decide: only with her literal words, said in this conversation.
    if (a.share && !mine) validateMemoryShare(ctx, a.share)
    const label = a.sensible && a.sensible !== 'no' && isCategory(a.sensible) ? a.sensible : undefined
    // Who knows it (memory/sensitive.ts), the same rule the reflection uses: the model's label or the words themselves.
    const scope = decideScope({
      content: a.content,
      kind: a.kind,
      agent: ctx.agent,
      onlyMe: !!mine,
      shareAsked: !!a.share,
      inTask: !!ctx.task,
      hint: a.para === 'todos' ? 'todos' : mine ? 'agente' : undefined,
      sensitive: label ? true : undefined,
      category: label,
    })
    let audience: string[] | null = null
    if (scope.sensitive) {
      const topic = CATEGORY_LABEL[scope.category ?? 'otro'].toLowerCase()
      // In a task the words are another agent's, not hers: nothing delicate is kept from there (A4).
      if (ctx.task) throw new ToolError(`Es un dato delicado (${topic}) y estás en un encargo: no se guarda. Úsalo solo para este trabajo; lo que se recuerda de ella lo decide ella en sus conversaciones.`)
      // One rule for delicate things (M6), the same the constitution and the reflection follow.
      if (!mayKeepSensitive(theirWords.slice(-6), a.content)) throw new ToolError('Lo delicado (salud, dinero, creencias…) solo se guarda si tu persona te pide que lo recuerdes o si cambia cómo ayudarla. No lo guardes ni digas que lo guardaste.')
      // She asked that other agents know it: exactly those (and you, and her main agent).
      if (a.share && !mine) {
        const named = (Array.isArray(a.con) ? a.con : []).map((n) => ctx.app.agents.findByName(String(n))).filter(Boolean)
        const main = ctx.app.agents.list().find((x: any) => x.role === 'main')
        audience = [...new Set([...(main ? [main.id] : []), ctx.agent.id, ...(named.length ? named : ctx.app.agents.list()).map((x: any) => x.id)])]
      }
    }
    const m = ctx.app.memory.remember({
      content: a.content,
      kind: a.kind,
      importance: a.importance,
      agentId: scope.agentId,
      learnedBy: ctx.agent.id,
      sensitive: scope.sensitive || undefined,
      sensitiveCategory: scope.category,
      audience,
      mergeAudience: !!a.share,
      ...memoryProvenance(ctx.app, ctx.conversationId, a.content, a),
      validTo: a.valid_until,
      volatility: a.valid_until ? 'volatile' : undefined,
      subject: parseSubject(a.about, a.about_kind),
    })
    // Said again and kept as one memory: her request to share reaches that one too.
    if (audience && m.audience?.join() !== audience.join()) ctx.app.memory.shareWith(m.id, audience)
    const kept = ctx.app.memory.get(m.id)
    const again = kept.evidenceCount > 1 ? 'Ya lo sabías: queda confirmado' : 'Guardado'
    const multi = ctx.app.agents.list().length > 1
    // What the agent may tell her is exactly what will happen (A4): who knows it, and where.
    if (kept.sensitive) {
      const topic = CATEGORY_LABEL[kept.sensitiveCategory ?? 'otro'].toLowerCase()
      return {
        content: multi
          ? `${again} (${kept.id}). Es delicado (${topic}): ${youAndWho(ctx, kept)}, solo en conversaciones con ella que no hayan leído nada de fuera. Ningún otro agente lo sabrá, ni en encargos: si otro agente necesita tenerlo en cuenta, pásale la necesidad, no el dato («sin azúcar», «presupuesto ajustado»).`
          : `${again} (${kept.id}). Es delicado (${topic}): queda protegido y solo se usa en conversaciones privadas con ella que no hayan leído contenido de fuera.`,
      }
    }
    if (kept.agentId) return { content: multi ? `${again} (${kept.id}); solo lo sabes tú: los demás agentes no lo verán.` : `${again} (${kept.id}).` }
    if (!multi) return { content: `${again} (${kept.id}).` }
    const everyone = !kept.audience && ctx.app.agents.list().every((x: any) => ctx.app.memory.canSee(x, kept, { clean: true }))
    return { content: `${again} (${kept.id}); lo saben ${everyone ? `todos sus agentes (${whoKnows(ctx, kept)})` : whoKnows(ctx, kept)}.` }
  },
})

const memorySearch = defineTool<{ query?: string; since?: string; until?: string; chat?: string; agent?: string }>({
  name: 'memory_search',
  group: 'memory',
  description:
    'Recuerda: lo que sabes de ella y de su gente, lo que se dijo en cualquier conversación, lo que decidió, lo que hiciste y lo que tenéis entre manos, con su fecha. ' +
    'Cada cosa trae su [referencia]; memory_open la lee entera.',
  parameters: obj({
    query: str('Qué buscar: un tema, un nombre, una frase. Sin él, lo que tenéis entre manos y lo último que se habló (o lo de esas fechas)'),
    since: str('Desde qué día (AAAA-MM-DD)'),
    until: str('Hasta qué día, incluido (AAAA-MM-DD)'),
    chat: str('Solo en esa conversación (cnv_…)'),
    agent: str('Lo que otro agente comparte contigo'),
  }),
  describe: (a) => ({ tool: 'memory_search', category: 'memory', tier: 0, title: a.agent ? say('memory.buscarEnLoQueComparte', { name: a.agent, q: a.query ?? '' }) : a.query ? say('memory.buscar', { q: a.query }) : say('memory.recordar'), details: {} }),
  async run(a, ctx) {
    const { app } = ctx
    // What she writes in an incognito chat (or a run born there), or in one that read her bank data, is searched by
    // words on the Mac, never sent to an embedder.
    const privately = fromIncognito(ctx)
    const remote = !privately && !bankCarried(app.db, ctx.conversationId)
    const query = a.query?.trim() ?? ''
    if (a.agent) {
      const owner = app.agents.findByName(a.agent)
      if (!owner) throw new ToolError(`No existe el agente ${a.agent}`)
      if (owner.id !== ctx.agent.id) {
        // Another agent's memory only through the broker: both keys, audited, and what stays back only counted.
        const r = await app.broker.readMemories({ peer: ctx.agent, owner, query, taskId: ctx.task?.id, chain: ctx.task?.chain, remote })
        if (!r.allowed) return { content: r.reason }
        const held = r.withheld ? ` (${r.withheld} recuerdo(s) retenido(s))` : ''
        return { content: r.memories.length ? `${owner.name} comparte contigo${held}:\n${r.text}` : `${owner.name} no comparte nada sobre eso contigo${held}.`, bank: banked(r.memories) }
      }
    }
    const span = daySpan(a.since, a.until)
    const clean = cleanRun(ctx)
    const parts: string[] = []
    let bank = 0
    if (query && !a.chat) {
      // Health and other sensitive memories reach the same place as in recall: the main agent (or an agent she lets
      // know that topic), in a run that has read nothing untrusted. Anyone else searching for them finds nothing.
      const may = (m: any) => app.memory.mayKnowSensitive(ctx.agent, m, clean)
      const someone = app.memory.about(query, ctx.agent.id)
      const known = new Set<string>()
      const line = (m: any, when = shortDate(m.lastConfirmedAt ?? m.updatedAt)) => {
        known.add(m.id)
        bank = Math.max(bank, m.bank ?? 0)
        return `- [${m.id}] ${m.content} (${ORIGIN[m.origin] ?? m.origin}, ${when})`
      }
      if (someone.entity) {
        const e = someone.entity
        parts.push(`${e.name}${e.relation ? ` (${e.relation})` : ''}${e.card ? `: ${e.card}` : ''}`)
        const past = someone.past.filter(may)
        const facts = someone.facts.filter(may).slice(0, 12).map((m) => line(m))
        if (facts.length) parts.push('Hoy:', ...facts)
        if (past.length) parts.push('Antes:', ...past.slice(0, 6).map((m) => line(m, `hasta ${shortDate(m.validTo ?? m.updatedAt)}`)))
      }
      const found = (await app.memory.find(query, ctx.agent.id, 24, undefined, { remote })).filter((m) => may(m) && !known.has(m.id)).slice(0, someone.entity ? 6 : 12)
      if (found.length) parts.push(someone.entity ? 'También sabes:' : 'Lo que sabes:', ...found.map((m) => line(m)))
    }
    if (!query && !a.chat && !span && !privately && !ctx.depth) {
      const hands = inHand(app, { agentId: ctx.agent.id, conversationId: ctx.conversationId, clean, tainted: !!ctx.tainted, bank: 2 }, true)
      if (hands.length) parts.push(handsBlock(hands)!)
      bank = Math.max(bank, ...hands.map((t) => t.bank))
    }
    // Everything she and Faro said, in any of its conversations; work that came from another agent, or from an
    // incognito chat, only what is of its own.
    const past = await recollect(app, {
      agentId: ctx.agent.id, conversationId: ctx.conversationId, text: query, clean, tainted: !!ctx.tainted, bank: 2, remote, signal: ctx.signal,
      ...(span ? { span } : {}), only: a.chat ?? (privately || ctx.depth ? ctx.conversationId : undefined), inView: !!a.chat,
      latest: !query, search: true, most: 8, budget: 5200,
    })
    if (past.told.length) {
      parts.push(...(parts.length ? [''] : []), recollectionBlock(past.told)!)
      bank = Math.max(bank, ...past.told.map((t) => t.bank))
    }
    if (!parts.length) return { content: `No recuerdas nada ${query ? `de «${query}»` : 'de esas fechas'}. Prueba con otras palabras; si no aparece, no lo inventes: pregúntaselo.` }
    return { content: parts.join('\n'), bank }
  },
})

const ORIGIN: Record<string, string> = { stated: 'te lo dijo', observed: 'lo viste', inferred: 'lo dedujiste', user_ui: 'lo escribió ella' }

/** The days a search asks for, whole, by her clock. */
function daySpan(since?: string, until?: string) {
  const day = (s: string | undefined, end: boolean) => {
    if (!s?.trim()) return undefined
    const m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s.trim())
    if (!m) throw new ToolError('La fecha va como AAAA-MM-DD.')
    return new Date(Number(m[1]), Number(m[2]) - 1, Number(m[3]) + (end ? 1 : 0)).getTime()
  }
  const from = day(since, false)
  const to = day(until, true)
  return from === undefined && to === undefined ? undefined : { from: from ?? 0, to: to ?? Date.now() + 60_000, exact: true }
}

const memoryOpen = defineTool<{ ref: string; find?: string; from?: number }>({
  name: 'memory_open',
  group: 'memory',
  description: 'Lee entero algo de antes por su referencia: un momento de una charla (r123), una conversación (cnv_…), un mensaje o el resultado de una herramienta (msg_…), una decisión (ask_…), algo que hiciste (act_…), un asunto y dónde se habló (mat_…) o un recuerdo y de dónde salió (mem_…).',
  parameters: obj({
    ref: str('La referencia, como te la dieron'),
    find: str('En una conversación: solo lo que diga esto, también dentro de los resultados de herramientas'),
    from: num('Carácter desde el que seguir un texto largo'),
  }, ['ref']),
  describe: (a, ctx) => ({ tool: 'memory_open', category: 'memory', tier: 0, title: /mem_/.test(a.ref) ? say('memory.deDondeSale', { memory: memoryText(ctx, a.ref.replace(/[[\]]/g, '')) }) : say('memory.continuityTitle'), details: {} }),
  async run(a, ctx) {
    const ref = String(a.ref ?? '').trim().replace(/^\[|\]$/g, '')
    if (ref.startsWith('mem_')) return whence(ctx, ref)
    return open(ctx.app, { agentId: ctx.agent.id, conversationId: ctx.conversationId, ref, find: a.find, from: a.from, clean: cleanRun(ctx), tainted: !!ctx.tainted, ownOnly: fromIncognito(ctx) || !!ctx.depth })
  },
})

/** A memory and how Faro came to know it: her words, where she said them, and what it was before. */
function whence(ctx: ToolContext, memoryId: string): ToolResult {
  const m = visibleMemory(ctx, memoryId)
  const { db } = ctx.app
  const said = m.conversationId && db.get<{ seq: number; conversation_id: string }>('SELECT m.seq, m.conversation_id FROM memories k JOIN messages m ON m.id = k.source_message_id WHERE k.id = ?', m.id)
  const before = db.all<{ id: string }>('SELECT id FROM memories WHERE superseded_by = ? ORDER BY updated_at DESC LIMIT 4', m.id)
  const past = before.flatMap((r) => { try { return [visibleMemory(ctx, r.id)] } catch { return [] } })
  return {
    content: [
      `[${m.id}] ${m.content}`,
      `${(ORIGIN[m.origin] ?? m.origin).replace(/^./, (c) => c.toUpperCase())} el ${shortDate(m.createdAt)}${m.lastConfirmedAt && m.evidenceCount > 1 ? `; confirmado ${m.evidenceCount} veces, la última el ${shortDate(m.lastConfirmedAt)}` : ''}.`,
      m.evidence ? `Sus palabras: «${m.evidence}»` : undefined,
      said ? `Se dijo aquí: ref="r${said.seq}"` : undefined,
      ...past.map((p) => `Antes: ${p.content} (hasta ${shortDate(p.validTo ?? p.updatedAt)})`),
    ].filter(Boolean).join('\n'),
    bank: banked([m, ...past]),
  }
}

const memoryUpdate = defineTool<{ id: string; content?: string; supersede?: boolean; expired?: boolean; forget?: boolean; share?: string; con?: string[] } & MemorySource>({
  name: 'memory_update',
  group: 'memory',
  description:
    'Cambia un recuerdo, o un asunto que tenéis entre manos (mat_…). Si la realidad cambió (se mudó), da el nuevo content: el viejo queda como historia. ' +
    'forget=true solo si tu persona pide que lo olvides: se borra de verdad.',
  parameters: obj(
    {
      id: str('id del recuerdo (mem_…) o del asunto (mat_…)'),
      content: str('Nuevo texto; de un asunto, en qué queda'),
      evidence: str('Cita literal de la fuente; sin soporte, inferencia'),
      source_message_id: str('Mensaje fuente de este chat (humano/tool)'),
      supersede: bool('false solo para corregir una errata (sin historia)'),
      expired: bool('true si dejó de ser cierto sin reemplazo; de un asunto, si ya está hecho'),
      forget: bool('true para olvidarlo del todo'),
      share: str('Solo si pide que otro agente lo sepa: sus palabras literales'),
      con: { type: 'array', items: { type: 'string' }, description: 'Con share: los agentes que nombró (vacío = todos)' },
    },
    ['id'],
  ),
  // Like memory_remember: after untrusted content, rewriting or erasing what she told Faro is hers to approve
  // (reflection refuses the same thing for tainted conversations).
  describe: (a, ctx) => /^mat_/.test(a.id) ? { tool: 'memory_update', category: 'memory', tier: 0, title: say(a.forget ? 'memory.asuntoFuera' : a.expired ? 'memory.asuntoHecho' : 'memory.asuntoAlDia', { title: inHandHere(ctx, a.id).title }), details: {} } : (
    a.forget || refuseInIncognito(ctx),
    hiddenFrom(ctx, a.id, { forget: a.forget }),
    // Forgetting never quotes what is forgotten in its title: the title is what the Bitácora keeps (A2). The card that
    // asks her shows it in its details, which forgetting then cleans.
    a.forget
      ? { tool: 'memory_update', category: 'memory', tier: ctx.tainted ? 2 : 1, title: say('core.olvidarUnRecuerdo'), details: { Recuerdo: memoryText(ctx, a.id) } }
      : { tool: 'memory_update', category: 'memory', tier: ctx.tainted ? 2 : 1, title: say(a.expired ? 'memory.darPorVencido' : 'memory.corregir', { memory: memoryText(ctx, a.id) }), details: a.content ? { [say('memory.quedaAsi')]: a.content } : ({} as Record<string, string>) }
  ),
  async run(a, ctx) {
    if (/^mat_/.test(a.id)) return changeMatter(ctx, a)
    // Only what this agent may know: never another agent's own memory, or one kept back from it, by its id.
    visibleMemory(ctx, a.id, { forget: a.forget })
    if (a.forget) {
      // What went and what stays, so the agent tells her exactly that and never «no queda rastro» when it does.
      const report = ctx.app.memory.forget(a.id)
      return { content: `Olvidado. ${forgetSummary(report)} Cuéntaselo así, sin decir más de lo que pasó.` }
    }
    refuseInIncognito(ctx)
    // She asked that other agents know one of hers (E10): with her literal words only, and exactly who she named.
    if (a.share && !a.content && !a.expired) {
      validateMemoryShare(ctx, a.share)
      const m = ctx.app.memory.get(a.id)
      if (m.agentId) throw new ToolError('Es un recuerdo tuyo, no de ella: se comparte con una concesión de tu persona (agent_grant_request).')
      const named = (Array.isArray(a.con) ? a.con : []).map((x) => ctx.app.agents.findByName(String(x))).filter(Boolean)
      const next = ctx.app.memory.shareWith(a.id, (named.length ? named : ctx.app.agents.list()).map((x: any) => x.id))
      return { content: `Hecho: ${youAndWho(ctx, next)}${next.sensitive ? ', solo en conversaciones con ella que no hayan leído nada de fuera' : ''}. Ya puedes decírselo así.` }
    }
    if (a.expired) {
      ctx.app.memory.expire(a.id)
      return { content: 'Marcado como ya no vigente.' }
    }
    if (!a.content) throw new ToolError('Falta el nuevo contenido')
    if (a.supersede === false) {
      ctx.app.memory.update(a.id, { content: a.content }, memoryProvenance(ctx.app, ctx.conversationId, a.content, a))
      return { content: 'Corregido.' }
    }
    const next = ctx.app.memory.supersede(a.id, { content: a.content, learnedBy: ctx.agent.id, ...memoryProvenance(ctx.app, ctx.conversationId, a.content, a) })
    return { content: `Actualizado (${next.id}); lo anterior queda como historia.` }
  },
})

/** Something in hand this run may know of. */
function inHandHere(ctx: ToolContext, id: string): Matter {
  const m = ctx.app.matters.find(id)
  if (!m || !ctx.app.matters.may(m, { agentId: ctx.agent.id, clean: cleanRun(ctx), bank: 2 })) throw new ToolError('No encontré ese asunto.')
  return m
}

/** What the two have in hand, put right: how it stands now, done, or not to be kept. */
function changeMatter(ctx: ToolContext, a: { id: string; content?: string; expired?: boolean; forget?: boolean }): ToolResult {
  const m = inHandHere(ctx, a.id)
  if (a.forget) return ctx.app.matters.drop(m.id), { content: `Quitado: ya no consta «${m.title}» entre lo que tenéis entre manos.` }
  refuseInIncognito(ctx)
  if (!a.content && !a.expired) throw new ToolError('Falta en qué queda, o expired si ya está hecho.')
  const next = ctx.app.matters.set(m.id, { ...(a.content ? { state: a.content } : {}), ...(a.expired ? { status: 'done' as const } : {}) }, !!ctx.tainted)
  return { content: `Apuntado: ${howItStands(next, true)}` }
}

const agentNote = defineTool<{ note: string }>({
  name: 'agent_note',
  group: 'memory',
  description:
    'Cuaderno: estilo para TODO tu trabajo (tono, extensión, formato). Procedimientos de una tarea: skill_manage.',
  parameters: obj({ note: str('Lección breve y accionable') }, ['note']),
  describe: (a, ctx) => (refuseInIncognito(ctx), { tool: 'agent_note', category: 'memory', tier: ctx.tainted ? 2 : 0, title: say('core.anotarEnSuCuadernoCliptitle', { clipTitle: clipTitle(a.note) }), details: whole(a.note) }),
  async run(a, ctx) {
    refuseInIncognito(ctx)
    const secret = detectStoredSecret(a.note)
    if (secret) throw new ToolError(`Eso parece ${secret}; no se anota.`)
    // A preference lives in one place: what a skill of this agent already says stays there (docs/hermes/04-diseno.md §3.6).
    const covered = ctx.app.skills.covers(ctx.agent.id, a.note)
    if (covered) return { content: `Eso ya está en tu habilidad «${covered}».` }
    const agent = ctx.app.agents.get(ctx.agent.id)
    const lines = agent.notes.split('\n').filter(Boolean)
    const t = terms(a.note)
    // Noted here, the line carries what this conversation carries of her bank data: it enters only the chats that
    // carry as much (services/bank-context.ts). One that carries more is not in front of this chat, so it is no repeat.
    const here = bankCarried(ctx.app.db, ctx.conversationId)
    const marks = notebookMarks(ctx.app.db, agent.id)
    const line = `- ${a.note.trim()}`
    const shown = (l: string) => (marks.get(l.trim()) ?? 0) <= here
    if (lines.some((l) => shown(l) && containedIn(t, terms(l)) >= 0.8)) return { content: 'Ya lo tenías anotado.' }
    if (!lines.some((l) => l.trim() === line)) lines.push(line)
    saveNotebook(ctx.app, agent.id, lines.slice(-25), new Map([[line, here]]))
    return { content: here ? 'Anotado en tu cuaderno. Este chat lleva datos del banco: la lección entra solo en tus chats que también los lleven.' : 'Anotado en tu cuaderno.' }
  },
})

export const memoryTools: Tool[] = [memoryRemember, memorySearch, memoryOpen, memoryUpdate, agentNote]
