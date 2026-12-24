import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  askedRows,
  reviewLine,
  brief,
  grantedRows,
  lookWords,
  preferenceKind,
  removal,
  scheduleWords,
  whenWords,
  type Check,
  type Routine,
} from '../src/ajustes/concedido.ts'
import { clock, dayMonth } from '../src/fmt.ts'

/*
 * What she granted, before it is drawn (in Spanish, the source language): each thing as a sentence of Faro's, what is
 * shown and what is not, and which route each «Quitar» goes to. Nothing live is hidden; nothing expired or removed is
 * claimed.
 */

const NOW = new Date(2026, 10, 10, 12, 0) // a Tuesday
const at = (h: number, m = 0) => clock(new Date(2024, 0, 1, h, m))

test('a moment and a schedule, in words', () => {
  assert.equal(whenWords(new Date(2026, 10, 10, 21, 0), NOW), `hoy a las ${at(21)}`)
  assert.equal(whenWords(new Date(2026, 10, 11, 9, 0), NOW), `mañana a las ${at(9)}`)
  assert.equal(whenWords(new Date(2026, 10, 11, 1, 30), NOW), `mañana a la ${at(1, 30)}`)
  assert.equal(whenWords(new Date(2026, 10, 16, 9, 0), NOW), `el lunes a las ${at(9)}`)
  assert.equal(whenWords(new Date(2026, 11, 2, 9, 0), NOW), `el ${dayMonth(new Date(2026, 11, 2))} a las ${at(9)}`)
  assert.equal(whenWords('no es una fecha', NOW), '')

  assert.equal(scheduleWords({ type: 'daily', time: '09:00', days: [1] }, NOW), `Cada lunes a las ${at(9)}`)
  assert.equal(scheduleWords({ type: 'daily', time: '8:30', days: [5, 1, 3, 2, 4] }, NOW), `De lunes a viernes a las ${at(8, 30)}`)
  assert.equal(scheduleWords({ type: 'daily', time: '09:00', days: [6, 7] }, NOW), `Cada sábado y domingo a las ${at(9)}`)
  assert.equal(scheduleWords({ type: 'daily', time: '09:00', days: [1, 3, 5] }, NOW), `Cada lunes, miércoles y viernes a las ${at(9)}`)
  assert.equal(scheduleWords({ type: 'daily', time: '09:00' }, NOW), `Cada día a las ${at(9)}`)
  assert.equal(scheduleWords({ type: 'daily', time: '09:00', days: [1, 2, 3, 4, 5, 6, 7] }, NOW), `Cada día a las ${at(9)}`)
  assert.equal(scheduleWords({ type: 'interval', minutes: 120 }, NOW), 'Cada 2 horas')
  assert.equal(scheduleWords({ type: 'interval', minutes: 60 }, NOW), 'Cada hora')
  assert.equal(scheduleWords({ type: 'interval', minutes: 45 }, NOW), 'Cada 45 minutos')
  assert.equal(scheduleWords({ type: 'watch', command: 'fixture', minutes: 10 }, NOW), 'Cuando salga algo nuevo (mira cada 10 minutos)')
  assert.equal(scheduleWords({ type: 'watch', command: 'fixture', minutes: 10, once: true }, NOW), 'Hasta el primer aviso (mira cada 10 minutos)')
  assert.equal(scheduleWords({ type: 'interval', minutes: 2880 }, NOW), 'Cada 2 días')
  assert.equal(scheduleWords({ type: 'once', at: new Date(2026, 10, 11, 9, 0).toISOString() }, NOW), `Una vez, mañana a las ${at(9)}`)
  // A schedule that cannot be read says nothing rather than something false.
  assert.equal(scheduleWords({ type: 'daily', time: '25:99' }, NOW), '')
  assert.equal(scheduleWords({ type: 'interval', minutes: Number.NaN }, NOW), '')
  assert.equal(scheduleWords(null, NOW), '')
})

const routine = (r: Partial<Routine> = {}): Routine => ({ id: 'tsk_1', agentId: 'agt_faro', title: 'Resumen de la semana', schedule: { type: 'daily', time: '09:00', days: [1] }, nextRunAt: new Date(2026, 10, 16, 9, 0).toISOString(), enabled: true, ...r })

