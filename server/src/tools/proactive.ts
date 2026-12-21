import { defineTool, obj, str, num, bool, ToolError, type ToolContext } from './types.ts'
import { directHuman } from '../services/payment-trust.ts'
import { storedRefs } from '../services/refs.ts'
import { calendarCivilFormatter } from '../services/calendar.ts'
import { internalCalendar } from '../services/internal-calendar.ts'
import { isHers } from '../services/basics.ts'
import { assertSafeAsk, createAsk, NIGHT_REASONS, resolveAsk, weightOf, type Origin } from '../services/attention.ts'
import { ownActivity } from '../services/own-activity.ts'
import { checkRoutine, recordProposal, ROUTINE_CHOICES } from '../services/automations.ts'
import { cancelCheck, deliverCheckAlert, everyWords, isBackgroundConversation, ownAgenda, planCheck } from '../services/vigia.ts'
import { ownPace, repeatCost } from '../services/own-pace.ts'
import { lastPresence, validTime } from '../services/rhythm.ts'
import { id, sha256 } from '../util.ts'
import { rememberForOrder } from './request-scope.ts'
import { language, say, sayIn, type Lang } from '../i18n/index.ts'

/*
 * The agent's side of proactivity v2 (docs/proactividad-v2.md): asking with options (ask_person), closing a question
 * she answered by typing (ask_resolve) and planning its own next look (plan_check, or taking one back). None needs an
 * approval: asking only shows buttons, and a check only makes the agent look again later; whatever they lead to goes
 * through the gate as always.
 */

const clip = (text: unknown, max = 90) => {
  const s = String(text ?? '').replace(/\s+/g, ' ').trim()
  return s.length <= max ? s : `${s.slice(0, max).replace(/\s+\S*$/, '')}…`
}

/**
 * The routine a task conversation runs, when it is hers (she set it, accepted it, or asked an agent to schedule it in
 * her chat): its reminders are her alarms. One Faro scheduled on its own initiative (a proactive mandate, a suggestion,
 * one set from a routine's run or a pass) is not.
 */
/** Whether a delegated task this run works on belongs to Faro's unattended work (not a direct request of hers). */
export function delegatedUnattended(ctx: Pick<ToolContext, 'app'> & Partial<Pick<ToolContext, 'alone' | 'pass' | 'task'>>): boolean {
  if (ctx.alone || ctx.pass) return true
  if (!ctx.task) return false
  return !!ctx.app.agentTasks?.find(ctx.task.id)?.unattended
}

export function herRoutine(ctx: Pick<ToolContext, 'app' | 'conversationId'> & Partial<Pick<ToolContext, 'alone'>>): boolean {
  const db = ctx.app.db
  // The run working in this conversation names its routine exactly (also in her chat, or on a resumed round).
  const running = ctx.app.runtime?.routineIn?.(ctx.conversationId)
  if (running) return isHers(ctx.app.tasks.find(running))
  // Outside an active scheduled run: never fall back to unrelated tasks of a chat conversation, nor for non-routine
  // unattended work (e.g. a delegated resume alone:'more', vigía pass, check).
  if (ctx.alone && ctx.alone !== 'routine') return false
  if (originOf(ctx) !== 'task') return false
  type Row = { created_by: 'user' | 'agent' | 'suggested'; mandate: string | null; own: number }
  const task = db.get<Row>('SELECT created_by, mandate, own FROM tasks WHERE conversation_id = ? ORDER BY updated_at DESC LIMIT 1', ctx.conversationId)
  return !!task && isHers({ createdBy: task.created_by, mandate: task.mandate, own: !!task.own })
}

/**
 * Whether what this turn says to her is something she asked for, decided from where the turn runs (never from the
 * model's words): a turn of hers in her chat (her message, her answer to a card), a specialist working on her direct
 * delegated request (not unattended work), or the run of a reminder, routine or «avísame si…» of hers. Faro's own
 * initiative is not: a pass, a check, a follow-up it set itself, or unattended delegated work.
 */
