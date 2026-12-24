// npm run pictures [cover|shore|marks|en|es] [name…]: the README's pictures, taken from the demo (scripts/demo) by day and by night.
// Everything in them is Faro as it is now; the frames round its screens and the locked phone are drawn (frames.ts).
import { spawn } from 'node:child_process'
import { createRequire } from 'node:module'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as wait } from 'node:timers/promises'
import { servePage } from '../demo/page.ts'
import { madeMac } from './made-mac.ts'
import type { Composition } from './frames.ts'

const here = import.meta.dirname, media = join(here, '../../.github/media')
const [what, ...only] = process.argv.slice(2)
const THEMES = ['light', 'dark'] as const
type Theme = typeof THEMES[number]
/** GitHub's own page, by day and by night. */
const GROUND = { light: '#ffffff', dark: '#0d1117' }

if (!what) {
  for (const one of ['cover', 'shore', 'marks', 'en', 'es']) {
    const code = await new Promise((done) => spawn(process.execPath, [import.meta.filename, one], { stdio: 'inherit' }).on('exit', done))
    if (code) process.exit(1)
  }
  process.exit()
}

// ── The camera, and the page of the frames ──

const work = mkdtempSync(join(tmpdir(), 'faro-pictures-'))
const { ELECTRON_RUN_AS_NODE: _, ...env } = process.env
const electron: string = createRequire(import.meta.url)('electron')
const camera = spawn(electron, [join(here, 'camera.ts'), join(work, 'browser')], { stdio: ['ignore', 'ignore', 'ignore', 'ipc'], env })
process.on('exit', () => {
  camera.kill('SIGKILL')
  rmSync(work, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 })
})
const waiting = new Map<number, PromiseWithResolvers<any>>()
await new Promise<void>((ready, failed) => {
  camera.once('exit', () => failed(new Error('the camera closed')))
  camera.on('message', (told: { id?: number; value?: unknown; error?: string; wrong?: string }) => {
    if (told.wrong) return console.error('in a page:', told.wrong)
    if (told.id === undefined) return ready()
    const { resolve, reject } = waiting.get(told.id)!
    if (told.error) reject(new Error(told.error))
    else resolve(told.value)
  })
})
let asked = 0
function tell(op: string, what: object): Promise<any> {
  const answer = Promise.withResolvers<any>()
  waiting.set(++asked, answer)
  camera.send({ id: asked, op, what })
  // A film takes as long as it lasts, and then it is written.
  const late = setTimeout(() => answer.reject(new Error(`the camera never answered: ${op} ${JSON.stringify(what).slice(0, 300)}`)), op === 'film' || op === 'cut' ? 180_000 : 25_000)
  return answer.promise.finally(() => clearTimeout(late))
}
const faroPage = await servePage()
async function stage(width: number, height: number, more: object = {}): Promise<number> {
  const page: number = await tell('open', { url: `${faroPage}/@fs${here}/index.html`, width, height, ...more })
  await tell('js', { page, code: 'new Promise((done) => { const look = () => (window.ready ? done(true) : setTimeout(look, 30)); look() })' })
  return page
}
const kept = (file: string) => console.log('·', file)

async function takeCover(theme: Theme): Promise<void> {
  const page = await stage(1760, 560), file = `faro-${theme}.webp`
  await tell('js', { page, code: `cover(${theme === 'dark'})` })
  await tell('film', { page, file: join(media, file), ground: GROUND[theme], count: 96, ms: 100 })
  kept(file)
}

/** The head of the help pages, on Faro's own paper. */
async function takeShore(theme: Theme): Promise<void> {
  const page = await stage(1440, 480), file = `docs/support/coast-${theme}.webp`
  await tell('js', { page, code: `shore(${theme === 'dark'})` })
  await tell('still', { page, file: join(here, '../..', file), ground: theme === 'dark' ? '#141414' : '#f5f5f5', quality: 0.82 })
  kept(file)
}

async function takeMarks(theme: Theme, row: 'models' | 'apps'): Promise<void> {
  const page = await stage(1760, 170), file = `${row}-${theme}.webp`
  await tell('js', { page, code: `marks('${row}', ${theme === 'dark'})` })
  await tell('still', { page, file: join(media, file), ground: GROUND[theme] })
  kept(file)
}

// ── The album of a language ──

