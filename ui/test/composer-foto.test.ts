import test from 'node:test'
import assert from 'node:assert/strict'
import { act, createElement, type ElementType } from 'react'
import { FakeElement, FakeEvent, installDom, type EventInit } from './support/dom.ts'
import { typeInto, valueOf, withFields } from './support/fields.ts'
import { load } from './support/render.ts'

/*
 * A picture she picks, in the field (chat/Composer.tsx), with the real composer in a page:
 *  - it has its place at once, the light going round it, while it is made lighter (chat/light-picture.ts);
 *  - ready, it shows and leaves for the Mac ahead of her words (api/ahead.ts), once; there, it takes its colours;
 *  - «Enviar» pressed before it is ready is kept, and her words leave with it, never without it;
 *  - taken out, left behind with its chat, or gone with the field, nothing of it waits on the Mac;
 *  - handed to her message it is the message's; back in the field after a send that did not go, it is not sent again;
 *  - her message leaves once, however her taps fall around the moment a picture is ready, and a tap that was kept is
 *    served when there is somewhere to send it; a message that comes back to a field that is no longer there leaves
 *    nothing waiting on the Mac.
 * Making it lighter and the way to the Mac are stand-ins the test ends by hand. Invented data only.
 */

type Light = { mime: string; data: string; bytes: number; preview: string }
type Reading = { file: File; mime: string; land: (light: Light) => void; fail: () => void }
type Ride = ReturnType<typeof ride>

/** A picture on its way to the Mac, as the field sees it: the test says how it goes. */
function ride() {
  let state: 'going' | 'there' | 'apart' = 'going'
  const listeners = new Set<() => void>()
  const r = {
    dropped: 0,
    state: () => state,
    subscribe: (listener: () => void) => {
      listeners.add(listener)
      return () => void listeners.delete(listener)
    },
    settled: Promise.resolve(),
    name: () => (state === 'there' ? 'pic_x' : undefined),
    drop: () => {
      r.dropped++
      r.set('apart')
    },
    spent: () => {},
    set: (next: 'going' | 'there' | 'apart') => {
      state = next
      for (const tell of [...listeners]) tell()
    },
  }
  return r
}

const dom = installDom()
withFields(dom)
Object.assign(dom.window, { setTimeout, clearTimeout })
Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, location: new URL('http://localhost/') })
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: () => null, setItem: () => {}, removeItem: () => {} } })

/** What the stand-ins read: her link, the client, and what the test hears of each picture. */
const world = {
  store: { conn: 'online' as 'online' | 'offline', codes: {} },
  client: { request: async () => ({}) } as object,
  takes: true,
  readings: [] as Reading[],
  sent: [] as { client: unknown; conversationId: string; picture: unknown; ride: Ride }[],
}
Object.assign(globalThis, { __foto: world })

const { createRoot } = await import('react-dom/client')
const { Composer } = await load<{ Composer: ElementType }>('src/chat/Composer.tsx', {
  'api/platform.ts': "export const mobileLayout = true, platform = 'mobile', haptic = async () => {}, openExternal = async () => {}",
  'api/store.ts': 'export const getState = () => globalThis.__foto.store, useStore = pick => pick(getState()), api = () => globalThis.__foto.client',
  'api/voice.ts': 'export class Recorder { async start() {} cancel() {} } export const stopSpeaking = () => {}, transcribe = () => {}',
  'chat/light-picture.ts': `
    export const fileBase64 = async () => 'QUJD'
    export const lighten = (file, mime) => new Promise((land, fail) => globalThis.__foto.readings.push({ file, mime, land, fail }))
  `,
  'api/ahead.ts': `
    export const takesAhead = (client) => !!client && globalThis.__foto.takes
    export const sendAhead = (client, conversationId, picture) => {
      const ride = globalThis.__foto.ride()
      globalThis.__foto.sent.push({ client, conversationId, picture, ride })
      return ride
    }
  `,
})
Object.assign(world, { ride })

const light = (name: string): Light => ({ mime: 'image/jpeg', data: `DATA-${name}`, bytes: 3, preview: `data:image/jpeg;base64,${name}` })
const jpeg = (name: string) => new File(['abc'], `${name}.jpg`, { type: 'image/jpeg' })

