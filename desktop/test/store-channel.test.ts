import assert from 'node:assert/strict'
import { test } from 'node:test'
import { build } from 'esbuild'
import { fileURLToPath } from 'node:url'

test('the store build excludes the direct installer, while the regular build still bundles it', async () => {
  for (const mas of [false, true]) {
    const { metafile } = await build({
      absWorkingDir: fileURLToPath(new URL('..', import.meta.url)),
      entryPoints: ['src/main.ts'], bundle: true, platform: 'node', format: 'cjs',
      external: ['electron', 'original-fs'], write: false, metafile: true,
      define: { 'import.meta.dirname': '__dirname', ...(mas ? { 'process.mas': 'true' } : {}) },
    })
    const modules = Object.keys(metafile.outputs).flatMap(file => Object.keys(metafile.outputs[file]!.inputs))
    assert.ok(modules.includes('src/server.ts'))
    for (const name of ['src/updater.ts', 'src/update-spawn.ts']) {
      assert.equal(modules.includes(name), !mas, name)
    }
  }
})
