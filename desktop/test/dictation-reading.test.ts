import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { DictationReading, type ReadWindow } from '../../shared/dictation-reading.ts'

const FRAME = 1280
type Window = { pcm: Buffer; final: boolean }

/** Frames of 40 ms that can be told apart: each holds its own number, loud as a voice or faint as a room. */
function speech() {
  let at = 0
  const frames = (count: number, value: (k: number) => number) => {
    const pcm = Buffer.alloc(count * FRAME)
    for (let k = 0; k < count; k++, at++) for (let i = 0; i < FRAME; i += 2) pcm.writeInt16LE(value(at), k * FRAME + i)
    return pcm
  }
  return {
    voice: (count: number) => frames(count, k => 3000 + k),
    room: (count: number) => frames(count, k => 1 + k % 40),
    soft: (count: number) => frames(count, () => 160),
    level: (count: number, value: number) => frames(count, () => value),
  }
}

function reading(read: ReadWindow = async () => ({ text: 'words' })) {
  const windows: Window[] = [], shown: string[] = []
  let failed = 0
  const take = new DictationReading({
    read: window => { windows.push(window); return read(window) },
    show: words => shown.push(words),
    fail: () => failed++,
  })
  return { take, windows, shown, failed: () => failed, last: () => windows.filter(w => w.final) }
}
/** Two recordings, compared without drawing the difference of a million samples. */
const same = (a: Buffer, b: Buffer, what = '') => assert.ok(a.equals(b), `${what} ${a.length / FRAME} and ${b.length / FRAME} frames`)
/** As a microphone gives it, with time for each reading to come back. */
async function say(take: DictationReading, pcm: Buffer) {
  for (let i = 0; i < pcm.length; i += FRAME) {
    assert.equal(take.push(pcm.subarray(i, i + FRAME)), true)
    await turn()
  }
}

test('she stops to think in the middle of a sentence: it is read whole, as one text, and again when she goes on', async () => {
  const { voice, room } = speech()
  const { take, windows, shown } = reading(async ({ pcm }) => ({ text: pcm.length < 40 * FRAME ? 'Recuérdame mañana' : 'Recuérdame mañana llamar al dentista.' }))
  const audio = [voice(15), room(25), voice(20)]
  for (const pcm of audio) await say(take, pcm)
  assert.equal(await take.finish(), 'Recuérdame mañana llamar al dentista.')
  assert.deepEqual(shown, ['Recuérdame mañana', 'Recuérdame mañana llamar al dentista.'])
  const all = Buffer.concat(audio)
  for (const { pcm } of windows) same(pcm, all.subarray(0, pcm.length), 'always from her first sound')
  same(windows.at(-1)!.pcm, all)
  assert.equal(windows.filter(w => w.final).length, 1)
})

test('the first words are shown in 0.4 s; a pause is read once and no more while it lasts', async () => {
  const { voice, room } = speech()
  const { take, windows } = reading()
  await say(take, voice(9))
  assert.equal(windows.length, 0)
  await say(take, voice(1))
  assert.equal(windows.length, 1)
  await say(take, voice(4))
  await say(take, room(4))
  assert.equal(windows.length, 1)
  await say(take, room(100))
  assert.deepEqual(windows.map(w => w.pcm.length / FRAME), [10, 19])
})

test('she lets go in the quiet after her words: they are already read, and there is nothing to wait for', async () => {
  // A quiet room, one with a sound now and then, and one with a fan.
  for (const [before, after] of [[0, 0], [0, 80], [200, 220]] as const) {
    const { voice, level } = speech()
    const { take, windows } = reading()
    await say(take, level(20, before))
    await say(take, voice(30))
    await say(take, level(6, before))
    await say(take, level(6, after))
    const { length } = windows
    assert.equal(await take.finish(), 'words')
    assert.equal(windows.length, length, `${before} and ${after}`)
  }
})

test('a last word said under her breath is no quiet: all of it is read before the text is given', async () => {
  const { voice, room, soft } = speech()
  const { take, windows, last } = reading()
  await say(take, voice(30))
  await say(take, room(8))
  await say(take, soft(6))
  const { length } = windows
  await take.finish()
  assert.equal(windows.length, length + 1)
  assert.equal(last()[0]!.pcm.length, 44 * FRAME)
})

