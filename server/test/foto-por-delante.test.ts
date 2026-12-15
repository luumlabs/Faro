import { test, after } from 'node:test'
import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * A picture sent ahead of her words (services/staged-pictures.ts, POST /api/conversations/:id/pictures):
 *  - it waits in memory, exactly as it arrived, for the one who sent it, a few minutes and a bounded number, and
 *    for nobody else; nothing is made of it until her message takes it, which weighs and fits it as one inside;
 *  - her message names it and takes it; a message that names one that is not here is refused with `picture_gone`
 *    before anything is kept, and one refused for another reason leaves the picture waiting for the next try;
 *  - she takes it out, its conversation is deleted or she erases everything, and it does not wait any more; one she
 *    let go of while it was still on its way is not kept when it arrives;
 *  - an incognito chat's picture leaves only with a message of that chat.
 * Every picture here is made in the test; every database and folder lives in a temp directory.
 */

process.env.FARO_SECRETS = 'file'

const { App } = await import('../src/app.ts')
const { Auth } = await import('../src/api/auth.ts')
const { createApi } = await import('../src/api/http.ts')
const { PROVIDERS } = await import('../src/providers/catalog.ts')
const { StagedPictures, stagedOwner, STAGED_TTL_MS, STAGED_PER_OWNER, STAGED_TOTAL_BYTES, STAGED_MAX_BYTES, STAGED_LET_GO } = await import('../src/services/staged-pictures.ts')
const { ATTACHED_MAX_BYTES, FILE_MAX_BYTES } = await import('../src/services/attachments.ts')
const { bus } = await import('../src/bus.ts')

import type { ChatRequest, StreamEvent } from '../src/providers/types.ts'
import type { App as AppT } from '../src/app.ts'

const requests: ChatRequest[] = []
PROVIDERS.push({
  id: 'fake-foto',
  label: 'Fake',
  auth: 'none',
  defaultBaseUrl: 'http://fake.invalid',
  description: '',
  cacheStrategy: '',
  async *chat(req: ChatRequest): AsyncGenerator<StreamEvent> {
    requests.push(req)
    yield { type: 'done', finishReason: 'stop', usage: { input: 10, output: 1, cachedInput: 0 }, message: { role: 'assistant', content: 'ok' } }
  },
  async models() {
    return [{ id: 'camera', tools: true, vision: true }]
  },
})

const ADMIN = 'a'.repeat(32)
const cleanup: (() => void)[] = []
after(() => cleanup.forEach((f) => f()))

async function until(cond: () => boolean, ms = 8000) {
  const start = Date.now()
  while (!cond()) {
    if (Date.now() - start > ms) throw new Error('timeout')
    await new Promise((r) => setTimeout(r, 10))
  }
}

function setup() {
  requests.length = 0
  const dir = mkdtempSync(join(tmpdir(), 'faro-foto-'))
  cleanup.push(() => rmSync(dir, { recursive: true, force: true }))
  const app = new App({ dataDir: dir })
  app.db.setSetting('memory.model', { provider: 'fake-foto', model: 'camera' })
  app.db.setSetting('memory.reflectDelayMs', 3_600_000)
  app.db.setSetting('skills.reviewDelayMs', 3_600_000)
  const agent = app.agents.create({ template: 'main', role: 'main', provider: 'fake-foto', model: 'camera', reasoning: 'off' } as any)
  cleanup.push(() => {
    try {
      app.db.close()
    } catch {}
  })
  return { app, agent, dir }
}

const listen = (server: Server): Promise<number> => new Promise((r) => server.listen(0, '127.0.0.1', () => r((server.address() as any).port)))

