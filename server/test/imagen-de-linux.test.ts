import assert from 'node:assert/strict'
import { globSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'

/*
 * The Linux image is built from the files `.dockerignore` lets through, one kind at a time. A new package of the tunnel
 * or a new picture of the page that nobody adds there breaks the image, or worse, leaves the page without it in silence:
 * the style sheet goes on naming a file that is not there.
 */
const root = fileURLToPath(new URL('../../', import.meta.url))

/** Docker's own rule: the last line that names the file, or a folder it is in, decides. */
const lines = readFileSync(join(root, '.dockerignore'), 'utf8')
  .split('\n')
  .filter((line) => line && !line.startsWith('#'))
  .map((line) => {
    const keeps = line.startsWith('!')
    const parts = line.slice(keeps ? 1 : 0).split('/')
    const source = parts.map((part, i) => (part === '**' ? (i === parts.length - 1 ? '.*' : '(?:[^/]+/)*') : part.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '[^/]*') + (i === parts.length - 1 ? '' : '/'))).join('')
    return { keeps, names: new RegExp(`^${source}$`) }
  })
function goesIn(file: string): boolean {
  const steps = file.split('/').map((_, i, all) => all.slice(0, i + 1).join('/'))
  return lines.findLast(({ names }) => steps.some((step) => names.test(step)))?.keeps ?? true
}

test('the image leaves out what is not named', () => {
  for (const file of ['.env', 'ui/.env.local', 'ui/test/deck.test.ts', 'server/test/db.test.ts', 'native/tsnet/signin/signin_test.go', 'ui/src/node_modules/a/index.ts', 'ui/src/.draft.ts']) assert.equal(goesIn(file), false, file)
  assert.equal(goesIn('server/src/main.ts'), true)
})

test('the page is built with every drawing, letter and script it has', () => {
  const page = globSync(['ui/src/**/*.*', 'ui/public/*.*'], { cwd: root }).filter((file) => !file.split('/').some((name) => name.startsWith('.')))
  assert.ok(page.length > 300)
  assert.deepEqual(page.filter((file) => !goesIn(file)), [])
})

test('the tunnel is built with every package it uses', () => {
  const module = /^module (\S+)/m.exec(readFileSync(join(root, 'native/tsnet/go.mod'), 'utf8'))![1]!
  const seen = new Set<string>()
  const read = (folder: string) => {
    if (seen.has(folder)) return
    seen.add(folder)
    for (const file of globSync(`${folder}/*.go`, { cwd: root }).filter((name) => !name.endsWith('_test.go'))) {
      assert.ok(goesIn(file), file)
      for (const [, used] of readFileSync(join(root, file), 'utf8').matchAll(new RegExp(`"${module}/([^"]+)"`, 'g'))) read(join('native/tsnet', used!))
    }
  }
  read('native/tsnet')
  read('native/tsnet/sandbox-net')
  assert.ok(seen.has('native/tsnet/signin'))
})
