import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A day's work, as someone who works a day does it (a reported case, 11 Dec 2026). The day before's fixes gave a
 * long job its memory, a real pause and the hour. Watched right after, the job took 131 steps in seventeen minutes
 * and rested six seconds: the pauses she had asked for were words the model was to remember from one step to the
 * next. And three things still ended a day's work without anyone deciding it: a restart of Faro after the job had
 * changed anything outside (it waited for her «sigue», even with no step half done), a network that dropped for a
 * minute (three quick tries, then an error), and nothing said when the day was over.
 *   - the rhythm is the agent's own note of how it shares out its day (work_rhythm), and what code keeps for it is
 *     the clock, which a model does not feel: so much work in a row, a pause's hour, the end of the day, each said
 *     as a fact when it becomes so and again after a while. Stopping, where and for how long, is the agent's;
 *   - a job cut by a restart with no step half done goes on by itself;
 *   - work under way waits for a model that does not answer and asks again, with one line for her meanwhile.
 * The agent's prompt gets no new rule, nothing rests or closes by itself, and nothing here imitates a person. An
 * earlier version of the rhythm did rest and close by itself at the minute that was set (91e6a4a); it was reported
 * the same day as that, a rule put on the agent, when pacing is to be something the model does, and only when a job
 * is asked to be done as a person would: with no rhythm, the usual, the work goes straight through at its own speed.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { toolsFor } = await import('../src/tools/registry.ts')
const { WAIT_MAX_MINUTES } = await import('../src/tools/core.ts')
const { PATIENCE_WAITS_S, mayPass } = await import('../src/agents/runtime.ts')
const { rhythmFrom, rhythmStep, rhythmFacts, rhythmWords, restGap, newClock, endsAt, readRhythm, writeRhythm, REST_GAP_MS, IDLE_GAP_MS, AGAIN_MS, CLOSING_MS, REST_MINUTES } = await import('../src/agents/work-rhythm.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'
import type { Kept, WorkRhythm } from '../src/agents/work-rhythm.ts'

type Reply = { text?: string; calls?: { name: string; args: unknown }[]; hold?: Promise<unknown>; fail?: unknown }
let script: (req: ChatRequest, n: number) => Reply = () => ({ text: 'ok' })
const requests: ChatRequest[] = []
/** When each request of the model arrived. */
const asked: number[] = []

PROVIDERS.push({
  id: 'fake-jornada',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    if (req.cacheKey === 'memory') {
      yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'Estado: en marcha.' } }
      return
    }
    requests.push(req)
    asked.push(Date.now())
    const k = requests.length
    const r = script(req, k)
    if (r.fail) throw r.fail
    if (r.hold) {
      await Promise.race([
        r.hold,
        new Promise((_, reject) => {
          if (req.signal?.aborted) reject(req.signal.reason)
          req.signal?.addEventListener('abort', () => reject(req.signal!.reason), { once: true })
        }),
      ])
    }
    yield {
      type: 'done',
      finishReason: r.calls?.length ? 'tool_calls' : 'stop',
      usage: { input: 10, output: 1, cachedInput: 0 },
      message: { role: 'assistant', content: r.text ?? '', toolCalls: r.calls?.map((c, i) => ({ id: `c${k}_${i}`, name: c.name, arguments: JSON.stringify(c.args) })) },
    }
  },
  async models() {
    return [{ id: 'm', tools: true, vision: false }]
  },
})

const closers: (() => void)[] = []
after(() => closers.forEach((close) => close()))

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function until(cond: () => boolean, ms = 8000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await sleep(10)
  }
}
const past = (ms: number) => new Date(Date.now() - ms).toISOString()
const MIN = 60_000
const hhmm = (at: number) => `${String(new Date(at).getHours()).padStart(2, '0')}:${String(new Date(at).getMinutes()).padStart(2, '0')}`
/** A moment of a fixed day, her local time: the pure functions take any clock. */
const at = (h: number, m = 0, s = 0) => new Date(2026, 11, 11, h, m, s).getTime()
const sent = (req: ChatRequest) => req.messages.map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))).join('\n')
const lastUser = (req: ChatRequest) => String([...req.messages].reverse().find((m: any) => m.role === 'user')?.content ?? '')

function setup() {
  requests.length = 0
  asked.length = 0
  script = () => ({ text: 'ok' })
  const dir = mkdtempSync(join(tmpdir(), 'faro-jornada-'))
  const app = new App({ dataDir: dir }) as AppT
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  app.db.setSetting('autonomy', 'auto')
  let agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-jornada', model: 'm', reasoning: 'off' } as any)
  app.agents.update(agent.id, { tools: ['tasks', 'memory', 'notify'] } as any)
  agent = app.agents.get(agent.id)
  const says = async (conversationId: string, text: string) => {
    app.runtime.send(conversationId, { text, source: 'iphone' })
    await until(() => app.runtime.running().length === 0)
  }
  const ctx = (conversationId: string, extra: Record<string, unknown> = {}): any => ({ app, agent, conversationId, runId: 'run_t', tainted: false, signal: new AbortController().signal, background: false, depth: 0, ...extra })
  let calls = 0
  const exec = (name: string, args: unknown, x: any) => (app.runtime as any).execute({ id: `t${++calls}`, name, arguments: JSON.stringify(args) }, toolsFor(app, app.agents.get(agent.id)), x) as Promise<{ content: string; outcome?: string }>
  const all = (conversationId: string) => app.conversations.messages(conversationId, { includeHidden: true })
  closers.push(() => {
    try {
      app.db.close()
    } catch {}
    rmSync(dir, { recursive: true, force: true })
  })
  return { app, agent, says, ctx, exec, all }
}

