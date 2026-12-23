import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { t as tx } from '../src/i18n/index.ts'
import { once } from '../src/once.ts'

/*
 * Closing the window leaves Faro in the menu bar, and what brings it back (main.ts). A click on the Dock or on the
 * menu-bar icon: Electron says the same whether the window was closed or is right there, so the code has to know.
 * main.ts needs Electron: its own functions are taken from its text and run here.
 */

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const body = (name: string) => main.match(new RegExp(`function ${name}\\(\\) \\{[\\s\\S]*?\\n\\}`))![0]
const closing = main.match(/win\.on\('close', (\(e\) => \{[\s\S]*?\n  \})\)/)![1]

test('a window closed with something waiting opens on it; one that is open stays on what is being read', async () => {
  const sent: string[] = []
  const window = { isDestroyed: () => false, isMinimized: () => false, show() {}, focus() {}, hide() {} }
  const context: any = {
    closed: true, quitting: false, filesIntact: true, win: undefined,
    process: { platform: 'darwin' }, app: { dock: { show: async () => {}, hide() {} } },
    refreshTray() {}, saveBounds() {}, createWindow: () => (context.win = window),
    server: { whenUp: async () => {} }, refreshAttention: async () => 1, sendCommand: (command: string, arg: string) => sent.push(`${command} ${arg}`),
    once() {}, paths: { data: () => '' }, sayStillHere() {},
  }
  runInNewContext(transformSync(`${body('revealWindow')}\n${body('showWindow')}\nglobalThis.open = showWindow\nglobalThis.close = ${closing}`, { loader: 'ts' }).code, context)
  const click = async () => {
    sent.length = 0
    context.open()
    await new Promise((r) => setImmediate(r))
    return [...sent]
  }
  assert.deepEqual(await click(), ['go bitacora'], 'the first window')
  assert.deepEqual(await click(), [], 'already open: it comes to the front, and nothing else')
  window.isMinimized = () => true
  Object.assign(window, { restore() {} })
  assert.deepEqual(await click(), [], 'the same from the Dock, where it was put away for a moment')
  context.close({ preventDefault() {} })
  assert.deepEqual(await click(), ['go bitacora'], 'closed since')
})

test('the first time its window is closed Faro says where it goes on, and never again', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-sigo-aqui-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const said: { title: string; body: string; click?: () => void }[] = []
  let opened = 0
  const context: any = {
    closed: false, quitting: false, quickPreferred: 'Alt+Space', win: { hide() {} }, process: { platform: 'darwin' }, app: { dock: { hide() {} } },
    saveBounds() {}, once, paths: { data: () => dir }, tx, showWindow: () => opened++,
    Notification: class {
      said: (typeof said)[number]
      constructor(options: { title: string; body: string }) {
        this.said = { ...options }
      }
      on(_event: string, fn: () => void) {
        this.said.click = fn
      }
      show() {
        said.push(this.said)
      }
    },
  }
  runInNewContext(transformSync(`${body('sayStillHere')}\nglobalThis.close = ${closing}`, { loader: 'ts' }).code, context)
  context.close({ preventDefault() {} })
  context.close({ preventDefault() {} })
  assert.deepEqual(said.map(({ title, body: b }) => [title, b]), [['Sigo aquí', 'Me encuentras en la barra de menús, y con ⌥ Espacio te atiendo desde cualquier app.']])
  said[0]!.click!()
  assert.equal(opened, 1)
})