test('what Faro does on a schedule: when, what and when next; a switched-off one is not listed', () => {
  const rows = grantedRows({ routines: [routine(), routine({ id: 'tsk_2', enabled: false }), routine({ id: 'tsk_3', schedule: { type: 'once', at: new Date(2026, 10, 11, 9, 0).toISOString() }, title: 'Pagar\nel   alquiler' })] }, NOW).filter((r) => r.kind === 'routine')
  assert.deepEqual(
    rows.map((r) => [r.id, r.line, r.detail]),
    [
      ['tsk_1', `Cada lunes a las ${at(9)}: Resumen de la semana`, `La próxima vez, el lunes a las ${at(9)}.`],
      ['tsk_3', `Una vez, mañana a las ${at(9)}: Pagar el alquiler`, ''],
    ],
  )
  assert.equal(removal(rows[0]!), '/api/tasks/tsk_1')
  // A schedule it cannot read: the title alone.
  assert.equal(grantedRows({ routines: [routine({ schedule: { type: 'daily', time: 'x' }, nextRunAt: null })] }, NOW)[0]!.line, 'Resumen de la semana')
})

test('what it noted down to look at again: when and what', () => {
  const check = (c: Partial<Check> = {}): Check => ({ id: 'chk_1', dueAt: new Date(2026, 10, 11, 0, 0).toISOString(), what: 'si contestó el casero', ...c })
  const rows = grantedRows({ checks: [check(), check({ id: 'chk_2', dueAt: new Date(2026, 10, 10, 8, 0).toISOString() })] }, NOW).filter((r) => r.kind === 'check')
  assert.deepEqual(
    rows.map((r) => r.line),
    [`Vuelvo a mirar mañana a las ${at(0)}: si contestó el casero`, 'Vuelvo a mirar en cuanto pueda: si contestó el casero'],
  )
  assert.equal(removal(rows[1]!), '/api/checks/chk_2')
  assert.deepEqual(rows.map((r) => r.detail), ['', ''], 'one that does not repeat says nothing more')
  // One that comes back by itself says how often: removing it here removes them all.
  const again = (everyMinutes: unknown) => grantedRows({ checks: [check({ repeat: { everyMinutes } as Check['repeat'] })] }, NOW)[0]!
  assert.deepEqual(
    [1440, 2880, 10080, 60, 180, 45].map((m) => again(m).detail),
    ['Y después, cada día.', 'Y después, cada 2 días.', 'Y después, cada 7 días.', 'Y después, cada hora.', 'Y después, cada 3 horas.', 'Y después, cada 45 minutos.'],
  )
  assert.equal(again(1440).line, `Vuelvo a mirar mañana a las ${at(0)}: si contestó el casero`)
  assert.equal(removal(again(1440)), '/api/checks/chk_1')
  // What cannot be read as a number of minutes is not a repetition.
  assert.deepEqual(['a diario', 0, -5, null, undefined, NaN].map((m) => again(m).detail), ['', '', '', '', '', ''])
  assert.equal(grantedRows({ checks: [check({ repeat: null })] }, NOW)[0]!.detail, '')
  const watched = (repeats: boolean) => grantedRows({ checks: [check({
    what: 'La cita del jueves', source: { kind: 'calendar', changesOnly: true, condition: 'location' },
    repeat: repeats ? { everyMinutes: 1440 } : null,
  })] }, NOW)[0]!
  assert.equal(watched(false).line, 'La cita del jueves')
  assert.match(watched(false).detail, /Si cambia el lugar\. Una vez\./)
  assert.match(watched(true).detail, /Si cambia el lugar\. Cada vez\./)
  assert.equal(removal(watched(true)), '/api/checks/chk_1')
  // The same in few words, for a list where each has a line of its own (views/Bitacora.tsx).
  assert.deepEqual(
    [check(), check({ dueAt: new Date(2026, 10, 10, 8, 0).toISOString() }), check({ repeat: { everyMinutes: 1440 } }), check({ source: { kind: 'calendar', changesOnly: true, condition: 'time' } })].map((c) => lookWords(c, NOW)),
    [`Mañana a las ${at(0)}`, 'En cuanto pueda', 'Cada día', 'Si cambia la hora'],
  )
})