/** The API of `app`, and who calls it: this Mac's app, or a phone paired here. */
async function api(app: AppT) {
  const auth = new Auth(app.db, { admin: ADMIN, strong: 's'.repeat(32), bridge: 'b'.repeat(32), proxy: 'k'.repeat(43) })
  const handle = createApi(app, auth, { get: () => null, set() {} })
  const server = createServer((req, res) => void handle(req, res))
  const port = await listen(server)
  cleanup.push(() => server.close())
  const as = (token: string) => async (method: string, path: string, body?: unknown) => {
    const r = await fetch(`http://127.0.0.1:${port}${path}`, { method, headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` }, body: body !== undefined ? JSON.stringify(body) : undefined })
    return { status: r.status, json: (await r.json().catch(() => null)) as any }
  }
  const phone = (name: string) => {
    const { secret } = auth.startPairing()
    return as(auth.completePairing({ secret, name, platform: 'ios' }, 'test').token)
  }
  return { mac: as(ADMIN), phone }
}

const b64 = (data: Buffer) => data.toString('base64')
/** A picture of `n` bytes that says it is a PNG: no two alike. */
let made = 0
const picture = (n = 400) => {
  const data = Buffer.alloc(n, ++made % 251)
  Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]).copy(data)
  data.writeUInt32BE(made, 8)
  return data
}
const mediaFiles = (dir: string) => (existsSync(join(dir, 'media')) ? readdirSync(join(dir, 'media')).sort() : [])
const hers = (app: AppT, conversationId: string) => app.conversations.messages(conversationId).filter((m) => m.role === 'user')

// ── The store ─────────────────────────────────────────────────────────────────────────────────────────

test('a picture sent ahead waits for the one who sent it, and for nobody else', () => {
  const store = new StagedPictures(() => 1000)
  const data = picture()
  const { id, ttlMs } = store.put('device:a', 'cnv_1', { data, mime: 'image/png' }, false)
  assert.match(id, /^pic_[A-Za-z0-9_-]{24}$/)
  assert.equal(ttlMs, STAGED_TTL_MS)
  assert.deepEqual(store.find('device:a', 'cnv_1', id), { data, mime: 'image/png' })
  // Hers, not the conversation's: it goes with the message she sends. Only an incognito chat's is bound to it.
  assert.deepEqual(store.find('device:a', 'cnv_2', id), { data, mime: 'image/png' })
  assert.equal(store.find('device:b', 'cnv_1', id), undefined)
  assert.equal(store.find('desktop', 'cnv_1', id), undefined)
  assert.equal(store.find('device:a', 'cnv_1', 'pic_nobody'), undefined)
  // Looking is not taking: a message can be refused and tried again.
  assert.ok(store.find('device:a', 'cnv_1', id))
  assert.equal(store.drop('device:b', id), false)
  assert.equal(store.size, 1)
  assert.equal(store.drop('device:a', id), true)
  assert.equal(store.drop('device:a', id), false)
  assert.equal(store.find('device:a', 'cnv_1', id), undefined)
  assert.equal(store.size, 0)
  assert.equal(store.bytes, 0)
  assert.equal(stagedOwner({ kind: 'desktop' }), 'desktop')
  assert.equal(stagedOwner({ kind: 'device', deviceId: 'dev_1' }), 'device:dev_1')
})

test('an incognito chat\'s picture leaves with a message of that chat only', () => {
  const store = new StagedPictures(() => 1000)
  const { id } = store.put('device:a', 'cnv_private', { data: picture(), mime: 'image/png' }, true)
  assert.equal(store.find('device:a', 'cnv_other', id), undefined)
  assert.ok(store.find('device:a', 'cnv_private', id))
})

test('it waits its time and no longer; the message that takes it ends the wait; a deleted conversation takes its own', () => {
  let now = 5000
  const store = new StagedPictures(() => now)
  const first = store.put('desktop', 'cnv_1', { data: picture(300), mime: 'image/png' }, false).id
  now += STAGED_TTL_MS - 1
  assert.ok(store.find('desktop', 'cnv_1', first))
  const second = store.put('desktop', 'cnv_2', { data: picture(500), mime: 'image/png' }, false).id
  now += 1
  assert.equal(store.find('desktop', 'cnv_1', first), undefined, 'at its time it is gone')
  assert.ok(store.find('desktop', 'cnv_2', second))
  assert.equal(store.size, 1)
  assert.equal(store.bytes, 500)
  // Only the one whose message took it ends its wait.
  store.release('device:a', [second])
  assert.equal(store.size, 1)
  store.release('desktop', [second, 'pic_nobody'])
  assert.equal(store.size, 0)
  assert.equal(store.bytes, 0)
  const a = store.put('desktop', 'cnv_1', { data: picture(), mime: 'image/png' }, false).id
  const b = store.put('desktop', 'cnv_2', { data: picture(), mime: 'image/png' }, false).id
  store.forget('cnv_1')
  assert.equal(store.find('desktop', 'cnv_1', a), undefined)
  assert.ok(store.find('desktop', 'cnv_2', b))
  store.clear()
  assert.equal(store.size, 0)
  assert.equal(store.bytes, 0)
})

test('room is made by forgetting the oldest: a device\'s own first, never the one that has just arrived', () => {
  const store = new StagedPictures(() => 1000)
  const other = store.put('device:b', 'cnv_9', { data: picture(), mime: 'image/png' }, false).id
  const mine: string[] = []
  for (let i = 0; i < STAGED_PER_OWNER; i++) mine.push(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false).id)
  assert.equal(store.size, STAGED_PER_OWNER + 1)
  const newest = store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false).id
  assert.equal(store.size, STAGED_PER_OWNER + 1)
  assert.equal(store.find('device:a', 'cnv_1', mine[0]!), undefined, 'her oldest made room')
  assert.ok(store.find('device:a', 'cnv_1', mine[1]!))
  assert.ok(store.find('device:a', 'cnv_1', newest))
  assert.ok(store.find('device:b', 'cnv_9', other), 'another device\'s picture is not the one to go')

  // Everyone's weight together is bounded too: then the oldest of all goes. (Asked as yes or no: a failure here must
  // not print megabytes.)
  const heavy = new StagedPictures(() => 1000)
  const waits = (owner: string, id: string) => heavy.find(owner, 'cnv_1', id) !== undefined
  const each = Math.floor(STAGED_TOTAL_BYTES / 6)
  const ids: string[] = []
  for (let i = 0; i < 6; i++) ids.push(heavy.put(`device:${i}`, 'cnv_1', { data: Buffer.alloc(each, i), mime: 'image/png' }, false).id)
  assert.equal(heavy.size, 6)
  const last = heavy.put('device:z', 'cnv_1', { data: Buffer.alloc(each, 9), mime: 'image/png' }, false).id
  assert.equal(waits('device:0', ids[0]!), false)
  assert.equal(waits('device:1', ids[1]!), true)
  assert.equal(waits('device:z', last), true)
  assert.equal(heavy.bytes <= STAGED_TOTAL_BYTES, true)
  // One heavier than all the room there is still waits, alone: the one that has just arrived is never the one to go.
  const whole = heavy.put('device:y', 'cnv_1', { data: Buffer.alloc(STAGED_TOTAL_BYTES + 1, 3), mime: 'image/png' }, false).id
  assert.equal(heavy.size, 1)
  assert.equal(waits('device:y', whole), true)
  heavy.clear()
})

test('the app names its picture, and each device\'s names are its own', () => {
  const store = new StagedPictures(() => 1000)
  const name = `pic_${'n'.repeat(24)}`
  const a = picture()
  const b = picture()
  assert.deepEqual(store.put('device:a', 'cnv_1', { data: a, mime: 'image/png' }, false, name), { id: name, ttlMs: STAGED_TTL_MS })
  // The same name from another device is another picture: neither replaces, reads nor lets go of the other.
  assert.deepEqual(store.put('device:b', 'cnv_1', { data: b, mime: 'image/png' }, false, name), { id: name, ttlMs: STAGED_TTL_MS })
  assert.equal(store.size, 2)
  assert.deepEqual(store.find('device:a', 'cnv_1', name)?.data, a)
  assert.deepEqual(store.find('device:b', 'cnv_1', name)?.data, b)
  assert.equal(store.drop('device:b', name), true)
  assert.deepEqual(store.find('device:a', 'cnv_1', name)?.data, a)
  // Sent again under its name (the app tried twice): one picture waits, the one that arrived last, weighed once.
  const again = picture(700)
  store.put('device:a', 'cnv_1', { data: again, mime: 'image/png' }, false, name)
  assert.equal(store.size, 1)
  assert.equal(store.bytes, 700)
  assert.deepEqual(store.find('device:a', 'cnv_1', name)?.data, again)
  // A name that is not one is not used: the store gives its own.
  for (const odd of ['', 'pic_short', `pic_${'n'.repeat(25)}`, `foto_${'n'.repeat(24)}`, `pic_${'n'.repeat(23)}\n`]) {
    const given = store.put('device:c', 'cnv_1', { data: picture(), mime: 'image/png' }, false, odd)
    assert.notEqual(given.id, odd)
    assert.match(given.id, /^pic_[A-Za-z0-9_-]{24}$/)
  }
})

test('a picture she let go of while it was still on its way is not kept when it arrives', () => {
  let now = 1000
  const store = new StagedPictures(() => now)
  const name = (n: number) => `pic_${String(n).padStart(24, '0')}`
  // Not here yet: letting go of it says so, and is remembered.
  assert.equal(store.drop('device:a', name(1)), false)
  assert.deepEqual(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(1)), { id: name(1), ttlMs: 0 })
  assert.equal(store.size, 0)
  assert.equal(store.bytes, 0)
  assert.equal(store.find('device:a', 'cnv_1', name(1)), undefined)
  // Once: the same name sent anew after that is a new picture.
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(1)).ttlMs, STAGED_TTL_MS)
  assert.equal(store.size, 1)
  // Another device letting go of that name says nothing about hers.
  assert.equal(store.drop('device:b', name(2)), false)
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(2)).ttlMs, STAGED_TTL_MS)
  // It is remembered as long as a picture would wait, and no longer.
  assert.equal(store.drop('device:a', name(3)), false)
  now += STAGED_TTL_MS
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(3)).ttlMs, STAGED_TTL_MS)
  // What is not a name is not remembered at all: it takes no room from those that are.
  store.clear()
  store.drop('device:a', name(50))
  assert.equal(store.drop('device:a', 'x'.repeat(90)), false)
  for (let i = 0; i < STAGED_LET_GO; i++) assert.equal(store.drop('device:a', `otra-cosa-${i}`), false)
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(50)).ttlMs, 0)
  // And the names remembered are bounded: the oldest is forgotten.
  store.clear()
  for (let i = 0; i <= STAGED_LET_GO; i++) store.drop('device:a', name(100 + i))
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(100)).ttlMs, STAGED_TTL_MS, 'the oldest name was forgotten')
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(101)).ttlMs, 0)
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(100 + STAGED_LET_GO)).ttlMs, 0)
  // Erasing everything forgets those too.
  store.drop('device:a', name(900))
  store.clear()
  assert.equal(store.put('device:a', 'cnv_1', { data: picture(), mime: 'image/png' }, false, name(900)).ttlMs, STAGED_TTL_MS)
  store.clear()
})

// ── Through the API ───────────────────────────────────────────────────────────────────────────────────

test('her message names the picture that went ahead and takes it: the chat keeps those bytes, once', async () => {
  const { app, agent, dir } = setup()
  const { mac } = await api(app)
  const chat = app.conversations.create(agent.id)
  const data = picture(900)
  const ahead = await mac('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/png', data: b64(data) })
  assert.equal(ahead.status, 200)
  assert.match(ahead.json.id, /^pic_/)
  assert.deepEqual({ ...ahead.json, id: '' }, { id: '', ttlMs: STAGED_TTL_MS, mime: 'image/png', bytes: 900 })
  assert.deepEqual(mediaFiles(dir), [], 'what waits is not kept on disk')

  // Refused for something else (a second picture that is not one): nothing is kept, and the one ahead still waits.
  const bad = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Mira', requestId: 'r-bad', images: [{ staged: ahead.json.id }, { mime: 'text/plain', data: b64(Buffer.from('nota')) }] })
  assert.equal(bad.status, 400)
  assert.equal(hers(app, chat.id).length, 0)
  assert.deepEqual(mediaFiles(dir), [])

  const sent = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: '¿Qué ves aquí?', requestId: 'r-1', images: [{ staged: ahead.json.id }] })
  assert.equal(sent.status, 200)
  assert.ok(sent.json.messageId)
  await until(() => requests.length > 0 && !app.runtime.isRunning(chat.id))
  const stored = hers(app, chat.id)[0]!.images!
  assert.equal(stored.length, 1)
  assert.equal(stored[0]!.mime, 'image/png')
  assert.deepEqual(app.conversations.readImage(stored[0]!.id)?.data, data)
  assert.deepEqual(Buffer.from(requests[0]!.messages.findLast((m) => m.role === 'user')!.images![0]!.data, 'base64'), data, 'the model reads the picture that went ahead')

  // The same request again (the answer was lost on the way): the same message, not «it is gone».
  const again = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: '¿Qué ves aquí?', requestId: 'r-1', images: [{ staged: ahead.json.id }] })
  assert.equal(again.status, 200)
  assert.equal(again.json.duplicate, true)
  assert.equal(again.json.messageId, sent.json.messageId)

  // Another message cannot take it a second time: it is the conversation's now.
  const kept = mediaFiles(dir)
  const twice = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Otra vez', requestId: 'r-2', images: [{ staged: ahead.json.id }] })
  assert.equal(twice.status, 409)
  assert.equal(twice.json.code, 'picture_gone')
  assert.equal(hers(app, chat.id).length, 1, 'a refused message is not kept')
  assert.deepEqual(mediaFiles(dir), kept)
})

test('only the one who sent it ahead can use it or take it out', async () => {
  const { app, agent } = setup()
  const { mac, phone } = await api(app)
  const mine = phone('iPhone')
  const other = phone('iPad')
  const chat = app.conversations.create(agent.id)
  const ahead = await mine('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/png', data: b64(picture()) })
  assert.equal(ahead.status, 200)
  for (const who of [other, mac]) {
    const taken = await who('POST', `/api/conversations/${chat.id}/messages`, { text: 'Mía', requestId: `r-${Math.random()}`, images: [{ staged: ahead.json.id }] })
    assert.equal(taken.status, 409)
    assert.equal(taken.json.code, 'picture_gone')
    assert.deepEqual((await who('DELETE', `/api/conversations/${chat.id}/pictures/${ahead.json.id}`)).json, { removed: false })
  }
  assert.equal(hers(app, chat.id).length, 0)
  // She takes it out of the field: it does not wait any more, for her either.
  assert.deepEqual((await mine('DELETE', `/api/conversations/${chat.id}/pictures/${ahead.json.id}`)).json, { removed: true })
  const late = await mine('POST', `/api/conversations/${chat.id}/messages`, { text: 'Tarde', requestId: 'r-late', images: [{ staged: ahead.json.id }] })
  assert.equal(late.status, 409)
  assert.equal(late.json.code, 'picture_gone')
  // And one she did not take out is hers to send.
  const next = await mine('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/png', data: b64(picture()) })
  const sent = await mine('POST', `/api/conversations/${chat.id}/messages`, { text: 'Esta sí', requestId: 'r-ok', images: [{ staged: next.json.id }] })
  assert.equal(sent.status, 200)
  await until(() => !app.runtime.isRunning(chat.id))
  assert.equal(hers(app, chat.id)[0]!.source, 'iphone')
})

test('a picture does not outlive its conversation, and an incognito chat\'s never leaves that chat', async () => {
  const { app, agent } = setup()
  const { mac } = await api(app)
  const kept = app.conversations.create(agent.id)
  const leaving = app.conversations.create(agent.id)
  const ahead = await mac('POST', `/api/conversations/${leaving.id}/pictures`, { mime: 'image/png', data: b64(picture()) })
  assert.equal((await mac('DELETE', `/api/conversations/${leaving.id}`)).status, 200)
  const orphan = await mac('POST', `/api/conversations/${kept.id}/messages`, { text: 'De la otra', requestId: 'r-o', images: [{ staged: ahead.json.id }] })
  assert.equal(orphan.status, 409)
  assert.equal(orphan.json.code, 'picture_gone')

  const secret = app.conversations.create(agent.id, 'chat', '', true)
  const hidden = await mac('POST', `/api/conversations/${secret.id}/pictures`, { mime: 'image/png', data: b64(picture()) })
  assert.equal(hidden.status, 200)
  const leak = await mac('POST', `/api/conversations/${kept.id}/messages`, { text: 'Fuera', requestId: 'r-leak', images: [{ staged: hidden.json.id }] })
  assert.equal(leak.status, 409)
  assert.equal(leak.json.code, 'picture_gone')
  assert.equal(hers(app, kept.id).length, 0)
  const inside = await mac('POST', `/api/conversations/${secret.id}/messages`, { text: 'Dentro', requestId: 'r-in', images: [{ staged: hidden.json.id }] })
  assert.equal(inside.status, 200)
  await until(() => !app.runtime.isRunning(secret.id))
  assert.equal(hers(app, secret.id)[0]!.images!.length, 1)
})

test('what is not a picture, weighs too much or has no conversation is not taken ahead', async () => {
  const { app, agent, dir } = setup()
  const { mac } = await api(app)
  const chat = app.conversations.create(agent.id)
  const path = `/api/conversations/${chat.id}/pictures`
  assert.equal((await mac('POST', path, { mime: 'text/plain', data: b64(Buffer.from('nota')) })).status, 400)
  assert.equal((await mac('POST', path, { mime: 'image/png' })).status, 400)
  assert.equal((await mac('POST', path, { mime: 'image/png', data: '' })).status, 400)
  assert.equal((await mac('POST', path, { mime: ['image/png'], data: b64(picture()) })).status, 400)
  const nowhere = await mac('POST', '/api/conversations/cnv_nobody/pictures', { mime: 'image/png', data: b64(picture()) })
  assert.equal(nowhere.status, 404)
  assert.equal(nowhere.json.code, 'conversation_gone', 'the app tells a missing conversation from a Faro without this door')
  assert.equal((await mac('POST', path, { mime: 'image/png', data: b64(picture(STAGED_MAX_BYTES + 1)) })).status, 413)
  assert.equal((await mac('POST', path, { mime: 'image/png', data: b64(picture(STAGED_MAX_BYTES)) })).status, 200)
  assert.deepEqual(mediaFiles(dir), [])
})

test('a HEIC that went ahead waits as it arrived, and is made a JPEG when her message takes it', {
  skip: !existsSync(process.platform === 'linux' ? '/usr/bin/vipsthumbnail' : '/usr/bin/sips') && 'needs the image converter installed by the base package',
}, async () => {
  const { app, agent } = setup()
  const { mac } = await api(app)
  const chat = app.conversations.create(agent.id)
  const photo = readFileSync(new URL('./fixtures/camera-colours.heic', import.meta.url))
  const ahead = await mac('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/heic', data: b64(photo) })
  assert.equal(ahead.status, 200)
  // Nothing is made of it while it waits: one she takes out again was never converted, nor written anywhere.
  assert.deepEqual({ mime: ahead.json.mime, bytes: ahead.json.bytes }, { mime: 'image/heic', bytes: photo.length })
  const sent = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Los colores', requestId: 'r-h', images: [{ staged: ahead.json.id }] })
  assert.equal(sent.status, 200)
  await until(() => requests.length > 0 && !app.runtime.isRunning(chat.id))
  const stored = hers(app, chat.id)[0]!.images![0]!
  assert.equal(stored.mime, 'image/jpeg')
  const { rasterSize } = await import('../src/services/model-images.ts')
  assert.deepEqual(rasterSize(app.conversations.readImage(stored.id)!.data), { width: 96, height: 48 })
})

test('a picture that went ahead weighs for her message what it weighed when it arrived, as one inside does', async () => {
  const { app, agent } = setup()
  const { mac } = await api(app)
  const chat = app.conversations.create(agent.id)
  // A HEIC grows when it is made a JPEG. With documents that fill the rest of what a message may carry, the message
  // the composer let her send is taken whether its picture went ahead or inside.
  const photo = readFileSync(new URL('./fixtures/camera-colours.heic', import.meta.url))
  const paper = (name: string, bytes: number) => ({ name, mime: 'text/plain', data: b64(Buffer.alloc(bytes, 0x61)) })
  const files = [paper('uno.txt', FILE_MAX_BYTES), paper('dos.txt', ATTACHED_MAX_BYTES - FILE_MAX_BYTES - photo.length)]
  const ahead = await mac('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/heic', data: b64(photo) })
  assert.equal(ahead.status, 200)
  const named = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Todo junto', requestId: 'r-w1', images: [{ staged: ahead.json.id }], files })
  assert.equal(named.status, 200, 'exactly what a message may carry')
  await until(() => !app.runtime.isRunning(chat.id))
  assert.equal(hers(app, chat.id)[0]!.images!.length, 1)
  // One byte more is too much, ahead as inside.
  const more = [files[0]!, paper('dos.txt', ATTACHED_MAX_BYTES - FILE_MAX_BYTES - photo.length + 1)]
  const next = await mac('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/heic', data: b64(photo) })
  const over = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Demasiado', requestId: 'r-w2', images: [{ staged: next.json.id }], files: more })
  assert.equal(over.status, 400)
  const inside = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Demasiado', requestId: 'r-w3', images: [{ mime: 'image/heic', data: b64(photo) }], files: more })
  assert.equal(inside.status, 400)
  assert.equal(hers(app, chat.id).length, 1)
})

test('the app can take back a picture it stopped half way: what arrives under that name is not kept', async () => {
  const { app, agent, dir } = setup()
  const { mac, phone } = await api(app)
  const mine = phone('iPhone')
  const chat = app.conversations.create(agent.id)
  const path = `/api/conversations/${chat.id}/pictures`
  const name = `pic_${'q'.repeat(24)}`
  // The app gave it its name, and the Mac keeps it under that one.
  const first = await mine('POST', path, { mime: 'image/png', data: b64(picture()), name })
  assert.deepEqual({ status: first.status, id: first.json.id, ttlMs: first.json.ttlMs }, { status: 200, id: name, ttlMs: STAGED_TTL_MS })
  assert.deepEqual((await mine('DELETE', `${path}/${name}`)).json, { removed: true })
  // Stopped half way, she lets go of it before the Mac has it; then it arrives all the same.
  const late = `pic_${'w'.repeat(24)}`
  assert.deepEqual((await mine('DELETE', `${path}/${late}`)).json, { removed: false })
  // (Another device letting go of that name does nothing to hers.)
  assert.deepEqual((await mac('DELETE', `${path}/${late}`)).json, { removed: false })
  const arrived = await mine('POST', path, { mime: 'image/png', data: b64(picture()), name: late })
  assert.deepEqual({ status: arrived.status, id: arrived.json.id, ttlMs: arrived.json.ttlMs }, { status: 200, id: late, ttlMs: 0 })
  const sent = await mine('POST', `/api/conversations/${chat.id}/messages`, { text: 'Con la que quité', requestId: 'r-q', images: [{ staged: late }] })
  assert.equal(sent.status, 409)
  assert.equal(sent.json.code, 'picture_gone')
  assert.equal(hers(app, chat.id).length, 0)
  assert.deepEqual(mediaFiles(dir), [])
  // A name that is not one is refused before anything is kept.
  for (const odd of ['pic_short', 7, `pic_${'q'.repeat(24)}/x`, '']) assert.equal((await mine('POST', path, { mime: 'image/png', data: b64(picture()), name: odd })).status, 400)
})

test('erasing everything takes what waited ahead with it', async () => {
  const { app, agent } = setup()
  const { mac } = await api(app)
  const chat = app.conversations.create(agent.id)
  const ahead = await mac('POST', `/api/conversations/${chat.id}/pictures`, { mime: 'image/png', data: b64(picture()) })
  assert.equal(ahead.status, 200)
  // «Borrar todo» empties the conversations without naming each (gate/privacy.ts eraseAll), and says so once.
  bus.publish({ type: 'data.erased' })
  const sent = await mac('POST', `/api/conversations/${chat.id}/messages`, { text: 'Después de borrar', requestId: 'r-e', images: [{ staged: ahead.json.id }] })
  assert.equal(sent.status, 409)
  assert.equal(sent.json.code, 'picture_gone')
})
