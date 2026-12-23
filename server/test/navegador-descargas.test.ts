import { afterEach, beforeEach, test } from 'node:test'
import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { HANDED_FOLDER, type HandedFile } from '../../shared/handed-file.ts'
import { browserTools } from '../src/tools/browser.ts'
import { faroClosed } from '../src/tools/seatbelt.ts'
import type { Tool } from '../src/tools/types.ts'

/*
 * The files that a page hands over (tools/downloads.ts): from Faro's data folder, where the desktop leaves them, to the
 * agent's work folder. The desktop's half is in desktop/test/agent-downloads.test.ts and desktop/test/browser.
 */

const PAGE = 'https://93.184.216.34/facturas'
const tool = (name: string) => browserTools.find((t) => t.name === name) as Tool<any>

let dir: string
let work: string
let before: string | undefined
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'faro-descargas-'))
  work = join(dir, 'Trabajo', 'agt_web', 'descargas')
  before = process.env.FARO_WORK_DIR
  process.env.FARO_WORK_DIR = join(dir, 'Trabajo')
})
afterEach(() => {
  if (before === undefined) delete process.env.FARO_WORK_DIR
  else process.env.FARO_WORK_DIR = before
})

let staged = 0
/** A whole file as the desktop leaves it. */
function whole(name: string, content = 'Concepto;Importe\nCafé;4,50\n'): HandedFile {
  const folder = join(dir, 'datos', HANDED_FOLDER, String(++staged))
  mkdirSync(folder, { recursive: true })
  writeFileSync(join(folder, 'f'), content)
  return { name, state: 'whole', bytes: Buffer.byteLength(content), total: 0, path: join(folder, 'f') }
}

/** What the agent reads after a click on a page that, meanwhile, hands over `downloads`. */
async function click(downloads: HandedFile[], answers: Record<string, any> = {}) {
  const bridge = {
    async call(op: string, params: any) {
      if (op === 'describe') return { tag: 'a', type: '', role: 'link', label: 'Descargar', submit: false, sensitive: false, ref: params.ref, url: PAGE, frameUrl: PAGE }
      // Faro's own look before the step (`peek`) is told nothing of them.
      if (op === 'snapshot') return { url: PAGE, title: 'Facturas', unchanged: true, ...(params.peek ? {} : { downloads: downloads.splice(0) }) }
      return answers[op] ?? { url: PAGE, title: 'Facturas' }
    },
  }
  const ctx: any = {
    app: {
      bridge, vault: { activeAuthorization: () => undefined }, options: { dataDir: join(dir, 'datos') }, activity: { add() {} },
      db: { setting: (_k: string, d: unknown) => d, setSetting() {} }, agents: { main: () => ({ id: 'agt_web' }) },
    },
    agent: { id: 'agt_web', name: 'Web' },
    conversationId: 'cnv_web',
    signal: new AbortController().signal,
    tainted: false,
  }
  if (answers.open) return (await tool('browser_open').run({ url: `${PAGE}/1.pdf` }, ctx)).content as string
  const a = { ref: 'e1', efecto: 'navegar', para_que: 'Bajar la factura' }
  return (await tool('browser_click').run(a, { ...ctx, action: await tool('browser_click').describe(a, ctx) })).content as string
}

test('a file the page handed over is in the work folder, whole and marked as from outside, and the step says it', async () => {
  const file = whole('factura de marzo.csv')
  const said = await click([file])
  const path = join(work, 'factura de marzo.csv')
  assert.ok(said.includes(`Se descargó «factura de marzo.csv» (1 KB): ${path}`), said)
  assert.doesNotMatch(said, /La página no cambió/)
  assert.equal(readFileSync(path, 'utf8'), 'Concepto;Importe\nCafé;4,50\n')
  assert.equal(statSync(path).mode & 0o777, 0o600)
  assert.deepEqual(readdirSync(join(dir, 'datos', HANDED_FOLDER)), [], 'nothing stays behind')
  if (process.platform === 'darwin') assert.match(execFileSync('/usr/bin/xattr', ['-p', 'com.apple.quarantine', path], { encoding: 'utf8' }), /^0081;[0-9a-f]+;Faro;/)
})

