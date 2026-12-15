import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parseResearchSnapshot, partialResearchUrls, type ResearchSnapshot } from '../src/tools/research-snapshot.ts'

test('old checkpoints cannot show withdrawn Reddit sources, including redirects and shortened links', () => {
  const paper = 'https://docs.example.org/paper'
  const source = { title: 'Retained paper', url: paper, snippet: '', source: 'brave' }
  const state: ResearchSnapshot = {
    version: 1, requestKey: 'f'.repeat(64), stage: 'reading', resumed: true, questionCount: 1,
    withdrawnReddit: ['fired1'], hits: [{ hit: source, questions: [0] }], attempts: [{ url: paper, status: 'started' }],
    readings: [{ requestedUrl: paper, url: paper, title: source.title, excerpt: 'Public reading', question: 0 }],
  }
  assert.deepEqual(partialResearchUrls(state), [paper])
  for (const url of ['https://www.reddit.com/r/ceramics/comments/fired1/',
    'https://redd.it/fired1', 'https://www.reddit.com/r/ceramics/comments/fired1/topic/comm01/']) {
    assert.equal(parseResearchSnapshot({ ...state, hits: [...state.hits, { hit: { ...source, url }, questions: [0] }] }), undefined)
    assert.equal(parseResearchSnapshot({ ...state, readings: [{ ...state.readings[0], url }] }), undefined)
  }
})
