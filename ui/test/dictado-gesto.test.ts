import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, useState } from 'react'
import { FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { load } from './support/render.ts'
import type { DictationTake } from '../src/components/useDictationButton.ts'

/*
 * The microphone button's gesture (components/useDictationButton.ts) on its own, with a take that only notes what is
 * asked of it. In the apps a press starts the take at once, also a touch; in a browser a touch starts it on release.
 * A tap leaves the take on. A hold (450 ms) is push-to-talk: letting go ends the take, whatever it heard, after it
 * lingers 180 ms for her last word; the microphone is never left open behind it. Only a brush that slides off or that
 * the system takes back discards its take.
 */

type Phase = 'idle' | 'opening' | 'recording' | 'transcribing'

async function button(platform: 'web' | 'mobile' | 'desktop' | 'linux') {
  const dom = installDom()
  Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })
  const { useDictationButton } = await load<{ useDictationButton: (voice: Phase, take: DictationTake, scope?: string) => { region: object; button: object } }>(
    'src/components/useDictationButton.ts', { 'api/platform.ts': `export const platform = '${platform}'` })
  const asked: string[] = []
  const take = { phase: (_: Phase) => {} }
  function Mic() {
    const [voice, setVoice] = useState<Phase>('idle')
    take.phase = setVoice
    const mic = useDictationButton(voice, {
      start: () => { asked.push('start'); setVoice('opening') },
      finish: (linger) => { asked.push(linger ? `finish ${linger}` : 'finish'); setVoice('idle') },
      cancel: () => { asked.push('cancel'); setVoice('idle') },
      wake: () => { asked.push('wake') },
    }, 'chat')
    return createElement('form', mic.region, createElement('button', { type: 'button', 'data-phase': voice, ...mic.button }))
  }
  const { createRoot } = await import('react-dom/client')
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  await act(async () => root.render(createElement(Mic)))
  const mic = host.querySelector('button')!
  const fire = (type: string, at: number, init: EventInit = {}) =>
    act(async () => { mic.dispatchEvent(new FakeEvent(type, { bubbles: true, pointerId: 3, pointerType: 'touch', timeStamp: at, ...init })) })
  return {
    asked,
    take,
    fire,
    phase: () => mic.getAttribute('data-phase'),
    /** What the take was asked since the last look (the engine's wake-ups apart). */
    since: () => asked.splice(0).filter((a) => a !== 'wake'),
    set: (phase: Phase) => act(async () => { take.phase(phase) }),
    async close() {
      await act(async () => root.unmount())
      dom.remove()
    },
  }
}

test('in the apps a touch opens the microphone at once; in a browser it waits for the release', async () => {
  for (const platform of ['mobile', 'desktop', 'linux'] as const) {
    const b = await button(platform)
    try {
      await b.fire('pointerdown', 1000)
      assert.deepEqual(b.since(), ['start'], platform)
      assert.equal(b.phase(), 'opening', `${platform}: the opening state shows at the touch`)
      await b.fire('pointerup', 1040)
      assert.deepEqual(b.since(), [], `${platform}: a tap leaves the take on`)
    } finally {
      await b.close()
    }
  }
  const web = await button('web')
  try {
    await web.fire('pointerdown', 1000)
    assert.deepEqual(web.since(), [], 'a browser grants audio only to a release')
    await web.fire('pointerup', 1040)
    assert.deepEqual(web.since(), ['start'])
    // A mouse is no touch: it starts at once in a browser too.
    await web.set('idle')
    await web.fire('pointerdown', 2000, { pointerType: 'mouse' })
    assert.deepEqual(web.since(), ['start'])
  } finally {
    await web.close()
  }
})

test('a browser touch that is released without activation starts on the same gesture’s click', async () => {
  const saved = Object.getOwnPropertyDescriptor(navigator, 'userActivation')
  const activation = { isActive: false }
  Object.defineProperty(navigator, 'userActivation', { configurable: true, value: activation })
  const web = await button('web')
  try {
    await web.fire('pointerdown', 1000)
    await web.fire('pointerup', 1030)
    assert.deepEqual(web.since(), [], 'a release without activation waits')
    activation.isActive = true
    await web.fire('click', 1035, { detail: 1 })
    assert.deepEqual(web.since(), ['start'])
  } finally {
    await web.close()
    if (saved) Object.defineProperty(navigator, 'userActivation', saved)
    else Reflect.deleteProperty(navigator, 'userActivation')
  }
})

