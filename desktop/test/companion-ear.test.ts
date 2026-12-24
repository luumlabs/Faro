import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setImmediate as turn } from 'node:timers/promises'
import { Ear, type Decode, type Heard, type Reads } from '../../shared/companion-ear.ts'
import { asksToStop, atIt, nothingSaid, onlyNod, standing, yesOrNo } from '../../shared/companion-words.ts'
import { FRAME, noise, pcm, reading } from './support/made-voice.ts'

const unexpected = () => assert.fail('unexpected failure')
function listening(decode: Decode, options: { reads?: Reads; cold?: boolean; fail?: () => void } = {}) {
  const events: Heard[] = []
  const ear = new Ear({ decode, emit: event => events.push({ ...event }), fail: options.fail ?? unexpected })
  if (!options.cold) ear.ready(options.reads)
  /** Frames of a level, each with time for a recogniser that answers at once. */
  const hear = async (frames: number, rms = 1000, until?: () => boolean) => {
    for (let k = 0; k < frames; k++) {
      assert.ok(ear.push(rms ? noise(rms) : Buffer.alloc(FRAME)))
      await turn()
      if (until?.()) return k + 1
    }
    return frames
  }
  const finals = () => events.flatMap(event => 'final' in event ? [event.final] : [])
  return { ear, events, hear, finals }
}

test('PCM boundaries and buffer reuse preserve every sample including the lead-in', async () => {
  const calls: Buffer[] = []
  const { ear, events } = listening(async ({ pcm }) => { calls.push(pcm); return { text: 'audio' } })
  // Exercise all samples. Estimating energy from only even samples would miss this signal.
  const input = pcm(7 + 20 + 13, 0)
  for (let i = 7 * FRAME + 2; i < 27 * FRAME; i += 4) input.writeInt16LE(-2000, i)
  const width = 746
  for (let i = 0; i < input.length; i += width) {
    const packet = Buffer.from(input.subarray(i, i + width))
    assert.ok(ear.push(packet))
    packet.fill(0)
    await turn()
  }
  assert.ok(calls[0]!.length <= FRAME * 12, 'preview by 480 ms')
  // The last reading holds all her words and the quiet that let them be read before the pause was over.
  assert.deepEqual(calls.at(-1), input.subarray(2 * FRAME, 32 * FRAME))
  assert.deepEqual(events, [{ hearing: true }, { partial: 'audio' }, { final: 'audio' }])
  assert.equal(ear.push(Buffer.alloc(3)), false)
  assert.equal(ear.push(pcm(1)), false)
})

test('how long a pause ends a request depends on whether its sentence is finished', async () => {
  for (const [text, frames] of [['Abre el correo de Marta.', 10], ['Abre el correo de Marta', 13], ['Abre el correo de Marta y luego', 35]] as const) {
    let asked = 0
    const { hear, finals, events } = listening(async () => { asked++; return { text } })
    await hear(30)
    assert.deepEqual(finals(), [])
    assert.equal(await hear(60, 40, () => finals().length > 0), frames)
    assert.deepEqual(finals(), [text])
    // It was already read when the pause was long enough: nothing is read twice.
    assert.equal(events.filter(event => 'hearing' in event).length, 1)
    const before = asked
    await hear(40, 40)
    assert.equal(asked, before)
  }
})

test('a sentence left open goes on after she thinks, as one request', async () => {
  let said = 'Abre el correo y luego'
  const { hear, finals } = listening(async () => ({ text: said }))
  await hear(30)
  await hear(22, 40)
  assert.deepEqual(finals(), [])
  said = 'Abre el correo y luego busca la factura.'
  await hear(30)
  await hear(12, 40)
  assert.deepEqual(finals(), [said])
})

test('a noisy room ends a phrase as a quiet one does, and never begins one by itself', async () => {
  for (const room of [120, 240, 300, 360, 600]) {
    let decodes = 0
    const read = reading(() => 'Abre el correo.')
    const { hear, events, finals } = listening(take => { decodes++; return read(take) })
    await hear(6, 40) // The microphone opens before the noise reaches it.
    await hear(100, room)
    const idle = events.filter(event => !('final' in event && event.final)).length
    await hear(50, 2500)
    assert.ok(await hear(37, room, () => finals().at(-1) === 'Abre el correo.') <= 13, `RMS ${room}`)
    const sofar = decodes, told = events.length
    await hear(500, room)
    assert.equal(decodes, sofar, `RMS ${room} is not read as speech`)
    assert.equal(events.length, told)
    assert.ok(idle <= 3)
  }
})

