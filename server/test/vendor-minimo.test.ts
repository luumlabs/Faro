import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

/*
 * server/scripts/vendor.mjs copies into the Mac app only what the server loads outside its bundle: transcribe.cpp and
 * node-llama-cpp with their prebuilt Metal libraries; not what only their command lines and builds from source use, not
 * other systems' binaries, tests, docs, source maps or type declarations. It works under a folder named
 * docs, and it fails when something the server needs is not installed or did not reach the copy. The Linux image
 * separately stages sherpa-onnx for its target architecture.
 */

function workspace() {
  // Under a folder named «docs»: the checkout's path never decides what is copied.
  const root = join(mkdtempSync(join(tmpdir(), 'faro-vendor-')), 'docs', 'faro')
  mkdirSync(join(root, 'server/scripts'), { recursive: true })
  cpSync(new URL('../scripts/vendor.mjs', import.meta.url), join(root, 'server/scripts/vendor.mjs'))
  const pkg = (name: string, files: Record<string, string>, extra: object = {}) => {
    const dir = join(root, 'node_modules', name)
    mkdirSync(dir, { recursive: true })
    writeFileSync(join(dir, 'package.json'), JSON.stringify({ name, version: '1.0.0', ...extra }))
    for (const [f, text] of Object.entries(files)) {
      mkdirSync(join(dir, f, '..'), { recursive: true })
      writeFileSync(join(dir, f), text)
    }
  }
  // transcribe.cpp as npm installs it on a Mac: its code (with a source map, type declarations and a script of its own
  // beside it), its libraries for this Mac, the one platform package of the optional ones that is installed; and koffi,
  // which calls them: its code for every system, the C++ it is built from, and its compiled module for this Mac.
  pkg(
    'transcribe-cpp',
    { 'dist/index.js': '', 'dist/index.js.map': '{}', 'dist/index.d.ts': '', 'dist/docs.js': '', 'scripts/postinstall.js': '', LICENSE: 'MIT' },
    { dependencies: { koffi: '1' }, optionalDependencies: { '@transcribe-cpp/darwin-arm64-metal': '1', '@transcribe-cpp/win32-x64': '1' } },
  )
  pkg('@transcribe-cpp/darwin-arm64-metal', { 'contract.json': '{}', 'libtranscribe.dylib': 'x', 'libggml-metal.dylib': 'x', 'licenses/LICENSE': 'MIT', 'test/a.js': '', 'docs/guide.md': '', '.github/ci.yml': '' })
  pkg('koffi', { 'index.js': '', 'index.cjs': '', 'src/koffi/index.js': '', 'src/koffi/src/static.js': '', 'src/koffi/src/ffi.cc': 'x', 'vendor/node-addon-api/napi.h': 'x', 'doc/index.md': '', 'LICENSE.txt': 'MIT' }, { optionalDependencies: { '@koromix/koffi-darwin-arm64': '1', '@koromix/koffi-linux-x64': '1' } })
  pkg('@koromix/koffi-darwin-arm64', { 'index.js': '', 'darwin_arm64/koffi.node': 'x' })
  // node-llama-cpp as npm installs it: its code, what only its command line and its build from source use (cmake-js,
  // yargs inside its own node_modules, llama.cpp's sources in llama/gitRelease.bundle, templates), its downloader (ipull,
  // with a command line and a native add-on of its own), and the prebuilt binaries of each platform (only the Mac's here).
  pkg(
    'node-llama-cpp',
    {
      'dist/index.js': '',
      'dist/index.d.ts': '',
      'llama/binariesGithubRelease.json': '{"release":"v0.9.0"}',
      'llama/gitRelease.bundle': 'x',
      'llama/addon/addon.cpp': 'x',
      'templates/a.json': '',
      LICENSE: 'MIT',
      'node_modules/which/package.json': JSON.stringify({ name: 'which', version: '5.0.0' }),
      'node_modules/yargs/package.json': JSON.stringify({ name: 'yargs', version: '17.0.0' }),
    },
    { dependencies: { ipull: '1', 'cmake-js': '1', which: '5', yargs: '17' }, optionalDependencies: { '@node-llama-cpp/mac-arm64-metal': '1', '@node-llama-cpp/linux-x64': '1' } },
  )
  pkg('@node-llama-cpp/mac-arm64-metal', { 'dist/index.js': '', 'bins/mac-arm64-metal/llama-addon.node': 'x', 'bins/mac-arm64-metal/libggml-metal.so': 'x', 'bins/mac-arm64-metal/_nlcBuildMetadata.json': '{}', LICENSE: 'MIT' })
  pkg('ipull', { 'dist/index.js': '', 'node_modules/commander/package.json': JSON.stringify({ name: 'commander', version: '10.0.0' }) }, { dependencies: { commander: '10' }, optionalDependencies: { '@reflink/reflink': '1' } })
  pkg('@reflink/reflink', { 'index.js': '' })
  pkg('cmake-js', { 'index.js': '' })
  const run = (...args: string[]) => spawnSync(process.execPath, [join(root, 'server/scripts/vendor.mjs'), ...args], { encoding: 'utf8' })
  return { root, run, out: join(root, 'server/build/vendor/node_modules'), done: () => rmSync(join(root, '../..'), { recursive: true, force: true }) }
}

