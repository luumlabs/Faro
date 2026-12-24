#!/bin/bash
# The built app is started, with a throwaway home folder, before it is notarized or published: a change that leaves
# every signature and hash valid but gets a process killed at launch (an entitlement, an Electron or asar change, a
# native add-on with the wrong Team ID) is found here and not by whoever downloads it.
#   - Faro --faro-self-check: the app's own files against its list; it exits 0 with {"ok":true} and touches nothing else
#   - the bundled Node loads node:sqlite; its npm can package and install a local connector offline
#   - the bundled server starts as the desktop starts it, answers, and goes when the desktop goes (server-starts.mjs)
#   - the dictation and search-by-meaning runtimes load from the bundled server (transcribe.cpp; node-llama-cpp, started)
#   - macctl --version
# Usage: check-app-runs.sh <Faro.app>
set -uo pipefail
APP="$1"
# Absolute: release-mac.sh and assemble-mac.sh pass publish/<version>/Faro.app, and Node's createRequire (below) only
# takes an absolute path.
[[ -d "$APP" ]] || { echo "✗ no existe $APP" >&2; exit 1; }
APP="$(cd "$APP" && pwd)"
RES="$APP/Contents/Resources"
HOMEDIR="$(mktemp -d "${TMPDIR:-/tmp}/faro-arranque.XXXXXX")"
trap 'rm -rf "$HOMEDIR"' EXIT
bad=0
run() { env -i HOME="$HOMEDIR" TMPDIR="$HOMEDIR" PATH=/usr/bin:/bin "$@" 2>&1; }
fail() { echo "✗ $1" >&2; bad=1; }

out="$(run "$APP/Contents/MacOS/Faro" --faro-self-check)"; rc=$?
if (( rc != 0 )) || ! grep -q '"ok":true' <<< "$out"; then fail "Faro --faro-self-check no termina bien (código $rc): ${out:0:300}"; fi

out="$(run "$RES/node/bin/node" -e "require('node:sqlite'); console.log(process.versions.node)")"; rc=$?
(( rc == 0 )) || fail "el Node de la app no arranca o no carga node:sqlite (código $rc): ${out:0:300}"

out="$(run "$RES/node/bin/node" --disable-warning=MODULE_TYPELESS_PACKAGE_JSON "$(dirname "$0")/server-starts.mjs" "$RES")"; rc=$?
(( rc == 0 )) || fail "el servidor de la app no arranca o no responde (código $rc): $out"

# Exercise the same CLI a connector installation uses, including its private dependency tree.
out="$(env -i HOME="$HOMEDIR" TMPDIR="$HOMEDIR" PATH="$RES/node/bin:/usr/bin:/bin" /bin/bash -se -o pipefail 2>&1 <<'CONNECTOR'
  export npm_config_offline=true npm_config_audit=false npm_config_fund=false npm_config_update_notifier=false
  mkdir -p "$HOME/connector" "$HOME/consumer"
  cd "$HOME/connector"
  echo '{"name":"faro-smoke","version":"1.0.0","bin":{"faro-smoke":"run.js"}}' >package.json
  printf '%s\n' '#!/usr/bin/env node' 'console.log("faro-connector-ok")' >run.js
  npm pack --pack-destination "$HOME"
  cd "$HOME/consumer"
  echo '{"name":"consumer","private":true}' >package.json
  npm install --ignore-scripts ../faro-smoke-1.0.0.tgz
  npm ci --ignore-scripts
  npm query '#faro-smoke' >"$HOME/query.json"
  node -e 'if (JSON.parse(require("fs").readFileSync(0))[0]?.version !== "1.0.0") process.exit(1)' <"$HOME/query.json"
  [[ "$(npx --no-install faro-smoke)" == "faro-connector-ok" ]]
CONNECTOR
)"; rc=$?
(( rc == 0 )) || fail "el npm de la app no puede empaquetar, instalar y ejecutar un conector local (código $rc): ${out: -500}"

# Dictation: from the bundled server rather than from the build checkout, transcribe.cpp opens its prebuilt libraries,
# signed as the app is, and finds the graphics chip it reads with.
SPEECH="import(require('node:url').pathToFileURL(process.argv[1]).href)
  .then((speech) => process.exit(speech.backendAvailable('metal') ? 0 : 1), (e) => { console.error(String(e?.message ?? e)); process.exit(1) })"
out="$(run "$RES/node/bin/node" -e "$SPEECH" "$RES/server/node_modules/transcribe-cpp/dist/index.js")"; rc=$?
(( rc == 0 )) || fail "el dictado de la app no carga transcribe.cpp (código $rc): ${out:0:300}"

# Search by meaning on the Mac: from the bundled server, as its worker does, node-llama-cpp loads and starts its prebuilt
# llama.cpp (Metal), signed as the app is, without building or downloading anything.
LLAMA="const { createRequire } = require('node:module'); const { pathToFileURL } = require('node:url');
import(pathToFileURL(createRequire(process.argv[1]).resolve('node-llama-cpp')).href)
  .then(async ({ getLlama }) => (await getLlama({ build: 'never', usePrebuiltBinaries: true, skipDownload: true, progressLogs: false })).dispose())
  .then(() => process.exit(0), (e) => { console.error(String(e?.message ?? e)); process.exit(1) })"
out="$(run "$RES/node/bin/node" -e "$LLAMA" "$RES/server/dist/embed-worker.mjs")"; rc=$?
(( rc == 0 )) || fail "la búsqueda por significado de la app no carga node-llama-cpp (código $rc): ${out:0:300}"

if [[ -x "$RES/bin/macctl" ]]; then
  out="$(run "$RES/bin/macctl" --version)"; rc=$?
  (( rc == 0 )) || fail "macctl --version no termina bien (código $rc): ${out:0:300}"
fi
(( bad == 0 )) && echo "La app arranca: --faro-self-check, su Node, su servidor y macctl responden."
exit $bad
