import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { test } from 'node:test'
import { createElement, type ComponentType } from 'react'
import { helperViews, type HelperView } from '../../shared/helpers.ts'
import { html, load } from './support/render.ts'

const job: HelperView = { id: 1, title: 'Trenes', phase: 'reading', revision: 0, sources: 1, sites: ['example.org'] }

test('only bounded helper status reaches the row, including on a historic interrupted turn', async () => {
  const items = helperViews([
    { ...job, sites: ['example.org', 'bad@example.org'], brief: 'private' }, job,
    { ...job, id: 2, title: 'Tiempo', phase: 'done' }, { ...job, id: 3, phase: 'unknown' },
  ])
  assert.deepEqual(items, [job, { ...job, id: 2, title: 'Tiempo', phase: 'done' }])
  const { Helpers } = await load<{ Helpers: ComponentType<{ items: HelperView[]; live: boolean }> }>('src/chat/Helpers.tsx')
  const draw = (live: boolean) => html(createElement(Helpers, { items, live }))
  assert.equal(draw(true).match(/aria-haspopup="dialog"/g)?.length, 2)
  assert.match(draw(true), /data-phase="reading"/)
  assert.match(draw(false), /data-phase="stopped"/)
  assert.match(draw(false), /data-phase="done"/)
  assert.doesNotMatch(draw(true), /private|example.org/)
  assert.equal(html(createElement(Helpers, { items: [], live: true })), '')
  const extended = Array.from({ length: 6 }, (_, i) => ({ ...job, id: i + 1, title: 'Tema ' + (i + 1) }))
  const expanded = html(createElement(Helpers, { items: extended, live: true }))
  assert.equal(expanded.match(/aria-haspopup="dialog"/g)?.length, 6)
  assert.match(expanded, /Tema 6/)
})

test('several work at once and none of them moves: the line over them does', () => {
  const css = readFileSync(new URL('../src/chat/helpers.css', import.meta.url), 'utf8')
  assert.doesNotMatch(css, /animation|@keyframes/)
})

test('the sources below the answer include only the pages read by helpers', async () => {
  const { turnSources } = await load<{ turnSources: (messages: unknown[]) => Array<{url: string}> }>('src/components/chat/steps.ts')
  const page = { url: 'https://example.org/rail', title: 'Ferrocarril' }
  const sources = turnSources([{ id: 'receipt', role: 'tool', toolName: 'parallel_work', toolCallId: 'batch',
    helpers: [job], content: 'https://unused.test', researchSources: [page] }])
  assert.deepEqual(sources.map(s => s.url), [page.url])
})

test('a follow-up is its own reply and only the original report inherits the helpers’ sources', async () => {
  const { threadRows, readStretch, sourcesOf } = await load<typeof import('../src/components/chat/thread.ts')>('src/components/chat/thread.ts')
  const msg = (seq: number, role: 'user' | 'assistant' | 'tool', content: string) => ({
    id: String(seq), seq, role, content, conversationId: 'topic', source: role === 'user' ? 'iphone' : 'agent',
    hidden: false, createdAt: '', reasoning: '',
  })
  const page = { url: 'https://example.org/tema', title: 'Tema' }
  const receipt = { ...msg(3, 'tool', ''), source: 'tool', toolName: 'parallel_work', toolCallId: 'start', helpers: [job], researchSources: [page] }
  const messages = [
    msg(1, 'user', 'Investiga'), { ...msg(2, 'assistant', ''), toolCalls: [{ id: 'start', name: 'parallel_work', arguments: '{}' }] },
    receipt, { ...msg(4, 'user', '¿Cuánto es 17 más 28?'), readAfter: 4 }, { ...msg(5, 'assistant', '45'), source: 'during-work' },
  ]
  const current = threadRows(messages, { running: true }).rows.at(-1)!
  assert(current.kind === 'agent' && current.live)
  const live = readStretch(current.stretches[0]!, 'topic', { live: true })
  assert.deepEqual(live.plain.map(m => m.content), ['45'])
  assert.equal(live.reading.answer, '')
  const rows = threadRows([...messages, msg(6, 'assistant', 'Informe'), msg(7, 'user', 'Otro tema'), msg(8, 'assistant', 'Siguiente')], { running: false }).rows
  const report = rows.at(-3)!
  assert(report.kind === 'agent' && report.sourceHistory)
  assert.deepEqual(sourcesOf(report.sourceHistory).map(s => s.url), [page.url])
  const saved = readStretch(report.stretches[0]!, 'topic', { live: false })
  assert.equal(saved.reading.answer, 'Informe')
  assert.deepEqual(saved.plain.map(m => m.content), ['45'])
  const next = rows.at(-1)!
  assert(next.kind === 'agent' && !next.sourceHistory)
})