/** A rhythm with its clock, as stored: `clock` over a new one. */
const kept = (rhythm: Partial<WorkRhythm>, now: number, clock: Partial<Kept['clock']> = {}): Kept => ({ rhythm: { setAt: now, ...rhythm }, clock: { ...newClock(now), ...clock } })
/** Work in a row from `from` to `to`, a step every half minute: what its clock said on the way, with its hour. */
function work(state: Kept, from: number, to: number, began = from): { state: Kept; said: { at: number; text: string }[]; over: boolean } {
  const said: { at: number; text: string }[] = []
  let over = false
  for (let now = from; now <= to; now += 30_000) {
    const next = rhythmStep(state, now, began)
    state = next.kept
    over = next.over
    if (next.says) said.push({ at: now, text: next.says })
  }
  return { state, said, over }
}
/** What a line of the clock says, without its hour. */
const fact = (text: string) => text.replace(/^\(Faro: son las \d\d:\d\d\. /, '').replace(/\)$/, '')

// ── The rhythm, as plain functions of a clock ──

test('a rhythm is what was noted, in whole minutes, or the reason it cannot be one', () => {
  const r = rhythmFrom({ trabajo: 50, descanso: '10', pausas: [{ hora: '14:00', minutos: 30 }, { hora: '13:00', minutos: 60 }], hasta: '18:00' }, 1000) as WorkRhythm
  assert.deepEqual(r, { setAt: 1000, every: 50, rest: 10, pauses: [{ at: '13:00', minutes: 60 }, { at: '14:00', minutes: 30 }], until: '18:00' })
  assert.equal(rhythmWords(r), 'un descanso de unos 10 min cada 50 min de trabajo seguido; una pausa de 60 min a las 13:00; una pausa de 30 min a las 14:00; fin de la jornada a las 18:00')
  assert.deepEqual(rhythmFrom({ hasta: '06:30' }, 5), { setAt: 5, until: '06:30' })
  for (const bad of [{}, { trabajo: 50 }, { descanso: 10 }, { trabajo: 2, descanso: 10 }, { trabajo: 50, descanso: 0 }, { trabajo: 50, descanso: 999 }, { trabajo: true, descanso: 10 }, { hasta: '25:00' }, { hasta: '9:00' }, { pausas: 'a la una' }, { pausas: [{ hora: '13:00' }] }, { pausas: [{ hora: '13:00', minutos: 30 }, { hora: '13:00', minutos: 10 }] }, { pausas: Array(7).fill({ hora: '13:00', minutos: 5 }) }])
    assert.equal(typeof rhythmFrom(bad as any), 'string', JSON.stringify(bad))
  assert.equal(REST_MINUTES.max, WAIT_MAX_MINUTES, 'a break is a pause: it lasts at most what one lasts')
})

test('so much work in a row is said when the stretch is as long as the rhythm notes, and again after a while if the work goes on; a pause of its own begins the stretch anew, and nothing is owed', () => {
  const start = at(9)
  const a = work(kept({ every: 50, rest: 10 }, start), start, at(10, 25))
  assert.deepEqual(a.said, [
    { at: at(9, 50), text: '(Faro: son las 09:50. Llevas 50 min de trabajo seguido; tu ritmo aquí marca un descanso de unos 10 min cada 50.)' },
    { at: at(10), text: '(Faro: son las 10:00. Llevas 1 h de trabajo seguido; tu ritmo aquí marca un descanso de unos 10 min cada 50.)' },
    { at: at(10, 20), text: '(Faro: son las 10:20. Llevas 1 h 20 min de trabajo seguido; tu ritmo aquí marca un descanso de unos 10 min cada 50.)' },
  ])
  // Again after a while, a longer one each time (ten minutes, twenty, forty): a clock it looks at, not one that rings.
  assert.equal(AGAIN_MS, 10 * MIN)
  assert.deepEqual(work(a.state, at(10, 25, 30), at(12, 30), start).said.map((x) => hhmm(x.at)), ['11:00', '12:20'])
  // Facts, each with its hour: no word tells it what to do, and nothing is said to begin by itself.
  for (const x of a.said) assert.doesNotMatch(x.text, /empieza|toca|llama|wait|debes|tienes que|cierra/)
  // It stops for eight minutes where its work allowed, a pause of its own: the stretch begins again when it is back.
  const back = rhythmStep(a.state, at(10, 33), start, { waited: true })
  assert.deepEqual([back.says, back.kept.clock.stretchBegan, back.kept.clock.saidBreak], [undefined, at(10, 33), undefined])
  assert.deepEqual(work(back.kept, at(10, 33, 30), at(11, 30), start).said.map((x) => hhmm(x.at)), ['11:23'])
})

test('a stop is a rest from five minutes, or from half of what a short break lasts: a shorter one is a wait and the stretch goes on; a long step of work is work, and a long silence is not', () => {
  assert.deepEqual([restGap({ setAt: 0, every: 50, rest: 10 }), restGap({ setAt: 0, every: 15, rest: 4 }), restGap({ setAt: 0, until: '18:00' }), restGap({ setAt: 0, every: 120, rest: 30 })], [REST_GAP_MS, 2 * MIN, REST_GAP_MS, REST_GAP_MS])
  const start = at(9)
  const due = work(kept({ every: 50, rest: 10 }, start), start, at(9, 52)).state
  // Three minutes of a pause of its own (a page that took its time): not a rest. The stretch goes on, the wait is
  // not counted as work, and how long it has worked is said again at its time.
  const short = rhythmStep(due, at(9, 55), start, { waited: true })
  assert.deepEqual([short.says, short.kept.clock.stretchBegan, short.kept.clock.worked], [undefined, start, due.clock.worked])
  assert.match(rhythmStep(short.kept, at(10), start).says!, /Llevas 1 h de trabajo seguido/)
  // Six minutes of it: a rest, whatever the minutes it had noted for one.
  assert.equal(rhythmStep(due, at(9, 58), start, { waited: true }).kept.clock.stretchBegan, at(9, 58))
  // A step of work that took twelve minutes (a long tool): work. A silence of twenty in the middle of a turn (a
  // step she had to approve): not work.
  const long = rhythmStep(due, at(10, 4), start)
  assert.deepEqual([long.kept.clock.stretchBegan, long.kept.clock.worked - due.clock.worked], [start, 12 * MIN])
  const idle = rhythmStep(due, at(10, 12), start)
  assert.deepEqual([idle.kept.clock.stretchBegan, idle.kept.clock.worked - due.clock.worked, idle.says], [at(10, 12), 0, undefined])
  assert.ok(20 * MIN >= IDLE_GAP_MS && 12 * MIN < IDLE_GAP_MS)
  // A turn that begins after a silence of seven minutes: the conversation was at rest. One that begins two minutes
  // after the last is the same stretch.
  assert.equal(rhythmStep(due, at(9, 59), start, { opens: true }).kept.clock.stretchBegan, at(9, 59))
  assert.equal(rhythmStep(due, at(9, 54), start, { opens: true }).kept.clock.stretchBegan, start)
})

