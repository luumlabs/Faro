import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dictate, forgetParkedTakes, joinTakes, KeptTake, MAX_TAKE_SECONDS, parkTake, takeParked, takesBase, unparkTake, type Take } from '../src/components/take.ts'
import { VoiceWav } from '../src/api/voice-pcm.ts'

/*
 * A dictation whose upload failed keeps its audio so she can try again (audit B118), in the chat's composer and in the
 * ⌥Space panel: the audio waits in memory only, and is let go when she retries, discards it, starts another take or is
 * no longer in the chat it was said in. The keeping and the attempt are in components/take.ts (KeptTake, dictate), the
 * same for both screens; what the screens do with them is checked at the end.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
const take = (audio = 'UklGRg==', seconds = 42): Take => ({ audio, seconds })

/** A transcription that answers from a script, one answer per call, and remembers what it was sent. */
function engine(...answers: (string | Error)[]) {
  const sent: { audio: string; where: string | undefined }[] = []
  return {
    sent,
    transcribe: async (audio: string, where: string | undefined) => {
      sent.push({ audio, where })
      const next = answers.shift()
      if (next === undefined || next instanceof Error) throw next ?? new Error('no answer')
      return next
    },
  }
}
const here = () => true

test('a failed upload keeps the very audio that was sent, and a retry sends that audio again', async () => {
  const keeper = new KeptTake()
  const e = engine(new Error('offline'), 'hola faro')
  const first = await dictate(keeper, take('AAAA'), 'c1', e.transcribe, here)
  assert.ok('failed' in first && (first.failed as Error).message === 'offline')
  assert.equal(keeper.held, true)
  const again = keeper.takeOut('c1')
  assert.deepEqual(again, take('AAAA'))
  assert.equal(keeper.held, false, 'taken out for the retry: the attempt holds it now')
  const second = await dictate(keeper, again!, 'c1', e.transcribe, here)
  assert.deepEqual(second, { said: 'hola faro' })
  assert.deepEqual(e.sent, [{ audio: 'AAAA', where: 'c1' }, { audio: 'AAAA', where: 'c1' }])
  assert.equal(keeper.held, false, 'said: nothing is kept any more')
})

test('a retry that fails again keeps the audio for another one', async () => {
  const keeper = new KeptTake()
  const e = engine(new Error('uno'), new Error('dos'), 'por fin')
  await dictate(keeper, take('BBBB'), undefined, e.transcribe, here)
  const second = await dictate(keeper, keeper.takeOut(undefined)!, undefined, e.transcribe, here)
  assert.ok('failed' in second)
  assert.equal(keeper.held, true)
  assert.deepEqual(await dictate(keeper, keeper.takeOut(undefined)!, undefined, e.transcribe, here), { said: 'por fin' })
  assert.equal(keeper.held, false)
})

test('a take that went through is never kept', async () => {
  const keeper = new KeptTake()
  assert.deepEqual(await dictate(keeper, take(), 'c1', engine('ya está').transcribe, here), { said: 'ya está' })
  assert.equal(keeper.held, false)
})

test('she left while it was being written: a failure keeps nothing, a success is not handed over', async () => {
  const keeper = new KeptTake()
  assert.deepEqual(await dictate(keeper, take(), 'c1', engine(new Error('x')).transcribe, () => false), { gone: true })
  assert.equal(keeper.held, false)
  assert.deepEqual(await dictate(keeper, take(), 'c1', engine('hola').transcribe, () => false), { gone: true })
  assert.equal(keeper.held, false)
})

test('the kept audio is let go from another chat, on discard and when a later failure replaces it', async () => {
  const keeper = new KeptTake()
  keeper.keep(take('CCCC'), 'c1')
  assert.equal(keeper.takeOut('c2'), null, 'from another chat it is not given')
  assert.equal(keeper.held, false, 'and it is gone')
  keeper.keep(take('DDDD'), 'c1')
  keeper.drop()
  assert.equal(keeper.held, false)
  assert.equal(keeper.takeOut('c1'), null)
  keeper.keep(take('EEEE'), 'c1')
  keeper.keep(take('FFFF'), 'c1')
  assert.equal(keeper.takeOut('c1')?.audio, 'FFFF', 'one at a time: the latest')
})

