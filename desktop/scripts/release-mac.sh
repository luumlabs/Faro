#!/bin/zsh
# Publishes Faro for Mac as a GitHub Release; installed copies find it and update themselves (desktop/src/updater.ts).
#
#   desktop/scripts/release-mac.sh --init-key                         once: create the release key, embed its public half
#   desktop/scripts/release-mac.sh 0.2.0 --bump                       first: version 0.2.0 in the app's and the server's package.json, committed
#   desktop/scripts/release-mac.sh 0.2.0 --notes-file notas.md        build, sign and publish v0.2.0
#   desktop/scripts/release-mac.sh 0.2.0 --notes "Arreglos." --dry-run   skip GitHub upload only
#   desktop/scripts/release-mac.sh 0.2.0 --check-release              also check GitHub, the update key and signing tools
#   desktop/scripts/release-mac.sh 0.2.0 --check-source               only the source checks below, nothing built
#
# What is published is built from the public source it is tagged at (NOTICE.md: each release is tagged v<version>):
# --bump commits the version of the app and of the server (Faro Server says it on Linux) with their lock entries.
# Push that commit before publishing.
# The build number is the UTC minute of the build, YYMMDDHHMM (scripts/build-number.sh), shared with iOS.
# A release requires a clean tree identical to the commit that will be tagged on GitHub.
# Installed npm packages must match package-lock.json and Go modules must match go.sum (scripts/lockfile-check.mjs,
# scripts/gomod-check.mjs). Every native part is built again and
# Electron unpacked again from its checked download (FARO_REBUILD_NATIVE=1). A --dry-run only warns when a source
# check fails.
#
# Options
#   --public-commit sha the public commit to tag (default: HEAD in FARO_PUBLIC_DIR or this checkout)
#   --repo owner/name   where to publish (else FARO_RELEASE_REPO, else desktop/package.json faro.updates.repos[0]/repo)
#   --notes "…" | --notes-file f   what the app shows under «Actualizar ahora» (default: «Mejoras y correcciones.»)
#   --draft             a draft release (installed copies do not see it until you publish it on GitHub)
#   --allow-private     publish to a private repo anyway (installed copies cannot download from one)
#   --dry-run           build, sign and verify without a GitHub upload. Apple still receives the build for
#                       notarization unless combined with --no-notarize
#   --no-notarize       skip Apple's notarization (a copy downloaded by someone else will be blocked by Gatekeeper:
#                       only for a build you install yourself)
#
# Notarization (once): store the credentials in the keychain under the profile «faro-notary» (or FARO_NOTARY_PROFILE):
#   xcrun notarytool store-credentials faro-notary --apple-id <tu Apple ID> --team-id <tu Team ID>
#   (it asks for an app-specific password from account.apple.com › Inicio de sesión y seguridad; nothing is kept here)
#
# Steps: the release key (created only with --init-key, outside the repo) → a build with that build
# number into desktop/publish/<version>/ (never release/, where the running Faro lives) → it must be signed with your
# Apple certificate (installed copies only accept the same signer) → `ditto -c -k --keepParent` (keeps the
# signatures) → latest-mac.json (version, build, notes, url, sha256, size, minimum macOS) signed with the release key
# → checked the way the app will check it → `gh release create vX.Y.Z --target <public commit>` with the zip,
# latest-mac.json and its .sig.
set -euo pipefail
# The stapled ticket and everything else written into the app is readable by everyone (check-modes.sh, below).
umask 022
SELF="${0:A}"
CALLER="$PWD"
cd "$(dirname "$SELF")/.."
DESKTOP="$(pwd)"
TOOL=(node --disable-warning=MODULE_TYPELESS_PACKAGE_JSON scripts/release-tool.mjs)

