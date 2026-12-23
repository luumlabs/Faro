import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'

/*
 * Asked for on 7 Dec 2026: Settings were «poco intuitivo y difícil de andar», and the local models hard to understand.
 *   - Where there is room (the Mac's window, an iPad on its side) the list of sections stays beside the page, so she
 *     goes from one thing to another without going back; on a phone it is still one level at a time.
 *   - «Modelo de IA» opens by saying which model answers and where it runs, then what runs on her Mac (explained, and
 *     always in view), then the cloud services: the connected ones first, the rest behind one line.
 *   - «Cómo trabajo» has separate groups for permissions, background reviews, voice and notifications instead of one list.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')

test('where there is room the sections stay beside the page; on a phone it is one level at a time', () => {
  const sheet = read('views/Ajustes.tsx')
  assert.match(sheet, /const WIDE = '\(min-width: 900px\)'/)
  // Beside the list something is always open: what is not working when attention is needed, else the first section.
  assert.match(sheet, /const page: Page \| 'root' = wide \? \(level === 'root' \? \(needsAttention \? 'salud' : 'tu'\) : level\) : level === 'salud' \? 'root' : level/)
  assert.match(sheet, /className=\{wide \? 'aj-sheet wide' : 'aj-sheet'\}/)
  assert.match(sheet, /\{wide \? <div className="aj-rail">\{entries\}<\/div> : null\}/)
  // The list is the same one in both layouts, and it says which section is open.
  assert.match(sheet, /<nav className="aj-entries" aria-label=\{t\('ajustes\.titulo'\)\}>/)
  assert.match(sheet, /current=\{current === 'modelo'\} onClick=\{\(\) => go\('modelo'\)\}/)
  assert.match(read('ajustes/parts.tsx'), /aria-current=\{current \? 'page' : undefined\}/)
  // Choosing a section beside the list keeps the focus on the list; only opening the sheet moves it.
  assert.match(sheet, /if \(!wide \|\| !opened\.current\) sheet\.current\?\.focus\(\{ preventScroll: true \}\)/)
  // Esc closes when the list is in view, and goes back one level on a phone.
  assert.match(sheet, /if \(parent\) go\(parent\)\n      else if \(page === 'root' \|\| wide\) onClose\(\)\n      else go\('root'\)/)

  assert.match(sheet, /const needsAttention = visibleFailing\.some\(p => !p\.optionalSetup\)/)
  assert.match(sheet, /\{needsAttention && trouble\}\s+\{entries\}\s+\{!needsAttention && trouble\}/)
  assert.equal(sheet.match(/className="aj-entry-group"/g)?.length, 3)
  const css = read('styles/ajustes.css')
  assert.match(css, /\.aj-sheet\.wide \{\n  grid-template-columns: 17\.5rem minmax\(0, 1fr\);/)
  assert.match(css, /\.aj-sheet\.wide > \.aj-head \{\n  grid-column: 1 \/ -1;/)
  // The open section sits under the same lens as the navigation.
  assert.match(css, /\.aj-rail \.aj-entry\[aria-current='page'\],\n\.aj-rail \.aj-entry\[aria-current='page'\]:hover \{\n  background: var\(--control-lens\);\n  box-shadow: var\(--control-lens-shadow\);\n\}/)
})

test('«Modelo de IA» says first what answers now, then her base, then the cloud', () => {
  const page = read('ajustes/Modelo.tsx')
  const body = page.slice(page.indexOf('export function Modelo('))
  const order = ['<Now ', "<Section label={t(server ? 'ajustes.enTuBase' : 'ajustes.enEstaMac')}>", "<Section label={t('ajustes.proveedores')}>", '<Significado />', '<Gasto />'].map((piece) => body.indexOf(piece))
  assert.ok(order.every((at) => at > 0), `every part is there: ${order}`)
  assert.deepEqual(order, [...order].sort((a, b) => a - b), 'in that order')
  // What runs on her Mac is explained and its models are in view, not behind a tap.
  assert.match(body, /<p className="aj-note">\{t\(server \? 'ajustes\.localCorreEnTuBase' : 'ajustes\.localQue'\)\}<\/p>/)
  assert.match(body, /<Models provider="local"/)
  // No program serving models: it says how to get one, and looks again on request.
  assert.match(body, /t\(server \? 'ajustes\.abreOllamaEnTuBase' : 'ajustes\.sinLocalComo'\)/)
  assert.match(body, /t\('ajustes\.buscarDeNuevo'\)/)
  // The services she has connected come first; the rest open from one line.
  assert.match(body, /const connected = cloud\.filter\(\(p\) => isOn\(p\) \|\| p\.id === main\?\.provider\)/)
  assert.match(body, /t\(connected\.length \? 'ajustes\.conectarOtro' : 'ajustes\.conectarServicio'\)/)
  // The lamp of the card is lit only while that model can answer.
  assert.match(page, /<Lighthouse size=\{46\} lit=\{now\.lit\} className="aj-now-lamp" \/>/)
  assert.match(page, /<section className=\{`aj-now\$\{now\.lit \? ' lit' : ''\}`\} aria-label=\{t\('ajustes\.piensoCon'\)\}>/)
})

test('the words of the model page exist in both languages', () => {
  const es = read('i18n/es/ajustes.ts')
  const en = read('i18n/en/ajustes.ts')
  for (const key of ['piensoCon', 'dondeLocal', 'dondeNube', 'localQue', 'nubeQue', 'sinLocalComo', 'buscarDeNuevo', 'nModelos', 'conectarServicio', 'conectarOtro', 'conLlave', 'conCuenta', 'voz', 'aprendoEnChat']) {
    assert.match(es, new RegExp(`\\n  ${key}: `), `es: ${key}`)
    assert.match(en, new RegExp(`\\n  ${key}: `), `en: ${key}`)
  }
  assert.match(es, /\n  piensoCon: 'Pienso con',/)
  assert.match(en, /\n  piensoCon: 'I think with',/)
})

test('one work-mode selector above pause and voice, with follow-up frequency still handled in chat', () => {
  const sheet = read('views/Ajustes.tsx')
  const page = sheet.slice(sheet.indexOf('function Trabajo('), sheet.indexOf('// ── 3. Reglas y rutinas ──'))
  assert.match(page, /aprendoEnChat[\s\S]*pausarFaro[\s\S]*ajustes\.voz/)
  const mode = page.slice(page.indexOf('ajustes.modoTrabajo'), page.indexOf('ajustes.seguimiento'))
  assert.match(mode, /value=\{settings\.autonomy\}/)
  assert.deepEqual([...mode.matchAll(/value: '(\w+)', label: t\('ajustes\.(\w+)'\)/g)].map(m => m.slice(1)), [['auto', 'autonomo'], ['ask', 'cuidadoso']])
  assert.equal(page.match(/setAutonomy\(mode\)/g)?.length, 1)
  assert.match(sheet, /settings\.autonomy === 'auto' \? t\('ajustes\.autonomo'\) : settings\.autonomy === 'ask' \? t\('ajustes\.cuidadoso'\)/)
  assert.doesNotMatch(page + read('ajustes/Mac.tsx'), /Iniciativa|reviewHours|notificationsLevel|aj-modes/)
})
