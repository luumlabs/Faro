import { test } from 'node:test'
import assert from 'node:assert/strict'
import { setLanguage } from '../src/i18n/index.ts'
import { displayText, toSecondPerson, withPerson } from '../src/memory/view.ts'

test('memoria: facts read in the second person', () => {
  const pairs: [string, string][] = [
    ['Vive en Austin con su pareja', 'Vives en Austin con tu pareja'],
    ['Se llama Hermes y vive en Valencia.', 'Te llamas Hermes y vives en Valencia.'],
    ['Su hermana Ana cumple años el 14 de marzo', 'Tu hermana Ana cumple años el 14 de marzo'],
    ['No le gusta madrugar', 'No te gusta madrugar'],
    ['Prefiere que le hablen de tú', 'Prefieres que te hablen de tú'],
    ['Nació en Sevilla', 'Naciste en Sevilla'],
    ['Estudió diseño en Madrid', 'Estudiaste diseño en Madrid'],
    ['Se mudó a Austin el mes pasado', 'Te mudaste a Austin el mes pasado'],
    ['Ana es su hermana', 'Ana es tu hermana'],
    ['Es diseñadora. Vive en Valencia; tiene dos gatos.', 'Eres diseñadora. Vives en Valencia; tienes dos gatos.'],
  ]
  for (const [third, second] of pairs) assert.equal(toSecondPerson(third), second)
  // What is not about the person stays as it is.
  assert.equal(toSecondPerson('Ana cumple el 14 de marzo'), 'Ana cumple el 14 de marzo')
  assert.equal(toSecondPerson('Soy alérgico a la penicilina'), 'Soy alérgico a la penicilina')
  // «» quotes, inline code kept for Markdown, and no internal ids.
  assert.equal(displayText('Quiere usar `convertir` en "Atajos" (mem_8ide5xayjatgqx)'), 'Quieres usar `convertir` en «Atajos»')
})

test('memoria: facts in English read in the second person too', (t) => {
  const pairs: [string, string][] = [
    ['Lives in Austin with her partner', 'You live in Austin with your partner'],
    ['She lives in Valencia and works as a nurse.', 'You live in Valencia and work as a nurse.'],
    ['Her sister Ana has a birthday on March 14', 'Your sister Ana has a birthday on March 14'],
    ['She doesn’t eat gluten. Prefers short answers.', 'You don’t eat gluten. You prefer short answers.'],
    ["He isn't on call when he travels", "You aren't on call when you travel"],
    ['He studies at night because he works all day with his brother', 'You study at night because you work all day with your brother'],
    ['They have two cats and they love their garden', 'You have two cats and you love your garden'],
    ['She moved to Austin last month', 'You moved to Austin last month'],
    ['Is a designer; teaches herself German', 'You are a designer; you teach yourself German'],
  ]
  for (const [third, second] of pairs) assert.equal(toSecondPerson(third), second)
  // About someone else, already addressed to her, or a «He» that is Spanish: as it is.
  for (const same of ['Ana lives in Lima with her son', 'You like early trains', 'He comprado los billetes', 'Moved to Austin last month', 'Hermes is her dog']) assert.equal(toSecondPerson(same), same)
  setLanguage('en')
  t.after(() => setLanguage('es'))
  assert.equal(displayText('Wants "Atlas" in `code "as is"` (mem_8ide5xayjatgqx)'), 'You want “Atlas” in `code "as is"`')
  assert.equal(withPerson({ content: '', version: 0 }, { name: 'Ana', city: 'Lima' }), '## About you\nYour name is Ana and you live in Lima.')
  // Written when the app spoke Spanish: one heading and one line, in the language of now.
  assert.equal(
    withPerson({ content: '## Sobre ti\nTe llamas Ana.\n- Vives en Madrid.\n- You work at a school.', version: 3 }, { name: 'Ana', city: 'Lima' }),
    '## About you\nYour name is Ana and you live in Lima.\n- You work at a school.',
  )
  assert.equal(withPerson({ content: '## About you\nYour name is Ana.', version: 1 }, { name: 'Ana María', city: '' }), '## About you\nYour name is Ana María.')
})

test('memoria: the name goes under one «Sobre ti», never a second heading', () => {
  const out = withPerson({ content: '## Sobre ti\nTe llamas Hermes.\n- Trabajas en Google.\n\n## Quién eres\n- Vives en Lima.', version: 2 }, { name: 'Hermes', city: 'Valencia' })
  assert.equal(out, '## Sobre ti\nTe llamas Hermes y vives en Valencia.\n- Trabajas en Google.')
})
