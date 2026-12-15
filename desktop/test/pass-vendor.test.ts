import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
// @ts-expect-error: standalone JavaScript maintenance script has no declaration file
import { treeHash } from '../scripts/pass-tree.mjs'

/*
 * The Proton Pass extension that is signed into the app is the audited tree (audit 2, A204): vendor-pass.mjs checks
 * the unpacked folder against a pinned hash at every build, not only the marker file it wrote when it unpacked it.
 */

function folder() {
  const dir = mkdtempSync(join(tmpdir(), 'faro-pass-tree-'))
  mkdirSync(join(dir, 'assets'))
  writeFileSync(join(dir, 'manifest.json'), '{}')
  writeFileSync(join(dir, 'background.js'), 'a')
  writeFileSync(join(dir, 'assets/icon.svg'), '<svg/>')
  return dir
}

test('the tree hash follows every file and path, and not Faro’s own marker and license', () => {
  const dir = folder()
  try {
    const first = treeHash(dir)
    writeFileSync(join(dir, 'faro-source.json'), '{"sha256":"x"}')
    writeFileSync(join(dir, 'LICENSE'), 'GPL')
    assert.equal(treeHash(dir), first)
    writeFileSync(join(dir, 'assets/icon.svg'), '<svg onload=x/>')
    assert.notEqual(treeHash(dir), first)
    writeFileSync(join(dir, 'assets/icon.svg'), '<svg/>')
    assert.equal(treeHash(dir), first)
    writeFileSync(join(dir, 'assets/extra.js'), '')
    assert.notEqual(treeHash(dir), first)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a changed vendor folder is not accepted because its marker file says so', () => {
  const script = readFileSync(new URL('../scripts/vendor-pass.mjs', import.meta.url), 'utf8')
  assert.match(script, /treeHash\(output\) === treeSha256/)
  assert.match(script, /treeHash\(unpack\) !== treeSha256/)
  // Check the archive shipped with Faro, even when a previously unpacked copy is already cached.
  const pinned = script.match(/const treeSha256 = '([0-9a-f]{64})'/)?.[1]
  assert.ok(pinned)
  const version = script.match(/const version = '([0-9.]+)'/)?.[1]
  assert.ok(version)
  const zip = fileURLToPath(new URL('../third-party/proton-pass-' + version + '.zip', import.meta.url))
  const archiveHash = script.match(/const archiveSha256 = '([0-9a-f]{64})'/)?.[1]
  assert.equal(createHash('sha256').update(readFileSync(zip)).digest('hex'), archiveHash)
  const work = mkdtempSync(join(tmpdir(), 'faro-pass-zip-'))
  try {
    assert.equal(spawnSync('/usr/bin/unzip', ['-q', zip, '-d', join(work, 'u')]).status, 0)
    assert.equal(treeHash(join(work, 'u')), pinned)
  } finally {
    rmSync(work, { recursive: true, force: true })
  }
})
