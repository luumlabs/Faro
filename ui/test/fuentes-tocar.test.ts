import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { sourcesOf } from '../src/components/chat/thread.ts'
import { brandOfAddress } from '../src/art/marks.ts'
import { t } from '../src/i18n/index.ts'
import type { Message } from '../src/api/store.ts'

type El = { type: unknown; props: Record<string, any> }
/** chat/Thread.tsx as it is, with React's drawing replaced (an element is { type, props }; hooks compute in place). */
function threadModule(): Record<string, any> {
  const react = {
    memo: (f: unknown) => f,
    useMemo: (f: () => unknown) => f(),
    useState: (v: unknown) => [v, () => {}],
    useRef: (current: unknown) => ({ current }),
    useContext: () => undefined,
    useEffect: () => {},
    useId: () => 'id',
  }
  const jsx = (type: unknown, props: Record<string, any>) => ({ type, props })
  const deps: Record<string, unknown> = {
    react,
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-dom': { createPortal: (children: unknown) => ({ type: 'portal', props: { children } }) },
    '../i18n/index.ts': { t },
    '../art/marks.ts': { brandOfAddress },
    '../art/Marks.tsx': { Mark: 'Mark' },
    './Reader.tsx': { useReader: () => undefined },
  }
  const module = { exports: {} as Record<string, any> }
  const code = transformSync(readFileSync(new URL('../src/chat/Sources.tsx', import.meta.url), 'utf8'), { loader: 'tsx', format: 'cjs', jsx: 'automatic' }).code
  runInNewContext(code, { module, exports: module.exports, require: (name: string) => deps[name] ?? {} })
  return module.exports
}
function all(node: unknown, out: El[] = []): El[] {
  if (Array.isArray(node)) for (const n of node) all(n, out)
  else if (node && typeof node === 'object' && 'type' in node) {
    out.push(node as El)
    all((node as El).props?.children, out)
  }
  return out
}
const textOf = (node: unknown): string => (typeof node === 'string' || typeof node === 'number' ? String(node) : Array.isArray(node) ? node.map(textOf).join(' ') : node && typeof node === 'object' && 'props' in node ? textOf((node as El).props.children) : '')

/*
 * The sources under an answer, that she can touch (docs/visual/diseno-articulos.md §1.8; critica.md §6.3, §11.4 A4):
 * each one names the step that read or found it (what the Mac opens it by: api/reader.ts), the row shows each site
 * with its drawn mark and never a number in a circle (the number is in its name), and what the Mac says of a source
 * for its slip is read with care.
 */

let seq = 0
const said = (calls: { name: string }[]): Message => ({ id: `m${++seq}`, seq, conversationId: 'c', role: 'assistant', content: '', reasoning: '', source: 'agent', hidden: false, createdAt: '', toolCalls: calls.map((c, i) => ({ id: `c${seq}_${i}`, name: c.name, arguments: '{}' })) })
const result = (m: Message, i: number, content: string): Message => ({ id: `r${++seq}`, seq, conversationId: 'c', role: 'tool', content, reasoning: '', source: 'tool', hidden: false, createdAt: '', toolCallId: m.toolCalls![i]!.id, toolName: m.toolCalls![i]!.name })

test('each source names the step that read or found it, and its title as that step said it', () => {
  const a = said([{ name: 'web_fetch' }, { name: 'browser_open' }])
  const fetched = result(a, 0, '# El faro vuelve   a encenderse\nhttps://www.diario.example/cultura/faro?utm_source=x\n\nTexto')
  const browsed = result(a, 1, 'Ahora en: (sin título) — https://bbc.example/news/faro\n\n## Texto')
  assert.deepEqual(sourcesOf([a, fetched, browsed]), [
    { url: 'https://www.diario.example/cultura/faro', site: 'diario.example', from: fetched.id, title: 'El faro vuelve a encenderse' },
    { url: 'https://bbc.example/news/faro', site: 'bbc.example', from: browsed.id },
  ])
  // A search that found them: each names the search's message.
  const b = said([{ name: 'web_search' }])
  const found = result(b, 0, 'Resultados:\n- Faros del mundo — https://revista.example/faros\n- La torre — https://enciclopedia.example/torre')
  assert.deepEqual(sourcesOf([b, found]).map((s) => [s.site, s.from, s.title]), [['revista.example', found.id, 'Faros del mundo'], ['enciclopedia.example', found.id, 'La torre']])
})

test('one accessible button shows miniature sites and the source total', () => {
  const { Sources } = threadModule()
  const sites = ['github.com', 'diario.example', 'diario.example']
  const sources = sites.map((site, i) => ({ site, url: 'https://' + site + '/' + i, title: 'Source ' + i }))
  const row = Sources({ sources })
  const elements = all(row)
  const buttons = elements.filter(el => el.type === 'button')
  assert.equal(buttons.length, 1)
  assert.equal(buttons[0]!.props['aria-label'], t('articulos.abrirFuentes', { n: 3 }))
  assert.equal(buttons[0]!.props['aria-expanded'], false)
  assert.equal(buttons[0]!.props['aria-haspopup'], 'dialog')
  assert.equal(elements.filter(el => el.props.source).length, 2)
  assert.equal(textOf(row).replace(/\s+/g, ' ').trim(), 'Fuentes 3')
  assert.ok(!elements.some(el => el.type === 'a' || el.type === 'portal'))
  assert.equal(Sources({ sources: [] }), null)
})

test('Reddit carries every structured thread and distinguishes a blocked read from links in the result text', () => {
  const asking = said([{ name: 'web_reddit' }])
  const threads = ['maps', 'geography'].map((name, i) => ({
    title: 'Discussion ' + i, url: 'https://www.reddit.com/r/' + name + '/comments/abc' + i + '/map/'
  }))
  const response = result(asking, 0, threads.map(row => '# ' + row.title + '\n' + row.url + '\nResult').join('\n\n'))
  const sources = sourcesOf([asking, { ...response, researchSources: threads }])
  assert.deepEqual(sources.map(s => [s.title, s.url, s.from]), threads.map(s => [s.title, s.url, response.id]))
  assert.deepEqual(sourcesOf([asking, { ...response, researchSources: [] }]), [])
})
