import { test, type TestContext } from 'node:test'
import assert from 'node:assert/strict'
import es from '../src/i18n/es/index.ts'
import { windowShown } from '../src/api/live-preview.ts'
import { AGENT, exchange, openChat, type Said, type Talk } from './support/chat-page.ts'
import { FakeEvent, settle } from './support/dom.ts'
import { until } from '../../server/test/support/wait.ts'

/*
 * The window Faro works in, as she sees it from the conversation (chat/Live.tsx, chat/Window.tsx): shut until there is
 * something in it to see or to say, the same one until the end, and then the picture of how Faro left it.
 */

const words = es.chat
/** Another one each time: a window that opens again at once in the same conversation is the same window. */
let CHAT = ''
const talk = (): Talk => ({ id: (CHAT = `cnv_ferris_${++seq}`), title: 'Ferris', said: exchange('f', 6, { seq: 5000, hours: 1 / 60 }) })

/** What is looked for, once it is there. */
async function seen<T>(find: () => T | undefined): Promise<T> {
  await until(() => find() !== undefined)
  return find()!
}

let seq = 9000
/** A tool Faro uses: its call and, once it is over, what came of it. */
const uses = (name: string, args: object = {}) => {
  const id = `k${++seq}`
  const row = (role: 'assistant' | 'tool', more: Partial<Said>): Said => ({ id: `m${seq}_${role}`, seq: role === 'tool' ? ++seq : seq, role, content: '', createdAt: new Date().toISOString(), ...more })
  return {
    calls: row('assistant', { toolCalls: [{ id, name, arguments: JSON.stringify(args) }] }),
    done: (more: Partial<Said> = {}) => row('tool', { toolCallId: id, toolName: name, content: 'Hecho', ...more }),
  }
}
/** What show_image keeps of a picture Faro took of its own window. */
const taken = (site: string, image = 'img_final') => ({ v: 1, kind: 'board', locale: 'es', charts: [{ type: 'gallery', mode: 'proof', images: [{ image, caption: 'La reserva', shot: true, site, px: [1280, 868] }] }] })

async function working(t: TestContext) {
  const c = await openChat(t, [talk()])
  await c.hears({ type: 'browser.status', connected: true })
  await c.arrives(CHAT, { id: 'pide', seq: ++seq, role: 'user', content: 'Mira los ferris del jueves', createdAt: new Date().toISOString() })
  await c.hears({ type: 'run.started', conversationId: CHAT, agentId: AGENT.id, startedAt: new Date().toISOString() })
  const fold = () => c.$$('.live-fold')[0]
  return {
    ...c, fold,
    shut: () => fold()?.matches('.shut') ?? true,
    /** A picture of the page comes, and is drawn. */
    async pictured(data = 'UNO', more: object = {}) {
      await c.hears({ type: 'browser.frame', sessionKey: CHAT, data, mime: 'image/jpeg', url: 'https://www.reservas.example/ferris', title: 'Ferris', w: 1280, h: 868, imageW: 1600, imageH: 1085, ...more })
      const img = await seen(() => c.$$('.live-pic img').find((i) => i.getAttribute('src')?.endsWith(data)))
      Object.assign(img, { naturalWidth: 1600, naturalHeight: 1085 })
      img.dispatchEvent(new FakeEvent('load', { bubbles: false }))
      await settle(30)
      return img
    },
  }
}

