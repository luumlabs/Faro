import { test } from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Exercise the two tar consumers through the dependency that actually resolves them in the workspaces.
const require = createRequire(import.meta.url)
const llamaRequire = createRequire(require.resolve('node-llama-cpp'))
const Downloader = llamaRequire('cmake-js/lib/downloader.js')
const { extractTemplate } = require('@capacitor/cli/dist/util/template.js')
const archive = require.resolve('@capacitor/cli/assets/ios-spm-template.tar.gz')

test('cmake-js downloads and extracts a complete archive and Capacitor unpacks its iOS template', async t => {
  const root = mkdtempSync(join(tmpdir(), 'faro-archive-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const bytes = readFileSync(archive)
  const sum = createHash('sha256').update(bytes).digest('hex')
  const url = `data:application/gzip;base64,${bytes.toString('base64')}`
  const downloaded = join(root, 'downloaded')
  const template = join(root, 'template')
  mkdirSync(downloaded)
  assert.equal(await new Downloader().downloadTgz(url, { cwd: downloaded, hash: 'sha256', sum }), sum)
  await extractTemplate(archive, template)
  const manifest = 'App/CapApp-SPM/Package.swift'
  const contents = readFileSync(join(template, manifest), 'utf8')
  assert.match(contents, /swift-tools-version/)
  assert.equal(readFileSync(join(downloaded, manifest), 'utf8'), contents)
})