/** A composer on a page of its own, and the hands to use it. */
async function page() {
  Object.assign(world, { store: { conn: 'online', codes: {} }, client: { request: async () => ({}) }, takes: true, readings: [], sent: [] })
  const host = dom.document.createElement('div')
  dom.document.body.appendChild(host)
  const root = createRoot(host as unknown as Element)
  const sends: { payload: any; end: (ok: boolean) => void }[] = []
  let answer: boolean | undefined = true
  /** `view`: the field she writes in (her trunk keeps one while the conversation under it changes). */
  const show = (where: string | undefined, view = where) =>
    act(async () =>
      root.render(
        createElement(Composer, {
          viewKey: view,
          conversationId: where,
          incognito: false,
          agentName: 'Faro',
          running: false,
          locked: false,
          onSend: (payload: unknown) => (answer === undefined ? new Promise<boolean>((end) => sends.push({ payload, end })) : (sends.push({ payload, end: () => {} }), Promise.resolve(answer))),
          onStop() {},
        }),
      ),
    )
  const fire = async (el: FakeElement, name: string, args: EventInit = {}) => {
    await act(async () => el.dispatchEvent(new FakeEvent(name, { bubbles: true, ...args })))
  }
  const picker = () => host.querySelector('input[type="file"]') as FakeElement & { files?: File[]; value?: string }
  return {
    host,
    sends,
    show,
    /** How `onSend` answers: at once, or (undefined) when the test ends it. */
    answers: (ok: boolean | undefined) => void (answer = ok),
    choose: async (...files: File[]) => {
      const el = picker()
      Object.assign(el, { files, value: files[0]?.name ?? '' })
      await fire(el, 'change')
    },
    write: (text: string) => act(async () => typeInto(host.querySelector('textarea')!, text)),
    words: () => valueOf(host.querySelector('textarea')!),
    press: () => fire(host.querySelector('form')!, 'submit'),
    /** Her tap as it falls in the app: whenever, not when React has finished with what came before. */
    tap: () => void host.querySelector('form')!.dispatchEvent(new FakeEvent('submit', { bubbles: true })),
    tiles: () => host.querySelectorAll('.attached-pic'),
    button: () => host.querySelector('.round.send'),
    click: (el: FakeElement) => fire(el, 'click'),
    /** Something the test ends by hand, heard by React. */
    after: (f: () => void) =>
      act(async () => {
        f()
        await new Promise((r) => setImmediate(r))
      }),
    close: async () => {
      await act(async () => root.unmount())
      dom.document.body.removeChild(host)
    },
  }
}

test('a picture has its place at once; read, it shows and leaves for the Mac, once; there, it takes its colours', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.choose(jpeg('playa'))
    // Before a byte of it is read: its place, the light going round it, and something to send.
    assert.equal(p.tiles().length, 1)
    const place = p.tiles()[0]!
    assert.equal(place.getAttribute('data-way'), 'reading')
    assert.ok(place.querySelector('.pic-way'), 'the light goes round it')
    assert.equal(!!place.querySelector('img'), false)
    assert.ok(p.button(), '«Enviar» is there as soon as she has picked it')
    assert.deepEqual([world.readings.length, world.readings[0]!.mime, world.sent.length], [1, 'image/jpeg', 0])

    await p.after(() => world.readings[0]!.land(light('playa')))
    assert.equal(p.tiles().length, 1, 'the same place, not another')
    const tile = p.tiles()[0]!
    assert.equal(tile.querySelector('img')?.getAttribute('src'), 'data:image/jpeg;base64,playa')
    // It left for the Mac of this chat, with its bytes and what they are, and nothing else.
    assert.equal(world.sent.length, 1)
    assert.equal(world.sent[0]!.client, world.client)
    assert.equal(world.sent[0]!.conversationId, 'chat-a')
    assert.deepEqual(world.sent[0]!.picture, { mime: 'image/jpeg', data: 'DATA-playa' })
    assert.equal(tile.getAttribute('data-way'), 'going')
    assert.equal(tile.getAttribute('aria-busy'), 'true')
    assert.ok(tile.querySelector('.pic-way'))

    await p.after(() => world.sent[0]!.ride.set('there'))
    assert.equal(p.tiles()[0]!.getAttribute('data-way'), 'there')
    assert.equal(p.tiles()[0]!.getAttribute('aria-busy'), null)
    assert.equal(!!p.tiles()[0]!.querySelector('.pic-way'), false, 'the light rests once the Mac has it')

    // Drawn again, written under, the link confirmed again: it does not leave twice.
    await p.write('¿Qué ves?')
    await p.show('chat-a')
    assert.equal(world.sent.length, 1)
    assert.equal(world.sent[0]!.ride.dropped, 0)

    // One that could not be drawn small has its place all the same.
    await p.choose(jpeg('rara'))
    await p.after(() => world.readings[1]!.land({ ...light('rara'), preview: '' }))
    assert.equal(p.tiles().length, 2)
    assert.equal(!!p.tiles()[1]!.querySelector('img'), false)
    assert.ok(p.tiles()[1]!.querySelector('.attached-none'))
    assert.equal(world.sent.length, 2)
  } finally {
    await p.close()
  }
})