export function herTurn(ctx: Pick<ToolContext, 'app' | 'conversationId' | 'depth'> & Partial<Pick<ToolContext, 'background' | 'pass' | 'alone' | 'task'>>): boolean {
  if (ctx.pass) return false
  if (ctx.task) return !delegatedUnattended(ctx)
  if (ctx.depth > 0) return false
  if (ctx.background || ctx.alone || ctx.app.runtime?.routineIn?.(ctx.conversationId)) return herRoutine(ctx)
  return originOf(ctx) === 'chat'
}

/** Where a call comes from: her chat, a scheduled task, or Faro's own background work. */
export function originOf(ctx: Pick<ToolContext, 'app' | 'conversationId'>): Origin {
  if (isBackgroundConversation(ctx.app.db, ctx.conversationId)) return 'background'
  try {
    const kind = ctx.app.conversations.get(ctx.conversationId).kind
    return kind === 'chat' ? 'chat' : kind === 'task' ? 'task' : 'background'
  } catch {
    return 'background'
  }
}

function incognito(ctx: Pick<ToolContext, 'app' | 'conversationId'>): boolean {
  try {
    return !!ctx.app.conversations.get(ctx.conversationId).incognito
  } catch {
    return false
  }
}

type AskArgs = {
  pregunta: string
  por_que?: string
  opciones: { etiqueta: string; entonces?: string; rutina?: string }[]
  recomendada?: number
  caduca_en_horas?: number
  nivel?: 'ahora' | 'resumen'
  por_que_ahora?: string
  urgente_de_noche?: string
  asunto?: string
  rutina?: { titulo: string; instrucciones: string; hora?: string }
}