test('the panel offers a retry only from where the take was said: a take kept in one conversation is not offered once the answer is gone', async () => {
  // The ⌥Space panel's sequence: dictated while a turn of c1 is shown, the upload fails, and 5 minutes later the stale
  // turn is retired (its conversation is none: undefined). The button reads heldIn(cid) on every render.
  const keeper = new KeptTake()
  await dictate(keeper, take('IIII'), 'c1', engine(new Error('offline')).transcribe, here)
  assert.equal(keeper.heldIn('c1'), true, 'offered while the answer it was said in is on screen')
  assert.equal(keeper.heldIn(undefined), false, 'not offered once the panel has no conversation')
  assert.equal(keeper.heldIn('c2'), false, 'nor from another conversation')
  assert.equal(keeper.held, true, 'asking does not let it go')
  // The panel then drops it (the effect on cid), so a later return to c1 does not bring back a line that is gone.
  if (!keeper.heldIn(undefined)) keeper.drop()
  assert.equal(keeper.heldIn('c1'), false)
  // And one said before the panel had a conversation is offered from there.
  await dictate(keeper, take('JJJJ'), undefined, engine(new Error('offline')).transcribe, here)
  assert.equal(keeper.heldIn(undefined), true)
  assert.equal(keeper.heldIn('c1'), false)
})

test('the audio stays in memory: no storage, no file, no network is touched while it is kept and retried', async () => {
  const touched: string[] = []
  const trap = (name: string) => Object.defineProperty(globalThis, name, { configurable: true, get: () => (touched.push(name), undefined) })
  const saved = ['localStorage', 'sessionStorage', 'indexedDB', 'caches'].map((n) => [n, Object.getOwnPropertyDescriptor(globalThis, n)] as const)
  for (const [n] of saved) trap(n)
  const realFetch = globalThis.fetch
  globalThis.fetch = (() => (touched.push('fetch'), Promise.reject(new Error('no network here')))) as typeof fetch
  try {
    const keeper = new KeptTake()
    await dictate(keeper, take('GGGG'), 'c1', engine(new Error('x')).transcribe, here)
    keeper.takeOut('c1')
    keeper.keep(take('HHHH'), 'c1')
    keeper.drop()
  } finally {
    globalThis.fetch = realFetch
    for (const [n, d] of saved) d ? Object.defineProperty(globalThis, n, d) : delete (globalThis as any)[n]
  }
  assert.deepEqual(touched, [])
  // And the module that keeps it has nothing that could write it anywhere.
  const source = read('components/take.ts')
  const kept = source.slice(source.indexOf('export class KeptTake'))
  assert.doesNotMatch(kept, /localStorage|sessionStorage|indexedDB|writeFile|FileSystem|Preferences|Keychain|fetch\(|caches\./)
})

test('the composer and the panel offer the retry beside the failure line, and let the audio go when it is not on offer', () => {
  const composer = read('chat/Composer.tsx')
  // The failure goes through dictate(): a failed upload is kept; the retry takes it out and writes it down again.
  assert.match(composer, /dictate\(kept\.current, take, where, async \(audio, id\) => \{[^]*?await stream\.finish\(\)[^]*?return transcribe\(audio, id, upload\.signal, take\.manualRetry\)\s+\}, here\)/)
  // (The time the take had left goes with it into the new try.)
  assert.match(composer, /const again = kept\.current\.takeOut\(conversationId\)\n[^\n]*\n\s+const until = retryUntil\.current\n\s+dropVoiceRetry\(auto\)\n\s+setNote\(''\)\n\s+if \(again\) void writeDown\(again, auto, until\)/)
  // Esc is the field's only while the field is hers: under another place or a sheet it is left to them.
  assert.match(composer, /if \(e\.key !== 'Escape'\) return\n(?:\s+\/\/[^\n]*\n)+\s+if \(!micActive \|\| surface\.current\?\.closest\('\[inert\]'\)\) return\n\s+e\.preventDefault\(\)/)
  // Beside the failure line only (the line the retry belongs to), with a retry and a discard, named in both languages.
  assert.match(composer, /note !== '' && note === retryNote && voice === 'idle' &&/)
  assert.match(composer, /className="dictation-retry-word" onClick=\{\(\) => retryVoice\(\)\} disabled=\{disabled\}>\n\s+\{dictationRetry\}/)
  assert.match(composer, /aria-label=\{t\('chat\.descartarDictado'\)\}[^\n]*onClick=\{discardVoice\}/)
  // Let go: another line replaces the failure, a new take starts. The line leaves with its take.
  assert.match(composer, /if \(retryNote === null \|\| note === retryNote\) return\n\s+dropVoiceRetry\(\)/)
  assert.match(composer, /\/\/ A new take replaces the one she was offered to try again\.\n\s+dropVoiceRetry\(\)/)
  // But not one that waits for the link: the new take follows it, and both are written down as one.
  assert.match(composer, /if \(waitsForLink\.current && kept\.current\.heldIn\(conversationId\)\) \{\n[^\n]*\n\s+offerVoiceRetry\(t\('chat\.dictadoAlReconectar'\), Date\.now\(\) \+ linkWaitMs, waitsForLink\.current\)/)
  assert.match(composer, /const earlier = kept\.current\.takeOut\(conversation\.current\)\n\s+dropVoiceRetry\(\)\n\s+return \(earlier && joinTakes\(earlier, take\)\) \|\| take/)
  assert.match(composer, /const line = retryLine\.current\n\s+retryLine\.current = null\n\s+if \(line !== null\) setNote\(\(current\) => \(current === line \? '' : current\)\)/)
  // She leaves the chat: what the Mac refused is let go; what she said and is not written down yet (a take that waits
  // for the link, one on its way, one still recording) is set aside for that chat, never an incognito chat's, and the
  // field takes it back when it is hers again. What the field holds is let go either way.
  assert.match(composer, /const waited = waitsForLink\.current && retryUntil\.current > Date\.now\(\) \? kept\.current\.takeOut\(conversationId\) : null/)
  assert.match(composer, /if \(incognito\) recorder\.current\?\.cancel\(\)\n\s+const said = incognito \? null : recorder\.current\?\.stop\(\) \?\? null/)
  assert.match(composer, /if \(left && viewKey && !incognito\) parkTake\(viewKey, left, until, Date\.now\(\), parkingBase\.current\)/)
  assert.match(composer, /\/\/ The audio no longer waits here: set aside for this chat, or let go\.\n\s+dropVoiceRetry\(\)/)
  assert.match(composer, /if \(!viewKey \|\| !conversationId \|\| incognito \|\| locked\) return\n\s+const back = unparkTake\(viewKey\)/)
  // Only the closing page drops everything; another place of the app or a sheet in front ends a take, written down.
  assert.match(composer, /window\.addEventListener\('pagehide', leaveVoice\)/)
  assert.equal(composer.match(/leaveVoice\(\)/g), null, 'nothing else lets what she said go')
  // The page lets go of its base: every take set aside goes with it (api/store.ts).
  const store = read('api/store.ts')
  assert.match(store, /export function detachClient\(\) \{[^}]*?client\?\.close\(\)[^}]*?client = null[^}]*?forgetPendingActions\(\)/)
  assert.match(store, /function forgetPendingActions\(\) \{[^}]*?forgetParkedTakes\(\)/)

  const quick = read('views/Quick.tsx')
  assert.match(quick, /dictate\(kept\.current, heard, cid, write, \(\) => mine === take\.current\)/)
  assert.match(quick, /quickTranscribe\(audio, cid, main\?\.id,/)
  assert.match(quick, /const again = kept\.current\.takeOut\(cid\)\n\s+setSaid\(null\)\n\s+if \(again\) void writeDown\(again, \+\+take\.current\)/)
  assert.match(quick, /note\.say === 'voiceFailed' \|\| note\.say === 'micInterrupted'\) && voice === 'idle' && kept\.current\.heldIn\(cid\) &&/)
  assert.match(quick, /onClick=\{retryVoice\}>\n\s+\{t\(partialTake \? 'chat\.transcribirLoGrabado' : 'chat\.reintentarDictado'\)\}/)
  assert.match(quick, /onClick=\{discardVoice\}>\n\s+\{t\('chat\.descartarDictado'\)\}/)
  // The panel lets it go with the line: hiding it, a new sentence, opening Faro and a new take all clear `said`.
  assert.match(quick, /if \(said\?\.say !== 'voiceFailed' && said\?\.say !== 'micInterrupted'\) kept\.current\.drop\(\)/)
  assert.match(quick, /if \(!kept\.current\.heldIn\(cid\)\) kept\.current\.drop\(\)/)

  for (const lang of ['es', 'en']) assert.match(read(`i18n/${lang}/chat.ts`), /\n  reintentarDictado: '[^']+',\n  descartarDictado: '[^']+',\n/, lang)
  for (const lang of ['es', 'en']) assert.match(read(`i18n/${lang}/chat.ts`), /\n  dictadoParcial: '[^']+',\n  transcribirLoGrabado: '[^']+',\n/, lang)
})

