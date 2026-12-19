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

import { chatRequest, findPassages, localAgenda, localThread, type LocalTurn } from '../src/views/writing-pad.ts'

test('a follow-up contains complete pairs, no prior searches and no other local sessions', () => {
  const a = localThread(1), b = localThread(2)
  a.turns.push({ mode: 'search', question: 'Q', answer: 'private' },
    { mode: 'model', question: 'when', answer: 'Friday' })
  assert.equal(chatRequest('', 'meeting', b.turns), 'meeting')
  const out = JSON.parse(chatRequest('Plan', 'Next day?', a.turns)!)
  assert.deepEqual(out, { draft: 'Plan', request: 'Next day?', history: [{ question: 'when', answer: 'Friday' }] })
  const long: LocalTurn = { mode: 'model', question: 'hi', answer: '🌱'.repeat(1500) }
  assert.deepEqual(JSON.parse(chatRequest('Plan', 'Next day?', [long, ...a.turns])!), out)
  assert.equal(chatRequest('ñ'.repeat(3000), 'review', []), undefined)
})
test('offline passage retrieval preserves source text, accents and relevance', () => {
  const s = 'Bring water. Board the train at 9.\nEl café abre a las ocho.\nTrain tickets cost $10.'
  assert.equal(findPassages(s, 'train tickets')[0], 'Train tickets cost $10.')
  assert.deepEqual(findPassages(s, 'CAFE'), ['El café abre a las ocho.'])
  assert.deepEqual(findPassages(s, 'missing'), [])
  assert.deepEqual(findPassages(s, '...'), [])
})
test('only explicit checklists contribute to the local agenda, including duplicate tasks', () => {
  const a = { ...localThread(1), draft: '[ ] A\n[x] B', list: true }
  const b = { ...localThread(2), draft: '[ ] A', list: true }
  const c = { ...localThread(3), draft: 'Other plain text' }
  const items = localAgenda([a, b, c])
  assert.deepEqual(items.map(x => [x.id, x.index, x.checked]), [[1, 0, false], [1, 1, true], [2, 0, false]])
  b.draft = checklist(b.draft, items[2]!.index)
  assert.deepEqual(localAgenda([a,b]).map(x => x.checked), [false,true,true])
})