export const askPerson = defineTool<AskArgs>({
  name: 'ask_person',
  group: 'notify',
  onBase: [['ni la clave de la Mac', 'ni la clave de la base']],
  description:
    'Pregúntale a tu persona algo que debe decidir, con 2–4 opciones para tocar (Faro añade «Más tarde»). ' +
    'La recomendada primero; siempre la acción segura de verdad; nunca un enlace de un correo o una web. Nunca pidas contraseñas, códigos ni la clave de la Mac. ' +
    'Después termina tu turno: su respuesta te llega en uno nuevo. Para proponerle una rutina (solo si te pidió lo mismo varios días a horas parecidas), rutina.',
  parameters: obj(
    {
      pregunta: str('En segunda persona, que se entienda sola (máx. 200 caracteres)'),
      por_que: str('Qué pasó y por qué preguntas, en una o dos frases'),
      opciones: {
        type: 'array',
        items: obj({ etiqueta: str('1–4 palabras (máx. 40 caracteres)'), entonces: str('Qué harás si la elige, con todo el contexto (te llega); sobra en su chat'), rutina: str('Con rutina: qué programa si la toca', { enum: ROUTINE_CHOICES }) }, ['etiqueta']),
      },
      recomendada: num('1 = la primera', { minimum: 1, maximum: 4 }),
      caduca_en_horas: num('Cuándo deja de tener sentido, en horas', { minimum: 1, maximum: 168 }),
      nivel: str('resumen (por defecto) o ahora (avisa ya)', { enum: ['resumen', 'ahora'] }),
      por_que_ahora: str('Con ahora: por qué no puede esperar, en tus palabras (se guarda con el aviso)'),
      urgente_de_noche: str(
        'De noche (con ahora), solo si no puede esperar a que despierte (un intento bloqueado sí espera). dinero_movido: cargo de 100 o más no reconocido, con una opción que actúe ya.',
        { enum: [...NIGHT_REASONS] },
      ),
      asunto: str('Clave estable del asunto ("alerta-google"): reemplaza a su pregunta anterior'),
      rutina: obj({ titulo: str('Nombre corto'), instrucciones: str('Qué harás cada vez, con todo el contexto'), hora: str('HH:MM; sin ella, la elige Faro') }, ['titulo', 'instrucciones']),
    },
    ['pregunta', 'opciones'],
  ),
  describe: (a) => ({ tool: 'ask_person', category: 'notify', tier: 0, title: say('proactive.preguntarteClip', { clip: clip(a.pregunta) }), details: {} }),
  async run(a, ctx) {
    assertSafeAsk({ question: a.pregunta, why: a.por_que, options: a.opciones }, ctx.app.host)
    if (incognito(ctx)) throw new ToolError('Esta conversación es de incógnito: pregúntale en el chat, con texto.')
    const app = ctx.app
    const origin = originOf(ctx)
    let chat: string
    try {
      const here = app.conversations.get(ctx.conversationId)
      chat = here.kind === 'chat' || here.kind === 'task' ? here.id : app.conversations.current(ctx.agent.id).id
    } catch {
      // A late tool completion must not move an abandoned question into Main.
      throw new ToolError('La conversación de esta pregunta ya no está disponible.')
    }
    // She is looking at this chat right now: the card is enough. (Using Faro, not just the Mac.)
    const seen = lastPresence(app.db, new Date(Date.now() + 1), { inFaro: true })
    const foreground = origin === 'chat' && !ctx.background && !!seen && Date.now() - seen.getTime() < 10 * 60_000

    let routine: Parameters<typeof createAsk>[1]['routine']
    if (a.rutina) {
      // The hour her card says is the one her tap schedules; without one, a little before she usually asks.
      const said = a.rutina.hora == null || a.rutina.hora === '' ? undefined : String(a.rutina.hora).trim().padStart(5, '0')
      if (said !== undefined && !validTime(said)) throw new ToolError('rutina.hora: HH:MM (24 h)')
      const candidate = checkRoutine(app, a.rutina)
      const title = clip(a.rutina.titulo, 80)
      routine = {
        signature: candidate.signature,
        title,
        time: said ?? candidate.time,
        instructions: `${String(a.rutina.instrucciones).trim()}\n\nCuando termines, envíale el resultado (notify_user, nivel ahora).`,
        proposalId: id('aut'),
      }
    }
    const made = deliverCheckAlert(app.db, ctx.conversationId, 'ask', () => createAsk(app, {
      agentId: ctx.agent.id,
      originConversationId: ctx.conversationId,
      conversationId: chat,
      question: a.pregunta,
      why: a.por_que,
      options: a.opciones,
      recommended: a.recomendada,
      expiresInHours: a.caduca_en_horas,
      nivel: a.nivel,
      porQueAhora: a.por_que_ahora,
      night: a.urgente_de_noche,
      asunto: a.asunto,
      tainted: ctx.tainted,
      origin,
      hers: herTurn(ctx),
      foreground,
      routine,
    }), (result) => !!result.ask.id)
    if (!routine && made.ask.id && origin === 'chat' && chat === ctx.conversationId) {
      rememberForOrder(ctx, 'questions', [sha256(made.ask.id)])
    }
    if (routine) recordProposal(app.db, { id: routine.proposalId, signature: routine.signature, title: routine.title, agentId: ctx.agent.id, askId: made.ask.id })
    // A sign-in or a charge may have been Faro itself: what its own records say it did on those sites, beside the question
    // (and, when it is from the time the question says, that it can withdraw it).
    // What the question says as it was kept (clipped), not what the model sent.
    const weighty = a.por_que_ahora === 'seguridad' || a.por_que_ahora === 'dinero' || !!weightOf(made.ask.question, made.ask.why, ...made.ask.options.map((o) => o.label))
    const mine = weighty && !routine ? ownActivity(app.db, `${made.ask.question}\n${made.ask.why}`, { agentId: ctx.agent.id }) : { line: '', dated: false }
    const hour = routine ? ` Si la acepta, Faro la programa a las ${routine.time}.` : ''
    const told = (content: string) => ({ content: `${content}${hour}${mine.line ? ` ${mine.line}${mine.dated ? ' Si fuiste tú, ask_resolve la retira.' : ''}` : ''}` })
    const labels = made.ask.options.map((o) => `«${o.label}»`).join(', ')
    if (made.delivered === 'chat') return told(`Pregunta en su pantalla (${made.ask.id}) con ${labels} y «Más tarde». Termina tu turno; su respuesta te llegará en un turno nuevo.`)
    if (made.delivered === 'ahora') return told(`Pregunta enviada ya a sus dispositivos (${made.ask.id}) con ${labels} y «Más tarde». Termina tu turno; su respuesta te llegará en un turno nuevo.`)
    // Held at night although it asked to wake her: the question did not bear it out (attention.ts nightJustified).
    if (made.nightHeld) return told(`Pregunta guardada para su despertar (${made.ask.id}), con sus botones en el aviso del resumen; no la desperté: ${made.nightHeld}. No la repitas. Su respuesta te llegará en un turno nuevo.`)
    const later = made.held === 'horas tranquilas' || made.held === 'ya hubo un aviso en la última hora' || made.held === 'presupuesto de hoy agotado' ? ' Sonará sola en cuanto se pueda; no la repitas.' : ''
    return told(`Pregunta guardada para su próximo resumen (${made.ask.id})${made.held ? `; no avisé ya: ${made.held}` : ''}.${later} Su respuesta te llegará en un turno nuevo.`)
  },
})

