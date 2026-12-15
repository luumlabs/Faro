import { test } from 'node:test'
import assert from 'node:assert/strict'
import { loadApp } from './support/fake-base.ts'

/*
 * Her message and the pictures that left ahead of it (api/store.ts, api/ahead.ts), with the real store:
 *  - one the Mac already has is named, not carried: the message is a few bytes;
 *  - one still crossing is waited for, and what she sends meanwhile waits behind it: nothing overtakes;
 *  - one that did not arrive, or that the Mac no longer has (`picture_gone`), goes inside the message as it always
 *    did, under the same key;
 *  - the link going while a picture crosses does not leave her message waiting for it;
 *  - once the Mac says it kept her message, the pictures it took by name are the conversation's (`spent`): not before,
 *    and not for a choice between tasks, which is not her message yet.
 * Invented data only.
 */

const { store } = await loadApp({ mobile: true })
const flush = async () => {
  for (let i = 0; i < 20; i++) await new Promise((r) => setImmediate(r))
}

type Call = { path: string; body: any; finish: (v: unknown) => void; fail: (e: unknown) => void }

/** A client whose requests end when the test says, and whose link the test moves. */
function mac() {
  const calls: Call[] = []
  let tell: (conn: 'online' | 'offline') => void = () => {}
  const client = {
    status: 'online',
    conn: { token: 'tok' },
    onStatus: (cb: (conn: 'online' | 'offline') => void) => {
      tell = cb
      return () => {}
    },
    on: () => () => {},
    connect() {},
    close() {},
    waitForReady: async () => true,
    post: async () => {
      throw new Error('a send goes through request()')
    },
    request(_method: string, path: string, body: unknown) {
      return new Promise((resolve, reject) => {
        calls.push({ path, body, finish: resolve, fail: reject })
      })
    },
  }
  return { client, calls, link: (conn: 'online' | 'offline') => tell(conn) }
}

/** A picture that left ahead, as the store sees it: the test says how it ends. `name`: none, for a Mac that is not this one. */
function ride(start: 'going' | 'there' | 'apart', name: string | null = 'pic_1') {
  let state = start
  let done = () => {}
  const settled = new Promise<void>((resolve) => (done = resolve))
  if (start !== 'going') done()
  const r = {
    dropped: 0,
    taken: 0,
    asked: [] as unknown[],
    state: () => state,
    settled,
    name: (client: unknown) => {
      r.asked.push(client)
      return state === 'there' ? (name ?? undefined) : undefined
    },
    drop: () => {
      r.dropped++
      state = 'apart'
      done()
    },
    spent: () => {
      r.taken++
      state = 'apart'
    },
    ends: (as: 'there' | 'apart') => {
      state = as
      done()
    },
  }
  return r
}

const photo = { mime: 'image/jpeg', data: 'QUJD', preview: 'data:image/jpeg;base64,QUJD' }
const hers = (id: string) => (store.getState().messages[id] ?? []).filter((m: any) => m.role === 'user')

async function started() {
  const m = mac()
  store.attachClient(m.client)
  m.link('online')
  await flush()
  return m
}

test('a picture the Mac already has is named in her message, not carried', async () => {
  const m = await started()
  try {
    const there = ride('there', 'pic_a')
    const sending = store.sendMessage('cnv_a', { text: '¿Qué ves?', images: [{ ...photo, ahead: there }, { mime: 'image/png', data: 'UE5H' }] })
    await flush()
    assert.equal(m.calls.length, 1)
    assert.equal(m.calls[0]!.path, '/api/conversations/cnv_a/messages')
    assert.deepEqual(m.calls[0]!.body.images, [{ staged: 'pic_a' }, { mime: 'image/png', data: 'UE5H' }])
    assert.equal(there.asked[0], m.client, 'asked for the Mac this message goes to')
    // Her bubble shows it from the first frame, as before.
    assert.equal(hers('cnv_a')[0].images[0].preview, photo.preview)
    assert.equal(JSON.stringify(hers('cnv_a')[0]).includes('pic_a'), false, 'nothing of the way it travels is kept in her bubble')
    assert.equal(there.taken, 0, 'not the conversation\'s before the Mac says so')
    m.calls[0]!.finish({ messageId: 'msg_a', conversationId: 'cnv_a' })
    assert.equal(await sending, true)
    assert.equal(there.dropped, 0)
    assert.equal(there.taken, 1, 'the Mac took it with her message: nothing of it is left to let go of')

    // One that another Mac has (she paired again meanwhile) goes inside, and is still to be let go of there.
    const here = ride('there', 'pic_h')
    const elsewhere = ride('there', null)
    const both = store.sendMessage('cnv_a', { text: 'Dos', images: [{ ...photo, ahead: here }, { ...photo, ahead: elsewhere }] })
    await flush()
    assert.deepEqual(m.calls[1]!.body.images, [{ staged: 'pic_h' }, { mime: 'image/jpeg', data: 'QUJD' }])
    m.calls[1]!.finish({ messageId: 'msg_a2', conversationId: 'cnv_a' })
    assert.equal(await both, true)
    assert.deepEqual([here.taken, elsewhere.taken], [1, 0])
  } finally {
    store.detachClient()
  }
})