test('a voice too faint to be told from the room is read all the same when she lets go', async () => {
  const { soft } = speech()
  const { take, windows, last } = reading()
  await say(take, soft(50))
  assert.equal(windows.length, 0)
  assert.equal(await take.finish(), 'words')
  assert.equal(last()[0]!.pcm.length, 50 * FRAME)
})

test('the last piece, shorter than a frame, is read too, and a buffer used again does not change what was said', async () => {
  const { voice } = speech()
  const { take, last } = reading()
  const first = voice(6), copy = Buffer.from(first)
  take.push(first)
  first.fill(0)
  take.push(copy.subarray(0, 34))
  await take.finish()
  same(last()[0]!.pcm, Buffer.concat([copy, copy.subarray(0, 34)]))
})

test('a long dictation goes on in another window, from the middle of her longest pause, and nothing is lost or read twice', async () => {
  const { voice, room } = speech()
  const { take, last, shown } = reading(async ({ pcm }) => ({ text: `${pcm.readInt16LE(0)}+${pcm.length / FRAME}` }))
  // Three pauses in its last ten seconds, and the second is the longest.
  const audio = [voice(300), room(10), voice(40), room(30), voice(100), room(9), voice(36), room(6), voice(40)]
  for (const pcm of audio) await say(take, pcm)
  const words = await take.finish()
  same(Buffer.concat(last().map(w => w.pcm)), Buffer.concat(audio))
  assert.deepEqual(last().map(w => w.pcm.length / FRAME), [365, 206])
  assert.equal(words, last().map(w => `${w.pcm.readInt16LE(0)}+${w.pcm.length / FRAME}`).join(' '))
  assert.ok(shown.some(s => s.includes(' ')), 'with the window before, once the next one is read')
})

test('a pause that has not ended decides nothing: it may be the longest, or the last', async () => {
  const { voice, room } = speech()
  const { take, last } = reading()
  for (const pcm of [voice(400), room(20), voice(70), room(60)]) await say(take, pcm)
  assert.equal(last().length, 0)
  await say(take, voice(10))
  assert.deepEqual(last().map(w => w.pcm.length / FRAME), [520])

  const other = speech(), end = reading()
  for (const pcm of [other.voice(400), other.room(20), other.voice(70), other.room(60)]) await say(end.take, pcm)
  const { length } = end.windows
  assert.equal(await end.take.finish(), 'words')
  assert.equal(end.windows.length, length)
  assert.equal(end.last().length, 0)
})

test('she leaves it on and says nothing for a minute: the quiet is read as little as it can be, and she can go on', async () => {
  const { voice, room } = speech()
  const { take, windows, last } = reading(async ({ pcm }) => ({ text: pcm.readInt16LE(0) > 2000 || pcm.readInt16LE(pcm.length - 2) > 2000 ? 'words' : '' }))
  await say(take, voice(100))
  const { length } = windows
  await say(take, room(1500))
  assert.equal(windows.filter(w => !w.final).length, length + 1, 'once when she stops')
  await say(take, voice(20))
  assert.equal(await take.finish(), 'words words')
  assert.ok(windows.every(w => w.pcm.length <= 700 * FRAME))
  assert.ok(last().length <= 5, String(last().length))
})

test('a reading that was on its way when its window ended counts for nothing', async () => {
  const { voice, room } = speech()
  let answer!: () => void, held = false
  const { take, windows } = reading(({ pcm }) => {
    if (held || pcm.length < 440 * FRAME) return Promise.resolve({ text: 'words' })
    held = true
    return new Promise(resolve => { answer = () => resolve({ text: 'stale' }) })
  })
  for (const pcm of [voice(460), room(20), voice(40)]) await say(take, pcm)
  answer()
  await turn()
  assert.equal(await take.finish(), 'words words')
  assert.ok(windows.length > 3)
})

test('what she sees never loses words when a window ends', async () => {
  const { voice, room } = speech()
  // A word for every second of voice.
  const { take, shown } = reading(async ({ pcm }) => ({ text: Array.from({ length: Math.floor(pcm.length / FRAME / 25) }, () => 'a').join(' ') }))
  for (let i = 0; i < 9; i++) { await say(take, voice(85)); await say(take, room(15)) }
  const words = shown.map(s => s.split(' ').length)
  assert.ok(words.at(-1)! >= 34, String(words.at(-1)))
  for (let i = 1; i < words.length; i++) assert.ok(words[i]! >= words[i - 1]! - 1, `${words[i - 1]} → ${words[i]}`)
})

