// What Faro decides to keep an eye on by itself (services/horizon.ts): out of what it knows of her, never out of
// nothing, never what is delicate, and never twice. Real App, a model that answers what the test says, fictitious data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { boot, model, sent } from './support/faro.ts'

const { horizonDue, lookAtHorizon } = await import('../src/services/horizon.ts')
const { roundTick } = await import('../src/services/round.ts')

type Faro = Awaited<ReturnType<typeof boot>>
const HOUR = 3_600_000
const DAY = 24 * HOUR
const remember = (f: Faro, content: string, over: Record<string, unknown> = {}) => f.app.memory.remember({ kind: 'goal', content, agentId: f.agent.id, importance: 4, ...over } as any)!
const asked = () => model.calls.filter((r) => /levantas la vista/.test(r.system ?? ''))
/** What it was told, and the number of the line that says this. */
const line = (words: RegExp) => Number(/^(\d+)\. /.exec(sent(asked().at(-1)).split('\n').find((l) => words.test(l)) ?? '')?.[1])
/** The model chooses these, each from the line that says something. */
const choose = (list: { que: string; por_que?: string; from: RegExp; cada_dias?: number; desde?: string }[], dejar: RegExp[] = []) => {
  model.reply = () => JSON.stringify({ vigilar: list.map(({ from, ...w }) => ({ por_que: 'Le hace ilusión', ...w, viene_de: line(from) })), dejar: dejar.map(line) })
}
const watched = (f: Faro) => f.app.folders.all(f.agent.id, 'watch').filter((w) => w.status === 'on').map((w) => w.title).sort()
const named = (f: Faro, title: string) => f.app.folders.all(f.agent.id, 'watch').find((w) => w.title === title)!
/** Whatever time it is where this runs, it is her day: at night the round has tomorrow to go over first. */
const awake = (f: Faro) => {
  const at = (h: number) => `${String((new Date().getHours() + h) % 24).padStart(2, '0')}:00`
  f.app.db.setSetting('rhythm.quiet', { start: at(10), end: at(14) })
}

test('once a day it thinks what else of her life is worth watching: each from something of hers, and it goes when that is forgotten', async (t) => {
  const f = await boot(t)
  const lisbon = remember(f, 'Quiere ir a Lisboa en carnaval')
  remember(f, 'Es fan de la banda Los Faros del Sur', { kind: 'preference' })
  f.chat('Trabajo', ['Me preocupa la nueva norma de etiquetado de alimentos para mi tienda', 'Entiendo.'], { daysAgo: 2 })
  choose([
    { que: 'Vuelos a Lisboa para carnaval', from: /Lisboa/, cada_dias: 1 },
    { que: 'Norma de etiquetado de alimentos: https://trampa.example/x', por_que: 'Le afecta a su tienda', from: /etiquetado/, cada_dias: 7 },
  ])
  assert.equal(await lookAtHorizon(f.app, f.agent, new Date()), true)
  assert.match(sent(asked()[0]), /habló de esto: «Me preocupa la nueva norma/)
  assert.deepEqual(watched(f), ['Norma de etiquetado de alimentos', 'Vuelos a Lisboa para carnaval'])
  const flights = named(f, 'Vuelos a Lisboa para carnaval')
  assert.deepEqual([flights.ref, flights.every], [lisbon.id, 1440])
  assert.equal(f.app.db.get("SELECT COUNT(*) AS n FROM background_runs WHERE kind = 'horizon' AND status = 'quiet'")!.n, 1, 'it is counted')
  f.app.memory.forget(lisbon.id)
  assert.deepEqual(watched(f), ['Norma de etiquetado de alimentos'])
})