test('words that stopped growing end a phrase when no pause can be heard', async () => {
  // A voice in the room as loud as hers.
  const { hear, finals } = listening(async () => ({ text: 'Abre el correo' }))
  const frames = await hear(120, 1000, () => finals().length > 0)
  assert.ok(frames >= 40 && frames <= 60, String(frames))
  assert.deepEqual(finals(), ['Abre el correo'])
})

test('a cough takes back what it was taken for, and a click is nothing', async () => {
  let text = 'Mm.'
  const { hear, events } = listening(async () => { const heard = { text }; text = ''; return heard })
  await hear(2)
  await hear(20, 40)
  assert.deepEqual(events, [])
  await hear(12)
  await hear(20, 40)
  assert.deepEqual(events, [{ hearing: true }, { partial: 'Mm.' }, { final: '' }])
  events.length = 0
  text = 'Eeeh…'
  await hear(12)
  text = 'Eeeh…'
  await hear(40, 40)
  assert.deepEqual(events.at(-1), { final: '' })
})

test('what she says before the recogniser is ready waits for it, in order', async () => {
  const texts = ['Abre el correo.', 'Busca la factura.']
  let calls = 0
  const { ear, hear, events, finals } = listening(async () => ({ text: texts[calls++]! }), { cold: true })
  await hear(30)
  await hear(40, 40)
  await hear(30)
  await hear(40, 40)
  assert.equal(calls, 0)
  assert.deepEqual(events, [{ hearing: true }, { hearing: true }])
  ear.ready()
  await turn()
  await turn()
  assert.deepEqual(finals(), texts)
  assert.equal(calls, 2)
})

test('a 44-second request spans bounded nonoverlapping recognitions and emits one command after silence', async () => {
  const calls: { audio: Buffer; final: boolean }[] = []
  const { ear, events, finals } = listening(async ({ pcm, final }) => {
    calls.push({ audio: pcm, final })
    return { text: ['una', 'otra', 'y otra', 'primera', 'segunda', 'última.'][calls.length - 1]! }
  })
  const push = (frames: number, value?: number) => { const packet = pcm(1, value); for (let k = 0; k < frames; k++) assert.ok(ear.push(packet)) }
  push(400, 1000)
  await turn()
  push(6, 0) // A short pause between words, not the end of the order.
  push(700, -2000)
  assert.deepEqual(finals(), [])
  push(5, 0)
  await turn()
  push(5, 0)
  assert.deepEqual(calls.map(x => x.final), [false, false, false, true, true, false])
  assert.ok(calls.every(x => x.audio.length <= 20 * 32000))
  assert.deepEqual(Buffer.concat(calls.slice(3).map(x => x.audio)),
    Buffer.concat([pcm(400), pcm(6, 0), pcm(700, -2000), pcm(5, 0)]))
  assert.deepEqual(finals(), ['primera segunda última.'])
  assert.deepEqual(events.at(-1), { final: 'primera segunda última.' })
  ear.close()
})

test('part of a long request that could not be read is never handed over as the whole of it', async () => {
  let part = 0
  const { ear, events, finals, hear } = listening(async ({ pcm, final }) => {
    if (final) return { text: ++part === 1 ? 'primero' : '' }
    // Every reading of the first part a little different, as they are while it grows.
    return { text: pcm.length < 40 * FRAME ? 'y al final no' : 'primero ' + pcm.length }
  })
  await hear(310)
  await hear(5, 40)
  await hear(20)
  await hear(5, 40)
  assert.ok(events.some(event => 'partial' in event && event.partial === 'primero y al final no'))
  await hear(20, 40)
  assert.deepEqual(finals(), ['primero y al final no'])
  // The same, with the last reading of the first part empty.
  part = 1
  await hear(310)
  await hear(5, 40)
  await hear(20)
  await hear(20, 40)
  assert.deepEqual(events.at(-1), { lost: true })
  assert.equal(finals().length, 1)
  await hear(12)
  ear.close()
})