test('without a pause it ends where she is quietest, before the thirty seconds a recogniser takes', async () => {
  const { voice } = speech()
  const { take, windows, last } = reading()
  const audio = voice(1500)
  // One frame of the last ten seconds is a little lower than the rest.
  for (let i = 0; i < FRAME; i += 2) audio.writeInt16LE(1000, 600 * FRAME + i)
  await say(take, audio)
  await take.finish()
  assert.equal(last()[0]!.pcm.length, 600 * FRAME)
  assert.ok(windows.every(w => w.pcm.length <= 700 * FRAME))
  same(Buffer.concat(last().map(w => w.pcm)), audio)
})

test('what waited for a recogniser that was opening is read in windows as well, however much comes at once', async () => {
  const { voice, room } = speech()
  const audio = Buffer.concat(Array.from({ length: 12 }, () => [voice(110), room(15)]).flat())
  const { take, windows, last } = reading()
  assert.equal(take.push(audio), true)
  await take.finish()
  assert.ok(last().length >= 2)
  assert.ok(windows.every(w => w.pcm.length <= 700 * FRAME))
  same(Buffer.concat(last().map(w => w.pcm)), audio)
})

test('a computer that takes long to read gets shorter windows, so that she does not wait for it at the end', async (t: TestContext) => {
  let now = 0
  t.mock.method(performance, 'now', () => now)
  const lengths = async (perFrame: number) => {
    const { voice, room } = speech()
    const { take, windows, last } = reading(async ({ pcm }) => { now += pcm.length / FRAME * perFrame; return { text: 'words' } })
    for (let i = 0; i < 14; i++) { await say(take, voice(60)); await say(take, room(12)) }
    await take.finish()
    return { cuts: last().map(w => w.pcm.length / FRAME), slowest: Math.max(...windows.map(w => w.pcm.length / FRAME)) * perFrame }
  }
  assert.ok((await lengths(.8)).cuts.every(n => n > 250), 'this Mac')
  const slow = await lengths(9)
  assert.ok(slow.cuts.length > 5, String(slow.cuts))
  assert.ok(slow.slowest < 3000, String(slow.slowest))
  // Never so short that the words lose the rest of their sentence.
  const slower = await lengths(40)
  assert.ok(slower.cuts.slice(0, -1).every(n => n >= 75), String(slower.cuts))
  // Nor longer than a recogniser takes, when only the longest are slow.
  const { take, windows } = reading(async ({ pcm }) => { now += pcm.length / FRAME * 2.4; return { text: 'words' } })
  await say(take, speech().voice(2400))
  assert.ok(windows.every(w => w.pcm.length <= 700 * FRAME))
})

test('words that were read and are gone, a reading without text and one that fails leave no incomplete dictation', async () => {
  const { voice, room } = speech()
  for (const answer of [{ text: '' }, {}, null]) {
    const { take, failed } = reading(async ({ final }) => {
      if (!final) return { text: 'Move this.' }
      if (!answer) throw new Error('the worker died')
      return answer
    })
    await say(take, voice(20))
    await say(take, room(6))
    await say(take, voice(4))
    assert.equal(await take.finish(), null)
    assert.equal(failed(), 1)
    assert.equal(take.push(voice(1)), false)
    assert.equal(await take.finish(), null)
  }
  // The same in a window that ended before.
  const { take, failed } = reading(async ({ final }) => ({ text: final ? '' : 'Wait.' }))
  for (let i = 0; i < 6 && !failed(); i++) { take.push(Buffer.concat([voice(100), room(20)])); await turn() }
  assert.equal(failed(), 1)
})

test('nothing is asked for or shown once she has closed it, and an odd packet is refused', async () => {
  const { voice } = speech()
  let answer!: () => void
  const { take, windows, shown, failed } = reading(() => new Promise(resolve => { answer = () => resolve({ text: 'late' }) }))
  assert.equal(take.push(Buffer.alloc(0)), false)
  assert.equal(take.push(Buffer.alloc(3)), false)
  take.push(voice(12))
  const pending = take.finish()
  take.close()
  assert.equal(await pending, null)
  answer()
  await turn()
  assert.equal(windows.length, 1)
  assert.deepEqual(shown, [])
  assert.equal(failed(), 0)
})