test('vendor.mjs copies only what the server loads, even under a folder named docs', () => {
  const w = workspace()
  try {
    const r = w.run()
    assert.equal(r.status, 0, r.stderr)
    assert.deepEqual(readdirSync(w.out).sort(), ['@koromix', '@node-llama-cpp', '@transcribe-cpp', 'ipull', 'koffi', 'node-llama-cpp', 'transcribe-cpp'])
    // node-llama-cpp: what its worker loads, and the Mac's prebuilt binaries; not its command line, its build from
    // source, its type declarations, its downloader's command line nor its native add-on.
    assert.deepEqual(readdirSync(join(w.out, 'node-llama-cpp')).sort(), ['LICENSE', 'dist', 'llama', 'node_modules', 'package.json'])
    assert.deepEqual(readdirSync(join(w.out, 'node-llama-cpp/llama')), ['binariesGithubRelease.json'])
    assert.deepEqual(readdirSync(join(w.out, 'node-llama-cpp/node_modules')), ['which'])
    assert.deepEqual(readdirSync(join(w.out, 'node-llama-cpp/dist')), ['index.js'])
    assert.deepEqual(readdirSync(join(w.out, '@node-llama-cpp')), ['mac-arm64-metal'])
    assert.ok(existsSync(join(w.out, '@node-llama-cpp/mac-arm64-metal/bins/mac-arm64-metal/libggml-metal.so')))
    assert.ok(!existsSync(join(w.out, 'ipull/node_modules/commander')))
    // transcribe.cpp: its code and the Mac's libraries; no tests, docs, CI, source map or type declarations, judged
    // inside the package (a file of its own called docs.js stays), and none of the C++ koffi is built from.
    assert.deepEqual(readdirSync(join(w.out, 'transcribe-cpp')).sort(), ['LICENSE', 'dist', 'package.json'])
    assert.deepEqual(readdirSync(join(w.out, 'transcribe-cpp/dist')).sort(), ['docs.js', 'index.js'])
    for (const f of ['contract.json', 'libggml-metal.dylib', 'libtranscribe.dylib', 'licenses/LICENSE']) assert.ok(existsSync(join(w.out, '@transcribe-cpp/darwin-arm64-metal', f)), f)
    for (const f of ['test/a.js', 'docs/guide.md', '.github/ci.yml']) assert.equal(existsSync(join(w.out, '@transcribe-cpp/darwin-arm64-metal', f)), false, f)
    assert.deepEqual(readdirSync(join(w.out, 'koffi')).sort(), ['LICENSE.txt', 'index.js', 'package.json', 'src'])
    assert.deepEqual(readdirSync(join(w.out, 'koffi/src/koffi')).sort(), ['index.js', 'src'])
    assert.deepEqual(readdirSync(join(w.out, 'koffi/src/koffi/src')), ['static.js'])
    assert.deepEqual(readdirSync(join(w.out, '@koromix/koffi-darwin-arm64')).sort(), ['darwin_arm64', 'index.js', 'package.json'])
    assert.equal(existsSync(join(w.root, 'server/build/vendor/bundled')), false, 'nothing is kept aside any more')
  } finally {
    w.done()
  }
})

test('vendor.mjs fails when a package the server needs is not installed (an optional one of another system is skipped)', () => {
  const w = workspace()
  try {
    rmSync(join(w.root, 'node_modules/ipull'), { recursive: true, force: true })
    const r = w.run()
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /vendor: ipull, which node-llama-cpp needs, is not installed/)
    assert.doesNotMatch(r.stderr, /win32-x64|linux-x64/)
  } finally {
    w.done()
  }
})

test('vendor.mjs refuses a missing dictation platform package or any of its native libraries', () => {
  for (const missing of ['@transcribe-cpp/darwin-arm64-metal', '@transcribe-cpp/darwin-arm64-metal/libtranscribe.dylib', '@transcribe-cpp/darwin-arm64-metal/libggml-metal.dylib', '@koromix/koffi-darwin-arm64', '@koromix/koffi-darwin-arm64/darwin_arm64/koffi.node']) {
    const w = workspace()
    try {
      rmSync(join(w.root, 'node_modules', missing), { recursive: true, force: true })
      const r = w.run()
      assert.notEqual(r.status, 0, `accepted missing ${missing}`)
      assert.ok(r.stderr.includes(missing.split('/').slice(0, 2).join('/')) && /is missing from the copy/.test(r.stderr), r.stderr)
    } finally {
      w.done()
    }
  }
})

test('vendor.mjs takes no arguments: the Linux build no longer calls it, and an old call fails instead of copying the Mac’s', () => {
  const w = workspace()
  try {
    const r = w.run('--headless-linux')
    assert.notEqual(r.status, 0)
    assert.match(r.stderr, /takes no arguments/)
    assert.equal(existsSync(w.out), false)
  } finally {
    w.done()
  }
})
