import { test } from 'node:test'
import assert from 'node:assert/strict'
import { searchDomainScope } from '../src/tools/search-domains.ts'

test('site restrictions intersect at the narrower host, including www, and a child exclusion never removes its parent', () => {
  const a=searchDomainScope('trigram (site:docs.example.org OR site:support.example.net) -site:secret.docs.example.org',['example.org'],['retired.example.org'])
  assert.equal(a.topic,'trigram')
  assert.equal(searchDomainScope('trigram site:example.org OR site:example.net').topic,'trigram')
  assert.deepEqual(a.domains,['docs.example.org'])
  assert.deepEqual(a.excludeDomains,['retired.example.org','secret.docs.example.org'])
  assert.ok(a.accept('https://api.docs.example.org/read'))
  for (const u of ['https://notdocs.example.org','https://example.org','https://secret.docs.example.org','https://docs.example.org.other.example']) assert.ok(!a.accept(u))
  const b=searchDomainScope('site:example.org -site:old.www.example.org',['www.example.org'])
  assert.deepEqual(b.domains,['www.example.org'])
  assert.ok(!b.accept('https://example.org'))
  assert.ok(b.accept('https://www.example.org/read'))
  for (const q of ['x site:elsewhere.example','x site:example.org -site:example.org','x site:invalid','x site:127.0.0.1','x site:example.org/private']) {
    const s=searchDomainScope(q,['example.org'])
    assert.ok(s.empty)
    assert.ok(!s.accept('https://example.org'))
  }
})
