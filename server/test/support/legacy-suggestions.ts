import type { App } from '../../src/app.ts'
import type { Db } from '../../src/db.ts'
import type { Agent } from '../../src/agents/agents.ts'
import { TOOL_GROUPS } from '../../src/agents/agents.ts'
import type { Usage } from '../../src/providers/types.ts'
import { SUGGEST_GLYPHS } from '../../../shared/agent-glyphs.ts'
import { createAction, GLYPH_HELP, MAX_AGENTS, newAgentTools, RISKY_GROUPS } from '../../src/agents/specialist.ts'
import { CATEGORY_LABEL, sensitiveCategory, sensitiveTopics } from '../../src/memory/sensitive.ts'
import { detectSecret, normalize, terms } from '../../src/memory/memory.ts'
import { authenticationSafeWindow } from '../../src/memory/authentication.ts'
import { createAsk } from '../../src/services/attention.ts'
import { coveredBy, GROUP_GLYPH, keyHash, sameTheme, themeHashes, themesIn, type AgentText, type Theme } from '../../src/services/agent-themes.ts'
import { specToken, type SuggestionRow, type SuggestionSpec } from '../../src/services/agent-suggestion-store.ts'
import { lastPresence } from '../../src/services/rhythm.ts'
import { proactivityMode, recordDecision } from '../../src/services/proactivity.ts'
import { ledgerRun } from '../../src/services/vigia.ts'
import { bankCarried } from '../../src/services/bank-context.ts'
import { languageLine, say, type Key } from '../../src/i18n/index.ts'
import { id, log, parseJson } from '../../src/util.ts'
import { stretchesOf, reconcileSuggestions, type HerStretch } from '../../src/services/agent-suggestions.ts'
export { stretchesOf, reconcileSuggestions, WINDOW_DAYS } from '../../src/services/agent-suggestions.ts'

// Historical generator kept out of the app. Used only to exercise old records in the test database.
/** Between the close of one proposal of an agent and the next one she sees. */
export const EVERY_DAYS = 14
/** Between a proposal of a routine (automations.ts) and one of an agent. */
export const ROUTINE_GAP_DAYS = 7
/** A theme the model saw no agent in, or one she never got to see, is not named again before this. */
export const SKIP_COOLDOWN_DAYS = 30
/** Her stretches are read at most once a day… */
export const LOOK_EVERY_MS = 20 * 3_600_000
/** …and the model is woken for this at most once a day. */
export const TRY_EVERY_MS = 20 * 3_600_000
/** Away from Faro this long, whatever the hour: a card never lands in the middle of what she is doing. */
export const AWAY_MS = 60 * 60_000
const DAY_MS = 86_400_000
/** What a skipped row says when the model saw no agent in the theme. */
export const NADA = 'no vio un agente que la ayude con esto'

type SuggestApp = Pick<App, 'db' | 'memory' | 'agents' | 'conversations' | 'runtime' | 'notifications' | 'activity' | 'policy' | 'providers' | 'host'>

const rowsOf = (db: Db) => db.all<SuggestionRow>('SELECT * FROM agent_suggestions ORDER BY created_at')
const remembered = (r: SuggestionRow) => ({ signature: r.signature, hashes: parseJson<string[]>(r.hashes, []) })

/** Every agent she has or had: one she let go took its theme with it. */
function everyAgent(db: Db): AgentText[] {
  return db
    .all<{ name: string; tagline: string; skills: string; persona: string; role: string; sensitive_ok: string }>('SELECT name, tagline, skills, persona, role, sensitive_ok FROM agents')
    .map((a) => ({ name: a.name, tagline: a.tagline, skills: parseJson<string[]>(a.skills, []), persona: a.persona, role: a.role, sensitiveOk: parseJson<string[]>(a.sensitive_ok, []) }))
}

/** The agents an agent offered to create and she said no to (agent_create, denied): their themes are a «no» too. */
function turnedDown(db: Db): AgentText[] {
  return db.all<{ action: string }>("SELECT action FROM approvals WHERE tool = 'agent_create' AND status = 'denied'").map((r) => {
    const a = parseJson<{ title?: string; details?: Record<string, string> }>(r.action, {})
    const name = /[«“"]([^»”"]+)[»”"]/.exec(a.title ?? '')?.[1] ?? ''
    return { name, tagline: a.details?.Para ?? '', skills: [], persona: a.details?.Instrucciones ?? '', role: 'specialist' }
  })
}

