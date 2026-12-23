import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * Light or dark (api/theme.ts): <html> always says which theme is in force, the one that was chosen or the
 * device's, so each colour of the night is written once and whatever draws has one thing to look at.
 */

const saved = new Map<string, string>()
const device = { dark: true, changed: () => {}, turns(dark: boolean) { device.dark = dark; device.changed() } }
/** What <html> said each time the theme was put on it, and when the page was asked to take its colours. */
const turns: string[] = []
const root = {
  dataset: new Proxy({} as Record<string, string>, { set: (on, k, v) => (k === 'theme' && turns.push('turning' in on ? 'still' : 'fading'), Reflect.set(on, k, v)) }),
  get offsetWidth() { return turns.push('turning' in root.dataset ? 'taken' : 'late') },
}
const windows: string[] = []
Object.assign(globalThis, {
  document: { documentElement: root },
  window: { faroDesktop: { setTheme: (pref: string) => windows.push(pref) } },
  matchMedia: () => ({ get matches() { return device.dark }, addEventListener: (_: string, fn: () => void) => (device.changed = fn) }),
})
Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k: string) => saved.get(k) ?? null, setItem: (k: string, v: string) => saved.set(k, v), removeItem: (k: string) => saved.delete(k) } })
const { setThemePref } = await import('../src/api/theme.ts')

test('the page opens in the theme in force and follows the device until one is chosen', () => {
  assert.equal(root.dataset.theme, 'dark')
  device.turns(false)
  assert.equal(root.dataset.theme, 'light')

  setThemePref('dark')
  assert.equal(root.dataset.theme, 'dark')
  device.turns(true)
  device.turns(false)
  assert.equal(root.dataset.theme, 'dark', 'chosen: the device does not change it')

  setThemePref('system')
  assert.equal(root.dataset.theme, 'light')
  assert.deepEqual(windows, ['system', 'dark', 'system'], 'and the Mac hears what was chosen, never what the device does')
})

test('day and night change places at once: no colour fades on its own while the page turns', () => {
  turns.length = 0
  setThemePref('dark')
  assert.deepEqual(turns, ['still', 'taken'], 'the new colours are taken while nothing fades')
  assert.equal('turning' in root.dataset, false, 'and from then on everything answers as before')
  assert.match(readFileSync(new URL('../src/styles/base.css', import.meta.url), 'utf8'), /:root\[data-turning\] \*[^{]*\{\s*transition: none !important;/)
  setThemePref('system')
})