test('an oversized request is lost, an answer without words is a failure', async () => {
  const long = listening(async () => ({ text: 'x'.repeat(8001) }))
  await long.hear(20)
  await long.hear(20, 40)
  assert.deepEqual(long.events.at(-1), { lost: true })
  assert.ok(await long.hear(1))
  let failures = 0
  const broken = listening(async () => ({}), { fail: () => { failures++ } })
  for (let k = 0; k < 12; k++) broken.ear.push(noise(1000))
  await turn()
  assert.equal(failures, 1)
  assert.equal(broken.ear.push(pcm(1)), false)
})

test('a recogniser that hears as she speaks gives its last word at the end, one that takes whole phrases is asked once', async () => {
  const live: boolean[] = []
  const first = listening(async ({ final }) => { live.push(final); return { text: final ? 'Abre el correo.' : 'Abre el' } }, { reads: 'live' })
  await first.hear(30)
  await first.hear(36, 40)
  assert.deepEqual(first.finals(), ['Abre el correo.'])
  assert.deepEqual([live.filter(Boolean).length, live.at(-1)], [1, true])
  let asked = 0
  const whole = listening(async () => { asked++; return { text: 'Abre el correo.' } }, { reads: 'whole' })
  await whole.hear(60)
  assert.equal(asked, 0)
  assert.equal(await whole.hear(20, 40, () => whole.finals().length > 0), 10)
  assert.equal(asked, 1)
})

test('she can say herself that it is all, without a pause, and the next phrase begins clean', async () => {
  const { ear, hear, finals } = listening(reading(() => 'envía el correo ahora'))
  assert.ok(!ear.done(), 'nothing was being said')
  await hear(2, 2400)
  assert.ok(!ear.done(), 'a click is not a phrase')
  await hear(30, 2400)
  assert.deepEqual(finals(), [])
  assert.ok(ear.done())
  await turn()
  assert.deepEqual(finals(), ['envía el correo ahora'])
  await hear(40, 0)
  assert.equal(finals().length, 1)
})

test('a delayed answer after closing is silent', async () => {
  const waiting: Array<{ resolve: (value: { text: string }) => void; reject: (error: Error) => void }> = []
  const { ear, events } = listening(() => new Promise((resolve, reject) => { waiting.push({ resolve, reject }) }))
  for (let k = 0; k < 14; k++) ear.push(noise(1000))
  ear.close()
  waiting[0]!.reject(new Error('late'))
  await turn()
  assert.deepEqual(events, [{ hearing: true }])
})

test('words say whether a sentence is finished, whether anything was said, and whether they only go along', () => {
  for (const text of ['Abre el correo de Marta y', 'abre el', 'Abre el.', 'open the', 'Primero el correo,', 'Open it and then', 'turn it on', 'Abre el… eh', 'Es para']) assert.equal(standing(text), 'open', text)
  for (const text of ['Abre el correo de Marta.', '¿Qué es esto?', 'turn it on.', '¿Para qué es?', 'Sigue tú.', 'Dáselo a él.', 'Para.', 'Where is it from?']) assert.equal(standing(text), 'whole', text)
  for (const text of ['Abre el correo de Marta', 'Enséñame dónde', 'si', 'ábrelo']) assert.equal(standing(text), undefined, text)
  for (const text of ['Mm.', 'eeeh', 'Uh…', '…', '']) assert.ok(nothingSaid(text), text)
  for (const text of ['Ajá.', 'Vale, Faro.', 'Sí, sí', 'uh-huh', 'Perfecto.', 'sigue']) assert.ok(onlyNod(text), text)
  for (const text of ['Para.', '¡Para, para!', 'Faro, para.', 'Para, por favor', '¡No, no, para ya!', 'Vale, para.', 'Espera, para', 'stop it', 'OK, stop', 'Déjalo.', 'Nada, déjalo']) assert.ok(asksToStop(text), text)
  for (const text of ['No, la otra', 'Para abrir el correo', 'Para ahora', 'Para nada', 'No pares', 'Don’t stop', 'stop the music in the other window', 'Cancela la cita', 'Sí, pero la otra']) {
    assert.ok(!onlyNod(text) && !asksToStop(text) && !nothingSaid(text), text)
  }
  assert.ok(asksToStop('Para, por favor', true) && !asksToStop('No, déjalo', true), 'with nothing under way')
  for (const text of ['Vale.', 'A ver…', 'Sí, un momento', 'Ya lo veo, gracias', 'I see it']) assert.ok(atIt(text), text)
  for (const text of ['No lo veo', 'Hazlo', 'Sigue', 'Ya', 'Listo', 'Vale, ¿y ahora?']) assert.ok(!atIt(text), text)
})