test('the window is shut until its first picture is there, says whose page it is, and stays while Faro goes on', async (t) => {
  const c = await working(t)
  const opens = uses('browser_open', { url: 'https://www.reservas.example/ferris' })
  await c.arrives(CHAT, opens.calls)
  await seen(c.fold)
  assert.equal(c.shut(), true, 'and not seen: an empty box says nothing')
  assert.equal(c.$('.live-turn').getAttribute('inert'), '', 'nor reached')

  await c.pictured()
  assert.equal(c.shut(), false, 'it opens with its picture in it')
  assert.equal(c.$('.live-turn').getAttribute('inert'), null)
  assert.equal(c.words(c.$('.win-bar .live-site')), 'reservas.example')
  assert.deepEqual(c.$$('.live.win button').map((b) => c.words(b)), [words.tomarElControl], 'one thing to do with it, at the end of its bar')

  const window = c.$('.live.win')
  await c.arrives(CHAT, opens.done())
  await c.arrives(CHAT, uses('browser_click', { ref: 'e4' }).calls)
  await c.pictured('DOS')
  assert.equal(c.$('.live.win') === window, true, 'another step, another picture: the same window')
  assert.equal(c.shut(), false)
})

test('a page that is not shown says why in its own window, and offers nothing to take when Faro refused it', async (t) => {
  const c = await working(t)
  await c.arrives(CHAT, uses('browser_open', { url: 'http://192.168.1.1/' }).calls)
  await seen(c.fold)
  await c.hears({ type: 'browser.stream', sessionKey: CHAT, state: 'withheld', code: 'private_page' })
  assert.equal(c.shut(), true, 'what is over in a moment is not said')
  await until(() => !c.shut())
  assert.equal(c.words(c.$('.live-stage-wait')), words.vivoPaginaPrivada)
  assert.equal(c.$$('.live-take').length, 0)
})

test('Faro’s picture of how it left it takes the window’s place: one frame, the same page over it, never both', async (t) => {
  const c = await working(t)
  await c.arrives(CHAT, uses('browser_open', { url: 'https://www.reservas.example/ferris' }).calls)
  await seen(c.fold)
  await c.pictured()
  const shows = uses('show_image', { images: [{ source: 'screen:browser' }] })
  await c.arrives(CHAT, shows.calls)
  assert.equal(c.shut(), false, 'it is still there while the picture is made')
  await c.arrives(CHAT, shows.done({ visual: taken('reservas.example') }))
  const still = await seen(() => c.$$('.win-still')[0])
  assert.equal(c.$$('.live.win').length, 0, 'the live one has gone')
  assert.equal(still.getAttribute('data-arrived'), '', 'and this one begins where that was')
  assert.equal(c.words(still.querySelector('.win-bar')), 'reservas.example')
  assert.equal(still.querySelector('.win-bar button'), null)

  // Faro goes back to work in it: it is a window at work again, in the same place.
  const click = uses('browser_click', { ref: 'e9' })
  await c.arrives(CHAT, click.calls)
  await seen(c.fold)
  assert.equal(c.shut(), true, 'it is seen once it has a picture of its own')
  await c.pictured('TRES')
  assert.equal(c.shut(), false)
  assert.equal(c.$('.win-still .live-fold') === c.fold(), true, 'over the picture of it, in its frame')
  assert.equal(c.$$('.work').length, 1, 'and under the same line')

  // …and shows how it is now: one more step in the same window, and she is looking at the last.
  const again = uses('show_image', { images: [{ source: 'screen:browser' }] })
  await c.arrives(CHAT, click.done())
  await c.arrives(CHAT, again.calls)
  await c.arrives(CHAT, again.done({ visual: taken('reservas.example', 'img_later') }))
  await until(() => !c.$$('.live.win').length)
  assert.equal(c.$$('.win-still').length, 1)
  assert.equal(c.$$('.al-steps .turner .pic').length, 2)
  assert.equal(c.$$('.al-said li').findIndex((li) => li.hasAttribute('data-at')), 1)
})