test('«Enviar» pressed while it is still read: the button stays pressed, and her words leave with it the moment it is ready', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.write('Mira esto')
    await p.choose(jpeg('uno'), jpeg('dos'))
    assert.equal(p.tiles().length, 2)
    await p.press()
    assert.equal(p.sends.length, 0, 'not without her pictures')
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true', 'it took her tap')
    assert.equal(p.words(), 'Mira esto')
    // One is ready: still not hers to send without the other.
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.equal(p.sends.length, 0)
    await p.press()
    assert.equal(p.sends.length, 0, 'pressed again, it is still one message')

    await p.after(() => world.readings[1]!.land(light('dos')))
    assert.equal(p.sends.length, 1, 'once')
    const { payload } = p.sends[0]!
    assert.equal(payload.text, 'Mira esto')
    assert.deepEqual(payload.images.map((i: any) => [i.mime, i.data, i.preview]), [
      ['image/jpeg', 'DATA-uno', 'data:image/jpeg;base64,uno'],
      ['image/jpeg', 'DATA-dos', 'data:image/jpeg;base64,dos'],
    ])
    // Each goes with how it is doing on its way: the message names it, or waits for it (api/store.ts).
    assert.deepEqual(payload.images.map((i: any) => i.ahead), world.sent.map((s) => s.ride))
    assert.equal(world.sent.length, 2)
    assert.equal(p.tiles().length, 0, 'the field is hers again')
    assert.equal(p.words(), '')
    assert.equal(!!p.button(), false)
  } finally {
    await p.close()
  }
})

test('one that cannot be read leaves its place and says so, and words she had asked to send do not leave without it', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.write('La factura')
    await p.choose(jpeg('factura'))
    await p.press()
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true')
    await p.after(() => world.readings[0]!.fail())
    assert.equal(p.tiles().length, 0)
    assert.ok(p.host.querySelector('.composer-note')?.textContent)
    assert.equal(p.sends.length, 0, 'her words wait for her')
    assert.equal(p.words(), 'La factura')
    assert.equal(p.button()?.getAttribute('aria-busy'), null)
    // And they are still hers to send, as they are.
    await p.press()
    assert.equal(p.sends.length, 1)
    assert.deepEqual(p.sends[0]!.payload.images, [])
  } finally {
    await p.close()
  }
})

test('she takes it out: it stops, and nothing of it waits on the Mac', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.choose(jpeg('uno'), jpeg('dos'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    await p.after(() => world.readings[1]!.land(light('dos')))
    await p.after(() => world.sent[1]!.ride.set('there'))
    assert.equal(p.tiles().length, 2)
    // The one still crossing, then the one the Mac already has.
    await p.click(p.tiles()[0]!.querySelector('button')!)
    assert.deepEqual(world.sent.map((s) => s.ride.dropped), [1, 0])
    assert.equal(p.tiles().length, 1)
    assert.equal(p.tiles()[0]!.querySelector('img')?.getAttribute('src'), 'data:image/jpeg;base64,dos')
    await p.click(p.tiles()[0]!.querySelector('button')!)
    assert.deepEqual(world.sent.map((s) => s.ride.dropped), [1, 1])
    assert.equal(p.tiles().length, 0)
    assert.equal(world.sent.length, 2, 'and none leaves again')
    assert.equal(!!p.button(), false, 'nothing left to send')
  } finally {
    await p.close()
  }
})

test('she leaves the chat: what had left for it is let go of, and one read late never lands in the next', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.choose(jpeg('uno'), jpeg('dos'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    await p.press()
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true')
    assert.equal(world.sent.length, 1)
    await p.show('chat-b')
    assert.equal(world.sent[0]!.ride.dropped, 1)
    assert.equal(p.tiles().length, 0)
    await p.after(() => world.readings[1]!.land(light('dos')))
    assert.equal(p.tiles().length, 0, 'not in another chat')
    assert.equal(world.sent.length, 1, 'and not sent to its Mac under another name')
    assert.equal(p.sends.length, 0, 'what she pressed there is not sent from here')
    assert.equal(!!p.button(), false)
  } finally {
    await p.close()
  }
})

