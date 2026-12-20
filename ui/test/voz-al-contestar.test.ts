import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

import { spokenReply } from '../src/components/chat/spoken-reply.ts'
import type { ChatMessage } from '../src/components/chat/turn.ts'
import { transformSync } from 'esbuild'
import { runInNewContext } from 'node:vm'

/*
 * Asked for: a voice note should not always get a spoken answer; reading answers aloud is a setting, off by
 * default.
 *   - the answer is read back only when the setting is exactly on (a setting not loaded yet is not «on»);
 *   - the switch is in Ajustes › Cómo trabajo, and says what it does in both languages.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('a voice note is answered out loud only when she switched that on', () => {
  const chat = read('views/Faro.tsx')
  assert.match(chat, /spokenTo\.delete\(id\) && getState\(\)\.settings\?\.voiceAutoSpeak === true\)/)
  assert.doesNotMatch(chat, /voiceAutoSpeak !== false/, 'unset or unknown is off, not on')
})

test('Ajustes › Cómo trabajo has the switch, off unless the setting says so', () => {
  const ajustes = read('views/Ajustes.tsx')
  assert.match(ajustes, /<Switch label=\{t\('ajustes\.contestarHablando'\)\} on=\{settings\.voiceAutoSpeak === true\}[^\n]*saveSetting\(\{ voiceAutoSpeak: on \}\)/)
  for (const lang of ['es', 'en']) {
    const words = read(`i18n/${lang}/ajustes.ts`)
    assert.match(words, /\n  contestarHablando: '[^']+',\n  contestarHablandoQue: '[^']+',/, lang)
  }
})

test('a push-to-talk take has a longest length, below what the server can take, and the recorder ends it there', async () => {
  const { MAX_TAKE_SECONDS, takeIsFull } = await import('../src/components/take.ts')
  assert.equal(takeIsFull(MAX_TAKE_SECONDS * 48_000 - 1, 48_000), false)
  assert.equal(takeIsFull(MAX_TAKE_SECONDS * 48_000, 48_000), true)
  assert.equal(takeIsFull(10 * 48_000, 48_000), false)
  // 16 kHz mono 16-bit WAV, in base64, stays under the server's 30 MB body (http.ts MAX_BODY).
  assert.ok(((MAX_TAKE_SECONDS * 16_000 * 2 + 44) * 4) / 3 < 30 * 1024 * 1024)
  // A take that follows one still waiting has only the room that one left (`room`), never more than the longest.
  assert.equal(takeIsFull(10 * 48_000, 48_000, 10), true)
  assert.equal(takeIsFull(MAX_TAKE_SECONDS * 48_000 - 1, 48_000, MAX_TAKE_SECONDS + 60), false)
  assert.match(read('api/voice.ts'), /takeIsFull\(this\.take\.inputSamples, rate, room\)/)
  assert.match(read('chat/Composer.tsx'), /recorder\.current === r && void finishVoice\(\)/)
})

const message = (seq: number, content: string, requestId?: string): ChatMessage => ({
  id: 'msg-' + seq, seq, content, requestId, role: requestId ? 'user' : 'assistant',
  conversationId: 'chat', source: requestId ? 'mac' : 'agent', hidden: false, reasoning: '', createdAt: '',
})

test('speech follows the exact request, including a queued correction read after an earlier answer', () => {
  const first = message(1, 'Which train?', 'old')
  const instruction = message(2, 'From which station?', 'voice')
  const earlier = message(3, 'The next one.')
  const later = message(4, 'North Station.')
  const reply = (...messages: ChatMessage[]) => spokenReply(messages, 'chat', 'voice')
  assert.equal(reply(first, earlier), undefined)
  assert.equal(reply(first, earlier, { ...instruction, pending: true }), 'waiting')
  assert.equal(reply(first, earlier, { ...instruction, queued: true }), 'waiting')
  assert.equal(reply(first, earlier, { ...instruction, failed: true }), undefined)
  const correction: ChatMessage = { ...instruction, steering: 'incorporated', readAfter: 3 }
  assert.equal(reply(first, correction, earlier), undefined, 'an older answer cannot finish this request')
  const ready = reply(first, correction, earlier, later)
  assert.ok(ready && ready !== 'waiting')
  assert.equal(ready.answer, later.content)
  assert.equal(reply(first, correction, earlier, later, message(5, 'Another question', 'typed'), message(6, 'Another answer')), undefined)
  assert.equal(reply(instruction, { ...later, conversationId: 'elsewhere' }), undefined)
  assert.equal(reply({ ...instruction, conversationId: 'elsewhere' }, later), undefined)
})

test('automatic speech never repeats interrupted work, a tool preamble, or a private answer', () => {
  const instruction = message(1, 'Check this', 'voice')
  const step = { ...message(2, 'Looking it up.'), toolCalls: [{ id: 'search', name: 'web_search', arguments: '{}' }] }
  const reply = (...messages: ChatMessage[]) => spokenReply([instruction, ...messages], 'chat', 'voice')
  assert.equal(reply(step), undefined)
  for (const source of ['stopped', 'interrupted', 'stop', 'error', 'paused']) {
    assert.equal(reply(message(2, 'Still looking.'), { ...message(3, ''), source }), undefined, source)
  }
  assert.equal(reply(message(2, '4111 1111 1111 1111')), undefined)
  const ready = reply(step, message(3, 'The answer is '), message(4, 'forty-two.'))
  assert.ok(ready && ready !== 'waiting')
  assert.equal(ready.answer, 'The answer is forty-two.')
})

test('a cancelled or superseded synthesis cannot play, re-enable audio, leak URLs or report a stale failure', async () => {
  const requests: { signal: AbortSignal; resolve: (blob: Blob) => void; reject: (e: Error) => void }[] = []
  const api = () => ({
    blob: (_method: string, _path: string, _body: unknown, _timeout: unknown, { signal }: { signal: AbortSignal }) =>
      new Promise<Blob>((resolve, reject) => requests.push({ signal, resolve, reject })),
  })
  const clips: Audio[] = []
  class Audio {
    onended?: () => void
    onerror?: () => void
    onpause?: () => void
    pauses = 0
    play() { clips.push(this); return new Promise<void>(() => {}) }
    pause() { this.pauses++ }
  }
  const revoked: string[] = []
  let created = 0
  const mod = { exports: {} as typeof import('../src/api/voice.ts') }
  const code = transformSync(read('api/voice.ts'), { loader: 'ts', format: 'cjs', target: 'es2022' }).code
  runInNewContext(code, {
    module: mod, require: () => ({ api, speechChunks: (text: string) => text.split('|') }),
    Audio, AbortController,
    URL: { createObjectURL: () => 'blob:' + ++created, revokeObjectURL: (url: string) => revoked.push(url) },
  })
  const tick = () => new Promise(resolve => setImmediate(resolve))
  const { speak, stopSpeaking, onSpeaking } = mod.exports
  const events: (string | null)[] = []
  onSpeaking(key => events.push(key))
  const old = speak('earlier', 'old')
  const first = speak('first|next', 'a')
  assert.ok(requests[0]!.signal.aborted)
  requests[0]!.reject(new Error('late'))
  await old
  requests[1]!.resolve(new Blob())
  await tick()
  const oldPause = clips[0]!.onpause
  const second = speak('second', 'b')
  assert.ok(requests[2]!.signal.aborted, 'a prefetch stops along with active audio')
  await first
  requests[2]!.resolve(new Blob())
  requests[3]!.resolve(new Blob())
  await tick()
  oldPause?.()
  assert.deepEqual(events, ['a', null, 'b'])
  assert.equal(clips.length, 2)
  assert.equal(clips[0]!.pauses, 1)
  clips[1]!.onended?.()
  await second
  stopSpeaking()
  assert.deepEqual(events, ['a', null, 'b', null])
  assert.deepEqual(revoked, ['blob:1', 'blob:2'])
  const broken = speak('broken', 'c')
  requests[4]!.resolve(new Blob())
  await tick()
  clips[2]!.onerror?.()
  await assert.rejects(broken, /audio/)
  assert.deepEqual(revoked, ['blob:1', 'blob:2', 'blob:3'])
  assert.deepEqual(events.slice(-2), ['c', null])
})
