import { test } from 'node:test'
import assert from 'node:assert/strict'
import { groupTopics, agendaIndex } from '../../shared/conversation-topics.ts'

const main = { id: 'home', title: 'Faro', kind: 'chat', main: true }
const trip = { id: 'a', title: 'Viaje a Japón', kind: 'chat' }
const build = { id: 'b', title: 'Reforma cocina', kind: 'chat' }
const work = { id: 'c', title: 'Japan itinerary', kind: 'chat' }

test('groups matching idle titles, keeps recent groups and attention order without modifying input', () => {
  const task = { ...trip, id: 'd', title: 'Vuelos viaje Japón', kind: 'task' }
  const active = { ...trip, id: 'e' }
  const original = [main, active, trip, build, task]
  const grouped = groupTopics(original, id => id !== 'e')
  assert.deepEqual(grouped.rows, [main, active, trip, task, build])
  assert.deepEqual([...grouped.related], ['d'])
  assert.equal(original[3], build)
})

test('agenda titles need two distinctive words and cannot act as chat commands', () => {
  const agenda = agendaIndex([trip, { ...work, title: 'Weekly team meeting' }, { ...build, title: 'Reunión equipo' }])
  assert.equal(agenda('Reunión equipo'), undefined)
  assert.equal(agenda('Weekly team meeting'), undefined)
  assert.equal(agenda('Retomemos lo de Japón'), undefined)
  assert.equal(agenda('Cita · Viaje a Japón'), trip)
})