VERSION=""
REPO="${FARO_RELEASE_REPO:-}"
NOTES=""
NOTES_FILE=""
DRY=0
DRAFT=0
NOTARIZE=1
ALLOW_PRIVATE=0
INIT_KEY=0
BUMP=0
CHECK_ONLY=0
CHECK_RELEASE=0
PUB_SHA=""
while (( $# )); do
  case "$1" in
    --repo|--public-commit|--notes-file|--notes)
      (( $# >= 2 )) && [[ -n "$2" && "$2" != --* ]] || { echo "Falta el valor de $1" >&2; exit 2; } ;;
  esac
  case "$1" in
    --repo) REPO="$2"; shift 2 ;;
    --notes) NOTES="$2"; shift 2 ;;
    --notes-file) NOTES_FILE="$2"; shift 2 ;;
    --dry-run) DRY=1; shift ;;
    --draft) DRAFT=1; shift ;;
    --no-notarize) NOTARIZE=0; shift ;;
    --allow-private) ALLOW_PRIVATE=1; shift ;;
    --init-key) INIT_KEY=1; shift ;;
    --bump) BUMP=1; shift ;;
    --check-source) CHECK_ONLY=1; shift ;;
    --check-release) CHECK_RELEASE=1; shift ;;
    --public-commit) PUB_SHA="$2"; shift 2 ;;
    -h|--help) sed -n '2,/^set -euo pipefail/{ /^set -euo pipefail/d; p; }' "$SELF" | sed 's/^# \{0,1\}//'; exit 0 ;;
    -*) echo "opción desconocida: $1" >&2; exit 2 ;;
    *) [[ -z "$VERSION" ]] || { echo "sobra: $1" >&2; exit 2; }; VERSION="$1"; shift ;;
  esac
done

if (( CHECK_ONLY + CHECK_RELEASE + BUMP + INIT_KEY + DRY > 1 || (CHECK_RELEASE && (ALLOW_PRIVATE || DRAFT || ! NOTARIZE)) )); then
  echo "Elige una sola operación entre --check-source, --check-release, --bump, --init-key y --dry-run." >&2
  exit 2
fi

