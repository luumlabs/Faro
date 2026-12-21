// Her conversations, one list (chat/conversation-list.ts, chat/Sessions.tsx): «Faro» first, then what waits for her
// and what works, rising with their light, then the rest as the Mac sends them; what runs on a schedule says when,
// with its clock. And the one line at the top for another one at work while she is in this one (chat/Elsewhere.tsx).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import type { TaskProgress } from '../../shared/task-progress.ts'
import { readFileSync } from 'node:fs'
import { elsewhere, listOrder, notNamedAbove, type Pulse } from '../src/chat/conversation-list.ts'
import { readStretch } from '../src/components/chat/thread.ts'
import { describeStep, words } from '../src/components/chat/steps.ts'
import { tIn } from '../src/i18n/index.ts'
import { openSessions } from './support/sesiones.ts'

const rows = (...ids: string[]) => ids.map((id) => ({ id, ...(id === 'faro' ? { main: true } : {}) }))
const pulses = (map: Record<string, Pulse>) => (id: string) => map[id] ?? 'idle'

test('one list: «Faro» first, then what waits for her, then what works, then the rest in the Mac\'s order', () => {
  const order = listOrder(rows('huerto', 'tiktok', 'japon', 'faro', 'data'), pulses({ tiktok: 'running', data: 'turn', faro: 'running' }))
  assert.deepEqual(order.map((c) => c.id), ['faro', 'data', 'tiktok', 'huerto', 'japon'])
  // Nothing is hidden: an old one only sinks.
  assert.deepEqual(listOrder(rows('a', 'b', 'c'), pulses({})).map((c) => c.id), ['a', 'b', 'c'])
  assert.deepEqual(listOrder(null, pulses({})), [])
})

test('the line at the top names the others that need a look, never the one on screen nor a hold the strip of holds says', () => {
  const list = rows('faro', 'tiktok', 'data', 'vuelos', 'huerto')
  const pulse = pulses({ tiktok: 'running', data: 'turn', vuelos: 'running', faro: 'running' })
  assert.deepEqual(elsewhere(list, 'tiktok', pulse).map((x) => [x.c.id, x.pulse]), [['data', 'turn'], ['faro', 'running'], ['vuelos', 'running']])
  assert.deepEqual(elsewhere(list, 'tiktok', pulse, new Set(['data'])).map((x) => x.c.id), ['faro', 'vuelos'])
  assert.deepEqual(elsewhere(list, 'huerto', pulses({})), [])
  assert.deepEqual(elsewhere(null, 'huerto', pulse), [])
})

const working = (step: string): TaskProgress => ({ status: 'running', goal: 'Subir los vídeos', done: [], pending: [], steps: 1, round: 1, updatedAt: '2026-12-10T08:00:00.000Z', currentStep: step })

test('a watch and the main conversation can run together without a second progress line in Main', () => {
  const sessions = [{ id: 'main', kind: 'chat', main: true }, { id: 'watch', kind: 'task' }, { id: 'topic', kind: 'chat' }]
  const active = pulses({ main: 'running', watch: 'running' })
  assert.deepEqual(elsewhere(sessions, 'main', active), [])
  const waiting = pulses({ main: 'running', watch: 'turn', topic: 'running' })
  assert.deepEqual(elsewhere(sessions, 'main', waiting).map(x => x.c.id), ['watch', 'topic'])
  assert.deepEqual(elsewhere(sessions, 'watch', active).map(x => x.c.id), ['main'])
})

