import { test } from 'node:test'
import assert from 'node:assert/strict'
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

test('memoria: the name goes under one «Sobre ti», never a second heading', () => {
  const out = withPerson({ content: '## Sobre ti\nTe llamas Hermes.\n- Trabajas en Google.\n\n## Quién eres\n- Vives en Lima.', version: 2 }, { name: 'Hermes', city: 'Valencia' })
  assert.equal(out, '## Sobre ti\nTe llamas Hermes y vives en Valencia.\n- Trabajas en Google.')
})
