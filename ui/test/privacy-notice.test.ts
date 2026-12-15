import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentType } from 'react'
import { readFileSync } from 'node:fs'
import { html, load } from './support/render.ts'
import { tIn } from '../src/i18n/index.ts'

test('privacy details are bundled before pairing and available again in Your data', async () => {
  const { PrivacyNotice } = await load<{ PrivacyNotice: ComponentType }>('src/ajustes/PrivacyNotice.tsx')
  const markup = html(createElement(PrivacyNotice))
  assert.match(markup, /aria-haspopup="dialog"/)
  assert.match(markup, /<dialog[^>]+aria-labelledby="([^"]+)"[^>]*>.*<h2 id="\1"/)
  assert.doesNotMatch(markup, /href=|https?:|<iframe/)
  for (const lang of ['en', 'es'] as const) {
    for (const key of ['privacidadBaseTexto', 'privacidadModelosTexto', 'privacidadRedTexto',
      'privacidadAvisosTexto', 'privacidadControlTexto'] as const) {
      const body = tIn(lang, `ajustes.${key}`)
      assert(body.length > 60)
      if (lang === 'es') assert(markup.includes(body))
    }
  }
  for (const name of ['Pair', 'Ajustes', 'Welcome']) {
    const view = readFileSync(new URL(`../src/views/${name}.tsx`, import.meta.url), 'utf8')
    assert.match(view, /<PrivacyNotice \/>/)
  }
})