test('the schedules come before the looks, and an empty list adds nothing', () => {
  const rows = grantedRows({ routines: [routine()], checks: [{ id: 'chk_1', dueAt: '2026-11-12T10:00:00Z', what: 'x' }] }, NOW)
  assert.deepEqual(rows.map((r) => r.kind), ['routine', 'check'])
  assert.deepEqual(grantedRows({ routines: [], checks: [] }, NOW), [])
})

test('where each «Quitar» goes: the id is part of a path, never more than that', () => {
  assert.equal(removal({ kind: 'routine', id: '../rules/x?y=1' }), '/api/tasks/..%2Frules%2Fx%3Fy%3D1')
  assert.equal(removal({ kind: 'check', id: 'a?credentials=remove' }), '/api/checks/a%3Fcredentials%3Dremove')
})

test('text Faro wrote is one clipped line, with invisible marks in view', () => {
  assert.equal(brief('  uno\n dos\t tres '), 'uno dos tres')
  assert.equal(brief('a‮b​c'), 'a␣b␣c')
  assert.equal(brief('x'.repeat(200), 20), `${'x'.repeat(19)}…`)
  assert.equal(brief(undefined), '')
})

test('a preference says what kind it is only when that changes something', () => {
  assert.equal(preferenceKind({ kind: 'show_first' }), 'Te lo enseño antes de hacerlo.')
  assert.equal(preferenceKind({ kind: 'no_ask' }), 'No te pregunto.')
  assert.equal(preferenceKind({ kind: 'note' }), '')
  assert.equal(preferenceKind({}), '')
})

// ── What was changed by asking ─────────────────────────────────────────────────────────────────────────

const DEFAULTS = { proactivity: 'auto', reviewHours: 3, attentionMaxPerDay: 12, aloneDailyUsd: 2, quietHours: 'auto', voiceEngine: 'auto', voiceName: '', voiceModel: '', memoryModel: null }
const PROVIDERS = [
  { id: 'openai', label: 'OpenAI', configured: true, enabled: true },
  { id: 'deepseek', label: 'DeepSeek', configured: true, enabled: true },
]
const asked = (changed: Record<string, unknown>) => askedRows({ ...DEFAULTS, ...changed, defaults: DEFAULTS }, PROVIDERS as never)

test('what was changed by asking is one sentence each while it is not as it comes, with what «Quitar» leaves it at', () => {
  assert.deepEqual(asked({}), [])
  const said = (changed: Record<string, unknown>) => asked(changed).map((r) => (r.detail ? [r.line, r.detail] : r.line))
  assert.deepEqual(said({ proactivity: 'off' }), ['Solo trabajo cuando me lo pides.'])
  assert.deepEqual(said({ proactivity: 'observe' }), ['Antes de hacer algo por mi cuenta te lo propongo.'])
  assert.deepEqual(said({ reviewHours: 0 }), ['No reviso tu correo ni tu agenda por mi cuenta.'])
  assert.deepEqual(said({ reviewHours: 6 }), ['Reviso tu correo y tu agenda cada 6 horas.'])
  assert.deepEqual(said({ attentionMaxPerDay: 0 }), ['No te aviso por mi cuenta: lo dejo en la Bitácora.'])
  assert.deepEqual(said({ attentionMaxPerDay: 1 }), ['Te aviso por mi cuenta una vez al día como mucho.'])
  assert.deepEqual(said({ attentionMaxPerDay: 4 }), ['Te aviso por mi cuenta 4 veces al día como mucho.'])
  assert.deepEqual(said({ quietHours: '23:00-07:30' }), [`De ${at(23)} a ${at(7, 30)} no te aviso por mi cuenta.`])
  assert.deepEqual(said({ aloneDailyUsd: 0.5 }), ['Lo que hago por mi cuenta cuesta 0,50\u00a0$ al día como mucho.'])
  assert.deepEqual(said({ aloneDailyUsd: 0 }), ['Lo que hago por mi cuenta no tiene tope de gasto.'])
  // A voice is one engine's, and one row for the three settings.
  assert.deepEqual(said({ voiceEngine: 'mac' }), ['Te hablo con la voz de la Mac.'])
  assert.deepEqual(said({ voiceEngine: 'openai', voiceName: 'coral', voiceModel: 'voz-1' }), [['Te hablo con «coral», una voz de OpenAI.', 'voz-1']])
  assert.deepEqual(said({ memoryModel: { provider: 'deepseek', model: 'uno' } }), [['Para recordar uso otro modelo.', 'DeepSeek · uno']])

  const all = asked({ proactivity: 'off', reviewHours: 1, attentionMaxPerDay: 30, quietHours: '22:00-08:00', aloneDailyUsd: 1, voiceEngine: 'openai', memoryModel: { provider: 'deepseek', model: 'uno' } })
  assert.deepEqual(Object.assign({}, ...all.map((r) => r.back)), { proactivity: 'auto', reviewHours: 3, attentionMaxPerDay: 12, quietHours: 'auto', aloneDailyUsd: 2, voiceEngine: 'auto', memoryModel: null })
})

