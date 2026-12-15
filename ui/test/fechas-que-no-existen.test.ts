import { test } from 'node:test'
import assert from 'node:assert/strict'

/*
 * On the iPad a chart once brought the whole app down: it asked to write «2026-11-31» (October's 31st against
 * November) and WebKit throws where Chromium rolls the day over. A date that is not one is written as nothing instead
 * of throwing.
 */

const fmt = await import('../src/fmt.ts')

test('a date that is not one is written as nothing, never thrown', () => {
  const bad = new Date(Number.NaN)
  for (const f of [fmt.day, fmt.dayShort, fmt.weekday, fmt.dayMonth, fmt.clock, fmt.stamp]) {
    assert.equal(f(bad), '', f.name)
  }
  assert.doesNotThrow(() => fmt.dayShort('no es una fecha'))
})

test('an ISO calendar day stays on the local calendar and impossible dates do not roll forward', () => {
  const now = new Date(2028, 1, 29, 18)
  assert.equal(fmt.daysAgo('2028-02-29', now), 0)
  assert.equal(fmt.dayShort('2028-02-29', now), fmt.dayShort(now, now))
  assert.equal(fmt.dayShort('2026-11-31'), '')
  assert.equal(fmt.dayMonth('2026-02-29'), '')
  assert.equal(fmt.stamp('2026-11-31'), '')
  assert.equal(fmt.stamp(''), '')
  assert.equal(fmt.clock('2026-02-29T15:00:00Z'), '')
  assert.equal(fmt.clock('2028-02-29T15:00:00Z'), fmt.clock(new Date('2028-02-29T15:00:00Z')))
})