test('a tap leaves the take on; letting go of a hold ends it, whatever it heard, and never leaves the microphone open', async () => {
  const b = await button('mobile')
  try {
    // A tap while the microphone is still opening: the take stays on.
    await b.fire('pointerdown', 1000)
    await b.fire('pointerup', 1080)
    assert.deepEqual(b.since(), ['start'])
    assert.equal(b.phase(), 'opening')
    await b.set('idle')

    // A hold let go while the microphone still opens: the take ends there (it heard nothing, and says so). It does
    // not open afterwards behind a release she meant as the end.
    await b.fire('pointerdown', 2000)
    await b.fire('pointerup', 2600)
    assert.deepEqual(b.since(), ['start', 'finish 180'])
    assert.equal(b.phase(), 'idle')

    // A hold that records: letting go ends it once it has lingered for her last word, however short it was.
    await b.fire('pointerdown', 4000)
    await b.set('recording')
    await b.fire('pointerup', 4450)
    assert.deepEqual(b.since(), ['start', 'finish 180'])

    // A press just short of a hold is a tap, however long the take has run: it stays on, and the next press ends it
    // at once, with no lingering (she had finished speaking before she reached for the button).
    await b.fire('pointerdown', 7000)
    await b.set('recording')
    await b.fire('pointerup', 7449)
    assert.deepEqual(b.since(), ['start'])
    assert.equal(b.phase(), 'recording')
    await b.fire('pointerdown', 7500)
    await b.fire('pointerup', 7540)
    assert.deepEqual(b.since(), ['finish'])
    // Also when that second press is a long one.
    await b.fire('pointerdown', 8000)
    await b.fire('pointerup', 8040)
    await b.set('recording')
    await b.fire('pointerdown', 9000)
    await b.fire('pointerup', 9900)
    assert.deepEqual(b.since(), ['start', 'finish'])
  } finally {
    await b.close()
  }
})

test('while the microphone opens, a second tap soon after the first does nothing; a later one cancels', async () => {
  const b = await button('mobile')
  try {
    await b.fire('pointerdown', 1000)
    await b.fire('pointerup', 1050)
    await b.fire('pointerdown', 1300)
    await b.fire('pointerup', 1340)
    assert.deepEqual(b.since(), ['start'], 'the second half of a double tap is not a cancel')
    assert.equal(b.phase(), 'opening')
    await b.fire('pointerdown', 1800)
    await b.fire('pointerup', 1840)
    assert.deepEqual(b.since(), ['cancel'])
    // Once it records, any press finishes it.
    await b.fire('pointerdown', 2000)
    await b.set('recording')
    await b.fire('pointerup', 2050)
    await b.fire('pointerdown', 2100)
    await b.fire('pointerup', 2120)
    assert.deepEqual(b.since(), ['start', 'finish'])
  } finally {
    await b.close()
  }
})

test('a brush that slides off or that the system takes back discards its take; a hold keeps it wherever the finger drifts, and ends when the system takes it', async () => {
  const b = await button('mobile')
  try {
    for (const [end, init] of [['pointercancel', {}], ['lostpointercapture', {}], ['pointermove', { clientX: 160 }]] as const) {
      await b.fire('pointerdown', 1000)
      await b.fire(end, 1100, init)
      assert.deepEqual(b.since(), ['start', 'cancel'], `${end} within 450 ms`)
      await b.fire('pointerup', 1120, init)
      assert.deepEqual(b.since(), [], `${end}: the release after it starts nothing`)
    }
    // The system takes a hold away (a call, a sheet of its own): the take ends as a release would end it, written
    // down, and the microphone is not left on.
    for (const end of ['pointercancel', 'lostpointercapture'] as const) {
      await b.fire('pointerdown', 2000)
      await b.set('recording')
      await b.fire(end, 2500)
      assert.deepEqual(b.since(), ['start', 'finish 180'], end)
      await b.fire('pointerup', 2520)
      assert.deepEqual(b.since(), [], `${end}: nothing more on the release`)
    }
    // A hold whose finger drifts off the button keeps its take; the release ends it, wherever it comes.
    await b.fire('pointerdown', 3000)
    await b.set('recording')
    await b.fire('pointermove', 3500, { clientX: 160 })
    assert.deepEqual(b.since(), ['start'])
    assert.equal(b.phase(), 'recording')
    await b.fire('pointerup', 3600, { clientX: 160 })
    assert.deepEqual(b.since(), ['finish 180'])
    // A small slip while pressing is no slide.
    await b.fire('pointerdown', 5000)
    await b.fire('pointermove', 5050, { clientX: 10 })
    await b.fire('pointerup', 5080)
    assert.deepEqual(b.since(), ['start'])
    assert.equal(b.phase(), 'opening')
  } finally {
    await b.close()
  }
})

test('every release lets the audio engine resume, also a touchend and a compatibility click', async () => {
  const b = await button('mobile')
  try {
    await b.fire('pointerdown', 1000)
    await b.fire('pointerup', 1040)
    await b.fire('touchend', 1041)
    await b.fire('click', 1042, { detail: 1 })
    assert.deepEqual(b.asked, ['start', 'wake', 'wake', 'wake'])
  } finally {
    await b.close()
  }
})

test('the keyboard starts, cancels while the microphone opens, and finishes', async () => {
  const b = await button('desktop')
  try {
    const key = (at: number) => b.fire('click', at, { detail: 0, pointerType: '' })
    await key(1000)
    await key(1100)
    await key(1200)
    await b.set('recording')
    await key(1300)
    assert.deepEqual(b.since(), ['start', 'cancel', 'start', 'finish'])
  } finally {
    await b.close()
  }
})