test('interrupted research shows one panel on the final answer with direct and delegated pages', async () => {
  const { threadRows, sourcesOf } = await load<typeof import('../src/components/chat/thread.ts')>('src/components/chat/thread.ts')
  const msg = (seq: number, role: 'tool' | 'user' | 'assistant', content: string) => ({
    id: String(seq), seq, role, content, conversationId: 'topic', source: role === 'user' ? 'mac' : 'agent',
    hidden: false, createdAt: '', reasoning: '',
  })
  const pages = Array.from({ length: 12 }, (_, i) => ({ url: 'https://example.org/ficha/' + i, title: 'Ficha ' + i }))
  const messages = [
    msg(1, 'user', 'Estudia el caso'),
    { ...msg(2, 'assistant', 'Empiezo el estudio.'), toolCalls: [{ id: 'start', name: 'parallel_work', arguments: '{}' }] },
    { ...msg(3, 'tool', ''), source: 'tool', toolName: 'parallel_work', toolCallId: 'start', helpers: [job], researchSources: pages.slice(0, 11) },
    { ...msg(4, 'user', '¿Cómo vamos?'), readAfter: 4 }, { ...msg(5, 'assistant', 'Bien.'), source: 'during-work' },
    { ...msg(6, 'assistant', 'Compruebo el horario.'), toolCalls: [{ id: 'read', name: 'web_fetch', arguments: '{}' }] },
    { ...msg(7, 'tool', ''), source: 'tool', toolName: 'web_fetch', toolCallId: 'read', researchSources: pages.slice(11) },
    { ...msg(8, 'user', '¿Cuánto es 2+3?'), readAfter: 8 }, { ...msg(9, 'assistant', '5'), source: 'during-work' },
    msg(10, 'assistant', 'Informe.'), msg(11, 'user', 'Otra pregunta.'), msg(12, 'assistant', 'Siguiente.'),
  ]
  const rows = threadRows(messages, { running: false }).rows.filter(r => r.kind === 'agent')
  const sizes = rows.map(r => r.sourceHistory === null ? 0 :
    sourcesOf([...(r.sourceHistory ?? []), ...r.stretches.flatMap(s => s.messages)]).length)
  assert.deepEqual(sizes, [0, 0, 12, 0])
})

test('chips show checked links only while reading and never trust a model-supplied progress label', async () => {
  const reading = { checked: 2, total: 4 }
  const views = helperViews([
    { ...job, channel: 'youtube', reading: { ...reading, query: 'private' } },
    { ...job, id: 2, channel: 'guess', reading: { checked: 5, total: 4 } },
    { ...job, id: 3, reading: { checked: 0, total: 4 } },
    { ...job, id: 4, reading: { checked: 2, total: 100 } },
    { ...job, id: 5, phase: 'partial', reading: { checked: 4, total: 4 } },
  ])
  assert.deepEqual(views[0], { ...job, channel: 'youtube', reading })
  assert.equal(views[1]!.channel, undefined)
  assert(views.slice(1, 4).every(view => !view.reading))
  const { Helpers } = await load<typeof import('../src/chat/Helpers.tsx')>('src/chat/Helpers.tsx')
  const draw = (live: boolean) => html(createElement(Helpers, { items: views, live }))
  assert.match(draw(true), /2\/4/)
  assert.doesNotMatch(draw(true), /private|4\/4|5\/4/)
  assert.doesNotMatch(draw(false), /2\/4/)
})
