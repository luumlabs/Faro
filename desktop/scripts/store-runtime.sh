#!/bin/bash
# Both MAS tests and the distributable use the same pinned runtime. Extract
# into a fresh private directory without replacing desktop development files.
store_runtime() (
  set -euo pipefail
  local work="$1" version name expected
  version="$(node -p "require('./node_modules/electron/package.json').version")"
  name="electron-v$version-mas-arm64.zip"
  expected="$(node -p "require('./node_modules/electron/checksums.json')['$name']")"
  [[ "$expected" =~ ^[a-f0-9]{64}$ ]] || { echo 'Missing pinned Electron digest.' >&2; exit 1; }
  if [[ -n "${FARO_MAS_ZIP:-}" ]]; then
    cp "$FARO_MAS_ZIP" "$work/runtime.zip"
  else
    curl --fail --silent --show-error --location --proto '=https' --proto-redir '=https' --max-time 300 --retry 2 \
      "https://github.com/electron/electron/releases/download/v$version/$name" -o "$work/runtime.zip"
  fi
  (cd "$work" && echo "$expected  runtime.zip" | shasum -a 256 -c -)
  ditto -x -k "$work/runtime.zip" "$work/runtime"
)
