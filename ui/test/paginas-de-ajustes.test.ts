import { test } from 'node:test'
import assert from 'node:assert/strict'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import es from '../src/i18n/es/ajustes.ts'
import en from '../src/i18n/en/ajustes.ts'
import conexionesEs from '../src/i18n/es/conexiones.ts'
import conexionesEn from '../src/i18n/en/conexiones.ts'

/*
 * A sentence that sends her to a page of Ajustes names a page that is there. «Ajustes › Estado», «Ajustes → Cofre» and
 * «Ajustes › Con qué piensa» went on being said for months after those pages had taken other names.
 */

const root = join(import.meta.dirname, '../..')
/** The entries of the first page (views/Ajustes.tsx `titles`), as this Mac, a phone and a Linux base call them. */
const pages = (a: typeof es | typeof en, c: { titulo: string }): string[] =>
  [a.tu, a.comoTrabaja, a.reglasYRutinas, a.conQuePiensa, c.titulo, a.tuIphone, a.estaConexion, a.conectarIphone, a.contrasenasYTarjetas, a.estaMac, a.tuMac, a.tusDatos, a.privacidadGrupo].map(String)
const NAMES = { Ajustes: pages(es, conexionesEs), Settings: pages(en, conexionesEn) }
const PATH = /(?<!System )(?<!\p{L})(Ajustes|Settings) ([›→]) ([^\n]{1,40})/gu

function* sources(dir: string): Generator<string> {
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    const at = `${dir}/${e.name}`
    if (e.isDirectory()) yield* sources(at)
    // What the gallery says of another program's own settings is not about Faro's.
    else if (/\.(tsx?|json)$/.test(e.name) && e.name !== 'connectors.json') yield at
  }
}

test('every page of Ajustes a sentence or a comment names is one she finds there, by the name it has', () => {
  const lost: string[] = []
  let read = 0
  for (const file of ['server/src', 'ui/src', 'desktop/src', 'shared'].flatMap((d) => [...sources(d)])) {
    const text = readFileSync(join(root, file), 'utf8')
    for (const [, where, arrow, rest] of text.matchAll(PATH)) {
      read++
      const there = NAMES[where as keyof typeof NAMES].some((name) => rest!.startsWith(name) && !/^\p{L}/u.test(rest!.slice(name.length)))
      if (arrow !== '›' || !there) lost.push(`${file}: ${where} ${arrow} ${rest}`)
    }
  }
  assert.ok(read > 80, `${read} read`)
  assert.deepEqual(lost, [])
})