/** Proposed before (whatever became of it: «never again»), or held for a while (the model saw no agent in it). */
function proposedBefore(rows: SuggestionRow[], theme: Theme, at: Date): boolean {
  const same = rows.filter((r) => sameTheme(theme, remembered(r)))
  if (same.some((r) => r.status !== 'skipped')) return true
  const skipped = same.filter((r) => r.status === 'skipped')
  // Twice is an answer too: a theme skipped twice is not tried again.
  return skipped.length >= 2 || skipped.some((r) => at.getTime() - Date.parse(r.created_at) < SKIP_COOLDOWN_DAYS * DAY_MS)
}

/** The first theme that no agent of hers takes, she never turned down, was never proposed, and she did not forget. */
export function pickCandidate(app: Pick<App, 'db' | 'memory'>, themes: Theme[], at = new Date()): Theme | undefined {
  if (!themes.length) return undefined
  const rows = rowsOf(app.db)
  const team = everyAgent(app.db)
  const declined = turnedDown(app.db)
  return themes.find(
    (t) => !coveredBy(t, team) && !coveredBy(t, declined) && !(t.category && app.memory.tombstoned(CATEGORY_LABEL[t.category])) && !proposedBefore(rows, t, at),
  )
}

/** What she reads Faro noticed: the theme in her language («viajes»), the delicate topic, or her own word. */
export function themeLabel(theme: Pick<Theme, 'group' | 'category' | 'surface' | 'words'>): string {
  if (theme.group) return say(`agentSuggest.theme_${theme.group}` as Key)
  if (theme.category) return say(`agentSuggest.topic_${theme.category}` as Key)
  return theme.surface[0] ?? theme.words[0] ?? ''
}

// ── When ─────────────────────────────────────────────────────────────────────────────────────────────────

/**
 * She is not in front of Faro: out of it for an hour and no turn of Faro's chat is running. Her quiet hours are no
 * exception: up late with Faro open, she is here.
 */
export function away(app: Pick<App, 'db' | 'runtime'>, main: Pick<Agent, 'id'>, at = new Date()): boolean {
  const chats = app.db.all<{ id: string }>("SELECT id FROM conversations WHERE agent_id = ? AND kind = 'chat' AND incognito = 0", main.id)
  if (chats.some(chat => app.runtime.isRunning(chat.id))) return false
  const last = lastPresence(app.db, new Date(at.getTime() + 1), { inFaro: true })
  return !last || at.getTime() - last.getTime() >= AWAY_MS
}

const within = (iso: string | null | undefined, at: Date, ms: number) => {
  const t = Date.parse(iso ?? '')
  return Number.isFinite(t) && at.getTime() - t < ms
}

/**
 * Why no proposal may be made now, whatever the theme, or null: one proposal of Faro's is waiting, one was answered
 * lately (of an agent, or of a routine), the model found nothing lately, her team is full, Faro tried today, her
 * rules say no, Faro's own spending today is at its cap, or the model she chose may not be used with no one waiting.
 * `named`: asked again once the model answered, when what it cost is spent and «today» is this very try.
 */
export function suggestionGate(app: SuggestApp, main: Agent, model: { provider: string }, at = new Date(), opts: { named?: boolean } = {}): string | null {
  const db = app.db
  if (db.get("SELECT 1 FROM agent_suggestions WHERE status = 'proposed'") || db.get("SELECT 1 FROM asks WHERE status = 'open' AND (routine IS NOT NULL OR agent_suggestion IS NOT NULL)")) return 'ya hay una propuesta suya esperando'
  if (within(db.get<{ at: string | null }>("SELECT MAX(COALESCE(answered_at, created_at)) AS at FROM agent_suggestions WHERE status NOT IN ('proposed', 'skipped')")?.at, at, EVERY_DAYS * DAY_MS)) return 'le propuse un agente hace poco'
  if (within(db.get<{ at: string | null }>('SELECT MAX(created_at) AS at FROM automation_proposals')?.at, at, ROUTINE_GAP_DAYS * DAY_MS)) return 'le propuse una rutina hace poco'
  if (within(db.get<{ at: string | null }>("SELECT MAX(created_at) AS at FROM agent_suggestions WHERE status = 'skipped' AND reason = ?", NADA)?.at, at, EVERY_DAYS * DAY_MS)) return 'hace poco no vi un agente en otro tema'
  if (app.agents.list().length >= MAX_AGENTS) return 'su equipo está completo'
  if (!opts.named && within(db.setting<string>('agentSuggest.lastTryAt', ''), at, TRY_EVERY_MS)) return 'ya lo intenté hoy'
  if (app.policy.evaluate(main.id, createAction({ name: '', purpose: '' }, { agent: main }), false).effect === 'deny') return 'sus reglas no dejan crear agentes'
  if (opts.named) return null
  if (app.providers.backgroundUseBlocked(model.provider)) return 'su plan no se usa sin ella delante'
  if (app.providers.budget.aloneHeld(main.id)) return 'tope de lo que gasto sola hoy'
  return null
}