export const askResolve = defineTool<{ id: string; respuesta?: string; retirar?: boolean }>({
  name: 'ask_resolve',
  group: 'notify',
  description:
    'Cierra una pregunta tuya abierta: con respuesta (sus palabras) si te contestó escribiendo en vez de tocar un botón, y actúa según eso en este turno; o con retirar: true si ya no hace falta.',
  parameters: obj({ id: str('id de la pregunta (ask_…)'), respuesta: str('Lo que te respondió, con sus palabras'), retirar: bool('true para retirarla sin respuesta') }, ['id']),
  describe: (a) => ({ tool: 'ask_resolve', category: 'notify', tier: 0, title: a.retirar ? 'Retirar una pregunta' : 'Dar por respondida una pregunta', details: {} }),
  async run(a, ctx) {
    const ask = resolveAsk(ctx.app, String(a.id ?? ''), { text: a.respuesta, withdraw: a.retirar === true, agentId: ctx.agent.id })
    const g = ask.agentSuggestion
    // A proposed agent: what the card showed, so a «sí» in her words is acted on with exactly that.
    const proposal = g && ask.status !== 'withdrawn' ? ` Era la propuesta de crear a «${g.name}» (${g.tagline}); si dijo que sí, créalo con agent_create con estos datos: emblema ${g.glyph}; herramientas ${g.tools.join(', ')}; habilidades ${g.skills.join(', ')}; propósito: ${g.purpose}` : ''
    return { content: ask.status === 'withdrawn' ? `Retirada: «${ask.question}».` : `Cerrada con su respuesta: «${ask.answer?.label ?? ''}». Actúa según eso.${proposal}` }
  },
})

// Only the frequency attached to a direct notification verb is evidence. The event's name is free text.
const spanishAlert = /^(?:por favor,? )?(?:avisame|notificame|dime|quiero que me avises) ((?:solo )?una(?: sola)? vez (?:si|cuando)|(?:la primera|cada) vez que) (.+)$/
const englishAlert = /^(?:please,? )?(?:tell me|let me know|notify me|alert me) ((?:just |only )?once (?:if|when)|the first time|each time|every time|whenever) (.+)$/
// Additional clauses, negations and a second frequency may change which request it modifies.
const mixedAlert = /\b(?:y|o|pero|aunque|salvo|excepto|luego|despues|hasta|que|si|cuando|no|sin|nunca|dijo|dice|escribio|avisame|dime|recuerdame|vez|veces|cada|siempre|solo|solamente|diari[oa]|semanal|and|or|but|unless|except|then|afterwards|until|if|when|that|never|not|without|said|says|wrote|tell|notify|remind|once|twice|first|every|each|always|only|daily|weekly)\b/

