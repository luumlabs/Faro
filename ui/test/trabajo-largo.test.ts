import { test } from 'node:test'
import assert from 'node:assert/strict'
import { describeStep, words, WORDS } from '../src/components/chat/steps.ts'
import { tIn } from '../src/i18n/index.ts'

/*
 * A pause in a long piece of work, as she reads it (server: tools/core.ts wait). While it lasts the line says so, with
 * how long it is and what the agent said it is for; once it has passed it reads as every step Faro did, in its own
 * voice. No new art: it has the icon of the task tools.
 */

const step = (args: Record<string, unknown>, pending: boolean) => ({ id: 'w1', name: 'wait', args, pending })

test('a pause says how long it is and what for, while it lasts and once it has passed', () => {
  assert.equal(words('wait')[0], 'pause')
  assert.equal(WORDS.pause!.icon, WORDS.schedule!.icon)
  const resting = describeStep(step({ minutos: 15, motivo: 'descanso entre tareas' }, true), new Map())
  assert.equal(resting.title, 'En pausa')
  assert.equal(resting.detail, '15 min · descanso entre tareas')
  const rested = describeStep(step({ minutos: 15, motivo: 'descanso entre tareas' }, false), new Map(), true)
  assert.equal(rested.title, 'Hice una pausa')
  assert.equal(rested.detail, '15 min · descanso entre tareas')
  // Under a minute and a half it is told in seconds; with no reason, only the time; with nothing readable, neither.
  assert.equal(describeStep(step({ minutos: 0.5 }, true), new Map()).detail, '30 s')
  assert.equal(describeStep(step({ minutos: 90 }, true), new Map()).detail, '90 min')
  assert.equal(describeStep(step({ minutos: 'mucho' }, true), new Map()).detail, undefined)
  // Several in one stretch of work fold into one line, as the other steps do.
  assert.equal(tIn('es', 'chat.hizoNPausas', { n: 3 }), 'Hizo 3 pausas')
  assert.equal(tIn('en', 'chat.hizoNPausas', { n: 3 }), 'Took 3 breaks')
  assert.equal(tIn('en', 'chat.enPausa2'), 'On a break')
})

/*
 * The rhythm of a job carried at a person's pace (server: agents/work-rhythm.ts, tools/core.ts work_rhythm): the
 * step that notes it says what was noted; its pauses are the agent's own, pauses like any other, with the words
 * above. The icon of the task tools.
 */
test('the step that sets a work rhythm says the rhythm; reading it and removing it say so', () => {
  const rhythm = (args: Record<string, unknown>, pending = false) => describeStep({ id: 'r1', name: 'work_rhythm', args, pending }, new Map(), !pending)
  assert.equal(words('work_rhythm')[0], 'rhythm')
  assert.equal(WORDS.rhythm!.icon, WORDS.pause!.icon)
  const set = rhythm({ trabajo: 50, descanso: 10, pausas: [{ hora: '13:00', minutos: 60 }], hasta: '18:00' })
  assert.equal(set.title, 'Cambié el ritmo de trabajo')
  assert.equal(set.detail, '10 min de descanso cada 50 · pausa a las 13:00 · hasta las 18:00')
  assert.equal(rhythm({ trabajo: 50, descanso: 10 }, true).title, 'Cambiando el ritmo de trabajo')
  assert.equal(rhythm({ hasta: '18:00' }).detail, 'hasta las 18:00')
  assert.deepEqual([rhythm({}).title, rhythm({}).detail], ['Miré el ritmo de trabajo', undefined])
  assert.deepEqual([rhythm({ quitar: true }).title, rhythm({ quitar: true }).detail], ['Cancelé el ritmo de trabajo', undefined])
  assert.equal(tIn('en', 'chat.ritmoDescansoCada', { descanso: 10, trabajo: 50 }), '10 min break every 50')
  // A pause it takes for its rhythm is a pause of its own, with its own word for it: it reads as one.
  const rest = describeStep(step({ minutos: 10, motivo: 'un respiro' }, true), new Map())
  assert.deepEqual([rest.title, rest.detail], ['En pausa', '10 min · un respiro'])
})
