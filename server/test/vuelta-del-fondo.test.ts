import { test } from 'node:test'
import assert from 'node:assert/strict'
import { resumedLine, unsentLine } from '../src/api/ws.ts'
import { log } from '../src/util.ts'

/*
 * An app back from a suspension tells the Mac how long coming back took (ui/src/api/client.ts «resumed»): the log is
 * the only place where a slow return can be seen afterwards. What it says comes from a device: the line carries the
 * device's id and three bounded numbers, nothing else.
 */

test('a return is one line of the log: which device, how long away, how long to be ready, how many tries', () => {
  const phone = { kind: 'device', deviceId: 'dev_abc', name: 'iPhone de Ana\n[faro] otra línea', publicKey: null } as const
  assert.equal(resumedLine(phone, { away: 754_321, ms: 1432.6, tries: 1 }), 'resumed dev_abc: away 754 s, ready in 1433 ms, 1 tries')
  assert.equal(resumedLine({ kind: 'desktop', strong: false }, { away: 4000, ms: 90, tries: 1 }), 'resumed desktop: away 4 s, ready in 90 ms, 1 tries')
})

test('what a device sends is not trusted: only numbers, each within bounds', () => {
  const phone = { kind: 'device', deviceId: 'dev_abc', name: 'x', publicKey: null } as const
  assert.equal(resumedLine(phone, { away: 'mucho\n[faro] turn failed', ms: Number.NaN, tries: -3 }), 'resumed dev_abc: away 0 s, ready in 0 ms, 0 tries')
  assert.equal(resumedLine(phone, { away: 1e15, ms: 1e15, tries: 1e9 }), 'resumed dev_abc: away 2592000 s, ready in 600000 ms, 99 tries')
  assert.equal(resumedLine(phone, null), 'resumed dev_abc: away 0 s, ready in 0 ms, 0 tries')
})

test('an app that tells what each try did: letters of a known few and bounded numbers, six tries at most', () => {
  const phone = { kind: 'device', deviceId: 'dev_abc', name: 'x', publicKey: null } as const
  assert.equal(
    resumedLine(phone, { away: 600_000, ms: 5433, tries: 2, tr: [['p', 310.4, 1500, 't'], ['r', 12, 3400, 'k']] }),
    'resumed dev_abc: away 600 s, ready in 5433 ms, 2 tries (p 310+1500 t, r 12+3400 k)',
  )
  // What never happened is a dash: a lookup that failed has no dial.
  assert.equal(resumedLine(phone, { away: 1000, ms: 90, tries: 1, tr: [['c', 7000, -1, 'w']] }), 'resumed dev_abc: away 1 s, ready in 90 ms, 1 tries (c 7000+- w)')
  // A try another took the place of, and one given up for slow that made it after all.
  assert.equal(resumedLine(phone, { away: 1000, ms: 90, tries: 2, tr: [['p', -1, -1, 's'], ['p', 7300, 40, 'l']] }), 'resumed dev_abc: away 1 s, ready in 90 ms, 2 tries (p -+- s, p 7300+40 l)')
  // An ending this Mac does not know (a newer app, or anything else) is a question mark, never its own letter.
  assert.equal(resumedLine(phone, { away: 1000, ms: 90, tries: 1, tr: [['p', 1, 1, 'z']] }), 'resumed dev_abc: away 1 s, ready in 90 ms, 1 tries (p 1+1 ?)')
  // An app that tells nothing of its tries (an older one) keeps the line as it was.
  assert.equal(resumedLine(phone, { away: 1000, ms: 90, tries: 1, tr: [] }), 'resumed dev_abc: away 1 s, ready in 90 ms, 1 tries')
  assert.equal(resumedLine(phone, { away: 1000, ms: 90, tries: 1, tr: 'p 1+1 k' }), 'resumed dev_abc: away 1 s, ready in 90 ms, 1 tries')
  // Nothing else gets into the log through it.
  const hostile = [['p\n[faro] turn failed', 1e15, Number.NaN, 'kk'], 'una línea\n', [{}, '12', null, 7], ['n', 1, 2, 'l'], ['r', 0, 0, 'c'], ['c', 5, 5, 'x'], ['p', 9, 9, 'k']]
  assert.equal(
    resumedLine(phone, { away: 1000, ms: 90, tries: 7, tr: hostile }),
    'resumed dev_abc: away 1 s, ready in 90 ms, 7 tries (? 600000+- ?, ?, ? -+- ?, n 1+2 l, r 0+0 c, c 5+5 x)',
  )
})

/*
 * A message of hers that did not go (ui/src/api/store.ts SendHow.patient, client.ts noteUnsent) is a line of the log
 * too: how long it tried, how many tries went, and why it stopped. Never her words: numbers and one letter of a known
 * few.
 */
test('a message that did not go is one line of the log: which device, how long it tried, how many tries, why', () => {
  const phone = { kind: 'device', deviceId: 'dev_abc', name: 'iPad de Ana', publicKey: null } as const
  assert.equal(unsentLine(phone, { ms: 60_412.4, tries: 1, why: 'l' }), 'unsent dev_abc: after 60412 ms, 1 tries, why l')
  assert.equal(unsentLine(phone, { ms: 21_000, tries: 4, why: 'a' }), 'unsent dev_abc: after 21000 ms, 4 tries, why a')
  assert.equal(unsentLine({ kind: 'desktop', strong: false }, { ms: 3000, tries: 4, why: 't' }), 'unsent desktop: after 3000 ms, 4 tries, why t')
})

test('what a device says of a message that did not go is not trusted either: bounded numbers, one known letter', () => {
  const phone = { kind: 'device', deviceId: 'dev_abc', name: 'iPad', publicKey: null } as const
  assert.equal(unsentLine(phone, { ms: 'Llama al fontanero', tries: Number.NaN, why: 'l\n[faro] turn failed' }), 'unsent dev_abc: after 0 ms, 0 tries, why ?')
  assert.equal(unsentLine(phone, { ms: 1e15, tries: 1e9, why: 'x' }), 'unsent dev_abc: after 3600000 ms, 99 tries, why ?')
  assert.equal(unsentLine(phone, null), 'unsent dev_abc: after 0 ms, 0 tries, why ?')
})

test('each line of the log says when, like those of the phone’s own journal: a slow return is found by its hour', (t) => {
  const lines: string[] = []
  for (const how of ['log', 'warn', 'error'] as const) t.mock.method(console, how, (...said: unknown[]) => void lines.push(said.join(' ')))
  log.info('resumed dev_abc')
  log.warn('unsent dev_abc')
  log.error('turn failed')
  assert.deepEqual(lines.map((l) => l.replace(/^\[faro\] \d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z /, '')), ['resumed dev_abc', 'unsent dev_abc', 'turn failed'])
})