test('a pause at its hour: said when the work reaches it and again after a while; taken by a stop through half of it; let go when its hour is gone, and for work that is asked for inside it', () => {
  const start = at(12, 30)
  const lunch = { pauses: [{ at: '13:00', minutes: 60 }] }
  const a = work(kept(lunch, start), start, at(13, 12))
  assert.deepEqual(a.said, [
    { at: at(13), text: '(Faro: son las 13:00. Tu ritmo aquí marca una pausa de 60 min a las 13:00.)' },
    { at: at(13, 10), text: '(Faro: son las 13:10. Tu ritmo aquí marca una pausa de 60 min a las 13:00.)' },
  ])
  // It finishes what it had in hand and stops for forty minutes: that was the pause, and nothing is owed.
  const back = rhythmStep(a.state, at(13, 52), start, { waited: true })
  assert.deepEqual([back.says, back.kept.clock.taken, back.kept.clock.saidPause], [undefined, [at(13)], undefined])
  assert.deepEqual(work(back.kept, at(13, 52, 30), at(15), start).said, [])
  // A stop of twenty minutes is not it: its hour is still on, and the work reads so again.
  const brief = rhythmStep(a.state, at(13, 32), start, { waited: true })
  assert.deepEqual([brief.kept.clock.taken, fact(brief.says ?? '')], [undefined, 'Tu ritmo aquí marca una pausa de 60 min a las 13:00.'])
  // Not taken at all, it is let go when its hour is gone.
  const gone = work(a.state, at(13, 12, 30), at(14, 30), start)
  assert.deepEqual([gone.said.map((x) => hhmm(x.at)), gone.state.clock.saidPause], [['13:30'], undefined])
  // Once a day: the next day it has its hour again.
  const tomorrow = at(13) + 24 * 3_600_000
  const next = work({ ...gone.state, clock: { ...gone.state.clock, lastWorked: tomorrow - MIN } }, tomorrow, tomorrow + MIN, tomorrow - 60 * MIN)
  assert.deepEqual(next.said.map((x) => fact(x.text)), ['Tu ritmo aquí marca una pausa de 60 min a las 13:00.'])
  // Work her person asks for inside its hour, in a conversation that had not read of it, does not open with it.
  const asked = rhythmStep(kept(lunch, start, { lastWorked: at(12, 40) }), at(13, 20), at(13, 20), { opens: true })
  assert.deepEqual([asked.says, asked.kept.clock.taken], [undefined, [at(13)]])
  // Work under way that goes on inside it (after a restart, past the step ceiling) reads it.
  const goesOn = rhythmStep(kept(lunch, start, { lastWorked: at(13, 1) }), at(13, 4), start, { opens: true, continuing: true })
  assert.equal(fact(goesOn.says!), 'Tu ritmo aquí marca una pausa de 60 min a las 13:00.')
  // A conversation that was at rest through it (it began to stop before its hour) took it.
  const through = rhythmStep(kept(lunch, start, { lastWorked: at(12, 50) }), at(13, 45), start, { waited: true })
  assert.deepEqual([through.says, through.kept.clock.taken], [undefined, [at(13)]])
})

test('a pause that began before midnight is still on after it, and is the next night’s again', () => {
  const start = at(23, 30)
  const night = { pauses: [{ at: '23:50', minutes: 60 }] }
  const a = work(kept(night, start), start, at(24, 15))
  assert.deepEqual(a.said.map((x) => hhmm(x.at)), ['23:50', '00:00'])
  // It stops for forty minutes, on both sides of midnight or after it: that was the pause.
  for (const [from, back] of [[at(23, 52), at(24, 32)], [at(24, 5), at(24, 45)]] as const) {
    const stopped = rhythmStep(work(kept(night, start), start, from).state, back, start, { waited: true })
    assert.deepEqual([stopped.says, stopped.kept.clock.taken], [undefined, [at(23, 50)]])
    const rest = work(stopped.kept, back + 30_000, at(47, 55), start)
    assert.deepEqual(rest.said.map((x) => hhmm(x.at)), ['23:50'])
  }
})

test('one thing at a time: while a pause\'s hour is on, how long it has worked is not said too', () => {
  const start = at(12, 20)
  const a = work(kept({ every: 50, rest: 10, pauses: [{ at: '13:00', minutes: 60 }] }, start), start, at(13, 25))
  assert.deepEqual(a.said.map((x) => [hhmm(x.at), fact(x.text)]), [
    ['13:00', 'Tu ritmo aquí marca una pausa de 60 min a las 13:00.'],
    ['13:10', 'Tu ritmo aquí marca una pausa de 60 min a las 13:00.'],
  ])
})

test('the end of the day: said to be near a quarter of an hour before, said at its hour and again after a while to work that goes on; nothing closes by itself, and work that begins after it has until the next day\'s', () => {
  const start = at(16)
  const day = { every: 50, rest: 10, until: '18:00' }
  const a = work(kept(day, start, { stretchBegan: at(17, 30), lastWorked: at(17, 30) }), at(17, 30), at(18, 35), start)
  assert.deepEqual(a.said.map((x) => [hhmm(x.at), fact(x.text)]), [
    ['17:45', 'Tu ritmo aquí marca el fin de la jornada a las 18:00: faltan 15 min.'],
    ['18:00', 'Tu ritmo aquí marca el fin de la jornada a las 18:00.'],
    ['18:10', 'Tu ritmo aquí marca el fin de la jornada a las 18:00.'],
    ['18:30', 'Tu ritmo aquí marca el fin de la jornada a las 18:00.'],
  ])
  assert.equal(CLOSING_MS, 15 * MIN)
  // The clock only says that the hour came: the work is still the agent's to close.
  assert.deepEqual([a.over, rhythmStep(a.state, at(17, 59), start).over], [true, false])
  // So near the end, and past it, how long it has worked in a row is not what matters.
  const near = work(kept(day, start, { stretchBegan: at(16, 58), lastWorked: at(17, 39, 30) }), at(17, 40), at(18, 5), start)
  assert.deepEqual(near.said.map((x) => hhmm(x.at)), ['17:45', '18:00'])
  // Work that begins after the hour, by her word, has until the next day's: its clock says nothing of an end.
  assert.equal(endsAt({ setAt: start, until: '18:00' }, at(19)), at(18) + 24 * 3_600_000)
  const later = rhythmStep(kept(day, start, { lastWorked: at(18, 30) }), at(19), at(19), { opens: true })
  assert.deepEqual([later.says, later.over], [undefined, false])
})

