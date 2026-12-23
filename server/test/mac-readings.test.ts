import { beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { alsoCalled, changed, hear, hearRows, heardOf, toldChanged } from '../src/tools/mac-readings.ts'

/* What each conversation has heard of an app of the Mac, and what it is told next. Invented data. */

/** Two conversations that have heard nothing yet. */
let a = '', b = '', made = 0
beforeEach(() => { a = `a${++made}`; b = `b${made}` })

const NOTES = { name: 'Notas de prueba', bundleId: 'com.example.notas', pid: 40 }
const outline = (...rows: string[]) => rows.join('\n')
const tell = (conversation: string, text: string, over: Record<string, unknown> = {}, whole = false) =>
  hear(conversation, { app: NOTES, numbering: 1, marks: {}, ...over }, 'Notas de prueba', text, whole)

const BEFORE = outline('[1] Window "Nota"', '  [2] Row "Compra"', '  [3] Row "Viaje"', '  [4] TextArea "Cuerpo" value="Pan"', '  [5] Button "Guardar" (Press)', '  [6] Button "Borrar" (Press)', '  [7] StaticText "Editado hoy"')

test('the next reading of a window says only what appeared, changed and went, by its numbers', () => {
  assert.deepEqual(tell(a, BEFORE), { text: BEFORE })
  assert.deepEqual(tell(a, BEFORE), { unchanged: true })
  const now = BEFORE.replace('value="Pan"', 'value="Pan y leche"').replace('  [7] StaticText "Editado hoy"', '  [8] StaticText "Guardado"')
  assert.deepEqual(tell(a, now), { diff: '+ [8] StaticText "Guardado"\n~ [4] TextArea "Cuerpo" value="Pan y leche"\n- [7] StaticText "Editado hoy"' })
  assert.deepEqual(tell(a, BEFORE, {}, true), { text: BEFORE }, 'asked whole, it comes whole')
})

test('rows in another order, in another place, or most of them changed: the window is told whole', () => {
  const rows = BEFORE.split('\n')
  for (const now of [
    outline(rows[0]!, rows[2]!, rows[1]!, ...rows.slice(3)),
    outline(rows[0]!, rows[1]!, `  ${rows[2]!}`, ...rows.slice(3)),
    outline(rows[0]!, '  [12] Row "Uno"', '  [13] Row "Dos"', '  [14] Row "Tres"', '  [5] Button "Guardar" (Press)'),
    outline(...rows, rows[1]!),
  ]) {
    tell(a, BEFORE, {}, true)
    assert.deepEqual(tell(a, now), { text: now })
  }
})

test('two conversations in the same app are each told what changed since they last heard of it', () => {
  tell(a, BEFORE)
  const pressed = BEFORE.replace('Editado hoy', 'Guardado')
  assert.deepEqual(tell(b, pressed), { text: pressed }, 'the first time, all of it')
  assert.deepEqual(tell(a, pressed), { diff: '~ [7] StaticText "Guardado"' }, 'what the other one did reaches this one')
  assert.deepEqual(tell(b, pressed), { unchanged: true })
})

test('another window, or an app or a helper that started again: told whole, and nothing of before is kept', () => {
  const other = outline('[9] Window "Otra nota"', '  [2] Row "Compra"')
  tell(a, BEFORE, { marks: { 2: '1/AXRow/1/a' } })
  assert.deepEqual(tell(a, other), { text: other })
  assert.equal(heardOf(a, 'com.example.notas')!.marks.get(3), undefined)
  tell(a, BEFORE, { marks: { 2: '1/AXRow/1/a', 3: '1/AXRow/1/b' } })
  for (const again of [{ app: { ...NOTES, pid: 41 } }, { app: { ...NOTES, pid: 41 }, numbering: 2 }]) {
    assert.deepEqual(tell(a, BEFORE, { ...again, marks: {} }), { text: BEFORE })
    assert.equal(heardOf(a, 'Notas de prueba')!.marks.size, 0)
  }
  assert.equal(heardOf(a, 'Notas de prueba')!.numbering, 2)
})

test('a control keeps what it said when it was read, by any name of its app, until it is told what it says now', () => {
  tell(a, BEFORE, { marks: { 2: '1/AXRow/1/a', 3: '1/AXRow/1/b', 99: '1/AXRow/1/z' } })
  alsoCalled(a, 'notas', NOTES)
  for (const name of ['Notas de prueba', 'COM.EXAMPLE.NOTAS', 'notas', '40']) assert.equal(heardOf(a, name)?.marks.get(2), '1/AXRow/1/a', name)
  assert.equal(heardOf(a, 'Notas de prueba')!.marks.get(99), undefined, 'a row it was not told is not something it read')
  assert.equal(heardOf(a, 'otra app'), undefined)
  assert.equal(heardOf(b, 'notas'), undefined)
  toldChanged(a, 'notas', 2)
  assert.equal(heardOf(a, 'notas')!.marks.get(2), undefined)
  assert.equal(heardOf(a, 'notas')!.marks.get(3), '1/AXRow/1/b')
})

test('rows found by a search are known from then on, and the next reading still says what changed since the last one', () => {
  tell(a, BEFORE, { marks: { 2: '1/AXRow/1/a' } })
  hearRows(a, { app: NOTES, numbering: 1, marks: { 70: '1/AXRow/1/m' } }, 'Notas de prueba', '    [70] Row "Maletas"')
  assert.equal(heardOf(a, 'Notas de prueba')!.marks.get(70), '1/AXRow/1/m')
  assert.deepEqual(tell(a, BEFORE.replace('Pan', 'Leche')), { diff: '~ [4] TextArea "Cuerpo" value="Leche"' })
})

test('between two readings of one window, what changed; between two windows, nothing to compare', () => {
  assert.equal(changed(BEFORE, BEFORE), '')
  assert.equal(changed(BEFORE, BEFORE.replace('Editado hoy', 'Guardado')), '~ [7] StaticText "Guardado"')
  assert.equal(changed(BEFORE, BEFORE.replace('[1] Window "Nota"', '[9] Window "Otra nota"')), undefined)
  assert.equal(changed('', BEFORE), undefined)
})
