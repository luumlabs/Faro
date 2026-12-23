import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLanguage } from '../src/i18n/index.ts'
import { purchaseAuthorize } from '../src/tools/purchase.ts'
import type { Action } from '../src/gate/policy.ts'
import type { ToolContext } from '../src/tools/types.ts'

/*
 * What a permission card says besides its row names (the interface names the rows: ui/test/filas-en-su-idioma.test.ts)
 * is the server's, in her language: a purchase authorized ahead and a new agent read in English from end to end.
 */

function inEnglish(body: () => void) {
  setLanguage('en')
  try {
    body()
  } finally {
    setLanguage('auto')
  }
}

test('a purchase authorized ahead: every value on its card is in her language', () => {
  const ctx = { agent: { id: 'agt_main', name: 'Faro' } } as unknown as ToolContext
  inEnglish(() => {
    const a = purchaseAuthorize.describe({ what: 'a cabin suitcase', max_amount: 60, currency: 'EUR' }, ctx) as Action
    assert.equal(a.title, 'Buy “a cabin suitcase” for up to €60.00 without asking you again')
    assert.equal(a.details.Sitio, 'Whichever store has it')
    assert.equal(a.details.Pagos, 'One purchase only')
    assert.match(a.details.Caduca!, /^[A-Z][a-z]+ \d{1,2}$/, 'a day as she writes it in English')
    assert.equal(a.details['Vale para'], 'Faro')
  })
  const es = purchaseAuthorize.describe({ what: 'una maleta de cabina', max_amount: 60, currency: 'EUR' }, ctx) as Action
  assert.equal(es.details.Pagos, 'Una sola compra')
})
