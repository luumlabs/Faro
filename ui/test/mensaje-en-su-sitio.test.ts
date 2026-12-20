// A message that reaches a screen older than the ones its list holds goes in its place by seq, never at the end; her
// bubbles still on their way stay last (api/messages-merge.ts). Invented data.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { insertBySeq } from '../src/api/messages-merge.ts'

test('a message that arrives older than the ones a list holds goes in its place; her bubbles on their way stay last', () => {
  const m = (id: string, seq: number) => ({ id, seq })
  assert.deepEqual(insertBySeq([m('a', 1), m('c', 3)], m('b', 2)).map((x) => x.id), ['a', 'b', 'c'])
  assert.deepEqual(insertBySeq([m('a', 1), m('c', 3)], m('d', 4)).map((x) => x.id), ['a', 'c', 'd'])
  assert.deepEqual(insertBySeq([m('a', 1), m('c', 3), m('local:x', 3)], m('b', 2)).map((x) => x.id), ['a', 'b', 'c', 'local:x'])
  assert.deepEqual(insertBySeq([], m('a', 1)).map((x) => x.id), ['a'])
})

test('a newer message from another screen also goes before the local bubble', () => {
  const list = [{ id: 'stored', seq: 5 }, { id: 'local:pending', seq: 5 }]
  assert.deepEqual(insertBySeq(list, { id: 'other-device', seq: 6 }).map(m => m.id), ['stored', 'other-device', 'local:pending'])
})