test('what the work reads of its rhythm when it looks: the rhythm, the work in a row, the day so far and what is left of it', () => {
  const start = at(9)
  const state = work(kept({ every: 50, rest: 10, until: '18:00' }, start), start, at(9, 42)).state
  assert.equal(rhythmFacts(state, at(9, 42), start), 'Tu ritmo en esta conversación: un descanso de unos 10 min cada 50 min de trabajo seguido; fin de la jornada a las 18:00. Llevas 42 min de trabajo seguido. Hoy llevas 42 min de trabajo aquí. Faltan 8 h 18 min para el fin de la jornada.')
  // Read while nothing is at work, or just noted: no stretch to speak of.
  assert.equal(rhythmFacts(state, at(11)), 'Tu ritmo en esta conversación: un descanso de unos 10 min cada 50 min de trabajo seguido; fin de la jornada a las 18:00. Hoy llevas 42 min de trabajo aquí.')
  assert.equal(rhythmFacts(kept({ every: 50, rest: 10 }, start), start), 'Tu ritmo en esta conversación: un descanso de unos 10 min cada 50 min de trabajo seguido.')
})

// ── Noted by the agent, kept with the conversation ──

test('work_rhythm notes, reads, changes and removes the rhythm of its conversation; a pass and a handed-over task keep none', async () => {
  const { app, agent, ctx, exec } = setup()
  const c = app.conversations.create(agent.id)
  // What an agent reads of the two tools is what each is for and how it works: the clock is told, stopping is its
  // own. No word on who may ask for it, on what is usual, or on anything that begins by itself.
  const described = (name: string) => toolsFor(app, app.agents.get(agent.id)).find((t) => t.name === name)!.description
  assert.match(described('work_rhythm'), /^Para llevar un trabajo al paso de una persona en lugar de al tuyo: aquí apuntas cómo repartes la jornada en esta conversación/)
  assert.match(described('work_rhythm'), /Faro te lleva el reloj, que tú no sientes pasar/)
  assert.match(described('work_rhythm'), /Parar es cosa tuya: eliges el punto en que lo que tienes entre manos queda bien y cuánto dura, con wait/)
  assert.match(described('wait'), /^Deja pasar el tiempo que digas sin hacer nada más: una pausa, lo que algo tarda de verdad/)
  for (const name of ['work_rhythm', 'wait']) assert.doesNotMatch(described(name), /empieza sol[oa]|tu persona (lo )?pid|lo normal|debes|tienes que|trabajo largo/, name)
  assert.match((await exec('work_rhythm', {}, ctx(c.id))).content, /^Esta conversación no tiene ritmo apuntado: el trabajo va a tu paso\.$/)
  const set = await exec('work_rhythm', { trabajo: 50, descanso: 10, hasta: '18:00' }, ctx(c.id))
  assert.match(set.content, /^Apuntado\. Tu ritmo en esta conversación: un descanso de unos 10 min cada 50 min de trabajo seguido; fin de la jornada a las 18:00\./)
  assert.match(set.content, /Faro te lleva el reloj desde ahora mientras trabajas aquí: parar, y cuánto, lo decides tú\.$/)
  assert.deepEqual({ ...readRhythm(app.db, c.id)!.rhythm, setAt: 0 }, { setAt: 0, every: 50, rest: 10, until: '18:00' })
  assert.match((await exec('work_rhythm', {}, ctx(c.id))).content, /un descanso de unos 10 min cada 50 min.*Sigue apuntado hasta que lo cambies o lo quites\.$/)
  // Changed: what is sent replaces it whole, the count of work in a row goes on, and what the work had read of the
  // old one does not stand for the new.
  const clock = readRhythm(app.db, c.id)!.clock
  writeRhythm(app.db, c.id, { rhythm: readRhythm(app.db, c.id)!.rhythm, clock: { ...clock, stretchBegan: clock.stretchBegan - 30 * MIN, saidBreak: { when: Date.now(), times: 1 }, closing: 5 } })
  await exec('work_rhythm', { trabajo: 90, descanso: 15 }, ctx(c.id))
  const changed = readRhythm(app.db, c.id)!
  assert.deepEqual([changed.rhythm.every, changed.rhythm.rest, changed.rhythm.until, changed.clock.saidBreak, changed.clock.closing], [90, 15, undefined, undefined, undefined])
  assert.equal(changed.clock.stretchBegan, clock.stretchBegan - 30 * MIN)
  const bad = await exec('work_rhythm', { trabajo: 50 }, ctx(c.id))
  assert.deepEqual([bad.outcome, /va con sus dos números/.test(bad.content)], ['blocked', true])
  assert.equal(readRhythm(app.db, c.id)!.rhythm.every, 90, 'a rhythm that cannot be one changes nothing')
  // It is the conversation's: another one has none.
  assert.equal(readRhythm(app.db, app.conversations.create(agent.id).id), undefined)
  const refused = await exec('work_rhythm', { trabajo: 30, descanso: 5 }, ctx(c.id, { pass: true }))
  assert.deepEqual([refused.outcome, /una pasada de fondo no lleva uno/.test(refused.content)], ['blocked', true])
  assert.equal((await exec('work_rhythm', { quitar: true }, ctx(c.id))).content, 'Quitado: el trabajo de esta conversación vuelve a ir a tu paso.')
  assert.equal(readRhythm(app.db, c.id), undefined)
  assert.equal(app.db.get<{ work_rhythm: string | null }>('SELECT work_rhythm FROM conversations WHERE id = ?', c.id)!.work_rhythm, null)
})