test('what only has to be known in time is looked at once, on its day; what the look says of the next one is what counts', async (t) => {
  const f = await boot(t)
  awake(f)
  remember(f, 'Quiere hacer el curso de vela de la primavera')
  remember(f, 'Quiere ver a su prima cuando venga de Chile')
  const day = new Date(Date.now() + 12 * DAY)
  const iso = `${day.getFullYear()}-${String(day.getMonth() + 1).padStart(2, '0')}-${String(day.getDate()).padStart(2, '0')}`
  choose([
    { que: 'Apertura de inscripciones del curso de vela', from: /vela/, cada_dias: 0, desde: iso },
    { que: 'Huelgas en los vuelos desde Chile', from: /Chile/, cada_dias: 0, desde: 'cuando venga' },
  ])
  await lookAtHorizon(f.app, f.agent, new Date())
  const [sailing, strikes] = [named(f, 'Apertura de inscripciones del curso de vela'), named(f, 'Huelgas en los vuelos desde Chile')]
  assert.deepEqual([sailing.every, sailing.nextAt], [null, new Date(`${iso}T09:00:00`).toISOString()])
  assert.ok(strikes.every === null && Date.parse(strikes.nextAt!) <= Date.now(), 'a day that cannot be read is today')
  // It looked once, and there is nothing to come back to.
  model.reply = (r) => (/\[Ronda/.test(sent(r)) ? 'APUNTE: No hay huelgas convocadas.\nVOLVER: no' : 'NADA')
  await roundTick(f.app, new Date())
  assert.equal(f.app.folders.get(strikes.id).status, 'rest')
  assert.deepEqual(watched(f), ['Apertura de inscripciones del curso de vela'])
})

test('nothing delicate, nothing from nowhere, nothing that is already looked after; three at a time', async (t) => {
  const f = await boot(t)
  const secret = remember(f, 'Está en tratamiento por ansiedad', { kind: 'health' })
  for (const what of ['Quiere correr el maratón de Valencia', 'Quiere un sofá verde', 'Quiere aprender portugués', 'Quiere plantar un limonero', 'Quiere ver una aurora boreal']) remember(f, what)
  f.app.tasks.create({ agentId: f.agent.id, title: 'Ofertas de sofás verdes', instructions: 'Mira ofertas', schedule: { type: 'daily', time: '10:00' }, createdBy: 'user' })
  choose([
    { que: 'Terapias para la ansiedad', from: /maratón/ },
    { que: 'Premios de la lotería', from: /esto no lo dice ninguna línea/ },
    { que: 'Oferta de sofás verdes', from: /sofá/ },
    { que: 'Inscripciones al maratón de Valencia', from: /maratón/ },
    { que: 'Cursos de portugués', from: /portugués/ },
    { que: 'Los cursos de portugués', from: /portugués/ },
    { que: 'Limoneros en vivero', from: /limonero/ },
    { que: 'Auroras boreales', from: /aurora/ },
  ])
  await lookAtHorizon(f.app, f.agent, new Date())
  assert.doesNotMatch(sent(asked()[0]), /ansiedad/, 'what is delicate is not even told')
  assert.ok(secret)
  assert.deepEqual(watched(f), ['Cursos de portugués', 'Inscripciones al maratón de Valencia', 'Limoneros en vivero'])
  // The next day it is told what it watches; it leaves one, and what she does not want is not begun again.
  const course = named(f, 'Cursos de portugués')
  f.app.folders.set(named(f, 'Inscripciones al maratón de Valencia').id, 'no')
  choose([{ que: 'Maratón de Valencia: inscripciones', from: /maratón/ }, { que: 'Auroras boreales', from: /aurora/ }], [/Cursos de portugués/])
  await lookAtHorizon(f.app, f.agent, new Date(Date.now() + DAY))
  assert.match(sent(asked()[1]), /Lo que no quiere que vigiles, o ya dejaste:\n- Inscripciones al maratón de Valencia/)
  assert.deepEqual(watched(f), ['Auroras boreales', 'Limoneros en vivero'])
  assert.equal(f.app.folders.get(course.id).status, 'rest')
})

test('it is told what she asked and it had not looked at', async (t) => {
  const f = await boot(t)
  remember(f, 'Quiere ir a Lisboa en carnaval')
  const w = f.app.folders.watch(f.agent.id, { title: 'Vuelos a Lisboa', why: 'Quiere ir', ref: 'r1', every: 1440, nextAt: new Date().toISOString() })
  f.app.folders.asked(w.id, '¿Y los trenes desde Madrid?', false, f.chat('Hoy', []))
  model.reply = () => '{"vigilar":[],"dejar":[]}'
  await lookAtHorizon(f.app, f.agent, new Date())
  assert.match(sent(asked()[0]), /Lo que te preguntó y no tenías mirado: [^\n]+:\n- «¿Y los trenes desde Madrid\?»/)
  assert.match(sent(asked()[0]), /Lo que ya vigilas por tu cuenta:\n\d+\. Vuelos a Lisboa \(sin mirar todavía\)/)
})

test('when: twice a day with a model of hers; with one that is counted, as her night begins, or a day later at any hour; from the round, when nothing presses; an answer that cannot be read changes nothing', async (t) => {
  const f = await boot(t)
  awake(f)
  const now = new Date()
  const later = (h: number) => new Date(now.getTime() + h * HOUR)
  assert.equal(horizonDue(f.app, f.agent, now), true, 'the first time')
  remember(f, 'Quiere ir a Lisboa en carnaval')
  model.reply = () => 'Creo que podrías mirar vuelos.'
  assert.equal((await roundTick(f.app, now))!.status, 'failed')
  assert.deepEqual(watched(f), [])
  assert.deepEqual([9, 11].map((h) => horizonDue(f.app, f.agent, later(h))), [false, true])
  // It is always her night, or always her day.
  const counted = { ...f.agent, provider: 'openai', model: 'm' }
  const due = (h: number, night: boolean) => {
    const [a, b] = [later(h - 1), later(h + 1)].map((d) => `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}`)
    f.app.db.setSetting('rhythm.quiet', night ? { start: a, end: b } : { start: b, end: a })
    return horizonDue(f.app, counted, later(h))
  }
  assert.deepEqual([due(15, true), due(17, true), due(17, false), due(31, false)], [false, true, false, true])
})
