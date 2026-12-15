import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createElement, type ComponentType } from 'react'
import { html, load } from './support/render.ts'
import type { SessionOffer } from '../../shared/session-offer.ts'

test('the compact choice names its destination, offers alternatives and guards double taps', async () => {
  const { SessionSuggestion } = await load<{ SessionSuggestion: ComponentType<{
    offer: SessionOffer; busy: boolean; choose: () => void
  }> }>('src/chat/SessionSuggestion.tsx')
  const render = (offer: SessionOffer, busy = false) =>
    html(createElement(SessionSuggestion, { offer, busy, choose: () => assert.fail('render cannot navigate') }))
  const offer: SessionOffer = { id: 's', title: 'Proyecto Aula', suggested: 'new', turns: 3 }
  const fromFaro = render(offer)
  assert.match(fromFaro, /Proyecto Aula/)
  assert.match(fromFaro, /3 preguntas/)
  assert.match(render({ ...offer, turns: 1 }), /una pregunta/)
  assert.doesNotMatch(render({ ...offer, turns: 0 }), /<small>/)
  assert.equal(fromFaro.match(/<button/g)?.length, 2)
  const options = render({ ...offer, suggested: 'existing', main: 'faro', existing: { id: 'b', title: 'Mi sesión de GitHub' } }, true)
  assert.match(options, /Proyecto Aula.*Mi sesión de GitHub/)
  const same = render({ ...offer, suggested: 'existing', existing: { id: 'b', title: 'Proyecto aula' } })
  assert.equal(same.split('</p>')[0]!.split('role="status"').at(-1)!.match(/proyecto aula/gi)?.length, 1)
  assert.equal(options.match(/<button/g)?.length, 4)
  assert.equal(options.match(/ disabled/g)?.length, 4)
  assert.equal(render({ ...offer, suggested: 'main', main: 'faro' }).match(/<button/g)?.length, 3)
})
