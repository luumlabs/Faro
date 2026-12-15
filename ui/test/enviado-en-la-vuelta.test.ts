// A message she sends while the iPhone finds its Mac again is held until the fresh picture is in. She wrote it under
// the picture from before the gap: if something she had not seen is in front by then (a newer message, a permission,
// a question, the box for a code, a «Te toca»), it does not go, and her words return to the field (api/held.ts).
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { cameSince, inOrder, newestStored, pictureOf } from '../src/api/held.ts'

type Waiting = Parameters<typeof pictureOf>[0]

const nothing: Waiting = { approvals: [], asks: [], codes: {}, handoffs: [] }
const permission = (id: string, conversationId: string | null, status = 'pending') => ({ id, conversationId, status }) as Waiting['approvals'][number]
const question = (id: string, conversationId: string | null, extra: Partial<Waiting['asks'][number]> = {}) => ({ id, conversationId, status: 'open', ...extra }) as Waiting['asks'][number]
const trunk = new Set(['tronco', 'kioto', 'huerto'])

test('the same picture after the wait: nothing came, and what left meanwhile is not news', () => {
  const before = pictureOf({ ...nothing, approvals: [permission('p1', 'kioto')], asks: [question('q1', 'huerto')] }, trunk, 40)
  assert.deepEqual(before, { top: 40, waits: ['permission:p1', 'question:q1'] })
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto')], asks: [question('q1', 'huerto')] }, trunk, 40)), false)
  // The question was answered from the Mac, the permission expired: fewer things wait, none of them new.
  assert.equal(cameSince(before, pictureOf(nothing, trunk, 40)), false)
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto', 'expired')], asks: [question('q1', 'huerto', { status: 'answered' })] }, trunk, 40)), false)
})

test('a newer message is news; so is a first one where the screen had none', () => {
  const before = pictureOf(nothing, trunk, 40)
  assert.equal(cameSince(before, pictureOf(nothing, trunk, 41)), true)
  assert.equal(cameSince(pictureOf(nothing, trunk, undefined), pictureOf(nothing, trunk, 3)), true)
  // A page that is not in yet says nothing either way.
  assert.equal(cameSince(before, pictureOf(nothing, trunk, undefined)), false)
  assert.equal(cameSince(pictureOf(nothing, trunk, undefined), pictureOf(nothing, trunk, undefined)), false)
})

test('a permission or a question that came to a conversation in front is news; one elsewhere is not', () => {
  const before = pictureOf({ ...nothing, approvals: [permission('p1', 'kioto')] }, trunk, 40)
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto'), permission('p2', 'huerto')] }, trunk, 40)), true)
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto')], asks: [question('q1', 'kioto')] }, trunk, 40)), true)
  // A question asked for a branch of hers from a task's own conversation is on her trunk by its origin.
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto')], asks: [question('q2', 'tarea', { originConversationId: 'huerto' })] }, trunk, 40)), true)
  // Another agent's conversation, or one with no conversation at all, is not in front of her here.
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto'), permission('p3', 'otra'), permission('p4', null)], asks: [question('q3', 'otra')] }, trunk, 40)), false)
  // One that is already decided is not waiting.
  assert.equal(cameSince(before, pictureOf({ ...nothing, approvals: [permission('p1', 'kioto'), permission('p5', 'huerto', 'approved')] }, trunk, 40)), false)
})

test('the box for a code and a «Te toca» that began meanwhile are news', () => {
  const before = pictureOf(nothing, new Set(['kioto']), 12)
  const code = { id: 'w1', kind: 'field', surface: 'browser', place: 'ejemplo.test', web: true, looking: false, since: 1 } as Waiting['codes'][string]
  assert.equal(cameSince(before, pictureOf({ ...nothing, codes: { kioto: code } }, new Set(['kioto']), 12)), true)
  assert.equal(cameSince(before, pictureOf({ ...nothing, codes: { huerto: code } }, new Set(['kioto']), 12)), false)
  const turn = (waiting: boolean, conversationId = 'kioto') => ({ surface: 'browser', conversationId, reason: 'handoff', waiting, since: 5, controlId: 'c1' }) as Waiting['handoffs'][number]
  assert.equal(cameSince(before, pictureOf({ ...nothing, handoffs: [turn(true)] }, new Set(['kioto']), 12)), true)
  // A window she took herself, or one handed over in another conversation, does not wait for her words here.
  assert.equal(cameSince(before, pictureOf({ ...nothing, handoffs: [turn(false), turn(true, 'huerto')] }, new Set(['kioto']), 12)), false)
  // The same wait, still there after the gap, is what she had already seen.
  const held = pictureOf({ ...nothing, codes: { kioto: code }, handoffs: [turn(true)] }, new Set(['kioto']), 12)
  assert.equal(cameSince(held, pictureOf({ ...nothing, codes: { kioto: code }, handoffs: [turn(true)] }, new Set(['kioto']), 12)), false)
})

test('what there is to read is the newest stored message she did not write: not her bubble on its way, not her own words', () => {
  const row = (id: string, seq: number, role = 'assistant') => ({ id, seq, role }) as Parameters<typeof newestStored>[0] extends (infer M)[] | undefined ? M : never
  assert.equal(newestStored([row('a', 4), row('local:b', 9, 'user'), row('c', 6)]), 6)
  // Her own message, stored meanwhile (sent from the Mac, or held just before this one), is not news to her.
  assert.equal(newestStored([row('a', 4), row('mine', 7, 'user')]), 4)
  assert.equal(cameSince(pictureOf(nothing, trunk, newestStored([row('a', 4)])), pictureOf(nothing, trunk, newestStored([row('a', 4), row('mine', 7, 'user')]))), false)
  // Faro's answer to it is.
  assert.equal(cameSince(pictureOf(nothing, trunk, newestStored([row('a', 4)])), pictureOf(nothing, trunk, newestStored([row('a', 4), row('mine', 7, 'user'), row('answer', 8)]))), true)
  assert.equal(newestStored([row('local:b', 9, 'user')]), undefined)
  assert.equal(newestStored(undefined), undefined)
})

test('held messages leave in the order she sent them, and one that fails gives way to the next', async () => {
  const place = inOrder()
  const gone: string[] = []
  const send = async (name: string, at: { turn: Promise<void>; done: () => void }, ready: Promise<void>, fails = false) => {
    try {
      // Each waits for the link on its own (`ready`), then for those before it.
      await ready
      await at.turn
      if (fails) throw new Error('no link')
      gone.push(name)
    } finally {
      at.done()
    }
  }
  let openFirst!: () => void
  const first = place()
  const second = place()
  const third = place()
  // The second and the third are ready before the first: they still wait for it.
  const all = [
    send('first', first, new Promise<void>((resolve) => { openFirst = resolve })),
    send('second', second, Promise.resolve(), true).catch(() => {}),
    send('third', third, Promise.resolve()),
  ]
  await new Promise((resolve) => setTimeout(resolve, 5))
  assert.deepEqual(gone, [])
  openFirst()
  await Promise.all(all)
  assert.deepEqual(gone, ['first', 'third'])
  // With nothing before it, a place's turn is at once.
  const alone = place()
  await alone.turn
  alone.done()
})
