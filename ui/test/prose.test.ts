import { test } from 'node:test'
import assert from 'node:assert/strict'
import { marked } from 'marked'
import { PART_MIN, patchNodes, splitProse } from '../src/components/chat/prose.ts'
import { closeMarkdown } from '../src/components/chat/steps.ts'
import { openChat } from './support/chat-page.ts'
import type { FakeElement, FakeText } from './support/dom.ts'

/*
 * An answer drawn in parts (src/components/chat/prose.ts): while Faro writes, only the last part is rendered again.
 * The cut must change nothing she reads, must not move as the text grows, and must be the same for the reply in
 * flight and for the stored message.
 */

const para = (n: number, word = 'palabra') => Array.from({ length: n }, () => word).join(' ')
const html = (s: string) => marked.parse(s, { async: false, gfm: true, breaks: true }) as string

test('a short answer is one part; the parts always add up to the text', () => {
  assert.deepEqual(splitProse('Hola.'), ['Hola.'])
  const text = [para(120), para(120), '- uno\n- dos', para(150), '```\ncode\n\nmore\n```', para(200)].join('\n\n')
  const parts = splitProse(text)
  assert.ok(parts.length > 1)
  assert.equal(parts.join(''), text)
  for (const p of parts.slice(0, -1)) assert.ok(p.length >= PART_MIN, 'a part closes only after the minimum')
})

test('rendering the parts one by one gives the same HTML as rendering the whole', () => {
  const text = [
    `# Título\n\n${para(130)}`,
    para(140),
    '1. uno\n2. dos\n\n3. tres, tras una línea en blanco',
    para(120),
    '| a | b |\n|---|--:|\n| 1 | 2 |',
    para(130),
    '> una cita\n\n> y otra',
    para(130),
    '```ts\nconst a = 1\n\nconst b = 2\n```',
    para(130),
    '- [ ] pendiente\n- [x] hecho\n\n  párrafo dentro del elemento',
    para(160),
  ].join('\n\n')
  const parts = splitProse(text)
  assert.ok(parts.length >= 4)
  const squash = (s: string) => s.replace(/\s+/g, ' ').replace(/> </g, '><').trim()
  assert.equal(squash(parts.map(html).join('')), squash(html(text)))
})

