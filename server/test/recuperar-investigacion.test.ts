import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseResearchSnapshot, partialResearchContent, partialResearchUrls, type ResearchSnapshot } from '../src/tools/research-snapshot.ts'
const one = 'https://papers.example/east'
const two = 'https://annual.example/west'

test('only bounded source metadata and observed URLs can be rendered or resumed', () => {
  const hit = { url: one, title: 'Reporte', snippet: 'A citation in the text https://unrelated.example/link', source: 'brave' }
  const good: ResearchSnapshot = {
    version: 1,
    requestKey: 'c'.repeat(64),
    stage: 'reading',
    resumed: true,
    questionCount: 2,
    hits: [{ hit, questions: [0] }],
    attempts: [{ url: one, status: 'started' }],
    readings: [{ url: one, requestedUrl: one, title: 'Reporte', excerpt: 'Pasaje verificado', question: 0 }],
  }
  assert.ok(parseResearchSnapshot(good))
  assert.deepEqual(partialResearchUrls(good), [one])
  const unread = { hit: { ...hit, url: two, snippet: 'Unopened index claim' }, questions: [1] }
  const mixed = { ...good, hits: [...good.hits, unread] }
  assert.deepEqual(partialResearchUrls(mixed), [one])
  assert.doesNotMatch(partialResearchContent(mixed), /Unopened index claim/)
  const preview = { ...mixed, hits: [...good.hits, { ...unread, preview: true as const }] }
  assert.deepEqual(partialResearchUrls(preview), [one, two])
  assert.match(partialResearchContent(good), /Consulta 2 pendiente/)
  for (const url of [
    'http://localhost/test',
    'https://papers.example/auth?api_key=sensitive',
    'https://person:password@papers.example/page',
    'https://papers.example/page?AWSAccessKeyId=synthetic',
    'https://papers.example/page?GoogleAccessId=synthetic',
  ]) {
    assert.equal(parseResearchSnapshot({ ...good, hits: [{ hit: { ...hit, url }, questions: [0] }] }), undefined)
  }
  assert.equal(parseResearchSnapshot({ ...good, readings: [{ ...good.readings[0], requestedUrl: two }] }), undefined)
  for (const snippet of ['Authorization: Basic dGVzdA==', 'Set-Cookie: auth_session=synthetic']) {
    assert.equal(parseResearchSnapshot({ ...good, hits: [{ hit: { ...hit, snippet }, questions: [0] }] }), undefined)
  }
  assert.equal(parseResearchSnapshot({ ...good, redditStatus: ['empty'] }), undefined)
  assert.equal(parseResearchSnapshot({ ...good, completed: [{ source: 'free-form-key', question: 0 }] }), undefined)
  assert.equal(parseResearchSnapshot({ ...good, rawHtml: '<html>raw</html>' }), undefined)
  assert.equal(parseResearchSnapshot({ ...good, questionCount: '2' }), undefined)
})
