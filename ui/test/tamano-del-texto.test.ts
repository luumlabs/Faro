import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { followTextSize } from '../src/api/text-size.ts'
import { installDom } from './support/dom.ts'

/*
 * The text size of the iPhone (src/api/text-size.ts): the whole page follows it together, at start and when it
 * changes, and no piece of the chat or the logbook follows it on its own.
 */

test('the page takes the size chosen in iOS, at start and as it changes, within what a phone can hold', (t) => {
  const page = installDom()
  t.after(() => page.remove())
  let chosen = 17
  let changes = () => {}
  const g = globalThis as Record<string, unknown>
  const before = [g.getComputedStyle, g.ResizeObserver]
  t.after(() => { [g.getComputedStyle, g.ResizeObserver] = before })
  g.getComputedStyle = () => ({ fontSize: `${chosen}px` })
  g.ResizeObserver = class { constructor(on: () => void) { changes = on } observe() {} }
  Object.assign(page.document.body, { append: page.document.body.appendChild })

  followTextSize()
  const size = () => page.document.documentElement.style.fontSize?.replace(/[\d.]+/, (n) => String(Math.round(Number(n))))
  assert.equal(size(), '100%', 'the way an iPhone comes, nothing changes')
  for (const [to, is] of [[21, '124%'], [23, '135%'], [53, '150%'], [14, '100%']] as const) {
    chosen = to
    changes()
    assert.equal(size(), is, `${to} px`)
  }
})

test('one place follows it: the chat and the logbook are measured in rem like everything else', () => {
  const read = (file: string) => readFileSync(new URL(`../src/${file}`, import.meta.url), 'utf8')
  for (const file of ['styles/chat.css', 'styles/bitacora.css']) assert.doesNotMatch(read(file), /-apple-system-(?:body|caption|footnote|headline)/, file)
  assert.match(read('api/shell.ts'), /if \(device !== 'Android'\) followTextSize\(\)/)
})
