#!/bin/bash
# Development-only integration test. This bundle must never be submitted or installed.
# Pin the Mac App Store runtime without replacing node_modules/electron/dist.
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo 'Requires an Apple silicon Mac.' >&2; exit 1; }
id="$(desktop/scripts/signing-identity.sh)"
[[ "$id" =~ ^[a-fA-F0-9]{40}$ ]] || { echo 'A local Mac signing identity is required.' >&2; exit 1; }
work="$(mktemp -d "${TMPDIR:-/tmp}/faro-mas.XXXXXXXX")"
work="$(cd "$work" && pwd -P)"
trap 'rm -rf "$work"' EXIT
. desktop/scripts/store-runtime.sh
store_runtime "$work"
# A test-only file next to the bundle. Unrestricted code could read it.
echo 'expect permission denied' > "$work/runtime/outside.txt"
app="$work/runtime/FaroSandboxCheck.app"
mv "$work/runtime/Electron.app" "$app"
mv "$app/Contents/MacOS/Electron" "$app/Contents/MacOS/FaroSandboxCheck"
res="$app/Contents/Resources"
frameworks="$app/Contents/Frameworks"
info="$app/Contents/Info.plist"
bundle=com.luumlabs.faro.sandboxcheck
rm -rf "$app/Contents/Library/LoginItems" "$res/default_app.asar"
plutil -replace CFBundleIdentifier -string "$bundle" "$info"
plutil -replace CFBundleExecutable -string FaroSandboxCheck "$info"
plutil -replace CFBundleName -string FaroSandboxCheck "$info"

