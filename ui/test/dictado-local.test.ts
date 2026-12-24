import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { choosesLanguage, dictationAbout, dictationLabel, dictationLine, dictationPatch, dictationProgress, dictationSize, type LocalDictation } from '../src/ajustes/dictado.ts'

/*
 * «Dictado en esta Mac» in Ajustes › Cómo trabajo (in Spanish), before it is drawn and as it is written:
 *   - the one thing there is to do in each state: install it, cancel while it comes down, switch it on or off and
 *     remove it; nothing where her base cannot run it, and nothing claimed before it is known;
 *   - one line for the one model her base has, which says itself what it is called and what it takes on her disk;
 *   - it sits under «Contestar en voz alta», is read with the first page of Ajustes, and its sentence goes under the
 *     line at full width, so no line moves when its state arrives or changes.
 */

const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), 'utf8')
/** What a Mac says of its model, and what a Linux base says of its own. */
const status = (s: Partial<LocalDictation> = {}): LocalDictation => ({ name: 'Cohere Transcribe 2', bytes: 1_404_711_296, supported: true, installed: false, ...s })
const linux = (s: Partial<LocalDictation> = {}) => status({ name: 'Parakeet', bytes: 672_384_357, ...s })

test('each state has its one thing to do', () => {
  // Not installed: «Instalar».
  assert.deepEqual(dictationLine(status(), { dictationEngine: 'auto' }), { state: 'absent' })
  // Coming down: how much, live, and «Cancelar».
  const half = dictationLine(status({ installing: { received: 700_000_000, total: 1_404_711_296 } }), {})
  assert.equal(half?.state, 'installing')
  assert.match((half as { progress: string }).progress, /^49\s%$/)
  // Installed: the switch says whether dictation goes through it, and it can be removed.
  assert.deepEqual(dictationLine(status({ installed: true }), { dictationEngine: 'faro' }), { state: 'installed', on: true })
  assert.deepEqual(dictationLine(status({ installed: true }), { dictationEngine: 'auto' }), { state: 'installed', on: true })
  // Another engine she fixed by talking is not this one: the switch is off.
  assert.deepEqual(dictationLine(status({ installed: true }), { dictationEngine: 'groq' }), { state: 'installed', on: false })
  // Settings not here yet: not «on».
  assert.deepEqual(dictationLine(status({ installed: true }), undefined), { state: 'installed', on: false })
  // An install that failed is «not installed» again (its sentence is shown under the line).
  assert.deepEqual(dictationLine(status({ error: 'No pude descargar el modelo de dictado.' }), {}), { state: 'absent' })
  // A setting left on it after the model went is not «installed».
  assert.deepEqual(dictationLine(status(), { dictationEngine: 'faro' }), { state: 'absent' })
})

test('nothing where the Mac cannot run it; while it is not known, the line keeps its place with nothing to press', () => {
  assert.equal(dictationLine(status({ supported: false }), {}), null)
  assert.equal(dictationLine(status({ supported: false, installed: true }), { dictationEngine: 'faro' }), null)
  // A server that does not know of it (it could not be read).
  assert.equal(dictationLine(null, {}), null)
  assert.deepEqual(dictationLine(undefined, { dictationEngine: 'faro' }), { state: 'reading' })
})

test('an older server, which does not say what its model is, shows nothing: no line, and above all nothing to press', () => {
  // The new app on her iPhone and the version before it on her Mac: its «Instalar» and its «Quitar» are of other models.
  for (const older of [{ supported: true, installed: true }, { model: 'sensevoice', supported: true, installed: true }, { model: 'parakeet', supported: true, installed: false }])
    assert.equal(dictationLine(older, { dictationEngine: 'auto' }), null)
})

test('the percentage: in her language, never the hundred before it is whole, never a number that means nothing', () => {
  assert.match(dictationProgress({ received: 0, total: 241_357_257 }), /^0\s%$/)
  assert.match(dictationProgress({ received: 2_123_416, total: 241_357_257 }), /^0\s%$/)
  assert.match(dictationProgress({ received: 89_302_186, total: 241_357_257 }), /^37\s%$/)
  assert.match(dictationProgress({ received: 89_302_185, total: 241_357_257 }), /^36\s%$/)
  assert.match(dictationProgress({ received: 241_357_256, total: 241_357_257 }), /^99\s%$/)
  assert.match(dictationProgress({ received: 241_357_257, total: 241_357_257 }), /^100\s%$/)
  assert.match(dictationProgress({ received: 300, total: 100 }), /^100\s%$/)
  assert.match(dictationProgress({ received: 5, total: 0 }), /^0\s%$/)
  assert.match(dictationProgress({ received: -5, total: 100 }), /^0\s%$/)
})

