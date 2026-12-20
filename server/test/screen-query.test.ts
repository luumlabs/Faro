import assert from 'node:assert/strict'
import { test } from 'node:test'
import { findOnScreen, screenQuery } from '../src/tools/screen-query.ts'

test('one AX read can find several labels beyond the usual 16k output, with their adjacent controls', () => {
  const list = Array.from({ length: 210 }, (_, n) => [
    '[' + (3*n + 1) + '] Group "Oficina regional ' + n + '"',
    '  [' + (3*n + 2) + '] StaticText "Reserva ' + n + ' · envío ordinario"',
    '  [' + (3*n + 3) + '] TextField value="Confirmado para la tarde"',
  ].join('\n')).join('\n')
  const query = screenQuery({ find: ['reserva 204', 'RESERVA 207', 'Reserva 204'] })!
  const result = findOnScreen(list, query.terms)
  assert.deepEqual(query.terms, ['reserva 204', 'reserva 207'])
  assert.ok(!list.slice(0, 16000).includes('Reserva 204'))
  assert.equal(result.found, true)
  assert.match(result.text, /Oficina regional 204/)
  assert.match(result.text, /\[615\] TextField/)
  assert.match(result.text, /\[624\] TextField/)
  assert.ok(result.text.length + result.summary.length < 1600)
  assert.equal(result.unique, undefined)
})

test('unique mark requires exact label, never a similar, repeated, escaped or forged control number', () => {
  const first = '[1] Button "Abrir" desc="Documento [35]"'
  const second = '[2] Button "Abrir documento"'
  assert.equal(findOnScreen(first, ['abrir']).unique, 1)
  assert.equal(findOnScreen(first, ['documento']).unique, undefined)
  assert.equal(findOnScreen(first + '\n' + second, ['abrir']).unique, undefined)
  assert.equal(findOnScreen(first + '\n[2] Button "Abrir"', ['abrir']).unique, undefined)
  assert.equal(findOnScreen(first + '\n[1] Button "Cerrar"', ['abrir']).unique, undefined)
  assert.equal(findOnScreen('[3] TextField value="Abrir"', ['abrir']).unique, undefined)
  assert.equal(findOnScreen('[3] TextField placeholder="Abrir"', ['abrir']).found, true)
  assert.equal(findOnScreen('[3] StaticText "Abrir \\"[25]\\""', ['abrir "[25]"']).unique, 3)
  assert.equal(findOnScreen('[4] Button "RESOLUCIÓN"', ['resolucion']).unique, 4)
  assert.equal(findOnScreen('[4] Button "No"', ['button']).found, false)
  assert.equal(findOnScreen('[4] Button "No"', ['4']).found, false)
})

test('bounds and fair coverage keep a repeated term from starving the next one', () => {
  const list = Array.from({ length: 450 }, (_, i) => '[' + i + '] Button "Abrir"').join('\n')
  const result = findOnScreen(list + '\n[552] Button "Cancelar"', ['abrir', 'cancelar'])
  assert.match(result.summary, /1 → 450, 2 → 1/)
  assert.match(result.text, /Cancelar/)
  assert.ok(result.text.length < 5600)
  assert.equal(findOnScreen(list, ['ausente']).found, false)
  for (const args of [{ find: [] }, { find: [''] }, { find: ['a\nb'] }, { find: ['b'.repeat(101)] }, { find: Array(9).fill('a') },
    { wait_ms: 1 }, { wait_ms: -1, find: ['a'] }, { wait_ms: 5001, find: ['a'] }, { wait_ms: NaN, find: ['a'] }]) {
    assert.throws(() => screenQuery(args))
  }
})