test('one still crossing is waited for, and what she sends meanwhile does not overtake it', async () => {
  const m = await started()
  try {
    const going = ride('going', 'pic_b')
    const first = store.sendMessage('cnv_b', { text: 'La foto', images: [{ ...photo, ahead: going }] })
    const second = store.sendMessage('cnv_b', { text: 'Y esto después', images: [] })
    await flush()
    assert.equal(m.calls.length, 0, 'nothing leaves while the picture crosses')
    assert.deepEqual(hers('cnv_b').map((b: any) => [b.content, b.pending]), [['La foto', true], ['Y esto después', true]], 'both bubbles are on screen at once')
    going.ends('there')
    await flush()
    assert.equal(m.calls.length, 1, 'her first words leave, alone')
    assert.deepEqual(m.calls[0]!.body.images, [{ staged: 'pic_b' }])
    assert.equal(m.calls[0]!.body.text, 'La foto')
    m.calls[0]!.finish({ messageId: 'msg_b1', conversationId: 'cnv_b' })
    assert.equal(await first, true)
    await flush()
    assert.equal(m.calls.length, 2)
    assert.equal(m.calls[1]!.body.text, 'Y esto después')
    m.calls[1]!.finish({ messageId: 'msg_b2', conversationId: 'cnv_b' })
    assert.equal(await second, true)
  } finally {
    store.detachClient()
  }
})

test('one that did not arrive ahead goes inside her message', async () => {
  const m = await started()
  try {
    const going = ride('going')
    const sending = store.sendMessage('cnv_c', { text: '', images: [{ ...photo, ahead: going }] })
    await flush()
    assert.equal(m.calls.length, 0)
    going.ends('apart')
    await flush()
    assert.deepEqual(m.calls[0]!.body.images, [{ mime: 'image/jpeg', data: 'QUJD' }])
    m.calls[0]!.finish({ messageId: 'msg_c', conversationId: 'cnv_c' })
    assert.equal(await sending, true)
  } finally {
    store.detachClient()
  }
})

