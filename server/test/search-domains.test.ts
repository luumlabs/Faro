import { test } from 'node:test'
import assert from 'node:assert/strict'
import { matchesSiteQuery } from '../src/tools/search-domains.ts'

test('a question that names sites takes only what is in them, and never what is in an excluded one', () => {
  const asked = 'trigram (site:docs.example.org OR site:https://support.example.net/help) -site:old.docs.example.org'
  const taken = ['https://docs.example.org/read', 'https://api.docs.example.org/read', 'https://support.example.net/']
  const left = ['https://example.org/', 'https://notdocs.example.org/', 'https://docs.example.org.other.example/', 'https://old.docs.example.org/read', 'not an address']
  assert.deepEqual([...taken, ...left].filter(url => matchesSiteQuery(url, asked)), taken)
  assert.ok(matchesSiteQuery('https://example.org/', 'trigram -site:docs.example.org'))
  assert.ok(matchesSiteQuery('https://anything.example/', 'a website: how it works'))
})