/** A Tuesday, early: what the demo's Faro and its page take for now. */
const MORNING = new Date(2026, 11, 8, 8, 12)
function moveClock(by: number): void {
  const Real = Date
  globalThis.Date = class extends Real {
    constructor(...given: []) {
      if (given.length) super(...given)
      else super(Real.now() + by)
    }
    static override now() { return Real.now() + by }
  } as DateConstructor
}

async function album(lang: string): Promise<void> {
  const by = MORNING.getTime() - Date.now(), before = `(${moveClock})(${by})`
  moveClock(by)
  process.env.FARO_DEMO_LANG = lang
  const [{ startDemo }, { L, region }, { SCENES }] = await Promise.all([import('../demo/base.ts'), import('../demo/words.ts'), import('../demo/scenes.ts')])
  const { app, url, key } = await startDemo({ pace: 0 }), faro = app.agents.main()!
  const wanted = (name: string) => !only.length || only.includes(name)

  const says = async (chat: string, text: string) => {
    await app.runtime.turn(chat, { source: 'mac', text }, { depth: 0 })
    app.conversations.seen(chat)
    app.notifications.markSeen(app.notifications.list().map((one) => one.id))
  }
  /** One of the demo's requests, in a chat of its own. */
  const asks = async ({ title, ask }: (typeof SCENES)[number]) => {
    const chat = app.conversations.create(faro.id, 'chat', title).id
    await says(chat, ask!)
    return chat
  }
  const SHAPES = { mac: { width: 1000, height: 700, dpr: 2.5 }, phone: { width: 402, height: 874, dpr: 3, phone: true } }
  /** A screen of Faro: where it is, opened as the Mac's window or as a phone, by day or by night. */
  async function screen(as: 'mac' | 'phone', theme: Theme, at: { chat?: string; place?: string; settings?: string; then?: string }, height?: number): Promise<string> {
    const shape = { ...SHAPES[as], ...(height ? { height } : {}) }
    const view: number = await tell('open', { ...shape, before, lang: region, url: `${faroPage}/?${new URLSearchParams({ a: `${Math.random()}`, ...(as === 'phone' ? { mobile: '' } : {}) })}#server=${url}&token=${key}` })
    const act = async (code: string): Promise<void> => tell('js', { page: view, code: `(async () => {
      const pause = (ms) => new Promise((done) => setTimeout(done, ms))
      const until = async (find) => { for (let i = 0; i < 200; i++) { const found = find(); if (found) return found; await pause(50) } throw new Error('never came: ' + find) }
      const button = (words) => until(() => [...document.querySelectorAll('button')].find((one) => one.textContent.trim().startsWith(words)))
      ;${code}
    })()` })
    await act(`await until(() => document.querySelector('button.who'))
      document.documentElement.dataset.theme = '${theme}'
      ${as === 'mac' ? `document.querySelector('.app').classList.add('in-mac')
      document.querySelector('.top-left').insertAdjacentHTML('afterbegin', '<div class="top-drag top-lights"></div>')` : ''}
      await pause(700)`)
    if (at.place) await act(`(await until(() => [...document.querySelectorAll('button.place')].find((one) => one.textContent.includes('${at.place}')))).click(); await pause(1500)`)
    if (at.settings) await act(`document.querySelector('button.corner').click(); (await button('${at.settings}')).click(); await pause(1500)`)
    if (at.chat) {
      // Where a browser sends whoever approves to a phone, the apps ask for their finger or their face.
      await act(`document.querySelector('button.who').click()
        const name = ${JSON.stringify(app.conversations.get(at.chat).title)}
        const item = await until(() => [...document.querySelectorAll('.sheet-item .sheet-name')].find((one) => one.textContent.trim() === name))
        item.closest('button').click(); await pause(2600)
        const words = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
        while (words.nextNode()) if (/^(On a paired mobile device|En un móvil vinculado)$/.test(words.currentNode.data)) words.currentNode.data = '${as === 'mac' ? 'Touch ID' : 'Face ID'}'`)
    }
    if (at.then) await act(at.then)
    const taken: string = await tell('shot', { page: view })
    await tell('close', { page: view })
    return taken
  }
  /** One picture of the README, by day and by night. */
  async function picture(name: string, width: number, height: number, layers: (theme: Theme) => Promise<Composition['layers']>): Promise<void> {
    if (!wanted(name)) return
    await Promise.all(THEMES.map(async (theme) => {
      const composition: Composition = { width, height, dark: theme === 'dark', layers: await layers(theme) }
      const page = await stage(width, height), file = `${name}-${lang}-${theme}.webp`
      await tell('js', { page, code: `compose(${JSON.stringify(composition)})` })
      await tell('still', { page, file: join(media, file), ground: GROUND[theme] })
      await tell('close', { page })
      kept(file)
    }))
  }

  const [, daypack, power, cableCar, trip, reads] = SCENES as Required<(typeof SCENES)[number]>[]
  const wide = { x: 40, y: 40, width: 1440, css: 1000 }
  type Shots = Record<Theme, string>
  const shoot = async (take: (theme: Theme) => Promise<string>): Promise<Shots> => {
    const [light, dark] = await Promise.all(THEMES.map(take)) as [string, string]
    return { light, dark }
  }

  await picture('logbook', 1760, 1210, async (theme) => [
    { as: 'window', src: await screen('mac', theme, { place: L('Logbook', 'Bitácora') }), ...wide, height: 1008 },
    { as: 'locked', x: 1330, y: 330, width: 390, day: L('Tuesday, December 8', 'Martes, 8 de diciembre'), hour: '8:05', ago: L('now', 'ahora'),
      title: L('Your flight to Tenerife leaves tomorrow at 9:40', 'Tu vuelo a Tenerife sale mañana a las 9:40'), body: L('Leave home around 7:30: there’s road work on the M-40.', 'Sal de casa hacia las 7:30: hay obras en la M-40.') },
  ])

  await picture('model', 1760, 1100, async (theme) => [{ as: 'window', src: await screen('mac', theme, { settings: L('AI model', 'Modelo') }, 680), x: 120, y: 30, width: 1520, height: 1034, css: 1000 }])

  if (wanted('screen')) {
    const { story, words, KWH } = await import('./story.ts'), scale = 1760 / 960
    for (const theme of THEMES) {
      const connection = { baseUrl: url, token: key }, file = `screen-${lang}-${theme}.webp`
      const view = await stage(960, 600, { dpr: scale, lang: region, before: `${before};(${madeMac})(${JSON.stringify(connection)}, '${region}')` })
      const js = (code: string) => tell('js', { page: view, code })
      await js(`desk(${JSON.stringify({ dark: theme === 'dark', scale, words, values: KWH })})`)
      const first: string = await tell('shot', { page: view })
      await tell('record', { page: view, file: join(media, file), ground: GROUND[theme], rate: 15 })
      await story(app, js)
      await js(`again('${first}')`)
      await wait(600)
      await tell('cut', { page: view })
      await tell('close', { page: view })
      kept(file)
    }
  }

  const search = await asks(cableCar!)
  await picture('search', 1760, 1040, async (theme) => [{ as: 'window', src: await screen('mac', theme, { chat: search }, 640), x: 120, y: 30, width: 1520, height: 973, css: 1000 }])

  const phones: Shots[] = []
  if (wanted('answers')) for (const one of [power!, reads!]) {
    const chat = await asks(one)
    phones.push(await shoot((theme) => screen('phone', theme, { chat })))
  }

  if (wanted('chat')) {
    const chat = await asks(daypack!), choosing = await shoot((theme) => screen('mac', theme, { chat }, 770))
    await says(chat, L('Yes, the Alisio', 'Sí, la Alisio'))
    await picture('chat', 1760, 1250, async (theme) => [
      { as: 'window', src: choosing[theme], ...wide, height: 1109 },
      { as: 'phone', src: await screen('phone', theme, { chat }), x: 1290, y: 270, width: 430 },
    ])
    // What waits for an answer shows in every chat until it has one.
    app.approvals.decide(app.approvals.list('pending')[0]!.id, 'deny', { by: 'desktop', strong: true })
    while (app.runtime.isRunning(chat)) await wait(100)
  }

  if (wanted('answers')) {
    const chat = await asks(trip!)
    phones.splice(1, 0, await shoot((theme) => screen('phone', theme, { chat, then: `document.querySelector('.deck-act-next').click(); await pause(1500)` })))
    await picture('answers', 1760, 1120, async (theme) => phones.map((shot, i) => ({ as: 'phone', src: shot[theme], x: 70 + i * 560, y: 20, width: 490 })))
  }
}

if (what === 'cover') await Promise.all(THEMES.map(takeCover))
else if (what === 'shore') await Promise.all(THEMES.map(takeShore))
else if (what === 'marks') await Promise.all(THEMES.flatMap((theme) => [takeMarks(theme, 'models'), takeMarks(theme, 'apps')]))
else await album(what)
process.exit()