test('the Mac no longer has it: the message goes once more with the picture inside, under the same key', async () => {
  const m = await started()
  try {
    const there = ride('there', 'pic_d')
    const sending = store.sendMessage('cnv_d', { text: 'Mira', images: [{ ...photo, ahead: there }], requestId: 'req_d' })
    await flush()
    assert.deepEqual(m.calls[0]!.body.images, [{ staged: 'pic_d' }])
    m.calls[0]!.fail(Object.assign(new Error('Esa imagen ya no espera aquí'), { status: 409, code: 'picture_gone' }))
    await flush()
    assert.equal(m.calls.length, 2)
    assert.deepEqual(m.calls[1]!.body.images, [{ mime: 'image/jpeg', data: 'QUJD' }])
    assert.equal(m.calls[1]!.body.requestId, 'req_d')
    assert.equal(m.calls[1]!.body.text, 'Mira')
    m.calls[1]!.finish({ messageId: 'msg_d', conversationId: 'cnv_d' })
    assert.equal(await sending, true)
    assert.equal(hers('cnv_d').some((b: any) => b.failed), false)
    assert.equal(there.taken, 0, 'it went inside: whoever holds it still lets go of what the Mac may keep')

    // Refused for anything else, it is not sent again: her bubble says it did not go.
    const again = ride('there', 'pic_e')
    const refused = store.sendMessage('cnv_d', { text: 'Otra', images: [{ ...photo, ahead: again }], requestId: 'req_e' })
    await flush()
    m.calls[2]!.fail(Object.assign(new Error('Formato de imagen no soportado'), { status: 400 }))
    assert.equal(await refused, false)
    assert.equal(m.calls.length, 3)
    assert.equal(hers('cnv_d').find((b: any) => b.requestId === 'req_e').failed, true)
    assert.deepEqual([again.taken, again.dropped], [0, 0], 'the Mac still has it: it is the field\'s to keep or let go of')

    // And `picture_gone` for a message that carried its pictures inside is not answered with the same message again.
    const inside = store.sendMessage('cnv_d', { text: 'Dentro', images: [photo], requestId: 'req_f' })
    await flush()
    m.calls[3]!.fail(Object.assign(new Error('?'), { status: 409, code: 'picture_gone' }))
    assert.equal(await inside, false)
    assert.equal(m.calls.length, 4)
  } finally {
    store.detachClient()
  }
})

test('named and taken: a picture the Mac holds under its name goes by that name, and is the conversation\'s', async () => {
  const m = await started()
  try {
    const kept = ride('there', 'pic_u')
    const sending = store.sendMessage('cnv_t', { text: 'Otra', images: [{ ...photo, ahead: kept }], requestId: 'req_u' })
    await flush()
    assert.equal(m.calls[0]!.path, '/api/conversations/cnv_t/messages')
    assert.deepEqual(m.calls[0]!.body.images, [{ staged: 'pic_u' }])
    m.calls[0]!.finish({ messageId: 'msg_u', conversationId: 'cnv_t' })
    assert.equal(await sending, true)
    assert.deepEqual([kept.taken, kept.dropped], [1, 0])
  } finally {
    store.detachClient()
  }
})

test('with no link, or held for it, her message does not wait for a picture that cannot arrive', async () => {
  const m = await started()
  try {
    // The link was already gone when she pressed: the picture is let go of at once and goes inside.
    m.link('offline')
    await flush()
    const going = ride('going')
    const sending = store.sendMessage('cnv_o', { text: 'Ya sin red', images: [{ ...photo, ahead: going }] })
    await flush()
    assert.equal(going.dropped, 1)
    assert.equal(m.calls.length, 1)
    assert.deepEqual(m.calls[0]!.body.images, [{ mime: 'image/jpeg', data: 'QUJD' }])
    m.calls[0]!.finish({ messageId: 'msg_o', conversationId: 'cnv_o' })
    assert.equal(await sending, true)

    // Held for a link that is not confirmed (api/link.ts): the same, whatever the socket says of itself.
    m.link('online')
    await flush()
    const crossing = ride('going')
    const held = store.sendMessage('cnv_o', { text: 'En espera', images: [{ ...photo, ahead: crossing }] }, undefined, { hold: true, settled: () => false })
    await flush()
    assert.equal(crossing.dropped, 1, 'it does not wait for the picture before it waits for the link')
    assert.equal(m.calls.length, 1, 'and it is still held')
    store.detachClient()
    assert.equal(await held, false)
  } finally {
    store.detachClient()
  }
})

test('the link goes while a picture crosses: her message does not wait for it, and takes it inside', async () => {
  const m = await started()
  try {
    const going = ride('going')
    const sending = store.sendMessage('cnv_g', { text: 'Sin red', images: [{ ...photo, ahead: going }] })
    await flush()
    assert.equal(m.calls.length, 0)
    m.link('offline')
    await flush()
    assert.equal(going.dropped, 1, 'the picture is let go of: it will not arrive that way')
    assert.equal(m.calls.length, 1, 'the message goes on by itself')
    assert.deepEqual(m.calls[0]!.body.images, [{ mime: 'image/jpeg', data: 'QUJD' }])
    m.calls[0]!.finish({ messageId: 'msg_g', conversationId: 'cnv_g' })
    assert.equal(await sending, true)
  } finally {
    store.detachClient()
  }
})
