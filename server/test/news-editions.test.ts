import { test } from 'node:test'
import assert from 'node:assert/strict'
import { explicitNewsDay, mentionedNewsDays, relatedNewsEdition } from '../src/tools/news-editions.ts'
import type { SearchHit } from '../src/tools/research-snapshot.ts'

const day = '2024-09-12'

test('date hints have to name one valid calendar day and preserve distinct event and publication dates', () => {
  for (const date of ['12 de septiembre de 2024', 'September 12th, 2024', '12 September 2024', day]) assert.equal(explicitNewsDay(date), day)
  for (const date of ['2025-02-29', '31 de abril de 2026', '03/04/2025', 'September 2024']) assert.equal(explicitNewsDay(date), undefined)
  assert.equal(explicitNewsDay('December 3, 2024 and 2024-12-03'), '2024-12-03')
  assert.equal(explicitNewsDay('December 3rd, 2024 and December 4th, 2024'), undefined)
  assert.deepEqual([...mentionedNewsDays('Published September 13, 2024 about the vote on September 12, 2024')], ['2024-09-13', day])
})

test('a terminal snapshot keeps the verified edition and never upgrades a legacy passage to evidence for that day', async () => {
  const { parseResearchSnapshot, partialResearchContent, partialResearchUrls, snapshotForNewsEditions } = await import('../src/tools/research-snapshot.ts')
  const primary: SearchHit = {title: 'Decision', url: 'https://publisher.example/edition', source: 'publisher-archive', published: day, snippet: ''}
  const later = { ...primary, url: 'https://wire.example/other', source: 'bing-news', published: '2024-11-20' }
  const snapshot = { version: 1 as const, stage: 'reading' as const, resumed: true, requestKey: 'a'.repeat(64), questionCount: 1,
    hits: [primary, later].map(hit => ({hit, questions: [0]})), attempts: [{url: primary.url, status: 'started' as const}, {url: later.url, status: 'missed' as const, detail: 'lectura sin pasaje · edición del archivo sin confirmar'}],
    readings: [{url: primary.url, requestedUrl: primary.url, title: primary.title, excerpt: 'The receipt gives its effective date.', question: 0}] }
  assert.ok(parseResearchSnapshot(snapshot))
  const legacy = snapshotForNewsEditions(snapshot, day)
  assert.deepEqual(legacy.readings, [])
  assert.match(partialResearchContent(legacy), /pendiente de pasaje/)
  assert.deepEqual(partialResearchUrls(legacy), [])
  const current = { ...snapshot, newsDay: day, readings: [{ ...snapshot.readings[0], verifiedForDay: day }] }
  assert.ok(parseResearchSnapshot(current))
  assert.match(partialResearchContent(current), /receipt gives its effective date/)
  assert.deepEqual(partialResearchUrls(current), [primary.url])
})

test('a later edition can refer back to the requested day without spending a read on a different year', () => {
  const news = (title: string, published = '2026-09-12') => relatedNewsEdition({
    title, source: 'bing-news', url: 'https://daily.example/news', snippet: '', published,
  }, day)
  assert.equal(news('Interest rate decision on September 12th, 2026'), false)
  assert.equal(news('Decisión de tipos del 12 de septiembre de 2026'), false)
  assert.equal(news('Un año después de la decisión del banco'), true)
  assert.equal(news('The consequences of the decision of September 12'), true)
  assert.equal(news('Tipos del 12 de septiembre de 2026 respecto al 12 de septiembre de 2024'), true)
  assert.equal(news('Rate change explained', '2024-09-13'), true)
})