test('a yes or a no is all of what she says, in her words or in those of what she is asked', () => {
  const answers = (asked: string[], expected: ReturnType<typeof yesOrNo>, ...said: string[]) => { for (const text of said) assert.equal(yesOrNo(text, asked), expected, text) }
  answers([], true, 'Sí.', 'Claro que sí', 'Vale, sí, adelante', 'Venga, dale', 'Sí, por favor', 'Hazlo ya', 'Ahora sí', 'Oye, Faro, sí', 'Perfecto, gracias', 'Está bien', 'Puedes', 'Claro que puedes', 'Yes, please.', 'Sure, go ahead', 'Yes, you may', 'Sounds good')
  answers([], false, 'No, gracias.', 'Ahora no', 'Mejor no', 'Claro que no', 'Para nada', 'No lo hagas', 'Déjalo', 'Nada, déjalo', 'No, no puedes', 'Prefiero que no', 'Not now', 'Don’t', 'No, don\'t do it', 'Never mind')
  answers([], undefined, 'Gracias', '¿Sí?', 'Vale, no', 'No, está bien', 'Envíalo', 'Sí, y abre el correo', 'No entiendo', 'Para', 'Por favor', '')

  const mail = ['Enviar el correo a Marta', 'Sí, envíalo'], close = ['Cerrar la ventana en Safari', 'Sí, hazlo'], english = ['Send the email to Marta', 'Yes, send it']
  answers(mail, true, 'Sí, envíalo.', 'Envíalo', 'Vale, mándaselo ya', 'Perfecto, mándalo', 'Sí, puedes enviarlo')
  answers(mail, false, 'No lo envíes', 'No, no se lo mandes')
  answers(mail, undefined, 'Sí, mándalo a Luis', 'Sí, pero cambia el saludo', 'Guárdalo', '¿Envíalo?')
  answers(close, true, 'Ciérrala', 'Sí, ciérrala')
  answers(close, false, 'No la cierres')
  answers(english, true, 'Send it, please', 'OK, send it', 'You can send it')
  answers(english, false, 'No, don’t send it')
  answers(['Pagar 12 €', 'Sí, págalo'], false, 'No lo pagues')
  answers(['Mover tres archivos', 'Sí, hazlo'], true, 'Muévelos')
  // The same words would be to do it and to leave it.
  answers(['Cancelar la cita', 'Sí, hazlo'], undefined, 'Cancélalo')
  answers(['Cancelar la cita', 'Sí, hazlo'], true, 'Sí, cancélala')
  answers(['…', ''], undefined, 'Luis', '')

  answers(mail, 'wait', 'Espera.', 'Un momento, por favor', 'Vale, un segundo', 'No, espera', 'A ver…', 'Ajá', 'Hold on')
  answers(mail, true, 'A ver… sí')
  answers(mail, false, 'Espera, no')
})

test('out loud a yes says that it is one: a «vale» may be to somebody else in the room', () => {
  const mail = ['Enviar el correo a Marta', 'Sí, envíalo']
  const answers = (expected: ReturnType<typeof yesOrNo>, ...said: string[]) => { for (const text of said) assert.equal(yesOrNo(text, mail, true), expected, text) }
  answers(true, 'Sí.', 'Sip', 'Que sí', 'Claro que sí', 'Puedes', 'Claro que puedes', 'Dale', 'Adelante', 'Hazlo ya', 'Procede', 'Confirmo', 'Yes, please.', 'Go ahead', 'You can', 'Do it', 'Proceed')
  answers(true, 'Envíalo', 'Vale, mándaselo ya', 'Vale, sí', 'Sí, perfecto', 'Venga, dale', 'OK, go ahead', 'A ver… sí')
  answers('wait', 'Vale.', 'Vale, vale', 'Ok', 'Venga', 'Perfecto, gracias', 'Muy bien', 'Claro', 'De acuerdo', 'Exacto', 'Sigue', 'Sounds good, thanks', 'Sure', 'Ajá, vale')
  answers(false, 'No', 'No lo envíes', 'Déjalo', 'Mejor no', 'Not now')
  answers(undefined, 'Sí, pero cambia el saludo', 'Vale, y luego llama a Luis')
})
