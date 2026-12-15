import { test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const RELEASE_TOOL = join(import.meta.dirname, '..', 'scripts', 'release-tool.mjs')

test('Mac releases resolve a bare or annotated remote tag before trusting the target commit', t => {
  const dir = mkdtempSync(join(tmpdir(), 'faro-check-target-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const sha = 'b'.repeat(40)
  writeFileSync(join(dir, 'gh'), `#!/bin/sh
set -eu
[ "$1 $2 $3" = "api --hostname github.com" ] || exit 10
case "$4" in
  repos/example/faro) printf '%s\\n' "$META" ;;
  repos/example/faro/git/matching-refs/tags/v0.2.0) printf '%s\\n' "$REFS" ;;
  repos/example/faro/commits/refs/tags/v0.2.0) printf '{"sha":"%s"}\\n' "$RESOLVED" ;;
  repos/example/faro/releases*)
    [ "$5" = "--paginate" ] || exit 11
    [ "$HISTORY" != "offline" ] || exit 12
    printf '%s\\n' "$HISTORY" ;;
  *) exit 13 ;;
esac
`, { mode: 0o755 })
  const check = (extra = {}, args: string[] = []) => spawnSync(process.execPath, [
    '--disable-warning=MODULE_TYPELESS_PACKAGE_JSON', RELEASE_TOOL, 'check-target',
    '--repo', 'example/faro', '--tag', 'v0.2.0', '--commit', sha, ...args,
  ], { encoding: 'utf8', env: { PATH: dir + ':' + process.env.PATH,
    META: '{"visibility":"public"}', HISTORY: '', REFS: '[]', RESOLVED: '', ...extra } })
  const ref = '[{"ref":"refs/tags/v0.2.0","object":{"type":"tag"}}]'
  const fresh = check()
  assert.equal(fresh.status, 0, fresh.stderr)
  assert.equal(check({ REFS: '[{"ref":"refs/tags/v0.2.0-beta"}]' }).status, 0)
  assert.equal(check({ REFS: ref, RESOLVED: sha }).status, 0)
  assert.match(check({ REFS: ref, RESOLVED: 'd'.repeat(40) }).stderr, /otro commit/)
  assert.match(check({ HISTORY: '["v0.2.0",true,false]' }).stderr, /borrador/)
  assert.match(check({ HISTORY: '["v0.1.0",false,false]\n["v0.3.0",false,false]' }).stderr, /posterior/)
  assert.equal(check({ HISTORY: '["v0.4.0",false,true]' }).status, 0)
  assert.match(check({ HISTORY: 'offline' }).stderr, /No se pudo consultar/)
  assert.match(check({ META: '{"visibility":"public","archived":true}' }).stderr, /archivado/)
  assert.match(check({ REFS: '{}' }).stderr, /lista de etiquetas/)
  assert.match(check({ HISTORY: '["v0.3.0"]' }).stderr, /incompletos/)
  const privateRepo = { META: '{"visibility":"private"}' }
  assert.match(check(privateRepo).stderr, /acceso anónimo/)
  assert.equal(check(privateRepo, ['--allow-private']).status, 0)
})
