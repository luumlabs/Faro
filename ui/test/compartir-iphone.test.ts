import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { EXPORT_MS, GET_MS, readLimit } from '../src/api/read-limit.ts'
import esAjustes from '../src/i18n/es/ajustes.ts'
import enAjustes from '../src/i18n/en/ajustes.ts'
import esChat from '../src/i18n/es/chat.ts'
import enChat from '../src/i18n/en/chat.ts'

/*
 * Sharing on the iPhone (audit of 13 Nov 2026): the share sheet opens only within ~5 s of a tap, and Face ID plus a
 * download take longer. The copy of her data is prepared first and shared by a second tap; a document that was
 * downloaded and refused keeps its bytes for the next tap; the export's download is not cut at 20 s.
 */

const read = (path: string) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')

test('the whole export has minutes to arrive; every other read keeps its 20 s', () => {
  assert.equal(readLimit('/api/export'), EXPORT_MS)
  assert.equal(readLimit('/api/export?x=1'), EXPORT_MS)
  assert.equal(readLimit('/api/conversations'), GET_MS)
  assert.equal(readLimit('/api/exports'), GET_MS)
  assert.ok(EXPORT_MS >= 5 * 60_000 && GET_MS === 20_000)
})

test('Exportar prepares the copy and «Compartir» opens the sheet inside its own tap', () => {
  const acts = read('src/ajustes/acts.ts')
  // The preparing step never calls the share sheet; the second one does, with nothing awaited before it.
  const prepare = acts.slice(acts.indexOf('export async function exportEverything'), acts.indexOf('export function shareExport'))
  assert.doesNotMatch(prepare, /navigator\.share\(/)
  assert.match(prepare, /if \(navigator\.canShare\(\{ files: \[file\] \}\)\) return \{ file \}/)
  assert.match(acts, /export function shareExport\(copy: ExportFile\): Promise<void> \{\n[^\n]*\n\s+return navigator\.share\(\{ files: \[copy\.file\] \}\)/)
  assert.match(acts, /throw name === 'NotAllowedError' \? new Error\(t\('ajustes\.compartirNoSalio'\)\) : e/)
  const view = read('src/views/Ajustes.tsx')
  // (A word of Settings does its thing inside the tap: ajustes-al-dedo.test.ts.)
  assert.match(view, /<Word onClick=\{\(\) => shareExport\(copy\)\}>/)
  assert.match(view, /<Word onClick=\{async \(\) => setCopy\(await exportEverything\(\)\)\}>/)
})

test('a document refused by the share sheet after a slow download is shared by the next tap, from the kept bytes', () => {
  assert.match(read('src/chat/send-out.ts'), /if \(\(e as \{ name\?: string \}\)\?\.name !== 'AbortError'\) throw e/)
  const files = read('src/chat/Files.tsx')
  assert.match(files, /const ready = state === 'ready' \? kept\.current : undefined/)
  assert.match(files, /const sent = ready\n\s+\? sendOut\(ready, name\)/)
  assert.match(files, /setState\(kept\.current && \(e as \{ name\?: string \}\)\?\.name === 'NotAllowedError' \? 'ready' : 'failed'\)/)
  // A picture of the viewer goes in the very tap from the bytes on screen; one that could not leave says so beside its button.
  assert.match(read('src/chat/Viewer.tsx'), /return blob \? sendOut\(blob, name \? keptName\(name, blob\.type\) : fileName\(blob\.type\)\) : Promise\.reject\(/)
})

test('the new words exist in both languages', () => {
  for (const c of [esAjustes, enAjustes] as Record<string, unknown>[]) for (const k of ['compartirCopia', 'copiaLista', 'compartirNoSalio']) assert.equal(typeof c[k], 'string', k)
  for (const c of [esChat, enChat] as Record<string, unknown>[]) assert.equal(typeof c.archivoListo, 'string')
})