test('the task switch keeps results after a schedule ends and opens only the chosen room', async () => {
  const sessions = [
    { id: 'watch', kind: 'task', title: 'Viajes precios de vuelo', schedule: { type: 'watch', minutes: 15, command: 'PRIVATE_FIXTURE' } },
    { id: 'finished', kind: 'task', title: 'Informe terminado' },
    { id: 'main', kind: 'chat', main: true, title: 'Faro' },
    { id: 'topic', kind: 'chat', title: 'Viajes precios de tren' },
  ] as const
  const pulse = { running: { watch: 'agt_1', main: 'agt_1' }, taskProgress: { watch: working('Comparando vuelos') } }
  const sheet = await openSessions(pulse, [...sessions], 'main')
  assert.deepEqual(sheet.order, ['Faro', 'Viajes precios de tren'])
  assert.equal(sheet.subs.Faro, 'En marcha')
  const tasks = sheet.section('task')
  assert.deepEqual(tasks.map(t => t.name), ['Viajes precios de vuelo', 'Informe terminado'])
  assert.equal(tasks[0]!.sub, 'En marcha · Comparando vuelos')
  assert.deepEqual(sheet.opened, [])
  tasks[1]!.open()
  assert.deepEqual(sheet.opened, ['finished'])
  assert.deepEqual(sheet.section('chat').map(c => c.name), sheet.order)
  const fromTask = await openSessions({}, [...sessions], 'watch')
  assert.deepEqual(fromTask.order, tasks.map(t => t.name))
  assert.match(fromTask.subs['Viajes precios de vuelo']!, /Vigilancia.*15/)
  assert.doesNotMatch(fromTask.subs['Viajes precios de vuelo']!, /PRIVATE_FIXTURE/)
})

test('each conversation shows its own questions: what another one asks is said by the line at the top, not over the field', () => {
  const owed = [
    { id: 'aqui', conversationId: 'tiktok' },
    { id: 'faro', conversationId: 'faro' },
    { id: 'bitacora', conversationId: null },
    { id: 'rutina', conversationId: 'cnv_de_una_rutina_suya' },
  ]
  // In «TikTok», with «Faro» waiting for her named at the top: its question stays there.
  assert.deepEqual(notNamedAbove(owed, new Set(['faro'])).map((o) => o.id), ['aqui', 'bitacora', 'rutina'], 'what has no conversation she can see is still said here')
  assert.deepEqual(notNamedAbove(owed, new Set()).map((o) => o.id), ['aqui', 'faro', 'bitacora', 'rutina'])
  // The chat reads the others once, for both lines.
  const view = readFileSync(new URL('../src/views/Faro.tsx', import.meta.url), 'utf8')
  assert.match(view, /const others = useElsewhere\(agent\?\.id, id\)/)
  assert.match(view, /<Elsewhere shown=\{others\}/)
  assert.match(view, /<Needs scroller=\{scroller\} namedAbove=\{namedAbove\} \/>/)
  assert.match(readFileSync(new URL('../src/chat/Needs.tsx', import.meta.url), 'utf8'), /notNamedAbove\(asks\.filter\(pendingNow\), namedAbove\)/)
})

test('the sheet draws the list as the sketch: «Faro» with its lighthouse, what waits and what works with their light, the clock of what is scheduled', async () => {
  const { order, said, subs, marks } = await openSessions(
    {
      running: { cnv_tiktok: 'agt_1', cnv_vuelos: 'agt_1' },
      taskProgress: { cnv_tiktok: working('Abriendo TikTok Studio') },
      codes: { cnv_data: { id: 'wait_1' } },
    },
    [
      { id: 'cnv_faro', title: 'Faro', main: true },
      { id: 'cnv_huerto', title: 'Huerto' },
      { id: 'cnv_resumen', title: 'Resumen de la mañana', schedule: { type: 'daily', time: '08:00' } },
      { id: 'cnv_tiktok', title: 'TikTok' },
      { id: 'cnv_data', title: 'DataAnnotation' },
      { id: 'cnv_vuelos', title: 'Vuelos a Tokio' },
      { id: 'cnv_japon', title: 'Viaje a Japón' },
    ],
  )
  assert.deepEqual(order, ['Faro', 'DataAnnotation', 'TikTok', 'Vuelos a Tokio', 'Huerto', 'Resumen de la mañana', 'Viaje a Japón'])
  assert.equal(subs['Faro'], 'Tu conversación de siempre')
  assert.deepEqual(said['DataAnnotation'], ['Te toca'])
  assert.equal(subs['DataAnnotation'], 'Te toca · pide un código')
  assert.equal(subs['TikTok'], 'En marcha · Abriendo TikTok Studio')
  assert.equal(subs['Vuelos a Tokio'], 'En marcha', 'at work with no step yet: its state, and no time beside it')
  // In the clock of her Mac (fmt.ts clock), as Ajustes says it.
  assert.match(subs['Resumen de la mañana']!, /^Cada día a las 0?8:00$/)
  assert.equal(subs['Huerto'], 'hace 2 min')
  assert.deepEqual(marks, { Faro: 'faro', DataAnnotation: 'dot', TikTok: 'dot', 'Vuelos a Tokio': 'dot', Huerto: '', 'Resumen de la mañana': 'clock', 'Viaje a Japón': '' })
})