/** A candidate held back, in the record of what Faro decided by itself: once a week per theme and reason. */
function noteSkip(db: Db, main: Agent, theme: Theme, reason: string, at: Date) {
  const evidence = `agente ${keyHash(theme.key)}`
  if (db.get("SELECT 1 FROM proactive_decisions WHERE outcome = 'ignored' AND evidence = ? AND reason = ? AND created_at >= ?", evidence, reason, new Date(at.getTime() - 7 * DAY_MS).toISOString())) return
  recordDecision(db, { outcome: 'ignored', reason, agentId: main.id, title: themeLabel(theme), evidence })
}

/** A theme Faro will not name for a while (SKIP_COOLDOWN_DAYS), with why: the row keeps no words, only its hashes. */
function recordSkipped(db: Db, theme: Theme, reason: string, at: Date) {
  db.insert('agent_suggestions', {
    id: id('ags'),
    signature: [theme.key, ...theme.words].join(' '),
    hashes: JSON.stringify(themeHashes(theme)),
    theme: themeLabel(theme),
    category: theme.category ?? null,
    evidence: JSON.stringify({ episodes: theme.episodes, stretches: theme.stretches, days: theme.days, firstAt: theme.firstAt, lastAt: theme.lastAt }),
    status: 'skipped',
    reason,
    created_at: at.toISOString(),
    answered_at: at.toISOString(),
  })
}

// ── The naming call ──────────────────────────────────────────────────────────────────────────────────────

export const NAMING_PROMPT = `Faro ha notado que su persona vuelve una y otra vez a un tema en sus chats y quiere proponerle un agente especialista que se ocupe de él. Dale forma con lo que sigue. Si un especialista no la ayudaría con esto, responde {"nada": true}.

Responde SOLO con JSON:
{"tema":"…","nombre":"…","glifo":"…","linea":"…","proposito":"Eres…","habilidades":["…"],"herramientas":["…"]}
- tema: dos o tres palabras, como se lo dirías tú a ella («tu tesis», «la mudanza»).
- nombre: una o dos palabras, distinto de los del equipo.
- glifo: uno de la lista.
- linea: una línea para la lista del equipo.
- proposito: en segunda persona: qué hace, cómo habla, qué evita.
- habilidades: hasta cinco, en pocas palabras.
- herramientas: solo de las que se ofrecen.`

/** The tool groups a proposed agent may get: Faro's own, without what is risky, what every agent has, and other agents. */
export function offeredTools(main: Pick<Agent, 'tools'>): string[] {
  return main.tools.filter((t) => (TOOL_GROUPS as readonly string[]).includes(t) && !RISKY_GROUPS.has(t) && t !== 'memory' && t !== 'notify' && t !== 'agents')
}

/** Up to five short things she said about the theme, newest first: nothing secret, nothing delicate, nothing forgotten. */
function samplesOf(app: Pick<App, 'db'>, theme: Theme, stretches: HerStretch[]): string[] {
  const mine = new Set(theme.episodes)
  const said = stretches
    .filter((s) => mine.has(s.episodeId))
    .flatMap((s) => s.said)
    .filter((m) => m.text.trim().length <= 160 && terms(m.text).some((w) => theme.words.some((t) => w.startsWith(t) || t.startsWith(w))))
    .sort((a, b) => b.seq - a.seq)
  const out: string[] = []
  for (const m of said) {
    if (out.length >= 5) break
    const text = m.text.replace(/\s+/g, ' ').trim()
    if (detectSecret(text) || sensitiveTopics(text).length) continue
    // An answer to an authentication question (the name of her first pet) is never quoted.
    const safe = authenticationSafeWindow(app.db, m.conversationId, [{ seq: m.seq, role: 'user', content: m.text, source: 'mac' }])[0]
    if (!safe || safe.content !== m.text) continue
    if (!out.includes(text)) out.push(text)
  }
  return out
}