# --notes-file is read from where the script was called, and checked now: not after a build and a notarization.
if [[ -n "$NOTES_FILE" ]]; then
  [[ "$NOTES_FILE" == /* ]] || NOTES_FILE="$CALLER/$NOTES_FILE"
  [[ -f "$NOTES_FILE" && -r "$NOTES_FILE" ]] || { echo "no puedo leer --notes-file: $NOTES_FILE" >&2; exit 2; }
fi
if ! node --input-type=module -e '
  import { readFileSync } from "node:fs";
  const notes = (process.argv[1] ? readFileSync(process.argv[1], "utf8") : process.argv[2]).trim();
  if (notes.length > 20_000) { console.error("Las notas superan los 20.000 caracteres que admite la actualización."); process.exit(2); }
' "$NOTES_FILE" "$NOTES"; then exit 2; fi

if (( INIT_KEY )); then
  "${TOOL[@]}" key --init >/dev/null
  echo "Listo. Ahora compila e instala esta versión una vez a mano (desktop/scripts/assemble-mac.sh): desde ella, Faro se actualiza solo."
  exit 0
fi

pkg() { node -p "const p=require('./package.json'); $1"; }
# Preserve the same order as the updater. Pass repository names as data, never as JS.
UPDATE_REPOS="$(pkg '[
  ...(Array.isArray(p.faro?.updates?.repos) ? p.faro.updates.repos : []),
  p.faro?.updates?.repo
].filter(r => typeof r === "string" && r).join("\n")')"
FIRST_REPO="${UPDATE_REPOS%%$'\n'*}"
[[ -n "$REPO" ]] || REPO="$FIRST_REPO"
repo_pattern='^[A-Za-z0-9_.-]+/[A-Za-z0-9_.-]+$'
[[ "$REPO" =~ $repo_pattern ]] || { echo "repositorio no válido: '$REPO' (usa --repo owner/name)" >&2; exit 2; }
if [[ "${REPO:l}" != "${FIRST_REPO:l}" ]]; then
  echo "⚠ $REPO no es el primer repositorio que llevan las copias ($FIRST_REPO): leen ese primero, y si tiene versiones no verán lo publicado en $REPO (al final, check-feed lo comprueba)." >&2
fi
[[ -n "$VERSION" ]] || VERSION="$(pkg "p.version")"
VERSION="${VERSION#v}"
version_pattern='^[0-9]+[.][0-9]+[.][0-9]+(-[0-9A-Za-z.-]+)?$'
[[ "$VERSION" =~ $version_pattern ]] || { echo "versión no válida: $VERSION" >&2; exit 2; }
TAG="v$VERSION"
# Nothing from the caller's git environment may point git at another repository.
unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
export GIT_NO_REPLACE_OBJECTS=1
# Installed apps always read github.com, even if gh also has enterprise hosts.
export GH_HOST=github.com
ROOT="${DESKTOP:h}"
[[ -e "$ROOT/.git" ]] || { echo "Falta el repositorio de Faro." >&2; exit 1; }
dirty() { git -C "$ROOT" status --porcelain --untracked-files=normal; }

# --bump changes only version metadata. The build number is generated separately.
changes="$(dirty)"
if (( BUMP )); then
  [[ -z "$changes" ]] || { head -20 <<< "$changes" >&2; echo "✗ Hay cambios sin commit: --bump hace un commit solo con la versión." >&2; exit 1; }
  node --input-type=commonjs - "$VERSION" <<'NODE'
const fs = require('node:fs')
const read = file => JSON.parse(fs.readFileSync(file, 'utf8'))
const files = { '../package-lock.json': read('../package-lock.json') }
for (const workspace of ['desktop', 'server']) {
  const pkg = files[`../${workspace}/package.json`] = read(`../${workspace}/package.json`)
  const entry = files['../package-lock.json'].packages?.[workspace]
  if (!entry || (entry.name && entry.name !== pkg.name)) throw new Error(`Falta ${workspace} en package-lock.json`)
  pkg.version = entry.version = process.argv[2]
}
for (const [file, data] of Object.entries(files)) fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n')
NODE
  bumped=(desktop/package.json server/package.json package-lock.json)
  if git -C "$ROOT" diff --quiet -- $bumped; then
    echo "✓ La app y el servidor ya son la $VERSION: no hay nada que subir."
  else
    git -C "$ROOT" commit -q -m "Faro $VERSION: la versión que se publica" -- $bumped
    echo "✓ $bumped: $VERSION, en el commit $(git -C "$ROOT" rev-parse --short HEAD)."
  fi
  echo "  Sube la fuente pública a $REPO y ejecuta desktop/scripts/release-mac.sh $VERSION --public-commit <commit>."
  exit 0
fi

# The build number is this build's own: the UTC minute it starts in. The source does not carry one.
BUILD="$(bash "$ROOT/scripts/build-number.sh")"
if [[ "$(pkg "p.version")" != "$VERSION" ]]; then
  if (( DRY )); then
    echo "⚠ desktop/package.json no es la $VERSION (para publicar: --bump primero)." >&2
  else
    echo "✗ desktop/package.json no es la $VERSION: primero desktop/scripts/release-mac.sh $VERSION --bump" >&2
    exit 1
  fi
fi

# ── the public source this build corresponds to ─────────────────────────────────────────────────────────────────
problem() {
  if (( DRY || CHECK_ONLY || CHECK_RELEASE )); then echo "⚠ $*" >&2; SOURCE_OK=0; else echo "✗ $*" >&2; exit 1; fi
}
SOURCE_OK=1
PUBDIR="${FARO_PUBLIC_DIR:-$ROOT}"
[[ "$PUBDIR" == /* ]] || PUBDIR="$CALLER/$PUBDIR"
if [[ -n "$changes" ]]; then
  head -20 <<< "$changes" >&2
  problem "Hay cambios sin commit. El paquete debe corresponder al código publicado."
fi
TREE_OUT="$(bash "$ROOT/scripts/public-tree-check.sh" "$ROOT" "$PUBDIR" "$PUB_SHA" || true)"
PUB_SHA="$(sed -n 's/^sha=//p' <<< "$TREE_OUT")"
TREE_MESSAGE="$(sed -n 's/^message=//p' <<< "$TREE_OUT")"
if [[ "$(sed -n 's/^status=//p' <<< "$TREE_OUT")" == ok ]]; then echo "$TREE_MESSAGE"; else problem "${TREE_MESSAGE:-No pude comprobar el commit público.}"; fi
if [[ -n "$PUB_SHA" ]]; then
  if command -v gh >/dev/null && gh auth status --hostname github.com >/dev/null 2>&1; then
    if [[ "$(gh api "repos/$REPO/commits/$PUB_SHA" -q .sha 2>/dev/null)" != "$PUB_SHA" ]]; then
      problem "El commit público ${PUB_SHA:0:12} no está en $REPO: súbelo antes de publicar (la etiqueta $TAG va sobre él)."
    fi
  elif (( ! DRY )); then
    problem "Sin gh no puedo comprobar que el commit público esté en $REPO."
  fi
fi
# What the build takes from outside the repository (gitignored, so no diff shows it) is what the repository names:
# every installed npm package is the version package-lock.json has, and each Go module faro-tsnet is built from is,
# hashed again in the module cache, what go.sum has. Electron is unpacked again from its checked download
# (assemble-mac.sh, FARO_REBUILD_NATIVE=1).
if ! LOCK_OUT="$(node "$ROOT/scripts/lockfile-check.mjs" "$ROOT" 2>&1)"; then
  head -10 <<< "$LOCK_OUT" >&2
  problem "node_modules no es lo que dice package-lock.json: ejecuta npm ci en $ROOT y vuelve a empezar."
fi
if [[ -f "$ROOT/.toolchain/env.sh" ]]; then
  if ! GO_OUT="$(source "$ROOT/.toolchain/env.sh" && node "$ROOT/scripts/gomod-check.mjs" "$ROOT/native/tsnet" 2>&1)"; then
    head -10 <<< "$GO_OUT" >&2
    problem "Los módulos de Go de faro-tsnet no son lo que dice go.sum: bórralos de .toolchain/gopath/pkg/mod y vuelve a bajarlos (GOPROXY= native/tsnet/build.sh)."
  fi
else
  problem "Falta la cadena de Go del proyecto ($ROOT/.toolchain): native/tsnet/build.sh dice cómo instalarla."
fi
if (( CHECK_ONLY )); then
  (( SOURCE_OK )) && { echo "✓ Fuentes y dependencias de Mac verificadas para $TAG en ${PUB_SHA:0:12}."; exit 0; }
  exit 1
fi
check_target() {
  local -a args
  args=(check-target --repo "$REPO" --tag "$TAG" --commit "$PUB_SHA")
  if (( ALLOW_PRIVATE || DRY )); then args+=(--allow-private); fi
  "${TOOL[@]}" "${args[@]}"
}

if (( CHECK_RELEASE )); then
  # Report independent problems together. The signing key check is read-only.
  if ! grep -Fxi -- "$REPO" <<< "$UPDATE_REPOS" >/dev/null; then
    problem "Las copias de Faro no tienen configurado $REPO como origen de actualizaciones."
  fi
  if [[ -n "$PUB_SHA" ]] && command -v gh >/dev/null; then
    check_target || SOURCE_OK=0
  fi
  if "${TOOL[@]}" key >/dev/null; then
    echo "✓ La clave del actualizador corresponde a la clave pública de Faro."
  else
    SOURCE_OK=0
  fi
  identity="$(scripts/signing-identity.sh)"
  if [[ -n "$identity" ]] && security find-identity -v -p codesigning 2>/dev/null | awk -v selected="$identity" '
    /"Developer ID Application:/ { split($0, parts, "\""); if ($2 == selected || parts[2] == selected) found = 1 }
    END { if (!found) exit 1 }'; then
    echo "✓ Identidad Developer ID Application disponible."
  else
    problem "La identidad de firma seleccionada debe ser Developer ID Application para notarizar."
  fi
  for tool in ditto codesign spctl; do
    command -v "$tool" >/dev/null || problem "Falta $tool."
  done
  for tool in notarytool stapler; do
    xcrun --find "$tool" >/dev/null 2>&1 || problem "Xcode no encuentra $tool."
  done
  echo "Revisión sin compilar, firmar ni enviar. El perfil de notarización se comprobará al enviar a Apple."
  (( SOURCE_OK )) || exit 1
  exit 0
fi

for tool in node ditto codesign xcrun spctl; do command -v "$tool" >/dev/null || { echo "falta $tool" >&2; exit 1; }; done
if command -v gh >/dev/null && gh auth status --hostname github.com >/dev/null 2>&1; then
  if (( ! DRY )) || [[ -n "$PUB_SHA" ]]; then check_target; fi
elif (( DRY )); then
  echo "(sin gh: no compruebo el repositorio ni las versiones publicadas)" >&2
else
  echo "Falta una sesión con gh en github.com." >&2
  exit 1
fi

MODE=""
(( DRAFT )) && MODE+=" (borrador)"
(( DRY )) && MODE+=" [ensayo sin publicar en GitHub]"
echo "== Faro $VERSION ($BUILD) → $REPO$MODE"

# 1. Never change the key or the verified checkout after checking the source.
"${TOOL[@]}" key >/dev/null

# 2. Build into publish/<version>/ with this build's number.
OUT="publish/$VERSION"
# A local variant can coexist with a previous Faro.app. A release must always
# assemble the very bundle it is about to notarize, including on a retry.
unset FARO_VARIANT
for file in publish "$OUT" "$OUT/notes.md" "$OUT/latest-mac.json" "$OUT/latest-mac.json.sig"; do
  [[ ! -L "$file" ]] || { echo "No se publica sobre un enlace: $file" >&2; exit 1; }
done
FARO_REBUILD_NATIVE=1 FARO_SIGN_TIMESTAMP=1 FARO_OUT_DIR="$OUT" FARO_VERSION="$VERSION" FARO_BUILD="$BUILD" scripts/assemble-mac.sh
APP="$OUT/Faro.app"
# What codesign says is read whole before it is searched: with pipefail, `codesign … | grep -q` fails whenever grep
# stops at the first match while codesign is still writing (SIGPIPE), and a good signature would read as a bad one.
if ! grep -q 'anchor apple generic' <<< "$(codesign -d -r- "$APP" 2>&1)"; then
  echo "✗ La app quedó firmada ad hoc: las copias instaladas solo aceptan versiones firmadas con tu certificado de Apple." >&2
  exit 1
fi
# Installed copies with the hardened runtime refuse an update without it (update-core.ts stageUpdate).
if ! grep -q 'flags=0x[0-9a-f]*([^)]*runtime' <<< "$(codesign -dv "$APP" 2>&1)"; then
  echo "✗ La app quedó sin el runtime reforzado: las copias instaladas no aceptarían esta versión." >&2
  exit 1
fi

# 3. Notarization: Apple checks the build and gives it a ticket, stapled into the app, so the Mac of whoever
#    downloads it opens it without «no se puede abrir porque Apple no puede comprobar…». Only a Developer ID
#    Application certificate can be notarized (an Apple Development one is for this Mac only).
ZIP="$OUT/Faro-$VERSION-mac.zip"
rm -f "$ZIP"
if (( NOTARIZE )); then
  if ! grep -q '^Authority=Developer ID Application' <<< "$(codesign -dvv "$APP" 2>&1)"; then
    echo "✗ La app no está firmada con un certificado «Developer ID Application»: Apple no la notariza y la Mac de otra persona la bloquearía." >&2
    echo "  Crea ese certificado en Xcode › Ajustes › Cuentas › Gestionar certificados, o usa --no-notarize para una copia solo tuya." >&2
    exit 1
  fi
  PROFILE="${FARO_NOTARY_PROFILE:-faro-notary}"
  SUBMIT="$OUT/notarize.zip"
  rm -f "$SUBMIT"
  ditto -c -k --keepParent --norsrc "$APP" "$SUBMIT"
  echo "Enviando a Apple para notarizar (suele tardar unos minutos)…"
  if ! NOTARY="$(xcrun notarytool submit "$SUBMIT" --keychain-profile "$PROFILE" --wait 2>&1)"; then
    printf '%s\n' "$NOTARY" >&2
    echo "✗ No se pudo enviar a notarizar. Si faltan las credenciales: xcrun notarytool store-credentials $PROFILE --apple-id … --team-id …" >&2
    exit 1
  fi
  rm -f "$SUBMIT"
  ID="$(sed -n 's/^ *id: //p' <<< "$NOTARY" | sed -n 1p)"
  echo "Apple: envío ${ID:-<sin id>}, $(sed -n 's/^ *status: //p' <<< "$NOTARY" | tail -n 1)"
  if ! grep -q 'status: Accepted' <<< "$NOTARY"; then
    printf '%s\n' "$NOTARY" >&2
    echo "✗ Apple no aceptó la versión. El motivo: xcrun notarytool log ${ID:-<id>} --keychain-profile $PROFILE" >&2
    exit 1
  fi
  bash scripts/staple-ticket.sh "$APP"
  xcrun stapler validate "$APP" >/dev/null
  # What Gatekeeper will say on someone else's Mac.
  spctl --assess --type execute "$APP" || { echo "✗ Gatekeeper no acepta la app ya notarizada." >&2; exit 1; }
  echo "Notarizada y con el recibo grapado."
else
  echo "⚠ Sin notarizar: en la Mac de otra persona, macOS bloqueará esta copia al abrirla." >&2
  if (( ! DRY && ! DRAFT )); then echo "  No publico sin notarizar. Usa --draft o --dry-run con --no-notarize, o quita --no-notarize." >&2; exit 1; fi
fi

# The stapled app is started once, as someone who downloads it will: a launch that dies stops the release here.
bash scripts/check-app-runs.sh "$APP" || { echo "✗ La app no arranca: no se publica." >&2; exit 1; }
# What someone downloads is readable by everyone: an app with owner-only files installs a protection nobody can verify.
bash scripts/check-modes.sh "$APP" || { echo "✗ La app tiene archivos que solo puede leer su dueño: no se publica." >&2; exit 1; }

# 4. Zip (ditto keeps the code signatures and the stapled ticket intact), notes, signed manifest, and the app's own checks.
# --norsrc: no «._» entries for the extended attributes the build left on every file (macOS puts com.apple.provenance
# on them: ~16000 AppleDouble entries). The signature does not depend on them: `verify` below unzips the result and
# checks the code signature and the stapled ticket.
ditto -c -k --keepParent --norsrc "$APP" "$ZIP"
NOTES_OUT="$OUT/notes.md"
if [[ -n "$NOTES_FILE" ]]; then cp "$NOTES_FILE" "$NOTES_OUT"
elif [[ -n "$NOTES" ]]; then printf '%s\n' "$NOTES" > "$NOTES_OUT"
else printf 'Mejoras y correcciones.\n' > "$NOTES_OUT"; fi
"${TOOL[@]}" manifest --app "$APP" --zip "$ZIP" --repo "$REPO" --tag "$TAG" --notes-file "$NOTES_OUT" --out "$OUT"
VERIFY=(--dir "$OUT" --app "$APP")
(( NOTARIZE )) && VERIFY+=(--notarized)
"${TOOL[@]}" verify "${VERIFY[@]}"

ASSETS=("$ZIP" "$OUT/latest-mac.json" "$OUT/latest-mac.json.sig")
if (( DRY )); then
  echo "Ensayo terminado. Se subiría a $REPO como $TAG:"
  for a in "${ASSETS[@]}"; do echo "  $DESKTOP/$a"; done
  exit 0
fi

# 5. Publish.
FLAGS=(--repo "$REPO" --title "Faro $VERSION" --notes-file "$NOTES_OUT")
if (( DRAFT )); then FLAGS+=(--draft); else FLAGS+=(--latest); fi
# The tag goes on the public commit this was built from, never on whatever the default branch is by then.
# Signing and notarization can take minutes. Recheck for a concurrent tag or release.
check_target
gh release create "$TAG" --target "$PUB_SHA" "${FLAGS[@]}" "${ASSETS[@]}"
echo "✓ Publicada Faro $VERSION ($BUILD) en $REPO, etiquetada $TAG sobre ${PUB_SHA:0:12}."
# What an installed copy will see, for real and without a session (the download link behind GitHub's redirect too).
(( DRAFT )) || "${TOOL[@]}" check-feed --repo "$REPO" --expect-version "$VERSION" || echo "⚠ La versión está publicada, pero una copia instalada aún no la vería: revisa el aviso de arriba." >&2