test('a scheduled conversation at work says what it is doing, not when it runs', async () => {
  const { subs, marks } = await openSessions(
    { running: { cnv_resumen: 'agt_1' }, taskProgress: { cnv_resumen: working('Leyendo el correo') } },
    [{ id: 'cnv_faro', title: 'Faro', main: true }, { id: 'cnv_resumen', title: 'Resumen de la mañana', schedule: { type: 'daily', time: '08:00' } }],
  )
  assert.equal(subs['Resumen de la mañana'], 'En marcha · Leyendo el correo')
  assert.equal(marks['Resumen de la mañana'], 'dot')
})

test('a topic Faro took to its own conversation: a line under what was said goes there, and the copy says where it came from', () => {
  const at = '2026-12-10T09:00:00.000Z'
  const base = { conversationId: 'cnv_faro', reasoning: '', hidden: false, createdAt: at }
  const to = { conversationId: 'cnv_japon', agentId: 'agt_1', title: 'Viaje a Japón' }
  const view = readStretch(
    {
      messages: [
        { ...base, id: 'm2', seq: 2, role: 'assistant', content: '', source: 'agent', toolCalls: [{ id: 't1', name: 'conversation_apart', arguments: '{"titulo":"Viaje a Japón"}' }] },
        { ...base, id: 'm3', seq: 3, role: 'tool', content: 'Abrí «Viaje a Japón» en su lista…', source: 'tool', toolCallId: 't1', toolName: 'conversation_apart', apart: to },
        { ...base, id: 'm4', seq: 4, role: 'assistant', content: 'Lo seguimos en «Viaje a Japón».', source: 'agent' },
      ],
    } as any,
    'cnv_faro',
  )
  assert.deepEqual(view.apart.map((m) => m.apart), [to])
  assert.equal(view.reading.answer, 'Lo seguimos en «Viaje a Japón».', 'its answer stays the answer')
  // The step is said as Faro says its steps (in the first person), and the line under it names where it went.
  assert.equal(words('conversation_apart')[0], 'apart')
  assert.equal(describeStep({ id: 't1', name: 'conversation_apart', args: { titulo: 'Viaje a Japón' }, pending: false }, new Map(), true).title, 'Pasé el tema a su propia conversación')
  assert.equal(tIn('es', 'chat.sigueEn', { title: 'Viaje a Japón' }), 'Sigue en «Viaje a Japón»')
  assert.equal(tIn('en', 'chat.sigueEn', { title: 'Viaje a Japón' }), 'Continues in “Viaje a Japón”')
  const thread = readFileSync(new URL('../src/chat/Thread.tsx', import.meta.url), 'utf8')
  assert.match(thread, /view\.apart\.map\(\(m\) => \(\s*<GoesOn key=\{m\.id\} to=\{m\.apart!\} \/>/)
  assert.match(thread, /onClick=\{\(\) => requestConversation\(to\.agentId, to\.conversationId\)\}/)
  // Over the first copied row in the new one: «Desde «Faro» · 10 dic ›», which goes back there.
  // The rendered position and number of links are exercised in enviar-tal-cual.test.ts.
  assert.match(thread, /onClick=\{\(\) => requestConversation\(agentId, from\.from\)\}/)
  assert.equal(tIn('es', 'chat.desdeConversacion', { title: 'Faro', when: '10 dic' }), 'Desde «Faro» · 10 dic')
})