test('never cuts inside a code fence, before a list item, a quote, a table row or an indented line', () => {
  const long = para(140)
  for (const next of ['- sigue la lista', '2. sigue la lista', '> cita', '| a | b |', '    código indentado', '  continuación', '[ref]: https://example.com']) {
    assert.deepEqual(splitProse(`${long}\n\n${next}\n`).length, 1, next)
  }
  const fenced = `${long}\n\n\`\`\`\n${para(200)}\n\nuna línea en blanco dentro\n\notra\n\`\`\`\n\n${para(140)}`
  const parts = splitProse(fenced)
  for (const p of parts) assert.equal((p.match(/^```/gm) ?? []).length % 2, 0, 'a fence opens and closes in the same part')
})

test('text with reference links is never cut (a definition may sit in another part)', () => {
  const text = `${para(140)} [el enlace][1]\n\n${para(140)}\n\n[1]: https://example.com`
  assert.deepEqual(splitProse(text), [text])
})

test('stable while it is written: the parts before the last never change as words arrive', () => {
  const text = [para(110), '1. uno\n2. dos', para(125), '## Otro título', para(135), '- a\n- b', para(145), 'Fin.'].join('\n\n')
  let before: string[] = []
  for (let n = 1; n <= text.length; n += 3) {
    const now = splitProse(text.slice(0, n))
    // Everything that was closed stays exactly as it was; only the last part may grow or be cut again.
    assert.deepEqual(now.slice(0, Math.max(0, before.length - 1)), before.slice(0, -1), `at ${n}`)
    before = now
  }
  // And what was shown while writing is what the stored message shows.
  assert.deepEqual(before.slice(0, -1), splitProse(text).slice(0, before.length - 1))
})

test('a line still arriving is not judged: «1» may yet become «1. …»', () => {
  const long = para(140)
  assert.equal(splitProse(`${long}\n\n1`).length, 1)
  assert.equal(splitProse(`${long}\n\n1. item`).length, 1)
  assert.equal(splitProse(`${long}\n\nUn párrafo nuevo`).length, 2)
})

test('a longer fence is not closed by a shorter one inside it: a ````markdown block with a ```js block is never cut', () => {
  const inner = `\`\`\`js\nconsole.log(1)\n\n${para(120)}\n\`\`\``
  const text = `Mira:\n\n\`\`\`\`markdown\n${para(120)}\n\n${inner}\n\n${para(60)}\n\`\`\`\`\n\n${para(140)}`
  const parts = splitProse(text)
  assert.equal(parts.join(''), text)
  // Cut only after the outer block is closed.
  assert.ok(parts.length >= 2)
  assert.ok(parts[0]!.trimEnd().endsWith('````'), 'the first part ends with the outer fence')
  const squash = (s: string) => s.replace(/\s+/g, ' ').replace(/> </g, '><').trim()
  assert.equal(squash(parts.map(html).join('')), squash(html(text)))
})

test('closeMarkdown keeps a four-backtick block with a three-backtick one inside open until the outer fence', () => {
  const whole = '````markdown\n```js\nx\n```\n````\n\nfin'
  assert.equal(closeMarkdown(whole), whole, 'a balanced answer is left alone')
  assert.equal(closeMarkdown('````markdown\n```js\nx\n```'), '````markdown\n```js\nx\n```\n````', 'closed with the outer fence')
  const code = '````md\n```js\n**x and _y\n```\n````\n\nfin'
  assert.equal(closeMarkdown(code), code, 'markers inside the outer block are code, not emphasis')
})

// ── The part being written ───────────────────────────────────────────────────────────────────────────────────────

/** A page's own reading of the HTML `marked` writes. */
function page(source: string): FakeElement {
  const root = document.createElement('div') as unknown as FakeElement
  let at = root
  for (const [, close, tag, attrs, words] of source.matchAll(/<(\/?)([a-z0-9]+)([^>]*)>|([^<]+)/g)) {
    if (words) at.appendChild(document.createTextNode(words) as unknown as FakeText)
    else if (close) at = at.parentElement!
    else {
      const el = at.appendChild(document.createElement(tag!) as unknown as FakeElement)
      for (const [, name, value] of attrs!.matchAll(/([a-z]+)="([^"]*)"/g)) el.setAttribute(name!, value!)
      if (tag !== 'br' && tag !== 'hr') at = el
    }
  }
  return root
}
const patch = (now: FakeElement, next: FakeElement) => patchNodes(now as unknown as Node, next as unknown as Node)

test('as an answer grows, what it already says is left alone: the table she slid, the link under her finger, the words she selected', () => {
  const table = 'Tres sitios para el sábado, con [su mapa](https://example.com/mapa):\n\n| Sitio | Barrio | Mesa |\n|---|---|--:|\n| Casa Lola | Ruzafa | 21:00 |\n'
  const text = `${table}| El Pósito | *Cabanyal* | 21:30 |\n| La Tasca | | |\n\n1. **Casa Lola** es la que más se parece a la del año pasado\n2. en El Pósito hay que llamar\n\n\`\`\`\n21:00 Casa Lola\n\`\`\`\n\n¿Reservo?`
  const now = page('')
  const said = new Map<string, FakeElement>()
  for (let n = 1; n <= text.length; n++) {
    patch(now, page(html(closeMarkdown(text.slice(0, n)))))
    // It always reads as if it had been written at once.
    assert.ok(now.isEqualNode(page(html(closeMarkdown(text.slice(0, n))))), `at ${n}: ${text.slice(0, n)}`)
    if (n === table.length) for (const tag of ['a', 'table', 'td']) said.set(tag, now.querySelector(tag)!)
  }
  assert.equal(said.size, 3)
  for (const [tag, el] of said) assert.ok(now.querySelector(tag) === el, tag)
})

test('the paragraph being written only grows: a selection in it is not let go', () => {
  const now = page('<p>Casa Lola, en Ruz</p>')
  const words = now.querySelector('p')!.firstChild as FakeText
  const written: number[] = []
  const write = words.replaceData.bind(words)
  words.replaceData = (at, count, data) => { written.push(at, count); write(at, count, data) }
  patch(now, page('<p>Casa Lola, en Ruzafa, a las <strong>nueve</strong></p>'))
  assert.ok(now.querySelector('p')!.firstChild === words)
  assert.equal(words.data, 'Casa Lola, en Ruzafa, a las ')
  assert.deepEqual(written, ['Casa Lola, en Ruz'.length, 0], 'nothing before its end is written again')
})

test('what the page measured of a table is kept; what the answer no longer says of it goes', () => {
  const now = page('<div class="prose-table-scroll" role="group"><table class="table-pairs"><tr><td align="right">1</td></tr></table></div>')
  now.querySelector('div')!.setAttribute('tabindex', '0')
  const cell = now.querySelector('td')
  patch(now, page('<div class="prose-table-scroll" role="group"><table><tr><td align="left">1</td><td>2</td></tr></table></div>'))
  assert.equal(now.querySelector('div')!.getAttribute('tabindex'), '0')
  assert.equal(now.querySelector('table')!.hasAttribute('class'), false)
  assert.ok(now.querySelector('td') === cell)
  assert.equal(cell!.getAttribute('align'), 'left')
})

test('in the chat, the words Faro is writing are the same ones as they grow', async (t) => {
  const c = await openChat(t, [{ id: 'cnv_faro', title: 'Faro', main: true, said: [{ id: 'msg_1', seq: 1, role: 'user', content: '¿Dónde cenamos?', createdAt: new Date().toISOString() }] }])
  await c.hears({ type: 'run.started', conversationId: 'cnv_faro', agentId: 'agt_faro' })
  const began = 'Mesa para seis, '.repeat(20)
  await c.writes('cnv_faro', `${began}el sáb`)
  const words = c.$('.prose-part').firstChild
  await c.writes('cnv_faro', 'ado a las nueve')
  assert.equal(c.words(c.$('.prose-part')), `${began}el sábado a las nueve`)
  assert.ok(c.$('.prose-part').firstChild === words, 'they were written again')
})
