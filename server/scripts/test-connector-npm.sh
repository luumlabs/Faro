#!/bin/sh
# Exercise the shipped npm and npx with a local package and an empty cache.
set -eu
# Connectors execute from the data volume. The container temporary mount is noexec.
fixture=$(mktemp -d "$HOME/npm-connector.XXXXXX")
trap 'rm -rf "$fixture"' EXIT
export npm_config_cache="$fixture/cache" npm_config_offline=true npm_config_audit=false npm_config_fund=false
mkdir "$fixture/package" "$fixture/consumer" "$fixture/empty"
cd "$fixture/empty"
if npm init -y >"$fixture/init.log" 2>&1; then
  echo "Unexpected template support in the connector runtime" >&2
  exit 1
fi
grep -q "Faro connector npm does not load project templates" "$fixture/init.log"
test ! -e package.json
cd "$fixture/package"
printf '%s\n' '{"name":"faro-oci-connector","version":"1.0.0","bin":{"oci-connect":"cli.js"}}' > package.json
printf '%s\n' '#!/usr/bin/env node' 'console.log("oci-connector-ok")' > cli.js
npm pack --silent --pack-destination "$fixture"
cd "$fixture/consumer"
printf '%s\n' '{"name":"local-consumer","version":"1.0.0","private":true}' > package.json
npm install --ignore-scripts ../faro-oci-connector-1.0.0.tgz
npm ci --ignore-scripts
test "$(npx --offline -- oci-connect)" = oci-connector-ok