test('what Faro does after having shown something goes under it, with a line of its own', async (t) => {
  const c = await working(t)
  const order = () => c.$$('.row.his').at(-1)!.children.map((el) => (el.matches('.work') ? `work:${el.querySelector('.work-static, .work-line')?.hasAttribute('inert') ? 'folded' : c.words(el.querySelector('.work-title') ?? el)}` : el.matches('.vis') ? 'vis' : 'prose'))
  const shows = uses('show_chart', { title: 'Mareas' })
  await c.arrives(CHAT, shows.calls)
  assert.equal(order().length, 1)
  await c.arrives(CHAT, shows.done({ visual: { v: 1, kind: 'board', locale: 'es', charts: [{ type: 'figures', items: [{ label: 'Pleamar', value: '04:12' }] }] } }))
  assert.deepEqual(order(), ['work:folded', 'vis', `work:${words.pensandoQueSigue}`], 'it says at once, under it, that it goes on')

  await c.arrives(CHAT, uses('browser_open', { url: 'https://www.reservas.example/ferris' }).calls)
  await seen(c.fold)
  await c.pictured()
  assert.equal(order().length, 3)
  assert.equal(c.$$('.row.his').at(-1)!.children[2]!.contains(c.fold()!), true, 'and its window opens under that line')
})

test('the app of the Mac: its own name over it, and nothing for her hands until it is hers', async (t) => {
  const c = await working(t)
  await c.arrives(CHAT, uses('mac_open', { app: 'Notas' }).calls)
  await c.sees(await seen(c.fold))
  assert.equal(c.shut(), true)
  await c.hears({ type: 'computer.frame', sessionKey: CHAT, available: true, holder: 'agent', app: 'Notas', frameId: 'f1', data: 'MAC', mime: 'image/jpeg', width: 1600, height: 1000, points: 1000 })
  const img = await seen(() => c.$$('.live-pic img')[0])
  Object.assign(img, { naturalWidth: 1600, naturalHeight: 1000 })
  img.dispatchEvent(new FakeEvent('load', { bubbles: false }))
  await until(() => !c.shut())
  assert.equal(c.words(c.$('.win-bar .live-site')), 'Notas')
  assert.deepEqual(c.$$('.live.win button').map((b) => c.words(b)), [words.tomarElControl])
})

test('what counts as shown: a picture of its own window, and nothing done in one since', () => {
  const step = (name: string, visual?: unknown) => ({ step: { name, ...(visual ? { result: { visual } } : {}) } })
  const shown = step('show_image', taken('reservas.example'))
  assert.equal(windowShown([step('browser_open'), step('browser_click')]), false)
  assert.equal(windowShown([step('browser_open'), shown]), true)
  assert.equal(windowShown([step('mac_open'), shown, step('memory_save'), step('mac_apps')]), true, 'what is done elsewhere, or shows no window, leaves it')
  assert.equal(windowShown([step('browser_open'), shown, step('browser_click')]), false, 'back at work in it')
  const found = { v: 1, kind: 'board', charts: [{ type: 'gallery', images: [{ image: 'img_1' }] }] }
  assert.equal(windowShown([step('browser_open'), step('show_image', found)]), false, 'a picture from the web is not the window')
  assert.equal(windowShown([]), false)
})

test('the window keeps the height of its tallest picture, never that of the page she drove on her phone', async (t) => {
  const c = await working(t)
  const step = uses('browser_open', { url: 'https://www.reservas.example/ferris' })
  await c.arrives(CHAT, step.calls)
  const kept = () => c.$$('.live-stage')[0]?.style.minHeight
  const tall: Record<string, number> = { UNO: 240, DOS: 430, TRES: 300 }
  const pictured = async (data: string, more: object = {}) => {
    const img = await c.pictured(data, more)
    Object.defineProperty(img, 'offsetHeight', { get: () => tall[img.getAttribute('src')!.split(',')[1]!] ?? 0, configurable: true })
    img.dispatchEvent(new FakeEvent('load', { bubbles: false }))
    await settle(30)
  }
  await pictured('UNO')
  assert.equal(kept(), '240px')
  await pictured('DOS', { w: 354, h: 430, viewportId: 'phone' })
  assert.equal(kept(), '240px', 'laid out for her phone, a moment after she gave it back')
  await pictured('TRES')
  assert.equal(kept(), '300px')
})
