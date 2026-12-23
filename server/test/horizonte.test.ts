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
const choose = (list: { que: string; por_que?: string; from: RegExp; cada_dias?: number }[], dejar: RegExp[] = []) => {
  model.reply = () => JSON.stringify({ vigilar: list.map(({ from, ...w }) => ({ por_que: 'Le hace ilusión', ...w, viene_de: line(from) })), dejar: dejar.map(line) })
}
const watched = (f: Faro) => f.app.folders.all(f.agent.id, 'watch').filter((w) => w.status === 'on').map((w) => w.title).sort()
const named = (f: Faro, title: string) => f.app.folders.all(f.agent.id, 'watch').find((w) => w.title === title)!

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

test('nothing delicate, nothing from nowhere, nothing that is already looked after; three a day and six in all', async (t) => {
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
  assert.match(sent(asked()[0]), /Lo que te preguntó y no tenías mirado:\n- «¿Y los trenes desde Madrid\?»/)
  assert.match(sent(asked()[0]), /Lo que ya vigilas por tu cuenta:\n\d+\. Vuelos a Lisboa \(sin mirar todavía\)/)
})

test('when: as her night begins, or a day later at any hour; from the round, when nothing presses; an answer that cannot be read changes nothing', async (t) => {
  const f = await boot(t)
  const now = new Date()
  const later = (h: number) => new Date(now.getTime() + h * HOUR)
  assert.equal(horizonDue(f.app, now, false), true, 'the first time')
  remember(f, 'Quiere ir a Lisboa en carnaval')
  model.reply = () => 'Creo que podrías mirar vuelos.'
  assert.equal((await roundTick(f.app, now))!.status, 'failed')
  assert.deepEqual(watched(f), [])
  assert.deepEqual([horizonDue(f.app, later(15), true), horizonDue(f.app, later(17), true), horizonDue(f.app, later(17), false), horizonDue(f.app, later(31), false)], [false, true, false, true])
})
