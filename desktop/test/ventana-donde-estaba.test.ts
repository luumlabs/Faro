import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/*
 * What a click on the Dock or on the menu-bar icon does to the window (main.ts, showWindow): Electron says the same
 * whether the window was closed or is right there, so the code has to know. main.ts needs Electron: its own functions
 * are taken from its text and run here.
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
    refreshAttention: async () => 1, sendCommand: (command: string, arg: string) => sent.push(`${command} ${arg}`),
  }
  runInNewContext(transformSync(`${body('revealWindow')}\n${body('showWindow')}\nglobalThis.open = showWindow\nglobalThis.close = ${closing}`, { loader: 'ts' }).code, context)
  const click = async () => {
    sent.length = 0
    context.open()
    await new Promise((r) => setImmediate(r))
    return [...sent]
  }
  assert.deepEqual(await click(), ['go today'], 'the first window')
  assert.deepEqual(await click(), [], 'already open: it comes to the front, and nothing else')
  window.isMinimized = () => true
  Object.assign(window, { restore() {} })
  assert.deepEqual(await click(), [], 'the same from the Dock, where it was put away for a moment')
  context.close({ preventDefault() {} })
  assert.deepEqual(await click(), ['go today'], 'closed since')
})