/** What the model is given: the theme, her words for it (none for a delicate one), her team, the emblems and the tools. */
export function namingInput(app: Pick<App, 'db' | 'agents'>, main: Agent, theme: Theme, stretches: HerStretch[]): string {
  const samples = theme.category ? [] : samplesOf(app, theme, stretches)
  return [
    `Tema: ${themeLabel(theme)}${theme.surface.length ? ` (sus palabras: ${theme.surface.join(', ')})` : ''}`,
    theme.category ? 'Es un tema delicado: no tienes sus frases.' : samples.length ? `Algunas de sus frases:\n${samples.map((s) => `- «${s}»`).join('\n')}` : '',
    `Equipo:\n${app.agents.list().map((a) => `- ${a.name}${a.role === 'main' ? ' (principal)' : ''}: ${a.tagline}`).join('\n')}`,
    `Glifos: ${SUGGEST_GLYPHS.join(', ')}. ${GLYPH_HELP}`,
    `Herramientas que puede tener: ${offeredTools(main).join(', ') || 'ninguna'}`,
    'Devuelve el JSON.',
  ]
    .filter(Boolean)
    .join('\n\n')
}

/** Models sometimes wrap JSON in prose or code fences: the outermost object, or null. */
function looseJson(text: string): any {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end < start) return null
  try {
    return JSON.parse(text.slice(start, end + 1))
  } catch {
    return null
  }
}

export interface NamingContext {
  theme: Theme
  main: Pick<Agent, 'name' | 'tools'>
  /** Every name in her team (and the ones she let go). */
  names: readonly string[]
  /** What she asked to forget (memory.tombstoned). */
  tombstoned: (text: string) => boolean
}

const oneLine = (v: unknown, max: number) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '')
const LINK = /https?:\/\/|\bwww\./i

/**
 * The agent the model described, checked in code whatever it says: a short name of its own, an emblem of the list, a
 * line, instructions without links, a few skills (the theme first), tools Faro has that are not risky. Nothing secret,
 * nothing she asked to forget, and nothing delicate in an agent that is not about a delicate topic.
 */