test('two takes said one after the other while the link was down become one, in the order she said them', () => {
  // Real takes, as the recorder hands them over: one second of a rising tone, then a second and a half of a falling one.
  const said = (seconds: number, value: (i: number) => number) => {
    const wav = new VoiceWav(16_000)
    wav.append(Float32Array.from({ length: Math.round(16_000 * seconds) }, (_, i) => value(i)))
    return wav.finish()!
  }
  const first = said(1, (i) => i / 32_000)
  const second = said(1.5, (i) => -i / 64_000)
  const bytes = (audio: string) => Uint8Array.from(atob(audio), (c) => c.charCodeAt(0))
  const whole = joinTakes(first, second)!
  assert.equal(whole.seconds, 2.5)
  const local = joinTakes(first, { ...second, manualRetry: true })!
  const keeper = new KeptTake()
  keeper.keep(local, 'chat')
  const retry = keeper.takeOut('chat')!
  assert.equal(retry.manualRetry, true, 'a locally recorded phrase must keep its scope across temporary storage')
  assert.equal(joinTakes(retry, second)?.manualRetry, true)
  const a = bytes(first.audio)
  const b = bytes(second.audio)
  const joined = bytes(whole.audio)
  // One WAV: the first take's header with the sizes of both, then the first's samples, then the second's.
  assert.equal(joined.length, a.length + b.length - 44)
  const sizes = new DataView(joined.buffer)
  assert.equal(sizes.getUint32(4, true), joined.length - 8)
  assert.equal(sizes.getUint32(40, true), joined.length - 44)
  assert.deepEqual([...joined.subarray(8, 40)], [...a.subarray(8, 40)])
  assert.deepEqual([...joined.subarray(44, a.length)], [...a.subarray(44)])
  assert.deepEqual([...joined.subarray(a.length)], [...b.subarray(44)])
  // The joined audio is plain base64, with no padding in the middle.
  assert.match(whole.audio, /^[A-Za-z0-9+/]+={0,2}$/)

  // Too long together to be sent as one, or not the same kind of audio: they are not joined.
  assert.equal(joinTakes({ ...first, seconds: MAX_TAKE_SECONDS - 1 }, second), null)
  const other = bytes(second.audio)
  other[24] = 0x40
  assert.equal(joinTakes(first, { audio: btoa(String.fromCharCode(...other)), seconds: 1.5 }), null)
  assert.equal(joinTakes(first, take()), null, 'what is not a whole WAV is left alone')
  assert.equal(joinTakes(first, { audio: 'no es base64 ñ', seconds: 1 }), null)
})

