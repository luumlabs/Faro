import { test } from 'node:test'
import assert from 'node:assert/strict'
import { listItems, checklist, writingRequest } from '../src/views/writing-pad.ts'

test('the notebook keeps Unicode tasks, blanks and checkbox state distinct', () => {
  const note = '1. Preparar café\r\n\n* [x] Revisar 📝\n• Enviar'
  const converted = checklist(note)
  assert.equal(converted, '[ ] Preparar café\n[x] Revisar 📝\n[ ] Enviar')
  assert.equal(checklist(converted), converted)
  assert.deepEqual(listItems(checklist(converted, 0)).map(row => row.checked), [true, true, false])
  assert.deepEqual(listItems('  \n'), [])
})
test('the system model receives only the current draft and request, within the native UTF-8 bound', () => {
  assert.equal(writingRequest('', '   '), undefined)
  assert.equal(writingRequest('', '  hello   '), 'hello')
  assert.equal(writingRequest('', '🌱'.repeat(1500))?.length, 3000)
  assert.equal(writingRequest('', '🌱'.repeat(1501)), undefined)
  assert.deepEqual(JSON.parse(writingRequest('a\n"á"', 'Edit')!), { draft: 'a\n"á"', request: 'Edit' })
})