test('only going back to a higher cap on what it spends by itself is signed on a phone', () => {
  const widens = (changed: Record<string, unknown>) => asked(changed).map((r) => r.widens)
  assert.deepEqual(widens({ aloneDailyUsd: 0.5 }), [true])
  assert.deepEqual([...widens({ aloneDailyUsd: 5 }), ...widens({ aloneDailyUsd: 0 })], [false, false])
  assert.deepEqual(widens({ proactivity: 'off', attentionMaxPerDay: 0, reviewHours: 0 }), [false, false, false])
})

test('a base that does not say how things come, or not that one, shows none of it', () => {
  assert.deepEqual(askedRows(undefined, []), [])
  assert.deepEqual(askedRows({ proactivity: 'off' }, []), [])
  assert.deepEqual(askedRows({ proactivity: 'off', defaults: { reviewHours: 3 } }, []), [])
})

// ── What it did by itself today ─────────────────────────────────────────────────────────────────────────

import { aloneTodayLine, readAloneToday } from '../src/ajustes/concedido.ts'

test('what Faro did by itself today is in sight, with what it cost; on a day it did nothing by itself, no line', () => {
  const read = (today: unknown) => aloneTodayLine(readAloneToday({ vigia: { today } }))
  assert.deepEqual(read({ runs: 5, told: 2, costUsd: 0.42, refused: 0 }), { line: 'Hoy trabajé 5 veces por mi cuenta.', detail: 'Te escribí 2 veces. Costó 0,42 $.' })
  assert.deepEqual(read({ runs: 1, told: 0, costUsd: null }), { line: 'Hoy trabajé una vez por mi cuenta.', detail: 'No te escribí.' })
  assert.deepEqual(read({ runs: 1, told: 1, costUsd: 0 }), { line: 'Hoy trabajé una vez por mi cuenta.', detail: 'Te escribí una vez.' })
  assert.equal(read({ runs: 0, told: 0, costUsd: 0.01 }), null)
  // With the day's cap on what it spends by itself, beside what it spent.
  assert.equal(read({ runs: 5, told: 2, costUsd: 0.42, capUsd: 2 })!.detail, 'Te escribí 2 veces. Costó 0,42\u00a0$ de 2,00\u00a0$ al día.')
  assert.equal(aloneTodayLine(readAloneToday({})), null, 'an older server says nothing of it')
  assert.equal(aloneTodayLine(readAloneToday(null)), null)
  assert.deepEqual(readAloneToday({ vigia: { today: { runs: -3, told: 'x', costUsd: NaN } } }), { runs: 0, told: 0, costUsd: null, capUsd: null })
})

test('watches explain the change, failure and stop action without exposing the raw command', () => {
  const r = routine({ schedule: { type: 'watch', command: 'local-source --private', minutes: 15, once: true }, watch: { failures: 2 } })
  const [row] = grantedRows({ routines: [r] }, NOW)
  assert.ok(row?.watch)
  assert.equal(row.line, r.title)
  assert.match(row.detail, /primer aviso.*15 minutos.*2 consultas/)
  assert.doesNotMatch(row.detail, /local-source/)
  assert.equal(removal(row), '/api/tasks/' + r.id)
  const expected = NOW.toISOString()
  assert.equal(reviewLine({ vigia: { nextAt: null } }, NOW), undefined)
  assert.match(reviewLine({ vigia: { nextAt: expected, retryAt: expected } }, NOW)!.line, /Reintento/)
})