function requestedWatchFrequency(ctx: ToolContext, condition: string | undefined): { continuous: boolean; lang: Lang } | undefined {
  const { conversations } = ctx.app
  if (!ctx.humanMessageId || ctx.depth || ctx.background || ctx.pass || ctx.task || ctx.alone || ctx.signal.aborted ||
      conversations.lastDirectHumanId(ctx.conversationId) !== ctx.humanMessageId || conversations.get(ctx.conversationId).kind !== 'chat') return
  const m = conversations.message(ctx.humanMessageId)
  if (!m || !directHuman(m) || m.conversationId !== ctx.conversationId || m.files?.length || m.images?.length || storedRefs(m.meta).length ||
      (m.meta?.turnOf !== undefined && m.meta.turnOf !== m.seq) || conversations.someAfter(ctx.conversationId, m.seq, next => next.role === 'user')) return
  // Calendar results can taint the turn. Only the authenticated person's own text can set its frequency.
  const text = m.content.trim().toLowerCase().normalize('NFD').replace(/\p{M}/gu, '').replace(/[ \t]+/g, ' ').replace(/[.!]$/, '')
  const spanish = spanishAlert.exec(text)
  const lang = spanish ? 'es' : 'en'
  const order = spanish ?? englishAlert.exec(text)
  if (!order) return
  const [, frequency, change] = order
  // Allow possession in a name, dates and times, but never quotations or a second sentence.
  if (/n['’]t\b/.test(change!)) return
  const clause = change!.replace(/\b(dr|dra|mr|mrs|ms|sr|sra)\.(?= +\p{L})/gu, '$1').replace(/(?<=\p{L})[-'’](?=\p{L})|(?<=\d)[/:.-](?=\d)/gu, '')
  if (!/^[\p{L}\p{N} ]+$/u.test(clause) || mixedAlert.test(clause)) return
  const continuous = ['cada vez que', 'each time', 'every time', 'whenever'].includes(frequency!)
  const cancellation = /\bcancel(?:a|an|e|en|ada|ado|led|ed|s|lation)?\b/.test(clause)
  if (!cancellation && !/\b(?:cambi(?:a|an|e|en|o)|cambios|mueve[n]?|mude[n]?|changes?|moves?|moved|rescheduled)\b/.test(clause)) return
  if (!continuous) return { continuous: false, lang }
  const room = /\b(?:sala|salon|ubicacion|lugar|rooms?|location|venue)\b/.test(clause)
  const time = /\b(?:hora|horario|fecha|time|date)\b/.test(clause)
  if (Number(room) + Number(time) + Number(cancellation) > 1) return
  const field = cancellation ? 'cancellation' : room ? 'location' : time ? 'time' : undefined
  // In particular, never turn a watch on another field or on any edit into a recurring alert.
  if (condition === field) return { continuous: true, lang }
}

export const planCheckTool = defineTool<{
  margen?: number
  cuando?: string
  en_minutos?: number
  cada_minutos?: number
  motivo?: string
  que_mirar?: string
  privado?: boolean
  solo_a_esa_hora?: boolean
  fuente?: { tipo: string; id: string; solo_cambios?: boolean; cambio?: string; continua?: boolean }
  revision?: string | number
  termina_cuando?: string
  cancelar?: string
}>({
  name: 'plan_check',
  group: 'tasks',
  onBase: [['(la Mac dormía)', '(la base dormía)']],
  description:
    'Revisa una vez o repitiéndola (cada_minutos). Cita condicional: fuente.solo_cambios. ' +
    'Sin campos enseña las que tienes y lo que cuestan. Un recordatorio que ella pidió es task_schedule.',
  parameters: obj({
    cuando: str('ISO con zona'),
    margen: num('Vigila el último hueco de estos minutos antes de cuando (5–720)'),
    en_minutos: num('En minutos', { minimum: 15, maximum: 10080 }),
    cada_minutos: num('Intervalo', { minimum: 15, maximum: 10080 }),
    motivo: str('Por qué'),
    que_mirar: str('Qué mirar'),
    privado: bool('false si pidió aviso'),
    solo_a_esa_hora: bool('Omitir si es tarde (la Mac dormía)'),
    fuente: obj(
      {
        tipo: str('calendar, mail o connector'),
        id: str('calendar_events: events[].id'),
        solo_cambios: bool('Solo si cambia la cita propia'),
        cambio: str('Qué cambio', { enum: ['time', 'location', 'cancellation'] }),
        continua: bool('Cada cambio'),
      },
      ['tipo', 'id'],
    ),
    revision: str('Revisión'),
    termina_cuando: str('Cuándo terminar'),
    cancelar: str('id chk_…'),
  }),
  describe: (a) => ({
    tool: 'plan_check',
    category: 'tasks',
    tier: 0,
    title: a.cancelar ? 'Quitar una revisión apuntada' : a.que_mirar === undefined ? 'Repasar sus revisiones apuntadas' : `Apuntarse mirar: ${clip(a.que_mirar)}`,
    details: a.cancelar
      ? ({} as Record<string, string>)
      : { Motivo: String(a.motivo ?? ''), ...(a.fuente ? { Fuente: `${a.fuente.tipo}/${a.fuente.id}` } : {}), ...(a.termina_cuando ? { Termina: String(a.termina_cuando) } : {}) },
  }),
  async run(a, ctx) {
    if (a.cancelar) {
      const r = cancelCheck(ctx.app, ctx.agent.id, a.cancelar, ctx.conversationId)
      // What it says carries what the chat it was planned in carried of her bank data (services/bank-context.ts).
      return { content: `Quitada: ya no miraré «${clip(r.what, 80)}».${r.repeat ? ' Ya no se repite.' : ''}`, bank: Number(r.bank) || 0 }
    }
    // Nothing asked of it: what it has planned, and what its own work costs (services/own-pace.ts).
    if ([a.cuando, a.en_minutos, a.cada_minutos, a.motivo, a.que_mirar, a.margen].every((v) => v === undefined || v === null || v === '')) return { content: ownAgenda(ctx.app, ctx.agent.id, ctx.conversationId) }
    if (ctx.incognito || incognito(ctx)) throw new ToolError('Esta conversación es de incógnito: tu persona pidió que no se guarde nada de ella. No te apuntes revisiones.')
    if (a.margen !== undefined && ctx.cap && !ctx.cap.includes('apps')) throw new ToolError('Sin acceso a la agenda en esta tarea.')
    const source = a.fuente
    const requested = source?.tipo === 'calendar' && source.solo_cambios === true && (source.continua === undefined || typeof source.continua === 'boolean')
      ? requestedWatchFrequency(ctx, source.cambio) : undefined
    const { check, moved, nudged, removedAt } = planCheck(ctx.app, {
      agentId: ctx.agent.id,
      conversationId: ctx.conversationId,
      when: a.cuando,
      marginMinutes: a.margen,
      inMinutes: a.en_minutos,
      everyMinutes: a.cada_minutos,
      reason: a.motivo,
      what: a.que_mirar,
      private: a.privado,
      strict: a.solo_a_esa_hora,
      tainted: ctx.tainted,
      source: requested && source ? { ...source, continua: requested.continuous } : source,
      revision: a.revision,
      doneWhen: a.termina_cuando,
    })
    if (check.source?.changesOnly) {
      const source = check.source
      const fields = { time: 'calendar.watchTime', location: 'calendar.watchLocation', cancellation: 'calendar.watchCancellation' } as const
      const field = say(source.condition ? fields[source.condition] : 'calendar.watchAny')
      const frequency = check.private
        ? say(check.repeat ? 'calendar.watchPrivateOngoing' : 'calendar.watchPrivateOnce')
        : say(check.repeat ? 'calendar.watchEach' : 'calendar.watchFirst')
      const record = internalCalendar(ctx.app).record(source.id)
      const timing = record && !record.deleted
        ? record.draft.repeat === 'none'
          ? say(record.draft.allDay ? 'calendar.watchDay' : 'calendar.watchStart', { start: calendarCivilFormatter()(record.draft.start, record.draft), zone: record.draft.timeZone })
          : say('calendar.watchSeries')
        : ''
      const content = [say(moved ? 'calendar.watchUpdated' : 'calendar.watchSaved', { id: check.id, event: source.id }), field, frequency, timing].filter(Boolean).join(' ')
      if (!requested || !record || record.deleted) return { content }

      const lang = requested.lang
      const changes = { time: 'calendar.confirmTime', location: 'calendar.confirmLocation', cancellation: 'calendar.confirmCancellation' } as const
      const change = sayIn(lang, source.condition ? changes[source.condition] : 'calendar.confirmChange')
      const action = check.private
        ? sayIn(lang, check.repeat ? 'calendar.confirmPrivateEach' : 'calendar.confirmPrivateOnce', { change })
        : sayIn(lang, check.repeat ? 'calendar.confirmEach' : 'calendar.confirmOnce', { change })
      const when = record.draft.repeat !== 'none' ? sayIn(lang, 'calendar.confirmSeries') :
        sayIn(lang, record.draft.allDay ? 'calendar.confirmDay' : 'calendar.confirmStart', {
          start: calendarCivilFormatter(lang === language().lang ? language().locale : lang)(record.draft.start, record.draft),
        })
      return { content, watchConfirmation: action + ' ' + when }
    }
    const at = new Date(check.dueAt).toLocaleString(language().locale, { weekday: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit' })
    const follows = check.source?.kind === 'margin'
      ? ` La hora se ajusta al último hueco de ${check.source.minutes} min antes de ${check.source.id} en la agenda local. No reservaste nada.`
      : check.source ? ` Sigue ${check.source.kind}/${check.source.id}: me despierta si cambia; la hora (${at}) queda como recuperación.` : ''
    const again = check.repeat ? `, y después ${everyWords(check.repeat.everyMinutes)}` : ''
    // How a person would say it: the hour is hers to ask for (it stays in the agent's notes at every turn).
    const said = check.private ? ' No hace falta que se lo digas.' : ' Díselo como lo diría una persona («mañana te vuelvo a avisar»); la hora, solo si te la pregunta.'
    const removed = removedAt ? ` Ella quitó en Ajustes una mirada así el ${new Date(removedAt).toLocaleDateString(language().locale, { weekday: 'long', day: 'numeric' })}: si no te la ha vuelto a pedir, quítala (plan_check cancelar).` : ''
    // One that repeats costs every time: what its own work costs, at the moment it decides how often.
    const pace = check.repeat ? [...ownPace(ctx.app, ctx.agent.id), repeatCost(ctx.app, ctx.agent.id, check.repeat.everyMinutes) ?? ''].filter(Boolean) : []
    return { content: `${moved ? 'Movida' : 'Apuntada'} (${check.id}): miraré «${clip(check.what, 80)}» el ${at}${nudged ? ' (lo más pronto que se puede: dentro de 15 minutos)' : ''}${again}.${follows}${check.doneWhen ? ` Terminado cuando: ${check.doneWhen}.` : ''}${said}${removed}${pace.length ? `\n${pace.join(' ')}` : ''}` }
  },
})

