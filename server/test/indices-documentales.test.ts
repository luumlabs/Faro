import { test } from 'node:test'
import assert from 'node:assert/strict'
import { appleGuidePage } from '../src/tools/official-docs.ts'

test('Apple route identity preserves regional locale and edition through slash and campaign variants', () => {
  const path='/guide/safari/history-sfri123/18.0/mac/13.0'
  const origin='https://support.apple.com'
  const neutral=appleGuidePage(origin+path)
  assert.ok(neutral)
  assert.equal(neutral.locale,'en-us')
  assert.deepEqual(appleGuidePage(origin+'/en-us'+path+'/?utm_source=test#history'),neutral)
  assert.deepEqual(appleGuidePage(origin+'/es-mx'+path+'/?utm_campaign=test'),{...neutral,lang:'es',locale:'es-mx'})
  assert.deepEqual(appleGuidePage(origin+'/en-ie'+path),{...neutral,locale:'en-ie'})
  for (const suffix of ['?ref=unmapped','?utm_source=ok&version=27','?locale=es-es','?token=private','?utm=unknown']) {
    assert.equal(appleGuidePage(origin+path+suffix),undefined)
  }
})
