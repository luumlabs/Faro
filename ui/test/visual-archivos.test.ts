import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { words } from '../src/components/chat/steps.ts'
import { chartTable } from '../src/components/chat/visual/data.ts'
import { fileCards } from '../src/components/chat/visual/read.ts'
import { keptName } from '../src/components/chat/attach.ts'

/*
 * The files Faro hands her in the chat (a visual's `files`, chat/Files.tsx FileCards): what of a card may reach the
 * screen, and that a document's bytes only ever leave by her hand.
 */

test('a file card is a name, a plain type, a size and the id the Mac keeps it under: a document, or a picture of the conversation', () => {
  const cards = fileCards([
    { name: 'Recibo de Apple Music.pdf', mime: 'application/pdf', size: 48_211, file: 'fil_abc123' },
    { name: 'grafica.png', mime: 'image/png', size: 9_000, image: 'img_def456' },
    // A type that could run as a page is saved as plain bytes; a size nobody can read is none.
    { name: 'pagina.html', mime: 'text/html', size: -3, file: 'fil_html01' },
    { name: 'dibujo.svg', mime: 'image/svg+xml', size: 'mucho', file: 'fil_svg001' },
    { name: 'hoja.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 1200, file: 'fil_xlsx01' },
    // Without an id of the Mac's own, or without a name, there is nothing to open.
    { name: 'suelto.pdf', mime: 'application/pdf', size: 10 },
    { name: 'ruta.pdf', mime: 'application/pdf', size: 10, file: '../../faro.db' },
    { name: 'web.pdf', mime: 'application/pdf', size: 10, file: 'https://example.org/a.pdf' },
    { name: 'foto.png', mime: 'image/png', size: 10, image: 'https://example.org/a.png' },
    { name: '  ', mime: 'application/pdf', size: 10, file: 'fil_abc123' },
    { mime: 'application/pdf', size: 10, file: 'fil_abc123' },
    null,
    'fil_abc123',
  ])
  assert.deepEqual(cards, [
    { name: 'Recibo de Apple Music.pdf', mime: 'application/pdf', size: 48_211, file: 'fil_abc123' },
    { name: 'grafica.png', mime: 'image/png', size: 9_000, image: 'img_def456' },
    { name: 'pagina.html', mime: 'application/octet-stream', size: 0, file: 'fil_html01' },
    { name: 'dibujo.svg', mime: 'application/octet-stream', size: 0, file: 'fil_svg001' },
    { name: 'hoja.xlsx', mime: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', size: 1200, file: 'fil_xlsx01' },
  ])
  assert.deepEqual(fileCards('x'), [])
  assert.deepEqual(fileCards(undefined), [])
})

test('the line of a turn that only hands files says so, and the files have their table of names', () => {
  const args = (charts: unknown[]) => JSON.stringify({ charts })
  assert.equal(words('show_chart', args([{ type: 'files', items: [] }]))[0], 'files')
  assert.equal(words('show_chart', args([{ type: 'Archivos', items: [] }]))[0], 'files')
  // Files beside a chart, or a picture of the page and the files with it: a board of different pieces, said as a
  // board (never as a chart that was not made, nor as only one of its pieces).
  assert.equal(words('show_chart', args([{ type: 'files' }, { type: 'bar' }]))[0], 'mixed')
  assert.equal(words('show_chart', args([{ type: 'gallery', images: ['screen'] }, { type: 'files', items: [] }]))[0], 'mixed')
  const table = chartTable({ type: 'files', items: [{ name: 'a.pdf', mime: 'application/pdf', size: 1, file: 'fil_a' }, { name: 'b.png', mime: 'image/png', size: 2, image: 'img_b' }] }, 'es')
  assert.deepEqual(table?.rows, [['1', 'a.pdf'], ['2', 'b.png']])
})

test('a document’s bytes are fetched with her token and leave by her hand: never an address, a frame or a page of this app', () => {
  const read = (path: string) => readFileSync(new URL(`../src/chat/${path}`, import.meta.url), 'utf8')
  const files = read('Files.tsx')
  // Fetched from the Mac's own route for what Faro showed, as bytes (with how much has come), and given to the share
  // sheet or saved.
  assert.match(files, /const keptPath = \(item: FileCard\) => \(item\.file \? `\/api\/files\/\$\{item\.file\}` : item\.image \? `\/api\/media\/\$\{item\.image\}` : undefined\)/)
  assert.match(files, /\.download\(path, \(p\) => setPart\(Math\.floor\(p \* 100\)\)\)\s*\.then\(\(bytes\) => \{\s*const blob = new Blob\(\[bytes\], \{ type: item\.mime \}\)\s*kept\.current = blob\s*return sendOut\(blob, name\)/)
  const out = read('send-out.ts')
  for (const source of [files, out, read('Viewer.tsx')]) assert.doesNotMatch(source, /<iframe|<embed|<object|window\.open|location\.(href|assign)|dangerouslySetInnerHTML/)
  // The one address made for a save is a download's, and is let go.
  assert.match(out, /a\.download = name/)
  assert.match(out, /URL\.revokeObjectURL\(url\)/)
})

test('a photo leaves under its own name, with the extension of what it is: a HEIC the Mac made a JPEG is kept as one', () => {
  assert.equal(keptName('Atardecer.heic', 'image/jpeg'), 'Atardecer.jpg')
  assert.equal(keptName('escaneo.TIFF', 'image/jpeg'), 'escaneo.jpg')
  assert.equal(keptName('Playa.jpg', 'image/jpeg'), 'Playa.jpg')
  assert.equal(keptName('Playa.JPEG', 'image/jpeg'), 'Playa.JPEG')
  assert.equal(keptName('grafica.png', 'image/png'), 'grafica.png')
  assert.equal(keptName('Panorámica de la bahía', 'image/webp'), 'Panorámica de la bahía.webp')
  // Anything that is not a picture keeps its name as it is.
  assert.equal(keptName('Recibo de Apple Music.pdf', 'application/pdf'), 'Recibo de Apple Music.pdf')
  assert.equal(keptName('nota.m4a', 'audio/mp4'), 'nota.m4a')
  assert.equal(keptName('raro.bin', 'application/octet-stream'), 'raro.bin')
})

test('keeping a picture seen large hands on the bytes already here, inside the tap: never by fetching its own address back', () => {
  const viewer = readFileSync(new URL('../src/chat/Viewer.tsx', import.meta.url), 'utf8')
  // The page's rules refuse a fetch of a blob: address (index.html connect-src): the viewer's «Guardar» did nothing.
  assert.doesNotMatch(viewer, /fetch\(/)
  assert.match(viewer, /held = api\(\)\.mediaBlob\(url\)/)
  assert.doesNotMatch(readFileSync(new URL('../index.html', import.meta.url), 'utf8'), /connect-src[^;]*blob:/, 'the page’s rules stay as they were')
})