export function planNaming(out: any, ctx: NamingContext): { spec: SuggestionSpec; label: string } | { skip: string } {
  if (!out || typeof out !== 'object') return { skip: 'respuesta sin JSON' }
  if (out.nada === true) return { skip: NADA }
  const { theme } = ctx
  const name = oneLine(out.nombre, 40)
  if (!name || name.length > 24 || name.split(' ').length > 2 || !/^\p{L}[\p{L}'’ -]*$/u.test(name)) return { skip: 'nombre no válido' }
  if ([ctx.main.name, 'Faro', ...ctx.names].some((n) => normalize(n) === normalize(name))) return { skip: 'nombre repetido' }
  const line = oneLine(out.linea, 200)
  if (!line || line.length > 80) return { skip: 'línea no válida' }
  const purpose = typeof out.proposito === 'string' ? out.proposito.trim() : ''
  if (purpose.length < 20 || purpose.length > 1500) return { skip: 'propósito no válido' }
  if (LINK.test(`${name} ${line} ${purpose}`)) return { skip: 'traía un enlace' }
  let label = themeLabel(theme)
  if (!theme.group && !theme.category) {
    const tema = oneLine(out.tema, 60)
    if (tema && tema.length <= 40 && !LINK.test(tema) && terms(tema).some((w) => theme.words.some((t) => w.startsWith(t) || t.startsWith(w)))) label = tema
  }
  const asked = Array.isArray(out.habilidades) ? out.habilidades.map((s: unknown) => oneLine(s, 60)).filter(Boolean) : []
  const skills = [...new Map([label, ...asked].map((s) => [normalize(s), s])).values()].slice(0, 5)
  const glyphs = SUGGEST_GLYPHS as readonly string[]
  const glyph = glyphs.includes(out.glifo) ? (out.glifo as string) : theme.group ? (GROUP_GLYPH[theme.group] ?? 'compass') : theme.category ? 'leaf' : 'compass'
  const offered = offeredTools(ctx.main)
  const wanted = (Array.isArray(out.herramientas) ? out.herramientas : []).filter((t: unknown): t is string => typeof t === 'string' && offered.includes(t))
  const tools = newAgentTools(wanted.length ? wanted : ['tasks', 'web'], { agent: ctx.main }).filter((t) => t !== 'agents')
  const fields = [name, line, purpose, label, ...skills]
  if (fields.some((f) => detectSecret(f))) return { skip: 'traía un dato que no se guarda' }
  if (fields.some((f) => ctx.tombstoned(f))) return { skip: 'decía algo que pidió olvidar' }
  if (!theme.category && fields.some((f) => sensitiveCategory(f))) return { skip: 'tocaba un tema delicado' }
  return { spec: { name, glyph, tagline: line, purpose, skills, tools }, label }
}

// ── The proposal ─────────────────────────────────────────────────────────────────────────────────────────

/**
 * The card: one row, one question of Faro's in its chat (the Bitácora shows it too), in one transaction. It never rings:
 * it waits for her, and the summary when she wakes says only that Faro has an idea for her team.
 */
export function proposeSuggestion(app: SuggestApp, main: Agent, theme: Theme, spec: SuggestionSpec, label: string, at = new Date()): { suggestionId: string; askId: string } {
  return app.db.tx(() => {
    const suggestionId = id('ags')
    app.db.insert('agent_suggestions', {
      id: suggestionId,
      signature: [theme.key, ...theme.words].join(' '),
      hashes: JSON.stringify(themeHashes(theme)),
      theme: label,
      category: theme.category ?? null,
      spec: JSON.stringify(spec),
      token: specToken(spec),
      evidence: JSON.stringify({ episodes: theme.episodes, stretches: theme.stretches, days: theme.days, firstAt: theme.firstAt, lastAt: theme.lastAt }),
      status: 'proposed',
      created_at: at.toISOString(),
    })
    const made = createAsk(app, {
      agentId: main.id,
      originConversationId: null,
      conversationId: app.conversations.current(main.id).id,
      question: theme.category ? say('agentSuggest.questionDelicate') : say('agentSuggest.question', { tema: label }),
      why: say('agentSuggest.why', { name: spec.name, line: spec.tagline }),
      options: [
        { etiqueta: say('agentSuggest.create'), entonces: 'Faro crea el agente tal como se lo enseñó.' },
        { etiqueta: say('agentSuggest.noThanks'), entonces: 'No lo crees y no se lo vuelvas a proponer.' },
      ],
      recommended: 1,
      nivel: 'resumen',
      asunto: `agente ${suggestionId}`,
      tainted: false,
      origin: 'background',
      foreground: false,
      agentSuggestion: suggestionId,
      at,
    })
    app.db.run('UPDATE agent_suggestions SET ask_id = ? WHERE id = ?', made.ask.id, suggestionId)
    return { suggestionId, askId: made.ask.id }
  })
}

/** The one model call, made by the memory pass (memory/reflect.ts): her memory model, in what Faro spends by itself. */
export interface Namer {
  /** `privately`: what it is sent comes from a chat that carries her bank data, which stays with that chat's model. */
  model(agent: Agent, privately?: boolean): { provider: string; model: string }
  complete(agent: Agent, system: string, user: string, privately?: boolean): Promise<{ text: string; usage?: Usage; costUsd: number | null } | { error: 'budget' | 'model' }>
  /** Nothing was erased while the model answered. */
  stillValid(): boolean
}

export type LookResult = { status: 'off' | 'here' | 'looked' | 'none' | 'erased' } | { status: 'held' | 'skipped' | 'failed'; reason: string } | { status: 'proposed'; askId: string; suggestionId: string }

/**
 * Once a day, while she is away: look at her stretches, and propose an agent for the theme that qualifies, when every
 * gate lets it. Silence is the usual result.
 */
export async function lookForAgent(app: SuggestApp, namer: Namer, at = new Date()): Promise<LookResult> {
  const db = app.db
  const main = app.agents.main()
  if (!main || proactivityMode(db) === 'off' || app.runtime.isPaused()) return { status: 'off' }
  // Most beats end here: it already looked today.
  const lastLook = Date.parse(db.setting<string>('agentSuggest.lastLookAt', ''))
  if (Number.isFinite(lastLook) && lastLook <= at.getTime() && at.getTime() - lastLook < LOOK_EVERY_MS) return { status: 'looked' }
  if (!away(app, main, at)) return { status: 'here' }
  db.setSetting('agentSuggest.lastLookAt', at.toISOString())
  reconcileSuggestions(app, at)
  const stretches = stretchesOf(app, main.id, at)
  const theme = pickCandidate(app, themesIn(stretches, at), at)
  if (!theme) return { status: 'none' }
  // Her words and phrases are quoted from the theme's stretches: from a chat that carries her bank data they go to the
  // model that chat thinks with, never to a separate memory model (services/bank-context.ts).
  const mine = new Set(theme.episodes)
  const privately = stretches.some((s) => mine.has(s.episodeId) && bankCarried(db, s.conversationId) > 0)
  const model = namer.model(main, privately)
  const held = suggestionGate(app, main, model, at)
  if (held) {
    noteSkip(db, main, theme, held, at)
    return { status: 'held', reason: held }
  }
  db.setSetting('agentSuggest.lastTryAt', at.toISOString())
  const end = ledgerRun(db, 'agente', main.id)
  const started = Date.now()
  const r = await namer.complete(main, `${NAMING_PROMPT}\n\n${languageLine()}`, namingInput(app, main, theme, stretches), privately)
  if ('error' in r) {
    end('failed')
    const reason = r.error === 'budget' ? 'presupuesto de memoria de hoy' : 'el modelo no respondió'
    noteSkip(db, main, theme, reason, at)
    return { status: 'failed', reason }
  }
  const stats = { steps: 1, input_tokens: r.usage?.input ?? 0, output_tokens: r.usage?.output ?? 0, cost_usd: r.costUsd }
  if (!namer.stillValid()) {
    end('quiet', stats)
    return { status: 'erased' }
  }
  // The model may take seconds, or minutes on her Mac: what changed meanwhile holds the card as it would have held the
  // call. The call is spent; the theme is not marked, so it is looked at again another day.
  const then = new Date(at.getTime() + Math.max(0, Date.now() - started))
  if (proactivityMode(db) === 'off' || app.runtime.isPaused()) {
    end('quiet', stats)
    return { status: 'off' }
  }
  const back = lastPresence(db, new Date('9999-12-31T00:00:00Z'), { inFaro: true })
  if (!away(app, main, then) || (back && back.getTime() >= at.getTime())) {
    end('quiet', stats)
    return { status: 'here' }
  }
  const changed = suggestionGate(app, main, model, then, { named: true })
  if (changed) {
    noteSkip(db, main, theme, changed, then)
    end('quiet', stats)
    return { status: 'held', reason: changed }
  }
  const names = db.all<{ name: string }>('SELECT name FROM agents').map((a) => a.name)
  const plan = planNaming(looseJson(r.text), { theme, main, names, tombstoned: (text) => app.memory.tombstoned(text) })
  // Her rules are asked about this very agent too: a «Nunca» she wrote for it holds.
  const denied = !('skip' in plan) && app.policy.evaluate(main.id, createAction({ name: plan.spec.name, purpose: plan.spec.purpose, tagline: plan.spec.tagline, tools: plan.spec.tools }, { agent: main }), false).effect === 'deny'
  if ('skip' in plan || denied) {
    const reason = 'skip' in plan ? plan.skip : 'sus reglas no dejan crear este agente'
    recordSkipped(db, theme, reason, at)
    end('quiet', stats)
    return { status: 'skipped', reason }
  }
  try {
    const made = proposeSuggestion(app, main, theme, plan.spec, plan.label, at)
    end('acted', { ...stats, asked: 1 })
    return { status: 'proposed', ...made }
  } catch (e: any) {
    // Whatever kept it from being asked, the model is not woken for this theme again tomorrow.
    log.warn('agent suggestion not asked:', String(e?.message ?? e).slice(0, 160))
    recordSkipped(db, theme, 'no se pudo preguntar', at)
    end('failed', stats)
    return { status: 'failed', reason: 'no se pudo preguntar' }
  }
}

// Generate historic cards for privacy, migration and withdrawal tests only.
export async function considerAgent(app: App, at: Date): Promise<LookResult> {
  const reflection = app.reflection
  return reflection['serial'](() => {
    const generation = reflection['revision']()
    return lookForAgent(app, {
      model: (agent, privately) => reflection.model(agent, privately),
      complete: async (agent, system, user, privately) => {
        try {
          return await reflection['completeWith'](agent, system, user, true, { capped: true, alone: true, privately })
        } catch (e) {
          return { error: e instanceof Error && e.constructor.name === 'OverBudget' ? 'budget' : 'model' }
        }
      },
      stillValid: () => reflection['stillValid'](generation),
    }, at)
  })
}
