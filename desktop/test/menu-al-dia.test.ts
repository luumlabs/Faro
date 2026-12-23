import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { currentLocale, isLang, setLanguage } from '../src/i18n/index.ts'

/*
 * What the menu bar follows (main.ts): the server's events and the window say each change, so nothing is asked for
 * every few seconds, and a menu is rebuilt only when something in it is different. main.ts needs Electron: its own
 * code is taken from its text and run here.
 */

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const cut = (from: string, to: string) => {
  const start = main.indexOf(from)
  assert.ok(start >= 0, from)
  return main.slice(start, main.indexOf(to, start) + to.length)
}

test('how an update goes reaches the person\'s other devices, a download without flooding them', (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: 1_000_000 })
  const told: string[] = []
  const context: any = { Date, server: { call: async (method: string, path: string, s: any) => void told.push(`${method} ${path} ${s.status} ${s.progress?.received ?? ''}`.trim()) } }
  runInNewContext(transformSync(`${cut('let updateToldAt', '\n}')}\nglobalThis.tell = tellUpdate`, { loader: 'ts' }).code, context)
  context.tell({ status: 'available' })
  context.tell({ status: 'available', blocked: 'unsigned' })
  for (let received = 0; received < 40; received++) {
    t.mock.timers.tick(200)
    context.tell({ status: 'downloading', progress: { received } })
  }
  context.tell({ status: 'verifying' })
  const line = (words: string) => `PUT /api/mac/update ${words}`
  assert.deepEqual(told, ['available', 'available', 'downloading 9', 'downloading 19', 'downloading 29', 'downloading 39', 'verifying'].map(line))
})

test('the menus follow the pause, the language and the open chat, each time one of them changes', async (t) => {
  t.after(() => setLanguage('es'))
  setLanguage('es', 'es-ES')
  const asked: string[] = []
  const every: { look(): void; ms: number }[] = []
  const saved: string[] = []
  let menus = 0
  let door = (_e: unknown, _s: unknown) => {}
  let settings: unknown = { paused: false, lang: 'es', locale: 'es-ES' }
  const context: any = {
    paused: false, attention: 0, LANG_FILE: 'language.json', shellState: { loaded: false, inChat: false },
    server: { call: async (_method: string, path: string) => { asked.push(path); return settings } },
    refreshAttention: () => void asked.push('attention'), refreshAttentionSoon() {}, refreshTray() {}, buildMenu: () => menus++,
    setInterval: (look: () => void, ms: number) => every.push({ look, ms }),
    writeFileReplacing: (_file: string, text: string) => saved.push(JSON.parse(text).lang),
    ipcMain: { on: (_name: string, fn: typeof door) => (door = fn) }, isAppWindow: () => true, sayItWorks() {},
    currentLocale, isLang, setLanguage,
  }
  const code = [cut('function setPausedState', '\n}'), cut('const LOOK_AGAIN_MS', '\n}'), cut('async function followSettings', '\n}'), cut("  ipcMain.on('faro:shellState'", '\n  })')]
  runInNewContext(transformSync(`${code.join('\n')}\nglobalThis.start = startPolling\nglobalThis.follow = followSettings`, { loader: 'ts' }).code, context)

  context.start()
  await new Promise((r) => setImmediate(r))
  assert.deepEqual(asked, ['attention', '/api/settings'])
  assert.ok(every.length === 1 && every[0]!.ms >= 60_000, 'once in a while, in case an event was lost')
  assert.equal(menus, 0, 'all as it was')

  settings = { paused: true, lang: 'es', locale: 'es-ES' }
  await context.follow()
  await context.follow()
  assert.equal(menus, 1, 'paused from another screen')
  assert.deepEqual(saved, [])
  settings = { paused: true, lang: 'en', locale: 'en-US' }
  await context.follow()
  await context.follow()
  assert.deepEqual([menus, saved], [2, ['en']])

  for (const inChat of [false, true, true, false]) door({}, { loaded: true, inChat, attention: 0 })
  assert.equal(menus, 4, 'opening the chat and leaving it, not each thing the page says')
})