# Test the server and UI together, then start the desktop main process twice.
# Only the opt-in simulator test can issue a code for a disposable mobile client.
npm run build -w desktop >/dev/null
npm run build -w server >/dev/null
npm run build -w ui >/dev/null
mkdir -p "$res/app/dist" "$res/server/dist" "$res/node/bin"
cp desktop/dist/*preload.cjs "$res/app/dist/"
cp desktop/build/FaroTrayTemplate*.png "$res/"
cp -R ui/dist "$res/ui"
cp server/dist/{main,attachment-reader,article-reader,backup-scrub,opened-host}.js "$res/server/dist/"
cp desktop/build/server-guard.cjs "$res/server/guard.cjs"
echo '{"type":"module"}' > "$res/server/package.json"
echo '{"name":"faro-sandbox-check","version":"1.0.0","main":"dist/entry.cjs","faro":{"variant":"sandboxcheck"}}' > "$res/app/package.json"
echo "require(process.argv.includes('--faro-self-check') ? './main.cjs' : process.env.FARO_CHECK_PHASE ? './launch.cjs' : './check.cjs')" > "$res/app/dist/entry.cjs"
node_modules/.bin/esbuild desktop/src/main.ts --bundle --platform=node --format=cjs --external:electron --external:original-fs \
  --define:process.mas=true --define:import.meta.dirname=__dirname --outfile="$res/app/dist/main.cjs"
node_modules/.bin/esbuild desktop/test/store/launch.ts --bundle --platform=node --format=cjs --external:electron \
  --external:./main.cjs --outfile="$res/app/dist/launch.cjs"
node_modules/.bin/esbuild desktop/test/store/base.ts --bundle --platform=node --format=cjs --external:electron \
  --banner:js='process.on("uncaughtException", err => { console.error(err); process.exit(1) }); console.log("Faro MAS · starting")' \
  --define:import.meta.dirname=__dirname --outfile="$res/app/dist/check.cjs"
bash desktop/scripts/check-node-runtime.sh "$(node -p process.execPath)" .nvmrc "$res/node/bin/node"

sign() { codesign --force --sign "$id" --options runtime --timestamp=none "$@"; }
for lib in "$frameworks/Electron Framework.framework/Versions/A/Libraries/"*.dylib; do sign "$lib"; done
sign "$frameworks/Electron Framework.framework"
zsh native/notices/build.sh >/dev/null
mkdir -p "$res/native"
cp native/notices/bin/faro_notices.node "$res/native/"
sign "$res/native/faro_notices.node"
team="$(codesign -dv "$frameworks/Electron Framework.framework" 2>&1 | sed -n 's/^TeamIdentifier=//p')"
[[ "$team" =~ ^[A-Z0-9]{10}$ ]] || { echo 'No signing team.' >&2; exit 1; }
plutil -replace ElectronTeamID -string "$team" "$info"
python3 - "$work" "$team.$bundle" <<'PY'
import pathlib, plistlib, sys
dest = pathlib.Path(sys.argv[1])
for role, permissions in [
    ('app', {'network.client': True, 'network.server': True, 'application-groups': [sys.argv[2]]}),
    ('child', {'inherit': True}),
]:
    rights = {'app-sandbox': True, 'cs.allow-jit': True, **permissions}
    (dest / (role + '.plist')).write_bytes(plistlib.dumps({'com.apple.security.' + key: value for key, value in rights.items()}))
PY
number=0
for helper in "$frameworks/"*.app; do
  plutil -replace CFBundleIdentifier -string "$bundle.helper.$((++number))" "$helper/Contents/Info.plist"
  sign --entitlements "$work/child.plist" "$helper"
done
sign --entitlements "$work/child.plist" "$res/node/bin/node"
mkdir -p "$res/bin"
swiftc -O -parse-as-library -target arm64-apple-macos14.0 mobile/ios/App/App/FaroWriting.swift -o "$res/bin/faro-writing"
sign --entitlements "$work/child.plist" "$res/bin/faro-writing"
if [[ -n "${FARO_MAS_SIMULATOR:-}" ]]; then
  # Only the dedicated mobile phase starts a tunnel, using its loopback coordinator.
  native/tsnet/build.sh darwin/arm64
  mkdir -p "$res/qa"
  cp native/tsnet/bin/faro-tsnet "$res/qa/"
  sign --entitlements "$work/child.plist" "$res/qa/faro-tsnet"
fi
# Seal the test payload after signing the nested code, as in assemble-mac.sh.
node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON --input-type=module - "$res" <<'JS'
import { writeFileSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { createPackage } from '@electron/asar'
import { buildManifest, MANIFEST_NAME } from './desktop/src/integrity.ts'
const res = process.argv[2], stage = join(res, 'app')
const manifest = buildManifest(res)
for (const file of ['node/bin/node', 'server/dist/main.js', 'ui/index.html']) {
  if (!manifest.files[file]) throw new Error('Missing ' + file)
}
writeFileSync(join(stage, 'dist', MANIFEST_NAME), JSON.stringify(manifest))
await createPackage(stage, join(res, 'app.asar'))
rmSync(stage, { recursive: true })
JS
sign --entitlements "$work/app.plist" "$app"
codesign --verify --deep --strict "$app"
python3 - "$app/Contents/MacOS/FaroSandboxCheck" <<'PY' 2>&1 | tee "$work/result.log"
import json, os, secrets, subprocess, sys
env = {'PATH':'/usr/bin:/bin', 'HOME':os.environ['HOME'], 'FARO_MAS_MODEL':os.environ.get('FARO_MAS_MODEL', '')}
check = subprocess.run([sys.argv[1], '--faro-self-check'], cwd='/', env=env, check=True, stdout=subprocess.PIPE, timeout=30)
if json.loads(check.stdout).get('ok') is not True:
    sys.exit('Store main process failed the integrity check')
print('Faro MAS · packaged main process verified its resources', flush=True)
run = subprocess.run([sys.argv[1]], cwd='/', env=env, timeout=90)
if run.returncode: sys.exit(run.returncode)
env.pop('FARO_MAS_MODEL')
env['FARO_CHECK_ID'] = secrets.token_hex(16)
try:
    for phase in ('first', 'again', 'verify'):
        env['FARO_CHECK_PHASE'] = phase
        subprocess.run([sys.argv[1]], cwd='/', env=env, timeout=60, check=True)
except Exception:
    env['FARO_CHECK_PHASE'] = 'cleanup'
    subprocess.run([sys.argv[1]], cwd='/', env=env, timeout=10)
    raise
PY
grep -Fxq 'Faro MAS · passed' "$work/result.log" || { echo 'Missing end-to-end success marker.' >&2; exit 1; }
grep -Fxq 'Faro MAS · verify · two clean exits' "$work/result.log" || { echo 'Launch or restart failed.' >&2; exit 1; }
if grep -q 'No handler registered' "$work/result.log"; then echo 'Missing desktop IPC handler.' >&2; exit 1; fi
if [[ -n "${FARO_MAS_SIMULATOR:-}" ]]; then
  python3 -B mobile/scripts/test-store-pair.py "$app/Contents/MacOS/FaroSandboxCheck" "$FARO_MAS_SIMULATOR"
fi