test('on the Mac it is «esta Mac»; on the iPhone or iPad, «tu Mac»; an explicit opt-out survives automatic selection', () => {
  assert.equal(dictationLabel(true), 'Dictado en esta Mac')
  assert.equal(dictationLabel(false), 'Dictado en tu Mac')
  assert.deepEqual(dictationPatch(true), { dictationEngine: 'faro' })
  assert.deepEqual(dictationPatch(false), { dictationEngine: 'mac' })
  assert.deepEqual(dictationPatch(true, 'server'), { dictationEngine: 'faro' })
  assert.deepEqual(dictationPatch(false, 'server'), { dictationEngine: 'auto' })
})

test('on a Faro Server base it is «tu base», her words are transcribed there, and no line waits while it is being read', () => {
  assert.equal(dictationLabel(true, 'server'), 'Dictado en tu base')
  assert.equal(dictationLabel(false, 'server'), 'Dictado en tu base')
  assert.equal(dictationAbout(linux(), 'server'), 'Parakeet (670 MB) escribe lo que dices mientras hablas. Tu voz no sale de tu base. Reconoce español, inglés y otros idiomas automáticamente.')
  assert.equal(dictationAbout(status(), 'app'), dictationAbout(status()))
  // Most bases cannot run it (Debian, Docker): nothing is kept for it while the answer comes, on the Mac app a line is.
  assert.equal(dictationLine(undefined, {}, 'server'), null)
  assert.deepEqual(dictationLine(undefined, {}, 'app'), { state: 'reading' })
  assert.equal(dictationLine(linux({ supported: false }), {}, 'server'), null)
  // Where it can, the same states as on the Mac app; there, automatic is not this one.
  assert.deepEqual(dictationLine(linux(), {}, 'server'), { state: 'absent' })
  assert.deepEqual(dictationLine(linux({ installed: true }), { dictationEngine: 'faro' }, 'server'), { state: 'installed', on: true })
  assert.deepEqual(dictationLine(linux({ installed: true }), { dictationEngine: 'auto' }, 'server'), { state: 'installed', on: false })
})

test('the language is chosen only where the model does not hear it by itself', () => {
  const chooses = (its: LocalDictation | null | undefined, dictationEngine: string) => choosesLanguage(dictationLine(its, { dictationEngine }))
  const here = status({ installed: true })
  assert.equal(chooses(here, 'auto'), false, 'it hears it by itself')
  assert.equal(chooses(here, 'faro'), false)
  assert.equal(chooses(here, 'mac'), true, 'the Mac\'s own dictation listens in one language')
  assert.equal(chooses(here, 'groq'), true)
  assert.equal(chooses(status(), 'auto'), true)
  assert.equal(chooses(null, 'auto'), true)
  assert.equal(chooses(undefined, 'auto'), false, 'not known yet: no line that would leave')
})

test('what it is, under its line: the model by its name, its size, that her voice stays on her Mac, and the languages', () => {
  assert.equal(dictationAbout(status()), 'Cohere Transcribe 2 (1,4 GB) escribe lo que dices mientras hablas, en el chat y en Faro en pantalla. Tu voz no sale de la Mac. Reconoce español, inglés y otros idiomas automáticamente.')
  assert.deepEqual([dictationSize(1_404_711_296), dictationSize(672_384_357), dictationSize(undefined)], ['1,4 GB', '670 MB', '0 MB'])
  const line = (language: string, key: string) => new RegExp(`\\n  ${key}: '([^'\\n]+)',\\n`).exec(read(`i18n/${language}/ajustes.ts`))?.[1] ?? ''
  for (const said of [/^\{model\} \(\{size\}\) /, /Your voice never leaves your Mac\./, /English, Spanish/, /Faro on Screen/, /as you speak/]) assert.match(line('en', 'dictadoQue'), said)
  for (const said of [/^\{model\} \(\{size\}\) /, /Your voice never leaves your base\./, /English, Spanish/]) assert.match(line('en', 'dictadoSeTranscribeEnTuBase'), said)
  assert.equal(line('es', 'dictadoEnEstaMac'), 'Dictado en esta Mac')
  assert.equal(line('es', 'dictadoEnTuMac'), 'Dictado en tu Mac')
  assert.equal(line('en', 'dictadoEnEstaMac'), 'Dictation on this Mac')
  assert.equal(line('en', 'dictadoEnTuMac'), 'Dictation on your Mac')
})

