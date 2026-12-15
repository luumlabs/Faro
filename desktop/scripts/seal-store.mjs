// SPDX-License-Identifier: AGPL-3.0-only
// With the additional terms under section 7 of the license in NOTICE.md, at the root of the repository.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { execFileSync } from 'node:child_process'
import { createPackage, extractFile, getRawHeader, listPackage } from '@electron/asar'
import { flipFuses, getCurrentFuseWire, FuseVersion, FuseV1Options, FuseState } from '@electron/fuses'
import { buildManifest, MANIFEST_NAME, verifyManifestSync } from '../src/integrity.ts'

const [operation, app, stage] = process.argv.slice(2)
const binary = join(app, 'Contents/MacOS/Faro')
const info = join(app, 'Contents/Info.plist')
const res = join(app, 'Contents/Resources')
const archive = join(res, 'app.asar')
const hash = () => createHash('sha256').update(getRawHeader(archive).headerString).digest('hex')
const options = {
  [FuseV1Options.RunAsNode]: false,
  [FuseV1Options.EnableNodeOptionsEnvironmentVariable]: false,
  [FuseV1Options.EnableNodeCliInspectArguments]: false,
  [FuseV1Options.EnableCookieEncryption]: true,
  [FuseV1Options.EnableEmbeddedAsarIntegrityValidation]: true,
  [FuseV1Options.OnlyLoadAppFromAsar]: true,
}
if (operation === 'fuses') {
  await flipFuses(binary, { version: FuseVersion.V1, ...options })
} else if (operation === 'seal') {
  // Sign all nested code before hashing. Only this entry point may ship.
  const manifest = buildManifest(res)
  writeFileSync(join(stage, 'dist', MANIFEST_NAME), JSON.stringify(manifest))
  await createPackage(stage, archive)
  const data = { 'Resources/app.asar': { algorithm: 'SHA256', hash: hash() } }
  execFileSync('/usr/bin/plutil', ['-replace', 'ElectronAsarIntegrity', '-json', JSON.stringify(data), info])
} else if (operation === 'verify') {
  const plist = JSON.parse(execFileSync('/usr/bin/plutil', ['-convert', 'json', '-o', '-', info]))
  assert.deepEqual(plist.ElectronAsarIntegrity, { 'Resources/app.asar': { algorithm: 'SHA256', hash: hash() } })
  const pkg = JSON.parse(extractFile(archive, 'package.json'))
  assert.equal(pkg.main, 'dist/main.cjs')
  assert.equal(pkg.version, plist.CFBundleShortVersionString)
  assert.equal(pkg.faro.updates, undefined)
  assert.equal(!!pkg.faro.variant, plist.CFBundleIdentifier.endsWith('.preview'))
  assert.ok(!listPackage(archive).some(name => /\/(?:entry|launch|check)\.cjs$/.test(name)))
  assert.doesNotMatch(extractFile(archive, pkg.main).toString(), /FARO_CHECK_|sandboxcheck/)
  const manifest = extractFile(archive, 'dist/' + MANIFEST_NAME).toString()
  const files = JSON.parse(manifest).files
  for (const path of ['server/dist/main.js', 'ui/index.html', 'node/bin/node', 'native/faro_notices.node',
    'bin/faro-auth', 'bin/faro-voice', 'bin/faro-tsnet', 'server/plugins/productos/plugin.json']) assert.ok(files[path], path)
  assert.deepEqual(verifyManifestSync(res, manifest), { ok: true, mismatches: [] })
  const wire = await getCurrentFuseWire(binary)
  for (const [key, on] of Object.entries(options)) assert.equal(wire[key], on ? FuseState.ENABLE : FuseState.DISABLE)
  assert.ok(readFileSync(join(res, 'THIRD_PARTY_LICENSES.md')).length > 1000)
  console.log('Verified store entry point, Electron fuses, archive seal and', Object.keys(files).length, 'resources')
} else {
  throw new Error('Expected fuses, seal or verify')
}