test('a take that waits for the link is set aside while its field is away, by its chat, and never past its time', async () => {
  const first = take('AAAA', 12)
  parkTake('trunk:faro', first, 10_000, 1_000)
  assert.equal(takeParked('trunk:faro'), true)
  assert.equal(takeParked('c2'), false)
  assert.equal(unparkTake('c2', 2_000), null, 'another chat has none')
  const back = unparkTake('trunk:faro', 2_000)
  assert.deepEqual(back, { take: first, until: 10_000 })
  assert.notEqual(back!.take, first, 'its own copy of what it holds')
  assert.equal(takeParked('trunk:faro'), false, 'taken back, it is no longer set aside')
  assert.equal(unparkTake('trunk:faro', 2_000), null)
  // One per chat: a later one takes the earlier one's place.
  parkTake('c1', take('BBBB', 3), 10_000, 1_000)
  parkTake('c1', take('CCCC', 4), 12_000, 1_000)
  assert.deepEqual(unparkTake('c1', 2_000), { take: take('CCCC', 4), until: 12_000 })
  // Its time passed while it was away: it is let go, not handed back.
  parkTake('c1', take('DDDD', 5), 10_000, 1_000)
  assert.equal(unparkTake('c1', 10_000), null)
  assert.equal(takeParked('c1'), false)
  // Already past its time when it is set aside: it is not kept at all.
  parkTake('c1', take('EEEE', 5), 900, 1_000)
  assert.equal(takeParked('c1'), false)
  // And with nobody to take it back, its own clock lets it go.
  parkTake('c3', take('FFFF', 5), Date.now() + 30)
  assert.equal(takeParked('c3'), true)
  await new Promise((resolve) => setTimeout(resolve, 80))
  assert.equal(takeParked('c3'), false)
  // What waits says how long it runs, for the take that will follow it.
  const keeper = new KeptTake()
  assert.equal(keeper.seconds, 0)
  keeper.keep(take('GGGG', 77), 'c1')
  assert.equal(keeper.seconds, 77)
})

test('what was set aside is for the base it was said to: leaving that base lets all of it go, and a field drawn before cannot set aside any more', () => {
  const before = takesBase()
  parkTake('trunk:faro', take('AAAA', 5), Date.now() + 60_000)
  parkTake('c1', take('BBBB', 5), Date.now() + 60_000)
  // She pairs with another base (or the Mac refuses this device): api/store.ts detachClient.
  forgetParkedTakes()
  assert.equal(takeParked('trunk:faro'), false)
  assert.equal(takeParked('c1'), false)
  assert.equal(unparkTake('trunk:faro'), null, 'the other base\'s chat of the same name gets nothing')
  assert.notEqual(takesBase(), before)
  // The field of the base before is taken down a moment later, with a take in hand: it is not set aside.
  parkTake('trunk:faro', take('CCCC', 5), Date.now() + 60_000, Date.now(), before)
  assert.equal(takeParked('trunk:faro'), false)
  // A field drawn for the new base can.
  parkTake('trunk:faro', take('DDDD', 5), Date.now() + 60_000, Date.now(), takesBase())
  assert.equal(takeParked('trunk:faro'), true)
  forgetParkedTakes()
  assert.equal(takeParked('trunk:faro'), false)
})
