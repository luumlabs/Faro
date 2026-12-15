import { test } from 'node:test'
import assert from 'node:assert/strict'
import { forecast, incompleteCalendar } from '../src/services/margin.ts'

const start = +new Date(2027, 0, 15, 9)
const t = (m: number) => start + m * 60_000
const iso = (m: number) => new Date(t(m)).toISOString()
const quiet = { start: '23:00', end: '07:30' }
const event = (a: number, b: number) => ({ start: iso(a), end: iso(b), allDay: false })

test('half-open union includes yesterday’s quiet hours, all-day events and nested or adjacent appointments', () => {
  const result = forecast([event(30,50), event(-10,10), event(15,35), event(25,29), event(10,15)], quiet, t(-540), t(120), 80)!
  assert.deepEqual([result.freeMinutes, result.longestMinutes, result.windows, result.latestStart], [150,80,1,iso(-90)])
  const holiday = { start: '2027-01-15', end: '2027-01-16', allDay: true }
  assert.equal(forecast([holiday], quiet, t(-90), t(1440), 90)?.latestStart, iso(1350))
  assert.equal(forecast([], quiet, start + 1, t(60), 60)?.shortBy, 1)
  assert.equal(forecast([], quiet, t(0), t(60), 60)?.latestStart, iso(0))
  assert.equal(forecast([], quiet, start, t(60), 10, { start, end: t(61) }), null)
  assert.equal(forecast([], quiet, start, t(60), 0), null)
  assert.equal(forecast([], quiet, start, t(10081), 60), null)
  assert.equal(incompleteCalendar({ truncated: true }), true)
  assert.equal(incompleteCalendar({ apple: { enabled: true, permission: 'denied', updatedAt: iso(0) } }), true)
})

test('closest safe alternative agrees with exhaustive minute-by-minute placement, including ties and conflicts', () => {
  const horizon = 30
  for (let mask = 0; mask < 64; mask++) {
    const occupied = Array.from({ length: horizon }, (_, m) => !!(mask & (1 << Math.floor(m / 5))))
    const meetings = occupied.flatMap((o,i) => o ? [event(i,i+1)] : [])
    for (const need of [5,9,15]) for (const length of [4,10]) {
      const possible = Array.from({ length: horizon - length + 1 }, (_, i) => i).filter(i => {
        if (occupied.slice(i,i+length).some(Boolean)) return false
        let run = 0
        return occupied.some((o, j) => (run = o || (j >= i && j < i + length) ? 0 : run + 1) >= need)
      })
      for (const proposed of [0,3,8,12,20]) {
        const result = forecast(meetings, quiet, start, t(horizon), need, { start: t(proposed), end: t(proposed + length) })!
        assert.ok('trial' in result)
        const trial = result.trial
        const closest = [...possible].sort((a,b) => Math.abs(a - proposed) - Math.abs(b - proposed))[0]
        assert.equal(trial.alternative?.start, closest === proposed || closest === undefined ? undefined : iso(closest))
        assert.equal(!trial.conflicts && !!trial.after.windows, possible.includes(proposed))
      }
    }
  }
})