// ── Its clock, kept by the runtime ──

test('with no rhythm noted, the work goes straight through at its own speed: no clock is kept, nothing is said of rest and nothing rests', async () => {
  const { app, agent, says, all } = setup()
  app.db.setSetting('turn.segment', 3)
  const c = app.conversations.create(agent.id)
  script = (_req, n) => (n <= 8 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Hecho.' })
  await says(c.id, 'Trabaja en esto')
  const msgs = all(c.id)
  assert.equal(msgs.at(-1)!.content, 'Hecho.')
  assert.equal(msgs.filter((m) => m.role === 'tool' && m.toolName === 'task_list').length, 8, 'eight steps, one after another')
  assert.equal(readRhythm(app.db, c.id), undefined)
  assert.equal(app.db.get<{ work_rhythm: string | null }>('SELECT work_rhythm FROM conversations WHERE id = ?', c.id)!.work_rhythm, null, 'no clock where none was noted')
  assert.ok(!msgs.some((m) => m.toolCalls?.some((x) => x.name === 'wait')), 'no pause')
  // The look it takes at itself gives the hour and how long the work has gone on, and not a word about resting.
  const checks = [...new Set(requests.map(lastUser).filter((t) => /Llevas \d+ pasos en esto/.test(t)))]
  assert.equal(checks.length, 2, 'at three steps and at six')
  for (const t of checks) assert.match(t, /^\(Son las \d\d:\d\d\. Este trabajo empezó a las \d\d:\d\d: lleva \d+ s\. /)
  const read = requests.flatMap((r) => r.messages.filter((m: any) => m.role !== 'system').map((m: any) => (typeof m.content === 'string' ? m.content : JSON.stringify(m.content))))
  assert.ok(!read.some((t) => /descans|ritmo|trabajo seguido/i.test(t)), 'nothing it reads on the way speaks of one')
  assert.ok(!msgs.some((m) => /descans|ritmo|trabajo seguido/i.test(m.content)), 'and nothing she sees')
})

test('a turn at work reads its clock when it has worked as long in a row as its rhythm notes; the pause is its own to take, and after it the stretch begins anew', async () => {
  const { app, agent, says, all } = setup()
  const c = app.conversations.create(agent.id)
  // Fifty minutes of work in a row, all but three tenths of a second of them on the clock already; a break of six tenths.
  // (Its last step is a little ahead: a loaded machine that takes its time to open the turn has not rested.)
  const now = Date.now()
  writeRhythm(app.db, c.id, kept({ every: 50, rest: 0.01 }, now, { stretchBegan: now - 50 * MIN + 300, lastWorked: now + 5_000 }))
  // The model, as one that was asked to carry the job at a person's pace: it reads how long it has been at it, and stops.
  script = (req) => {
    const read = sent(req)
    if (/Esperaste/.test(read)) return { text: 'Hecho.' }
    if (/de trabajo seguido/.test(read)) return { calls: [{ name: 'wait', args: { minutos: 0.01, motivo: 'un respiro' } }] }
    return { calls: [{ name: 'task_list', args: {} }], hold: sleep(120) }
  }
  await says(c.id, 'Trabaja en esto')
  const msgs = all(c.id)
  const told = msgs.filter((m) => m.hidden && m.source === 'continue' && /de trabajo seguido/.test(m.content))
  assert.equal(told.length, 1, 'said once')
  assert.match(told[0]!.content, /^\(Faro: son las \d\d:\d\d\. Llevas 5\d min de trabajo seguido; tu ritmo aquí marca un descanso de unos 0\.01 min cada 50\.\)$/)
  assert.ok(requests.some((r) => lastUser(r) === told[0]!.content), 'the model read it as it was at work')
  // Nothing rested by itself: the only pause is the one the model called, where it chose and with its own word for it.
  const pauses = msgs.filter((m) => m.role === 'assistant' && m.toolCalls?.some((x) => x.name === 'wait'))
  assert.equal(pauses.length, 1)
  assert.notEqual(pauses[0]!.source, 'rhythm')
  assert.equal(JSON.parse(pauses[0]!.toolCalls![0]!.arguments).motivo, 'un respiro')
  assert.ok(pauses[0]!.seq > told[0]!.seq)
  const result = msgs.find((m) => m.role === 'tool' && m.toolName === 'wait')!
  assert.match(result.content, /^Esperaste \d+ s\. Son las \d\d:\d\d\.$/)
  assert.equal(msgs.at(-1)!.content, 'Hecho.')
  // Back from it, the work in a row is counted again from there, and nothing is owed. (Bounds that hold however
  // loaded the machine is.)
  const clock = readRhythm(app.db, c.id)!.clock
  assert.equal(clock.saidBreak, undefined)
  assert.ok(clock.stretchBegan >= Date.parse(pauses[0]!.createdAt) + 550, `counted from after the pause (${clock.stretchBegan - Date.parse(pauses[0]!.createdAt)} ms after it began)`)
})

test('a model that goes on working is not stopped: no pause begins by itself, and it reads again how long it has been at it only after a while', async () => {
  const { app, agent, says, all } = setup()
  const c = app.conversations.create(agent.id)
  const now = Date.now()
  // An hour and a half of work in a row on the clock, said once, ten minutes ago all but four tenths of a second.
  writeRhythm(app.db, c.id, kept({ every: 50, rest: 10 }, now, { stretchBegan: now - 90 * MIN, saidBreak: { when: now - AGAIN_MS + 400, times: 1 } }))
  script = (_req, n) => (n <= 6 ? { calls: [{ name: 'task_list', args: {} }], hold: sleep(150) } : { text: 'Terminé la tarea.' })
  await says(c.id, 'Sigue con la tarea')
  const msgs = all(c.id)
  assert.equal(msgs.at(-1)!.content, 'Terminé la tarea.')
  assert.equal(msgs.filter((m) => m.role === 'tool' && m.toolName === 'task_list').length, 6, 'every step it asked for')
  assert.ok(!msgs.some((m) => m.toolCalls?.some((x) => x.name === 'wait')), 'no pause it did not call')
  const told = msgs.filter((m) => m.hidden && /de trabajo seguido/.test(m.content))
  assert.equal(told.length, 1, 'said again once its while had passed, and not at every step')
  assert.match(told[0]!.content, /^\(Faro: son las \d\d:\d\d\. Llevas 1 h 30 min de trabajo seguido; tu ritmo aquí marca un descanso de unos 10 min cada 50\.\)$/)
})

test('at the look it takes at itself every so many steps, the work reads its rhythm with the hour', async () => {
  const { app, agent, says } = setup()
  app.db.setSetting('turn.segment', 3)
  const c = app.conversations.create(agent.id)
  writeRhythm(app.db, c.id, kept({ every: 50, rest: 10 }, Date.now()))
  script = (_req, n) => (n <= 4 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Hecho.' })
  await says(c.id, 'Trabaja en esto')
  const check = requests.map(lastUser).find((t) => /Llevas 3 pasos en esto/.test(t))!
  assert.match(check, /^\(Son las \d\d:\d\d\. Este trabajo empezó a las \d\d:\d\d: lleva \d+ s\. Tu ritmo en esta conversación: un descanso de unos 10 min cada 50 min de trabajo seguido\. Llevas 3 pasos en esto/)
  // A conversation without one reads none.
  const d = app.conversations.create(agent.id)
  requests.length = 0
  await says(d.id, 'Trabaja en esto')
  assert.ok(!requests.map(lastUser).some((t) => /Tu ritmo/.test(t)))
})

test('stopped by her in the middle of a pause of its own, the pause says so with the hour, and what she says next is read at once', async () => {
  const { app, agent, says, all } = setup()
  const c = app.conversations.create(agent.id)
  script = (_req, n) => (n === 1 ? { calls: [{ name: 'wait', args: { minutos: 5, motivo: 'un respiro' } }] } : { text: 'Dime.' })
  app.runtime.send(c.id, { text: 'Trabaja en esto', source: 'iphone' })
  await until(() => all(c.id).some((m) => m.role === 'assistant' && m.toolCalls?.some((x) => x.name === 'wait')))
  await sleep(100)
  app.runtime.stop(c.id)
  await until(() => app.runtime.running().length === 0)
  assert.match(all(c.id).find((m) => m.role === 'tool' && m.toolName === 'wait')!.content, /^La espera se cortó antes de terminar \(lo detuvo tu persona\)\. Son las \d\d:\d\d\.$/)
  const before = Date.now()
  await says(c.id, 'Otra cosa')
  assert.ok(Date.now() - before < 8000, 'not after the five minutes the pause had left')
  assert.equal(all(c.id).at(-1)!.content, 'Dime.')
})

// ── A restart of Faro ──

test('a job cut by a restart with no step half done goes on by itself, also after it had changed things outside; one cut in the middle of a step still waits for her', async () => {
  const { app, agent, all } = setup()
  const row = (id: string, conversationId: string, extra: Record<string, unknown> = {}) =>
    app.db.insert('run_queue', { id, conversation_id: conversationId, kind: 'person', input: JSON.stringify({ text: 'Haz las tareas del día', source: 'mac' }), opts: JSON.stringify({ depth: 0, began: past(2 * 3_600_000), steps: 240 }), state: 'running', started_at: past(60_000), created_at: past(60_000), ...extra })
  // It had sent things, each with its result; it was cut while it thought.
  const whole = app.conversations.create(agent.id)
  app.conversations.add(whole.id, { role: 'user', content: 'Haz las tareas del día', source: 'mac' })
  app.conversations.add(whole.id, { role: 'assistant', content: '', toolCalls: [{ id: 'k1', name: 'notify_user', arguments: '{}' }] })
  app.conversations.add(whole.id, { role: 'tool', content: 'Avisada.', toolCallId: 'k1', toolName: 'notify_user', source: 'tool' })
  row('rq_whole', whole.id, { acted: 1 })
  // It was cut while a step that changes something was under way.
  const half = app.conversations.create(agent.id)
  app.conversations.add(half.id, { role: 'user', content: 'Haz las tareas del día', source: 'mac' })
  app.conversations.add(half.id, { role: 'assistant', content: '', toolCalls: [{ id: 'k2', name: 'mail_send', arguments: '{}' }] })
  row('rq_half', half.id, { acted: 1, acting: 'Enviar la tarea' })
  script = () => ({ text: 'Terminé lo que faltaba.' })
  app.runtime.recover()
  // Its new row knows what was done before, as a round past the step ceiling does.
  const opts = JSON.parse(app.db.get<{ opts: string }>("SELECT opts FROM run_queue WHERE conversation_id = ? AND kind = 'resume'", whole.id)!.opts)
  assert.deepEqual([opts.actedBefore, opts.steps, typeof opts.began], [true, 240, 'string'])
  await until(() => app.runtime.running().length === 0)
  assert.equal(requests.length, 1, 'only the one with nothing half done goes on')
  assert.match(lastUser(requests[0]!), /^\(Faro se reinició mientras trabajabas en esto\. En este turno ya habías cambiado cosas fuera de Faro, y cada paso que terminó tiene su resultado arriba: sigue donde lo dejaste, sin repetir lo que ya está hecho\. Son las \d\d:\d\d\.\)/)
  assert.ok(all(whole.id).some((m) => m.source === 'note' && /sigo donde lo dejé/.test(m.content)))
  assert.equal(all(whole.id).at(-1)!.content, 'Terminé lo que faltaba.')
  const line = all(half.id).at(-1)!
  assert.equal(line.source, 'interrupted')
  assert.match(line.content, /«Enviar la tarea» quedó a medias: puede que llegara a hacerse\. Dime «sigue» y continúo\./)
  assert.equal(app.db.get<{ n: number }>('SELECT COUNT(*) AS n FROM run_queue')!.n, 0)
})

test('a routine cut by a restart in its first round, after acting and with no step half done, goes on where it was instead of being left as uncertain', async () => {
  const { app, agent } = setup()
  const task = app.tasks.create({ agentId: agent.id, title: 'Jornada del viernes', instructions: 'Haz las tareas del día', schedule: { type: 'daily', time: '08:00' } })
  app.db.run('UPDATE tasks SET next_run_at = ?', past(60_000))
  const room = app.tasks.executionConversation(task.id)
  app.db.insert('run_queue', { id: 'rq_r', conversation_id: room, kind: 'scheduled', routine_id: task.id, input: '{"text":"x","source":"heartbeat"}', opts: '{"depth":0}', state: 'running', acted: 1, started_at: past(5000), created_at: past(5000) })
  script = () => ({ text: 'Terminé las del día.' })
  app.runtime.recover()
  await until(() => app.tasks.get(task.id).lastResult === 'Terminé las del día.')
  assert.equal(requests.length, 1)
  assert.match(lastUser(requests[0]!), /^\(Faro se reinició mientras trabajabas en esto\. En este turno ya habías cambiado cosas fuera de Faro/)
  assert.ok(!app.notifications.list().some((x) => /se interrumpió/.test(x.title)))
  assert.ok(!app.conversations.messages(room).some((m) => m.source === 'interrupted'))
  await until(() => !app.runtime.running().length)
})

test('a job whose day ended while Faro was down reads so when it goes on; closing is its own to do, and its task is not done', async () => {
  const { app, agent, all } = setup()
  const c = app.conversations.create(agent.id)
  const began = Date.now() - 2 * 3_600_000
  // Noted when the work began, two hours ago, to end an hour ago.
  writeRhythm(app.db, c.id, kept({ until: hhmm(Date.now() - 3_600_000) }, began, { lastWorked: Date.now() - 20 * MIN }))
  app.conversations.add(c.id, { role: 'user', content: 'Haz las tareas del día hasta la hora de salir', source: 'mac' })
  app.conversations.setTaskProgress(c.id, { status: 'running', goal: 'Las tareas del día', done: ['Tarea 1'], pending: [], steps: 12, round: 1, updatedAt: new Date().toISOString() })
  app.db.insert('run_queue', { id: 'rq_day', conversation_id: c.id, kind: 'person', input: JSON.stringify({ text: 'Haz las tareas del día hasta la hora de salir', source: 'mac' }), opts: JSON.stringify({ depth: 0, began: new Date(began).toISOString() }), state: 'running', started_at: past(60_000), created_at: past(60_000) })
  // Nothing closes the turn for it: a model that has a step left to finish takes it, and then says where it stands.
  script = (_req, n) => (n === 1 ? { calls: [{ name: 'task_list', args: {} }] } : { text: 'Quedaron hechas tres; faltan dos.' })
  app.runtime.recover()
  await until(() => app.runtime.running().length === 0)
  assert.equal(requests.length, 2, 'the step it asked for, and its answer')
  assert.match(lastUser(requests[0]!), /^\(Faro: son las \d\d:\d\d\. Tu ritmo aquí marca el fin de la jornada a las \d\d:\d\d\.\)$/)
  assert.equal(all(c.id).filter((m) => m.hidden && /fin de la jornada/.test(m.content)).length, 1, 'said once, not at every step')
  const last = all(c.id).at(-1)!
  assert.deepEqual([last.role, last.content], ['assistant', 'Quedaron hechas tres; faltan dos.'])
  assert.equal(app.conversations.get(c.id).taskProgress?.status, 'paused', 'there is work left: her «sigue» goes on with it')
})

test('a pause of its own cut by a restart says so with the hour, and the work goes on with its clock: the time Faro was down was not work', async () => {
  const { app, agent, all } = setup()
  const c = app.conversations.create(agent.id)
  app.conversations.add(c.id, { role: 'user', content: 'Haz las tareas del día', source: 'mac' })
  app.conversations.add(c.id, { role: 'assistant', content: '', toolCalls: [{ id: 'k_rest', name: 'wait', arguments: '{"minutos":10,"motivo":"un respiro"}' }] })
  // An hour of work in a row on the clock when it stopped, eight minutes ago.
  writeRhythm(app.db, c.id, kept({ every: 50, rest: 10 }, Date.now() - 3_600_000, { lastWorked: Date.now() - 8 * MIN, saidBreak: { when: Date.now() - 9 * MIN, times: 1 } }))
  app.db.insert('run_queue', { id: 'rq_rest', conversation_id: c.id, kind: 'person', input: JSON.stringify({ text: 'Haz las tareas del día', source: 'mac' }), opts: '{"depth":0}', state: 'running', acted: 1, started_at: past(60_000), created_at: past(60_000) })
  script = () => ({ text: 'Sigo con la siguiente.' })
  app.runtime.recover()
  assert.match(all(c.id).find((m) => m.role === 'tool' && m.toolCallId === 'k_rest')!.content, /^La espera se cortó antes de terminar \(Faro se cerró de golpe\)\. Son las \d\d:\d\d\.$/)
  await until(() => app.runtime.running().length === 0)
  assert.equal(requests.length, 1)
  assert.ok(!/de trabajo seguido/.test(sent(requests[0]!)), 'nothing is said of a stretch that ended when it stopped')
  const clock = readRhythm(app.db, c.id)!.clock
  assert.equal(clock.saidBreak, undefined)
  assert.ok(Date.now() - clock.stretchBegan < 8000, 'the work in a row is counted from when it is back')
  assert.equal(all(c.id).at(-1)!.content, 'Sigo con la siguiente.')
})

// ── A model that does not answer ──

test('work under way waits for a model that does not answer and goes on from the step it was at; a turn that has done nothing says so at once', async () => {
  const { app, agent, says, all } = setup()
  const waits = PATIENCE_WAITS_S as number[]
  const real = [...waits]
  waits.splice(0, waits.length, 0.05, 0.05, 0.05)
  try {
    const down = () => Object.assign(new Error('fetch failed'), { retryable: true })
    // Nothing done yet: she is there, and reads at once that it could not.
    const c = app.conversations.create(agent.id)
    script = () => ({ fail: down() })
    await says(c.id, 'Hola')
    assert.equal(requests.length, 1)
    assert.equal(all(c.id).at(-1)!.source, 'error')
    // Two steps in, the line drops for two tries.
    const d = app.conversations.create(agent.id)
    requests.length = 0
    let seen: string | undefined
    script = (_req, n) => {
      if (n <= 2) return { calls: [{ name: 'task_list', args: {} }] }
      if (n <= 4) {
        if (n === 4) seen = all(d.id).filter((m) => m.source === 'relief' && !m.hidden).map((m) => m.content).join('|')
        return { fail: down() }
      }
      return { text: 'Hecho.' }
    }
    await says(d.id, 'Trabaja en esto')
    assert.equal(requests.length, 5, 'asked again until it answered')
    assert.match(seen!, /^Fake no responde desde las \d\d:\d\d\. Sigo intentándolo, cada vez con un poco más de espera, y continúo donde iba en cuanto vuelva\.$/, 'one line for her while it lasts')
    const msgs = all(d.id)
    assert.equal(msgs.at(-1)!.content, 'Hecho.')
    assert.ok(!msgs.some((m) => m.source === 'error'))
    assert.deepEqual(msgs.filter((m) => m.source === 'relief').map((m) => m.hidden), [true], 'gone once it answers')
    assert.ok(!requests.some((r) => /no responde desde/.test(sent(r))), 'her line is never the model\'s to read')
    assert.deepEqual(sent(requests[4]!), sent(requests[2]!), 'the very step it was at, asked again as it was')
    // Longer than its patience: then it says it could not, as before.
    const e = app.conversations.create(agent.id)
    requests.length = 0
    script = (_req, n) => (n === 1 ? { calls: [{ name: 'task_list', args: {} }] } : { fail: down() })
    await says(e.id, 'Trabaja en esto')
    assert.equal(requests.length, 1 + 1 + 3, 'its first try and one after each wait')
    assert.equal(all(e.id).filter((m) => !m.hidden).at(-1)!.source, 'error')
    assert.deepEqual(all(e.id).filter((m) => m.source === 'relief').map((m) => m.hidden), [true], 'the line that said it was trying does not stay over the one that says it could not')
  } finally {
    waits.splice(0, waits.length, ...real)
  }
})

test('while it waits for a model that does not answer, her words are read at once and it asks again with them; stopped by her, it ends there', async () => {
  const { app, agent, all } = setup()
  const waits = PATIENCE_WAITS_S as number[]
  const real = [...waits]
  // Half a minute each: longer than this test waits for anything.
  waits.splice(0, waits.length, 30, 30, 30)
  try {
    const down = () => Object.assign(new Error('fetch failed'), { retryable: true })
    const c = app.conversations.create(agent.id)
    let up = false
    script = (_req, n) => (n === 1 ? { calls: [{ name: 'task_list', args: {} }] } : n > 3 ? { text: 'FIN' } : up ? { text: 'Aquí sigo.' } : { fail: down() })
    app.runtime.send(c.id, { text: 'Trabaja en esto', source: 'iphone' })
    await until(() => all(c.id).some((m) => m.source === 'relief'))
    assert.equal(requests.length, 2)
    up = true
    const before = Date.now()
    app.runtime.send(c.id, { text: '¿Sigues ahí?', source: 'iphone' })
    await until(() => app.runtime.running().length === 0)
    assert.ok(Date.now() - before < 5000, 'not after the half minute that wait had left')
    assert.equal(requests.length, 4, 'once with her words in, and once to know whether anything is left')
    assert.match(requests[2]!.messages.at(-2)!.content, /¿Sigues ahí\?/, 'asked again with her words in')
    assert.equal(all(c.id).filter((m) => !m.hidden).at(-1)!.content, 'Aquí sigo.')
    assert.deepEqual(all(c.id).filter((m) => m.source === 'relief').map((m) => m.hidden), [true])
    // Still down when she writes: it tried at once, and waits again without asking in a loop for words it already read.
    const d = app.conversations.create(agent.id)
    requests.length = 0
    script = (_req, n) => (n === 1 ? { calls: [{ name: 'task_list', args: {} }] } : { fail: down() })
    app.runtime.send(d.id, { text: 'Trabaja en esto', source: 'iphone' })
    await until(() => all(d.id).some((m) => m.source === 'relief'))
    app.runtime.send(d.id, { text: '¿Y ahora?', source: 'iphone' })
    await until(() => requests.length === 3)
    await sleep(700)
    assert.equal(requests.length, 3, 'one try for her words, then the next wait')
    assert.equal(all(d.id).filter((m) => m.source === 'relief' && !m.hidden).length, 1, 'still the one line')
    // Stopped while it waits: it ends there, and the line that said it was trying goes.
    app.runtime.stop(d.id)
    await until(() => app.runtime.running().length === 0)
    assert.deepEqual(all(d.id).filter((m) => m.source === 'relief').map((m) => m.hidden), [true])
    assert.ok(!all(d.id).some((m) => m.source === 'error'))
    assert.equal(requests.length, 3)
  } finally {
    waits.splice(0, waits.length, ...real)
  }
})

test('what may pass by itself: no connection, a timeout, a saturated provider, a broken reply; never no balance, a wrong key or her own cap', () => {
  const err = (extra: Record<string, unknown>, message = 'x') => Object.assign(new Error(message), extra)
  assert.equal(mayPass(err({ retryable: true })), true)
  assert.equal(mayPass(err({ retryable: true, status: 503 })), true)
  assert.equal(mayPass(err({ retryable: true, status: 429 })), true)
  assert.equal(mayPass(err({ code: 'stream_idle' })), true)
  assert.equal(mayPass(err({ retryable: true, status: 429 }, 'You exceeded your current quota')), false)
  assert.equal(mayPass(err({ status: 402 })), false)
  assert.equal(mayPass(err({ status: 401 })), false)
  assert.equal(mayPass(err({ retryable: true, name: 'BudgetError' })), false)
  assert.equal(mayPass(undefined), false)
  assert.equal(PATIENCE_WAITS_S.reduce((a, b) => a + b, 0), 20 + 40 + 90 + 180 + 300 + 600 + 22 * 900, 'about six hours in all')
})
