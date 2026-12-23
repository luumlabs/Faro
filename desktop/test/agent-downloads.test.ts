import assert from 'node:assert/strict'
import { EventEmitter } from 'node:events'
import { existsSync, mkdtempSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { Downloads } from '../src/agent-downloads.ts'

/** What Electron gives for a file on its way, driven by hand. */
class Item extends EventEmitter {
  path = ''
  got = 0
  cancelled = 0
  resumed = 0
  name: string
  total: number
  constructor(name = 'factura.csv', total = 10) {
    super()
    this.name = name
    this.total = total
  }
  getFilename() { return this.name }
  getTotalBytes() { return this.total }
  getReceivedBytes() { return this.got }
  setSavePath(path: string) { this.path = path }
  canResume() { return true }
  resume() { this.resumed++ }
  cancel() { this.cancelled++; this.emit('done', {}, 'cancelled') }
  /** The site sent it all. */
  finish(content: string | Buffer = 'hola') { writeFileSync(this.path, content); this.got = content.length; this.emit('done', {}, 'completed') }
}

const ROOM = 100 * 1024 ** 3
const after = () => new Promise((done) => setImmediate(done))
function setup(free = () => ROOM) {
  const folder = join(mkdtempSync(join(tmpdir(), 'faro-descargas-')), 'descargas')
  const downloads = new Downloads(folder, free)
  const take = (item: Item, o: { key?: string; refused?: string; secrets?: string[] } = {}) => downloads.take(o.key ?? 'cnv_a', item as any, o.refused, o.secrets ?? [])
  return { folder, downloads, take }
}

test('one on its way is told each time; once whole it is told with its path, and only once', async () => {
  const { downloads, take } = setup()
  const item = new Item('factura.csv', 4)
  assert.equal(take(item), true)
  assert.ok(!item.path.includes('factura'), 'the site does not name what is written')
  item.got = 2
  item.emit('updated', {}, 'progressing')
  for (let i = 0; i < 2; i++) {
    const [going] = downloads.news('cnv_a')
    assert.deepEqual([going!.name, going!.state, going!.bytes, going!.total], ['factura.csv', 'going', 2, 4])
    downloads.told('cnv_a')
  }
  assert.equal(await downloads.arrived('cnv_a', 20), false, 'it is waited for no longer than asked')
  const waiting = downloads.arrived('cnv_a', 5000, Date.now())
  item.finish()
  assert.equal(await waiting, true)
  const [whole] = downloads.news('cnv_a')
  assert.equal(whole!.state, 'whole')
  assert.equal(readFileSync(whole!.path!, 'utf8'), 'hola')
  // A reading that did not reach the agent leaves it to be told again.
  assert.equal(downloads.news('cnv_a').length, 1)
  downloads.told('cnv_a')
  assert.deepEqual(downloads.news('cnv_a'), [])
  assert.equal(await downloads.arrived('cnv_a', 5000), false, 'nothing was on its way')
})

test('one that is refused writes nothing and says why; each conversation hears of its own', () => {
  const { folder, downloads, take } = setup()
  assert.equal(take(new Item('claves.csv'), { refused: 'es la página de un gestor de contraseñas' }), false)
  assert.deepEqual(downloads.news('cnv_a').map((f) => [f.name, f.state, f.why, f.path]), [['claves.csv', 'failed', 'es la página de un gestor de contraseñas', undefined]])
  assert.deepEqual(downloads.news('cnv_b'), [])
  assert.equal(existsSync(folder), false)
})

test('a file that would fill the disk is not begun, and one that grows into the last of it is let go', async () => {
  let free = ROOM
  const { folder, downloads, take } = setup(() => free)
  assert.equal(take(new Item('copia.zip', ROOM)), false)
  const item = new Item('sin-tamaño.zip', 0)
  assert.equal(take(item), true)
  free = 1000
  item.emit('updated', {}, 'progressing')
  await after()
  await downloads.arrived('cnv_a', 5000)
  assert.equal(item.cancelled, 1)
  assert.deepEqual(downloads.news('cnv_a').map((f) => [f.state, f.why]), Array(2).fill(['failed', 'no queda sitio en el disco']))
  assert.deepEqual(readdirSync(folder), [])
})

test('a connection that drops is taken up again once; the next time the file is given up', async () => {
  const { folder, downloads, take } = setup()
  const item = new Item()
  take(item)
  item.emit('updated', {}, 'interrupted')
  assert.equal(item.resumed, 0, 'not while the event is being told')
  await after()
  assert.deepEqual([item.resumed, item.cancelled], [1, 0])
  item.emit('updated', {}, 'interrupted')
  await after()
  assert.deepEqual([item.resumed, item.cancelled], [1, 1])
  await downloads.arrived('cnv_a', 5000)
  assert.deepEqual(downloads.news('cnv_a').map((f) => [f.state, f.why]), [['failed', 'la descarga no terminó']])
  assert.deepEqual(readdirSync(folder), [])
})

test('a file with something the Cofre wrote into the page in it is not kept, however it is written there', async () => {
  const [password, card] = ['S3creta!x', '4111111111111111']
  const long = 'x'.repeat((1 << 20) - 4)
  for (const [content, kept] of [
    [`usuario;clave\nlupe;${password}\n`, false],
    ['tarjeta 4111 1111-1111 1111, caduca pronto', false],
    [Buffer.from(`clave: ${password}`, 'utf16le'), false],
    [`${long}${password}`, false],
    ['tarjeta terminada en 1111', true],
  ] as const) {
    const { folder, downloads, take } = setup()
    const item = new Item('datos.csv')
    take(item, { secrets: [password, card, '123'] })
    item.finish(content)
    await downloads.arrived('cnv_a', 5000)
    const [file] = downloads.news('cnv_a')
    assert.deepEqual([file!.state, file!.why], kept ? ['whole', undefined] : ['failed', 'lleva dentro un dato del Cofre'], String(content).slice(0, 60))
    assert.equal(readdirSync(folder).length, kept ? 1 : 0)
  }
})

test('a page that hands over files without end is stopped, and what goes with the profile takes its files with it', () => {
  const { folder, downloads, take } = setup()
  for (let i = 0; i < 100; i++) assert.equal(take(new Item(`${i}.csv`)), true)
  for (let i = 0; i < 50; i++) assert.equal(take(new Item('otro.csv')), false)
  assert.equal(take(new Item(), { key: 'cnv_b' }), true, 'another conversation is not affected')
  const said = downloads.news('cnv_a')
  assert.equal(said.length, 101)
  assert.equal(said.at(-1)!.why, 'la página quiso descargar demasiados a la vez')
  downloads.drop('cnv_a')
  assert.deepEqual(downloads.news('cnv_a'), [])
  assert.equal(readdirSync(folder).length, 1)
})
