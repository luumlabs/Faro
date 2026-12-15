#!/bin/zsh
# Node-API headers are part of a development installation, absent from a packaged runtime.
set -euo pipefail
node_path="$(node -p process.execPath)"
include_dir="${node_path:h:h}/include/node"
for header in node_api.h node_api_types.h js_native_api.h js_native_api_types.h; do
  if [[ ! -f "$include_dir/$header" || ! -r "$include_dir/$header" ]]; then
    version="$(<"${0:A:h:h}/.nvmrc")"
    echo "Falta $include_dir/$header. Instala Node $version con sus cabeceras (nodejs.org, nvm o fnm) y pon su bin antes de $node_path en el PATH." >&2
    exit 1
  fi
done
print -r -- "$include_dir"
