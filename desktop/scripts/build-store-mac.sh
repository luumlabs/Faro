#!/bin/bash
# Build locally with the current source tree. No upload or installation.
# --preview tests the production entry point with a local signature and a separate container.
# --distribution <absolute .provisionprofile> <new absolute .pkg> signs the actual deliverable.
set -euo pipefail
umask 022
cd "$(dirname "$0")/../.."
root="$PWD"
case "${1:-}" in
  --preview) [[ $# == 1 ]] || exit 2; preview=1 ;;
  --distribution)
    [[ $# == 3 && "$2" = /*.provisionprofile && -f "$2" && "$3" = /*.pkg && ! -e "$3" && ! -L "$3" ]] ||
      { echo "Provide a distribution profile and a new package path." >&2; exit 2; }
    preview=0; dest="$3"
    parent="$(cd "$(dirname "$dest")" && pwd -P)"
    case "$parent/" in "$root/"*) echo "Keep distribution archives outside the checkout." >&2; exit 2;; esac
    [[ -z "$(git status --porcelain)" ]] || { echo "Distribution needs a clean checkout." >&2; exit 1; }
    commit="$(git rev-parse HEAD)"
    zsh desktop/scripts/release-mac.sh "$(node -p "require('./desktop/package.json').version")" --check-source --public-commit "$commit"
    ;;
  *) echo "Expected --preview or --distribution <profile> <new .pkg>" >&2; exit 2 ;;
esac
[[ "$(uname -sm)" == "Darwin arm64" ]] || { echo 'Requires an Apple silicon Mac.' >&2; exit 1; }
work="$(mktemp -d "${TMPDIR:-/tmp}/faro-mac-store.XXXXXXXX")"
work="$(cd "$work" && pwd -P)"
trap 'rm -rf -- "$work"' EXIT
. desktop/scripts/store-runtime.sh
store_runtime "$work"
# Electron resolves the helper binaries by product name, including in the preview.
name=Faro
app="$work/$name.app"
mv "$work/runtime/Electron.app" "$app"
res="$app/Contents/Resources"
stage="$work/app"
frameworks="$app/Contents/Frameworks"
mkdir -p "$stage/dist" "$res/native" "$res/bin" "$res/server/dist" "$res/node/bin"
mv "$app/Contents/MacOS/Electron" "$app/Contents/MacOS/Faro"
rm -rf -- "$app/Contents/Library/LoginItems" "$res/default_app.asar" "$res/electron.icns"
bundle() {
  if [[ "$preview" == 1 ]]; then
    python3 -B desktop/scripts/store_mac.py "$1" "$work" "$2" --preview
  else
    python3 -B desktop/scripts/store_mac.py "$1" "$work" "$2"
  fi
}
if [[ "$preview" == 0 ]]; then cp "$2" "$work/profile"; fi
bundle prepare "$app"
identity="$(cat "$work/identity")"
[[ "$identity" =~ ^[A-Fa-f0-9]{40}$ ]] || exit 1
archive() { node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON desktop/scripts/seal-store.mjs "$@"; }
archive fuses "$app"

# App Store and preview share the same executable code. Keep the test driver and
# the direct distribution's updater, host automation and npm runtime out.
npm run build -w desktop >/dev/null
npm run build -w ui >/dev/null
npm run build -w server >/dev/null
node server/scripts/vendor.mjs >/dev/null
(cd desktop && ../node_modules/.bin/esbuild src/main.ts --bundle --platform=node --format=cjs \
  --external:electron --external:original-fs --define:process.mas=true --define:import.meta.dirname=__dirname \
  --outfile="$stage/dist/main.cjs" --metafile="$work/meta-store.json")
cp desktop/dist/{preload,remote-pointer-preload,browser-storage-preload,pass-preload,pass-frame-preload}.cjs "$stage/dist/"
cp desktop/dist/{chrome-extension-api.preload.js,chrome-extension-api.frame-preload.js,electron-chrome-extensions-LICENSE} "$stage/dist/"
cp desktop/build/FaroTrayTemplate*.png "$res/"
cp -R desktop/vendor/proton-pass ui/dist "$res/"
mv "$res/dist" "$res/ui"
cp desktop/build/server-guard.cjs "$res/server/guard.cjs"
cp server/package.json "$res/server/"
cp server/dist/{main,attachment-reader,article-reader,backup-scrub,opened-host}.js "$res/server/dist/"
cp server/dist/{sensevoice-worker.cjs,embed-worker.mjs} "$res/server/dist/"
cp -R server/build/vendor/node_modules "$res/server/"
mkdir "$res/server/plugins"
for plugin in productos plan-b resumen-matutino; do
  cp -R "server/plugins/$plugin" "$res/server/plugins/"
done
cp server/licenses/LICENSE-{llama.cpp,sherpa-onnx,onnxruntime} server/licenses/ThirdPartyNotices-{llama.cpp,sherpa-onnx,onnxruntime}.txt "$res/server/"
zsh native/notices/build.sh >/dev/null
native/auth/build.sh >/dev/null
native/voice/build.sh >/dev/null
native/tsnet/build.sh darwin/arm64
cp native/notices/bin/faro_notices.node "$res/native/"
cp native/auth/bin/faro-auth native/voice/bin/faro-voice native/tsnet/bin/faro-tsnet "$res/bin/"
swiftc -O -parse-as-library -target arm64-apple-macos14.0 mobile/ios/App/App/FaroWriting.swift -o "$res/bin/faro-writing"
node_bin="$(node -p process.execPath)"
bash desktop/scripts/check-node-runtime.sh "$node_bin" .nvmrc "$res/node/bin/node"
node_home="$(dirname "$(dirname "$node_bin")")"
node_license="$node_home/LICENSE"
[[ -f "$node_license" ]] || node_license="$node_home/share/doc/node/LICENSE"
cp "$node_license" "$res/node/LICENSE"
cp "$work/runtime/LICENSE" "$res/LICENSE-electron"
cp "$work/runtime/LICENSES.chromium.html" "$res/"
cp LICENSE.md NOTICE.md TRADEMARKS.md THIRD_PARTY_NOTICES.md "$res/"
licenses=(--out "$res/THIRD_PARTY_LICENSES.md" --texts server/licenses/packages.json --strict
  --dir "The Swift Programming Language|6.4|Apache-2.0 with Swift Runtime Library Exception|$root/server/licenses/swift-book"
  --meta "$root/server:build/meta-server.json" --meta "$root/server:build/meta-proton.json"
  --meta "$root/desktop:$work/meta-store.json" --copied "$res/server/node_modules" --go "$res/bin/faro-tsnet")
for meta in preload remote-pointer-preload browser-storage-preload pass-preload; do
  licenses+=(--meta "$root/desktop:dist/meta-$meta.json")
done
PATH="$root/.toolchain/go/bin:$PATH" GOMODCACHE="$root/.toolchain/gopath/pkg/mod" GOTOOLCHAIN=local \
  node scripts/licenses.mjs "${licenses[@]}" >/dev/null

# A fallback icon for macOS 14/15 and the layered catalog for macOS 26+.
icons="$work/icon.iconset"
mkdir "$icons" "$work/icon"
for size in 16 32 128 256 512; do
  sips -z "$size" "$size" desktop/build/icon.png --out "$icons/icon_${size}x${size}.png" >/dev/null
  sips -z "$((2*size))" "$((2*size))" desktop/build/icon.png --out "$icons/icon_${size}x${size}@2x.png" >/dev/null
done
iconutil -c icns "$icons" -o "$res/icon.icns"
xcrun actool --compile "$work/icon" --platform macosx --minimum-deployment-target 26.0 --app-icon AppIcon \
  --output-partial-info-plist "$work/icon/partial.plist" "$root/desktop/build/AppIcon.icon" >/dev/null
cp "$work/icon/Assets.car" "$res/"

sign() { codesign --force --options runtime --timestamp=none --sign "$identity" "$@"; }
chmod -R u+rwX,go+rX,go-w "$app"
for lib in "$frameworks/Electron Framework.framework/Versions/A/Libraries/"*.dylib; do sign "$lib"; done
sign "$frameworks/Electron Framework.framework"
for helper in "$frameworks/"*.app; do sign --entitlements "$work/child.plist" "$helper"; done
while IFS= read -r -d '' f; do
  if [[ "$(file -b "$f")" == Mach-O* ]]; then sign "$f"; fi
done < <(find "$res/native" "$res/server" -type f \( -name '*.node' -o -name '*.so' -o -name '*.dylib' -o -perm -u+x \) -print0)
for f in "$res/bin/"*; do sign --entitlements "$work/helper.plist" "$f"; done
sign --entitlements "$work/child.plist" "$res/node/bin/node"
archive seal "$app" "$stage"
sign --entitlements "$work/app.plist" "$app"
bundle verify "$app"
archive verify "$app"
bash desktop/scripts/check-modes.sh "$app"
bash desktop/scripts/no-build-paths.sh "$app" "$root/" "$HOME/"
package="$work/Faro.pkg"
if [[ "$preview" == 1 ]]; then
  # A distribution identity cannot launch locally. Test the preview only.
  env -i PATH=/usr/bin:/bin HOME="$HOME" "$app/Contents/MacOS/Faro" --faro-self-check |
    python3 -c 'import json,sys; sys.exit(0 if json.load(sys.stdin).get("ok") is True else 1)'
  productbuild --component "$app" /Applications "$package"
else
  productbuild --sign "$(cat "$work/installer")" --component "$app" /Applications "$package"
  pkgutil --check-signature "$package" >"$work/package-signature"
  grep -Fq -- "$(cat "$work/installer")" "$work/package-signature"
fi
pkgutil --expand-full "$package" "$work/expanded"
unpacked="$(find "$work/expanded" -path "*/Payload/$name.app" -type d -print)"
[[ -n "$unpacked" && -d "$unpacked" ]] || { echo 'Expected one application payload.' >&2; exit 1; }
bundle verify "$unpacked"
archive verify "$unpacked"
if [[ "$preview" == 0 ]]; then
  [[ "$commit" == "$(git rev-parse HEAD)" && -z "$(git status --porcelain)" ]] || { echo 'Sources changed during build.' >&2; exit 1; }
  # Publish the local artifact atomically, never overwriting a previous build.
  python3 - "$package" "$dest" <<'PY'
from pathlib import Path
import os, shutil, sys, tempfile
source, dest = map(Path, sys.argv[1:])
with tempfile.NamedTemporaryFile(dir=dest.parent) as temp:
    shutil.copyfile(source, temp.name)
    os.link(temp.name, dest)
PY
  shasum -a 256 "$dest"
else
  echo 'Preview package verified and discarded.'
fi
