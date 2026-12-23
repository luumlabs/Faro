import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { transformSync } from 'esbuild'
import { readPlainFile } from '../src/safe-write.ts'

/* What the window opens in (main.ts, savedAppearance), before its page can say it: main.ts needs Electron, so its own function is run here. */

const main = readFileSync(new URL('../src/main.ts', import.meta.url), 'utf8')

test('the window opens in the appearance that was chosen, and in the Mac’s own until one is', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-appearance-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const file = join(dir, 'appearance.json')
  const context: any = { readPlainFile, appearanceFile: () => file }
  runInNewContext(transformSync(`${main.match(/function savedAppearance\(\)[\s\S]*?\n\}/)![0]}\nglobalThis.read = savedAppearance`, { loader: 'ts' }).code, context)
  assert.equal(context.read(), 'system', 'a first launch does not open dark on a light Mac')
  for (const theme of ['light', 'dark', 'system']) {
    writeFileSync(file, JSON.stringify({ theme }))
    assert.equal(context.read(), theme)
  }
  writeFileSync(file, '{"theme":"sepia"}')
  assert.equal(context.read(), 'system')
})
