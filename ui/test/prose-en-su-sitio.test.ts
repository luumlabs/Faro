import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement as h } from 'react'
import { installDom } from './support/dom.ts'
import { load } from './support/render.ts'

/*
 * What Faro answered on its way becomes the last answer of its turn when nothing was left to do, and goes from one place
 * of the turn to the other: the words she is reading stay as they are, without coming in again (chat/Prose.tsx `of`).
 */

const { Prose } = await load<{ Prose: (p: Record<string, unknown>) => unknown }>('src/chat/Prose.tsx', { 'api/moment.ts': 'export const openMoment = async () => {}' })
const dom = installDom()
const { createRoot } = await import('react-dom/client')
const { flushSync } = await import('react-dom')

test('an answer that changes place in its turn does not appear again; one that comes does', () => {
  const box = dom.document.createElement('div')
  dom.document.body.appendChild(box)
  const root = createRoot(box as never)
  const draw = (onTheWay: string[], last?: string) =>
    flushSync(() => root.render(h('div', null,
      h('section', null, ...onTheWay.map((id) => h(Prose as never, { key: id, of: id, text: `Respuesta ${id}` }))),
      last && h('footer', null, h(Prose as never, { of: last, text: `Respuesta ${last}` })))))
  const there = () => box.querySelectorAll('.prose').map((p) => [p.parentNode!.nodeName.toLowerCase(), p.getAttribute('data-there') !== null])
  draw(['a'])
  assert.deepEqual(there(), [['section', false]])
  draw([], 'a')
  assert.deepEqual(there(), [['footer', true]])
  draw(['a'])
  assert.deepEqual(there(), [['section', true]])
  draw(['a'], 'b')
  assert.deepEqual(there(), [['section', true], ['footer', false]])
  // Once it has left the page, it comes in as any other.
  draw([])
  draw(['a', 'b'])
  assert.deepEqual(there(), [['section', false], ['section', false]])
  flushSync(() => root.unmount())
})