test('it sits under «Contestar en voz alta», and is read with the first page so no line moves when «Cómo trabajo» opens', () => {
  const ajustes = read('views/Ajustes.tsx')
  // Right after the voice switch, before how much Faro may interrupt.
  assert.match(ajustes, /<Section label=\{t\('ajustes\.voz'\)\}>[\s\S]*?saveSetting\(\{ voiceAutoSpeak: on \}\)\} \/>\n        <\/Line>\n        <Dictado dictation=\{dictation\} \/>\n        \{choosesLanguage\([\s\S]*?<Line label=\{t\('ajustes\.idiomaDictado'\)\}[\s\S]*?<\/Line>\n        \)\}\n      <\/Section>/)
  // Read once, by the sheet itself, and handed to the page: the page asks for nothing when it opens.
  const sheet = ajustes.slice(ajustes.indexOf('export function Ajustes('))
  assert.match(sheet, /const dictation = useLocalDictation\(\)\n/)
  assert.match(sheet, /<Trabajo dictation=\{dictation\} \/>/)
  assert.equal(ajustes.match(/useLocalDictation\(/g)?.length, 1)
})

test('the line as written: the pieces Ajustes already has, the four routes, and its sentence under it at full width', () => {
  const dictado = read('ajustes/Dictado.tsx')
  // How it stands is read once and then kept by what the server announces (the percentage is not polled).
  assert.match(dictado, /\.get<LocalDictation>\('\/api\/voice\/local'\)/)
  assert.match(dictado, /e\?\.type === 'voice\.local' && e\.status\) set\(e\.status\)/)
  assert.doesNotMatch(dictado, /setInterval|useLoad/)
  // Each word does its one thing, and what it takes on her disk is said before it is pressed.
  assert.match(dictado, /line\.state === 'absent' \? \(\s*<Word onClick=\{\(\) => ask\(api\(\)\.post<LocalDictation>\('\/api\/voice\/local\/install'\)\)\}>\s*\{t\('concedido\.instalar'\)\} · \{dictationSize\(status\?\.bytes\)\}/)
  assert.match(dictado, /<span className="aj-state">\{line\.progress\}<\/span>\s*<Word onClick=\{\(\) => ask\(api\(\)\.post<LocalDictation>\('\/api\/voice\/local\/cancel'\)\)\}>\{t\('ajustes\.cancelar'\)\}/)
  assert.match(dictado, /<Switch label=\{label\} on=\{line\.on\} onChange=\{\(on\) => saveSetting\(dictationPatch\(on, host\)\)\} \/>\s*<Remove onRemove=\{\(\) => ask\(api\(\)\.del<LocalDictation>\('\/api\/voice\/local'\)\)\} \/>/)
  // Nothing is drawn where there is nothing to show; «esta Mac» only on the Mac.
  assert.match(dictado, /if \(!line\) return null/)
  assert.match(dictado, /dictationLabel\(platform === 'desktop', host\)/)
  // …and on a Faro Server base, its own words (the store's host).
  assert.match(dictado, /const host = useStore\(\(s\) => s\.host\)\n[\s\S]{0,60}const line = dictationLine\(status, settings, host\)/)
  // The sentence is not at the side of the control (where its wrapping would change with it): it goes under the line,
  // behind words that do not depend on the model.
  assert.match(dictado, /<\/Line>\n      <details className="aj-explain">\s*<summary>\s*\{t\('ajustes\.masDictado'\)\}\s*<Icon name="chevron" [^<]*<\/summary>\s*\{status && <Faint>\{dictationAbout\(status, host\)\}<\/Faint>\}\s*<\/details>\s*<Fail>\{status\?\.error\}<\/Fail>/)
  assert.doesNotMatch(dictado, /detail=/)
  // No piece of its own: only the ones Ajustes already has.
  assert.match(dictado, /import \{ Fail, Faint, Line, Remove, Switch, Word \} from '\.\/parts\.tsx'/)
  assert.doesNotMatch(dictado, /<button|<input|style=/)
})