test('«Enviar» pressed in one chat is not pressed in the next: what she had half written there waits for her', async () => {
  // Her drafts on a disk of this test's own: what she wrote in the other chat is there when she comes back to it.
  const kept = new Map<string, string>()
  const none = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
  const disk = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: disk })
  const p = await page()
  try {
    await p.show('chat-y')
    await p.write('A medias, para luego')
    await p.show('chat-x')
    await p.choose(jpeg('uno'))
    await p.press()
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true')
    await p.show('chat-y')
    assert.equal(p.words(), 'A medias, para luego')
    assert.equal(p.sends.length, 0, 'her tap there sends nothing from here')
    assert.equal(p.button()?.getAttribute('aria-busy') ?? null, null, 'and the button here was not pressed')
    // The picture of the other chat, read late, changes nothing here.
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.equal(p.sends.length, 0)
    assert.equal(p.words(), 'A medias, para luego')
    assert.equal(p.tiles().length, 0)
  } finally {
    await p.close()
    Object.defineProperty(globalThis, 'localStorage', none)
  }
})

test('the way to the Mac comes back as she changes chat: the picture she left behind does not leave for the next', async () => {
  const p = await page()
  try {
    world.store.conn = 'offline'
    await p.show('chat-a')
    await p.choose(jpeg('uno'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.equal(p.tiles().length, 1)
    assert.equal(world.sent.length, 0, 'no way to the Mac yet')
    world.store.conn = 'online'
    await p.show('chat-b')
    assert.equal(p.tiles().length, 0)
    assert.equal(world.sent.length, 0, 'not to the chat she went to')
  } finally {
    await p.close()
  }
})

test('her words are routed to another conversation under the same field: what she attached stays, and what is still read lands', async () => {
  const p = await page()
  try {
    await p.show('rama-a', 'tronco')
    await p.choose(jpeg('uno'), jpeg('dos'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.deepEqual(world.sent.map((s) => s.conversationId), ['rama-a'])
    // The Mac files her last words under another branch while the second picture is still being read.
    await p.show('rama-b', 'tronco')
    assert.equal(p.tiles().length, 2)
    assert.equal(world.sent[0]!.ride.dropped, 0, 'the one that left stays where it is: the same Mac has it')
    assert.equal(world.sent.length, 1, 'and does not leave again')
    await p.after(() => world.readings[1]!.land(light('dos')))
    assert.deepEqual(p.tiles().map((el) => el.querySelector('img')?.getAttribute('src')?.slice(-3)), ['uno', 'dos'])
    assert.deepEqual(world.sent.map((s) => s.conversationId), ['rama-a', 'rama-b'], 'the late one leaves for where her words go now')
  } finally {
    await p.close()
  }
})

test('the field goes away: nothing of its pictures waits on the Mac', async () => {
  const p = await page()
  await p.show('chat-a')
  await p.choose(jpeg('uno'), jpeg('dos'))
  await p.after(() => world.readings[0]!.land(light('uno')))
  await p.after(() => world.readings[1]!.land(light('dos')))
  await p.after(() => world.sent[0]!.ride.set('there'))
  await p.close()
  assert.deepEqual(world.sent.map((s) => s.ride.dropped), [1, 1])
})

test('with no way to the Mac it waits in the field as it always did, and leaves when the way is back', async () => {
  const p = await page()
  try {
    world.store.conn = 'offline'
    await p.show('chat-a')
    await p.choose(jpeg('uno'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.equal(world.sent.length, 0)
    assert.equal(p.tiles()[0]!.getAttribute('data-way'), null, 'simply shown')
    assert.equal(!!p.tiles()[0]!.querySelector('.pic-way'), false)
    world.store.conn = 'online'
    await p.show('chat-a')
    assert.equal(world.sent.length, 1)
    assert.equal(p.tiles()[0]!.getAttribute('data-way'), 'going')

    // A Mac from before this door: nothing is tried, and it goes inside her message.
    world.takes = false
    await p.choose(jpeg('dos'))
    await p.after(() => world.readings[1]!.land(light('dos')))
    assert.equal(world.sent.length, 1)
    assert.equal(p.tiles()[1]!.getAttribute('data-way'), null)
    await p.press()
    assert.deepEqual(p.sends[0]!.payload.images.map((i: any) => [i.data, i.ahead]), [['DATA-uno', world.sent[0]!.ride], ['DATA-dos', undefined]])
  } finally {
    await p.close()
  }
})

test('handed to her message it is the message\'s: the field leaving does not stop it, and once the message is done nothing of it is left waiting', async () => {
  const p = await page()
  await p.show('chat-a')
  await p.choose(jpeg('uno'))
  await p.after(() => world.readings[0]!.land(light('uno')))
  p.answers(undefined)
  await p.press()
  assert.equal(p.sends.length, 1)
  const going = world.sent[0]!.ride
  assert.equal(p.sends[0]!.payload.images[0].ahead, going)
  // She goes to another chat while her message waits for the picture: the picture goes on.
  await p.show('chat-b')
  assert.equal(going.dropped, 0)
  // The message is done (taken by the Mac, or left in its bubble with its pictures whole): let go of. One the Mac
  // took with the message has nothing left there, and is not asked for (api/ahead.ts `spent`).
  await p.after(() => p.sends[0]!.end(true))
  assert.equal(going.dropped, 1)
  await p.close()
  assert.equal(going.dropped, 1)
})

test('a send that comes back to the field brings its pictures as they are doing: the one the Mac has is not sent again', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.write('Con foto')
    await p.choose(jpeg('uno'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    await p.after(() => world.sent[0]!.ride.set('there'))
    p.answers(false)
    await p.press()
    assert.equal(p.sends.length, 1)
    assert.equal(p.words(), 'Con foto')
    assert.equal(p.tiles().length, 1)
    assert.equal(p.tiles()[0]!.getAttribute('data-way'), 'there', 'still on the Mac under its name')
    assert.equal(world.sent.length, 1, 'not sent again')
    assert.equal(world.sent[0]!.ride.dropped, 0)
    // And the next try names it again.
    p.answers(true)
    await p.press()
    assert.equal(p.sends[1]!.payload.images[0].ahead, world.sent[0]!.ride)

    // It comes back while she has picked another: the field keeps hers, and the one before is let go of.
    await p.choose(jpeg('dos'))
    await p.after(() => world.readings[1]!.land(light('dos')))
    p.answers(undefined)
    await p.press()
    assert.equal(p.sends.length, 3)
    await p.choose(jpeg('tres'))
    await p.after(() => world.readings[2]!.land(light('tres')))
    assert.equal(world.sent.length, 3)
    await p.after(() => p.sends[2]!.end(false))
    assert.equal(p.tiles().length, 1)
    assert.equal(p.tiles()[0]!.querySelector('img')?.getAttribute('src'), 'data:image/jpeg;base64,tres')
    assert.deepEqual(world.sent.slice(1).map((s) => s.ride.dropped), [1, 0])
  } finally {
    await p.close()
  }
})

test('six at most, counting those still being read', async () => {
  const p = await page()
  try {
    await p.show('chat-a')
    await p.choose(jpeg('a'), jpeg('b'), jpeg('c'), jpeg('d'))
    assert.equal(p.tiles().length, 4)
    await p.choose(jpeg('e'), jpeg('f'), jpeg('g'))
    assert.equal(p.tiles().length, 6)
    assert.equal(world.readings.length, 6)
    assert.ok(p.host.querySelector('.composer-note')?.textContent, 'and she is told why the last one stayed out')
    for (const [i, name] of ['a', 'b', 'c', 'd', 'e', 'f'].entries()) await p.after(() => world.readings[i]!.land(light(name)))
    assert.equal(p.tiles().length, 6)
    assert.deepEqual(p.tiles().map((el) => el.querySelector('img')?.getAttribute('src')?.slice(-1)), ['a', 'b', 'c', 'd', 'e', 'f'], 'in the order she picked them')
    assert.equal(world.sent.length, 6)
  } finally {
    await p.close()
  }
})

/** One turn of the page's clock: what React had left for later gets its chance, one piece at a time. */
const turn = () => new Promise((r) => setImmediate(r))

test('a second tap in the moment the picture lands sends her message once', async () => {
  const p = await page()
  const loud = console.error
  try {
    await p.show('chat-a')
    await p.write('Mira esto')
    await p.choose(jpeg('uno'))
    await p.press()
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true')
    // The picture is ready as it is in the app, outside anything she does: React draws it, and what follows from it
    // (the tap that was kept) comes a moment later. Her second tap falls in between.
    console.error = () => {}
    world.readings[0]!.land(light('uno'))
    let between = false
    for (let i = 0; i < 50 && !between && !p.sends.length; i++) {
      await turn()
      between = !!p.tiles()[0]?.querySelector('img') && world.sent.length === 0 && p.sends.length === 0
    }
    assert.equal(between, true, 'the picture is drawn and the kept tap not served yet')
    p.tap()
    for (let i = 0; i < 20; i++) await turn()
    console.error = loud
    assert.deepEqual(p.sends.map((s) => [s.payload.text, s.payload.images.map((i: any) => i.data)]), [['Mira esto', ['DATA-uno']]])
    // It went inside her message: nothing of it leaves ahead afterwards, to wait on the Mac for nobody.
    assert.deepEqual(world.sent.map((s) => s.ride.dropped), [])
    assert.equal(p.tiles().length, 0)
    assert.equal(p.words(), '')
    assert.equal(!!p.button(), false)

    // The other way round: the kept tap is served first, and her second tap falls before the field is drawn empty.
    await p.write('Y esta')
    await p.choose(jpeg('dos'))
    await p.press()
    console.error = () => {}
    world.readings[1]!.land(light('dos'))
    let served = false
    for (let i = 0; i < 50 && !served; i++) {
      await turn()
      served = p.sends.length === 2
    }
    assert.equal(served, true)
    assert.equal(p.tiles().length, 1, 'the kept tap is served and the field not drawn empty yet')
    p.tap()
    for (let i = 0; i < 20; i++) await turn()
    console.error = loud
    assert.deepEqual(p.sends.slice(1).map((s) => [s.payload.text, s.payload.images.map((i: any) => i.data)]), [['Y esta', ['DATA-dos']]])
  } finally {
    console.error = loud
    await p.close()
  }
})

test('the field goes away while her message is still being handed over, and it does not go: what left ahead is let go of, and her words wait in that chat', async () => {
  const kept = new Map<string, string>()
  const none = Object.getOwnPropertyDescriptor(globalThis, 'localStorage')!
  const disk = { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k), key: (i: number) => [...kept.keys()][i] ?? null, get length() { return kept.size } }
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: disk })
  try {
    const p = await page()
    await p.show('chat-a')
    await p.write('Con foto')
    await p.choose(jpeg('uno'))
    await p.after(() => world.readings[0]!.land(light('uno')))
    await p.after(() => world.sent[0]!.ride.set('there'))
    p.answers(undefined)
    await p.press()
    assert.equal(p.sends.length, 1)
    const going = world.sent[0]!.ride
    await p.close()
    assert.equal(going.dropped, 0, 'the message\'s while it is handed over')
    await p.after(() => p.sends[0]!.end(false))
    assert.equal(going.dropped, 1, 'no field for it to come back to: the Mac stops keeping it')
    // Her words are in that chat when she is back in it; the picture is hers to pick again.
    const back = await page()
    try {
      await back.show('chat-a')
      assert.equal(back.words(), 'Con foto')
      assert.equal(back.tiles().length, 0)
      assert.equal(world.sent.length, 0)
    } finally {
      await back.close()
    }
  } finally {
    Object.defineProperty(globalThis, 'localStorage', none)
  }
})

test('the tap is kept while her trunk has no conversation under the field, and her words leave once it has one', async () => {
  const p = await page()
  try {
    await p.show('rama-a', 'tronco')
    await p.write('Mira')
    await p.choose(jpeg('uno'))
    await p.press()
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true')
    // The Mac is filing her words elsewhere: for a moment the field has nowhere to send, and the picture is ready then.
    await p.show(undefined, 'tronco')
    await p.after(() => world.readings[0]!.land(light('uno')))
    assert.equal(p.sends.length, 0)
    assert.equal(p.button()?.getAttribute('aria-busy'), 'true', 'her tap is still taken')
    assert.equal(p.words(), 'Mira')
    assert.equal(p.tiles().length, 1)
    assert.equal(world.sent.length, 0, 'nowhere to leave for yet')
    await p.show('rama-b', 'tronco')
    assert.deepEqual(p.sends.map((s) => [s.payload.text, s.payload.images.map((i: any) => i.data)]), [['Mira', ['DATA-uno']]])
    assert.deepEqual(world.sent.map((s) => s.conversationId), ['rama-b'])
    assert.equal(p.sends[0]!.payload.images[0].ahead, world.sent[0]!.ride)
    assert.equal(p.tiles().length, 0)
    assert.equal(p.words(), '')
    // Drawn again: once.
    await p.show('rama-b', 'tronco')
    assert.equal(p.sends.length, 1)
  } finally {
    await p.close()
  }
})
