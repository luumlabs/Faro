import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'

/*
 * When a version that has just replaced another says it works (main.ts, sayItWorks): the update helper keeps it from
 * then on, and puts the one before back if it never hears it. main.ts needs Electron: its own code is taken from its
 * text and run here.
 */

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')
const cut = (from: string, to: string) => {
  const start = main.indexOf(from)
  assert.ok(start >= 0, from)
  return main.slice(start, main.indexOf(to, start) + to.length)
}

test('a new version is kept once its window shows what the base holds, not because its page loaded', () => {
  let confirmed = 0
  const said: Record<string, (e: unknown, s?: unknown) => void> = {}
  const context: any = {
    shellReady: false, queued: [], attention: 0, shellState: { agents: [], inChat: false },
    updater: { startUpdater() {}, confirmStarted: () => confirmed++ },
    ipcMain: { on: (name: string, fn: (e: unknown, s?: unknown) => void) => (said[name] = fn) },
    isAppWindow: () => true, onUpdateState() {}, buildMenu() {}, refreshAttentionSoon() {},
    // A window whose page has finished loading, as one that stays blank has too.
    win: { isDestroyed: () => false, webContents: { isLoading: () => false } },
  }
  const start = cut('    updater?.startUpdater(onUpdateState)', '\n    // Ready before the first ⌥Space')
  const doors = `${cut("  ipcMain.on('faro:shellReady'", '\n  })')}\n${cut("  ipcMain.on('faro:shellState'", '\n  })')}`
  const works = main.match(/function sayItWorks\(\) \{[\s\S]*?\n\}/)?.[0] ?? ''
  runInNewContext(transformSync(`${works}\n${doors}\nglobalThis.start = () => {\n${start}\n}`, { loader: 'ts' }).code, context)

  const page = { sender: { send() {} } }
  said['faro:shellReady']!(page)
  context.start()
  assert.equal(confirmed, 0, 'its page is alive, and nothing of the base has reached it')
  said['faro:shellState']!(page, { agents: [], inChat: true, attention: 0 })
  assert.equal(confirmed, 0, 'the menus of a page still on its way')
  said['faro:shellState']!(page, { agents: [{ id: 'main', name: 'Faro' }], inChat: true, attention: 0 })
  assert.equal(confirmed, 1, 'it shows what the base holds')
})

test('a window that was already showing it when the updater starts says so too', () => {
  let confirmed = 0
  const context: any = { shellState: { agents: [{ id: 'main', name: 'Faro' }], inChat: true }, updater: { startUpdater() {}, confirmStarted: () => confirmed++ }, onUpdateState() {}, win: undefined }
  const works = main.match(/function sayItWorks\(\) \{[\s\S]*?\n\}/)?.[0] ?? ''
  runInNewContext(transformSync(`${works}\n${cut('    updater?.startUpdater(onUpdateState)', '\n    // Ready before the first ⌥Space')}`, { loader: 'ts' }).code, context)
  assert.equal(confirmed, 1)
})
