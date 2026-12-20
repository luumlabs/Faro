import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement } from 'react'
import type { useScreenMedia } from '../src/components/useScreenMedia.ts'
import { installDom } from './support/dom.ts'
import { load } from './support/render.ts'

test('the floating microphone fences corrections, sends finals once in order, and drops pending work on mute', async t => {
  const dom = installDom()
  const sent: string[] = []
  const errors: string[] = []
  const stops: (() => void)[] = []
  let accept!: () => void
  let media!: ReturnType<typeof useScreenMedia>
  let event!: (payload: { key: string; partial?: string; final?: string; voice?: string }) => void
  let key = ''
  const companion = async (command: string, data?: { key: string }) => {
    if (command === 'interrupt') return new Promise<void>(resolve => stops.push(resolve))
    if (command === 'voice') {
      key = data!.key
      event({ key, voice: 'ready' })
    }
  }
  Object.assign(dom.window, { faroDesktop: {
    companion,
    onCompanionMedia: (cb: typeof event) => { event = cb; return () => {} },
  } })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const { useScreenMedia: useMedia } = await load<{ useScreenMedia: typeof useScreenMedia }>('src/components/useScreenMedia.ts', {
    'api/voice.ts': `
      export class Recorder { async start() {} cancel() {} }
      export const transcribe = () => { throw Error('no uploads expected') }, prepareDictation = () => {}
    `,
  })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    dom.remove()
  })
  function Panel() {
    media = useMedia({
      id: 'cmp_fake', guide: true, busy: true,
      onPhrase: async text => {
        sent.push(text)
        if (sent.length === 1) await new Promise<void>(resolve => { accept = resolve })
      },
      onInput() {}, interrupt() {}, onError: message => errors.push(message),
    })
    return null
  }
  await act(async () => root.render(createElement(Panel)))
  await act(async () => media.toggle())
  assert.ok(media.listening)
  await act(async () => {
    event({ key, partial: 'Open' })
    event({ key, final: 'Open the chart.' })
    event({ key, final: 'Use the first tab.' })
  })
  assert.equal(stops.length, 1)
  assert.deepEqual(sent, [])
  await act(async () => stops[0]!())
  assert.deepEqual(sent, ['Open the chart.'])
  await act(async () => accept())
  assert.deepEqual(sent, ['Open the chart.', 'Use the first tab.'])
  const previous = key
  await act(async () => event({ key, final: 'Not after mute.' }))
  await act(async () => media.mute())
  await act(async () => media.toggle())
  assert.notEqual(previous, key)
  await act(async () => {
    stops[1]!()
    event({ key: previous, final: 'Too late.' })
  })
  assert.equal(sent.length, 2)
  assert.deepEqual(errors, [])
  await act(async () => {
    for (let i = 0; i < 5; ++i) event({ key, final: 'Outdated.' })
  })
  assert.equal(media.listening, false)
  assert.equal(errors.length, 1)
  await act(async () => media.toggle())
  assert.ok(media.listening)
  await act(async () => event({ key, final: 'Fresh instruction.' }))
  await act(async () => stops[2]!())
  assert.equal(sent.length, 2, 'the old backlog is gone even after a restart')
  await act(async () => stops[3]!())
  assert.deepEqual(sent.slice(2), ['Fresh instruction.'])
})

test('a recognizer fallback keeps the same microphone and the first syllables, including a partial packet', async t => {
  const dom = installDom()
  let media!: ReturnType<typeof useScreenMedia>
  const sent: string[] = []
  const errors: string[] = []
  const uploads: Buffer[] = []
  const devices: { input: { append(samples: Float32Array): void }; stopped?: boolean }[] = []
  let event!: (payload: { key: string; voice: string }) => void
  let key = ''
  const companion = async (name: string, data?: { key: string }) => {
    if (name === 'voice') key = data!.key
    if (name === 'pcm') throw new Error('the live recognizer never became ready')
  }
  Object.assign(dom.window, { faroDesktop: {
    companion,
    onCompanionMedia: (cb: typeof event) => { event = cb; return () => {} },
  } })
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true,
    __handoff: {
      devices,
      transcribe: async (audio: string) => {
        uploads.push(Buffer.from(audio, 'base64'))
        return 'Open the chart.'
      },
    },
  })
  const { useScreenMedia: useMedia } = await load<{ useScreenMedia: typeof useScreenMedia }>('src/components/useScreenMedia.ts', {
    'api/voice.ts': `
      export class Recorder {
        constructor(_id, encode) { this.input = encode(16_000); globalThis.__handoff.devices.push(this) }
        async start() {}
        cancel() { this.stopped = true }
        get capturedSeconds() { return this.input.inputSamples / 16_000 }
      }
      export const { transcribe } = globalThis.__handoff
      export const prepareDictation = () => {}
    `,
  })
  const { createRoot } = await import('react-dom/client')
  const root = createRoot(dom.document.createElement('div') as unknown as Element)
  t.after(async () => {
    await act(async () => root.unmount())
    Reflect.deleteProperty(globalThis, '__handoff')
    dom.remove()
  })
  function Panel() {
    media = useMedia({
      id: 'cmp_fake', guide: true, busy: false, onPhrase: async text => { sent.push(text) },
      onInput() {}, interrupt() {}, onError: message => errors.push(message),
    })
    return null
  }
  await act(async () => root.render(createElement(Panel)))
  await act(async () => media.toggle())
  await act(async () => {
    devices[0]!.input.append(new Float32Array(7500).fill(0.25))
    event({ key, voice: 'fallback' })
    event({ key, voice: 'ready' })
  })
  assert.equal(devices.length, 1)
  assert.ok(media.segmented && media.listening && !devices[0]!.stopped)
  await act(async () => {
    devices[0]!.input.append(new Float32Array(5300).fill(-0.5))
    devices[0]!.input.append(new Float32Array(12800))
  })
  assert.deepEqual(errors, [])
  assert.deepEqual(sent, ['Open the chart.'])
  assert.equal(uploads.length, 1)
  const at = (sample: number) => uploads[0]!.readInt16LE(44 + sample * 2)
  assert.ok(at(0) > 8000 && at(7499) > 8000)
  assert.ok(at(7500) < -16000 && at(12799) < -16000)
  assert.equal(at(12800), 0)
  await act(async () => media.mute())
  assert.ok(devices[0]!.stopped)
  assert.equal(media.listening, false)
})