test('a second file of the same name does not take the place of the first, and a name that is a path stays inside', async () => {
  const said = await click([whole('factura.pdf', 'uno'), whole('factura.pdf', 'dos'), whole('../../.zshrc', 'tres')])
  assert.deepEqual(readdirSync(work).sort(), ['factura (2).pdf', 'factura.pdf', 'zshrc'])
  assert.deepEqual(['factura.pdf', 'factura (2).pdf', 'zshrc'].map((f) => readFileSync(join(work, f), 'utf8')), ['uno', 'dos', 'tres'])
  assert.ok(said.includes(join(work, 'factura (2).pdf')), said)
})

test('what the agent\'s own terminal can leave in the work folder never takes a file elsewhere', async () => {
  const outside = mkdtempSync(join(tmpdir(), 'faro-descargas-fuera-'))
  // A link under the file's name: the file goes next to it.
  mkdirSync(work, { recursive: true })
  symlinkSync(join(outside, 'zshenv'), join(work, 'factura.pdf'))
  assert.match(await click([whole('factura.pdf')]), /Se descargó «factura\.pdf» \(1 KB\): .*factura \(2\)\.pdf/)
  // A link in place of the folder.
  process.env.FARO_WORK_DIR = join(dir, 'Otro')
  mkdirSync(join(dir, 'Otro', 'agt_web'), { recursive: true })
  symlinkSync(outside, join(dir, 'Otro', 'agt_web', 'descargas'))
  assert.match(await click([whole('factura.pdf')]), /No se guardó «factura\.pdf»: .*no es una carpeta normal/)
  assert.deepEqual(readdirSync(outside), [])
})

test('only a file the desktop left in its own folder is taken, and no box reaches that folder', async () => {
  const other = join(dir, 'datos', 'faro.db')
  mkdirSync(join(dir, 'datos', HANDED_FOLDER, 'x'), { recursive: true })
  writeFileSync(other, 'lo suyo')
  symlinkSync(other, join(dir, 'datos', HANDED_FOLDER, 'x', 'f'))
  for (const path of [other, join(dir, 'datos', HANDED_FOLDER, 'x', 'f'), join(dir, 'datos', HANDED_FOLDER, '..', 'faro.db')]) {
    const said = await click([{ name: 'a.txt', state: 'whole', bytes: 7, total: 7, path }])
    assert.match(said, /No se guardó «a\.txt»: no pude leerlo\./)
  }
  assert.equal(readFileSync(other, 'utf8'), 'lo suyo')
  assert.equal(existsSync(work), false)
  assert.ok(faroClosed(join(dir, 'datos'), dir).dirs.some((d) => d.endsWith(join('datos', HANDED_FOLDER))))
})

test('one on its way and one that was not kept are said as they are', async () => {
  const said = await click([
    { name: 'copia.zip', state: 'going', bytes: 12_000_000, total: 340_000_000 },
    { name: 'fotos.zip', state: 'going', bytes: 12_000_000, total: 0 },
    { name: 'claves.csv', state: 'failed', bytes: 0, total: 0, why: 'es la página de un gestor de contraseñas, y de ahí no se guardan archivos' },
  ])
  assert.match(said, /«copia\.zip» se está descargando \(12\.0 MB de 340\.0 MB\): browser_wait espera a que termine\./)
  assert.match(said, /«fotos\.zip» se está descargando \(12\.0 MB\):/)
  assert.match(said, /No se guardó «claves\.csv»: es la página de un gestor de contraseñas, y de ahí no se guardan archivos\.\n/)
})

test('an address that is a file is said to be one, and the file is kept', async () => {
  const said = await click([], { open: { url: PAGE, title: 'Facturas', downloads: [whole('1.pdf')] } })
  assert.ok(said.startsWith(`Esa dirección es un archivo, no una página.\nSe descargó «1.pdf» (1 KB): ${join(work, '1.pdf')}`), said)
})
