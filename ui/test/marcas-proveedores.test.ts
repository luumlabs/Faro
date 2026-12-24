import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { strokesOf } from '../src/art/brands.ts'
import { connectionMark, modelMark, providerMark, type MarkRef } from '../src/art/marks.ts'

/*
 * Asked for (14 nov 2026): in Ajustes › Modelo each AI provider carries its drawn mark, in the hand of the other
 * marks (art/brands.ts). The mark comes from the provider's id in Faro's own catalog, never from a name.
 */

const brand = (id: string): MarkRef => ({ kind: 'brand', id }) as MarkRef

/** The providers Faro's server offers: every `id: '…'` followed by its `label:` in server/src/providers. */
function catalogIds(): string[] {
  const dir = new URL('../../server/src/providers/', import.meta.url)
  const ids = new Set<string>()
  for (const file of readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    for (const m of readFileSync(new URL(file, dir), 'utf8').matchAll(/\n\s+id: '([a-z0-9-]+)',\n\s+label: '/g)) ids.add(m[1]!)
  }
  return [...ids]
}

test('every provider in the catalog has its own drawn mark, and the drawing exists', () => {
  const ids = catalogIds()
  assert.ok(ids.length >= 11 && ids.includes('anthropic') && ids.includes('google'), ids.join(','))
  for (const id of ids.filter((x) => x !== 'local')) {
    const mark = providerMark(id, 'whatever it is called')
    assert.equal(mark.kind, 'brand', `${id} has no mark of its own`)
    assert.ok(strokesOf(mark).length >= 1, id)
  }
  // Gemini is its sparkle, not Google's G.
  assert.deepEqual(providerMark('google', 'Google Gemini'), brand('gemini'))
})

test('a local model: Ollama and LM Studio by the name Faro gives them; any other, the screen', () => {
  assert.deepEqual(providerMark('local', 'Ollama'), brand('ollama'))
  assert.deepEqual(providerMark('local', 'LM Studio'), brand('lmstudio'))
  assert.deepEqual(providerMark('local', 'Mi servidor'), { kind: 'glyph', id: 'screen' })
  // A provider Faro does not draw yet gets its seal, never another house's mark.
  const unknown = providerMark('nuevo', 'Nuevo Proveedor')
  assert.equal(unknown.kind, 'seal')
  assert.equal(providerMark('constructor', 'x').kind, 'seal', 'an inherited property is not a provider')
})

test('oMLX carries its own mark, and Qwen4 carries Qwen\'s', () => {
  assert.deepEqual(providerMark('local', 'oMLX'), brand('omlx'))
  assert.deepEqual(providerMark('local', 'Splash'), brand('splash'))
  assert.deepEqual(modelMark('local', 'qwen4-oq4e'), brand('qwen'))
  assert.equal(modelMark('local', 'ejemplo3'), undefined)
  assert.equal(modelMark('openai', 'qwen4-oq4e'), undefined)
  for (const id of ['omlx', 'qwen', 'splash', 'meta'] as const) {
    const mark = brand(id)
    assert.ok(strokesOf(mark).length >= 1, id)
  }
})

test('an AI provider\'s own sites mark a connection to it', () => {
  assert.deepEqual(connectionMark({ url: 'https://api.openai.com/v1' }), brand('openai'))
  assert.deepEqual(connectionMark({ url: 'https://chat.openai.com/x' }), brand('chatgpt'))
  assert.deepEqual(connectionMark({ url: 'https://openrouter.ai/api' }), brand('openrouter'))
})

test('OpenRouter identifies known families by catalog namespace; obscure names retain their provider', () => {
  assert.deepEqual(modelMark('openrouter', 'anthropic/claude-sonnet'), brand('anthropic'))
  assert.deepEqual(modelMark('openrouter', 'deepseek/deepseek-chat'), brand('deepseek'))
  assert.deepEqual(modelMark('openrouter', 'qwen/qwen3'), brand('qwen'))
  assert.deepEqual(modelMark('local', 'mlx-community/Qwen4-35B'), brand('qwen'))
  // A local model is known by its own name, whoever published that build; the publisher's name alone says nothing.
  assert.deepEqual(modelMark('local', 'acme/Qwen4-35B-GGUF:Q4_K_M'), brand('qwen'))
  assert.equal(modelMark('local', 'qwen/otra-cosa'), undefined)
  // The other open families Faro draws, by their own names too.
  assert.deepEqual(modelMark('local', 'deepseek-r1:8b'), brand('deepseek'))
  assert.deepEqual(modelMark('local', 'acme/gpt-oss-20b-4bit'), brand('openai'))
  assert.equal(modelMark('local', 'gpt-ossify'), undefined)
  assert.deepEqual(modelMark('local', 'acme/Muse-Ejemplo-30B-GGUF:Q4_K'), brand('meta'))
  assert.deepEqual(modelMark('local', 'llama3.2:3b'), brand('meta'))
  assert.equal(modelMark('local', 'museum-7b'), undefined)
  // Its engine may serve another model under the name of the one there was: the drawing goes with what it is called.
  assert.deepEqual(modelMark('local', 'acme/Qwen4-35B-4bit', 'Muse Ejemplo 30B'), brand('meta'))
  assert.equal(modelMark('local', 'qwen4', 'Ejemplo 7B'), undefined)
  assert.deepEqual(['Qwen4 35B A3B', 'Deepseek r1 8B', 'Gpt oss 20B'].map((name) => modelMark('local', 'x', name)), ['qwen', 'deepseek', 'openai'].map(brand))
  assert.deepEqual(modelMark('openrouter', 'qwen/qwen3', 'Muse'), brand('qwen'))
  assert.equal(modelMark('openrouter', 'other/anthropic-claude'), undefined)
  assert.equal(modelMark('openrouter', 'openai/'), undefined)
  assert.equal(modelMark('local', 'qwenish'), undefined)
})

test('Ajustes › Modelo puts the mark beside each provider and each model on this Mac', () => {
  const page = readFileSync(new URL('../src/ajustes/Modelo.tsx', import.meta.url), 'utf8')
  assert.match(page, /<Named mark=\{providerMark\(p\.id, p\.label\)\}>\{p\.label\}<\/Named>/)
  assert.match(page, /<Named mark=\{providerMark\('local', s\.label\)\}>\{s\.label\}<\/Named>/)
})
