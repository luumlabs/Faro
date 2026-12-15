#!/bin/bash
# Builds Faro for iPhone WITH push (needs a paid Apple Developer account): the app with the Push Notifications and
# shared-Keychain entitlements (App/App.push.entitlements) plus the FaroNoticesService extension, which opens each
# sealed notice on the phone. The free-team build (mobile/scripts/build-ios.sh, or xcodebuild with only
# -xcconfig Signing.local.xcconfig) has neither and keeps working as before.
#
# Before the first run (once):
#   - developer.apple.com › Identifiers: Push Notifications ON for the app's bundle id (Signing.local.xcconfig);
#     Xcode's automatic signing (-allowProvisioningUpdates) registers <bundle id>.notices for the extension.
#   - On the Mac, Settings › Mobile devices › Notices with the iPhone or iPad closed: Team ID, Key ID and the
#     .p8.
#
# Usage:  mobile/scripts/build-ios-push.sh [--production | --check-source] [--public-commit <sha>]
#   --check-source: verify the production sources and dependencies without signing, building or requesting profiles.
#   --production: the build for TestFlight / App Store: the app is archived and exported with the App Store
#     distribution profile (method app-store-connect, your team from Signing.local.xcconfig), and the result is an
#     .ipa to upload with Xcode's Organizer, Transporter or `xcrun altool`. The distribution profile is what gives it
#     aps-environment «production»; Info.plist says «production» too, so the app tells the Mac to use api.push.apple.com.
#   Default «development»: an installed build.
#   IOS_BUILD=<n>: the build number (CFBundleVersion, digits and dots: 12, 1.2.3) of the app and its extension, which
#     must match. Without it, every build (the one to install and the one for TestFlight) takes the UTC minute it is
#     made in, YYMMDDHHMM (scripts/build-number.sh, the same rule as the Mac app), so each binary has a number of its
#     own and a later one a higher one: App Store Connect refuses an upload whose number is not higher than the last
#     one of the same version, and an install over another could not be told apart with the project's own «1». The
#     version (CFBundleShortVersionString) is the project's MARKETING_VERSION; the script says both when it ends.
#   With a local Apple Distribution identity, IOS_APP_PROFILE and IOS_NOTICES_PROFILE
#     select the installed App Store provisioning profiles by UUID during export.
#   Both run `npm run build -w ui` and `cap sync ios` first, so the interface inside is the checkout's, never an old sync.
#   --production verifies the complete committed tree against --public-commit or HEAD, in FARO_PUBLIC_DIR
#     when supplied and in this checkout otherwise. Both Apple builds use scripts/public-tree-check.sh.
#     It also rejects uncommitted changes, installed packages that disagree with package-lock.json,
#     Go modules that disagree with libtailscale's go.sum, and edits to the libtailscale checkout.
# Output: mobile/build/Build/Products/Release-iphoneos/App.app (install with xcrun devicectl device install app), or
#   with --production mobile/build/export/App.ipa (and mobile/build/Faro.xcarchive).
set -euo pipefail
MOBILE="$(cd "$(dirname "$0")/.." && pwd)"
ROOT="$(cd "$MOBILE/.." && pwd)"
bash "$MOBILE/scripts/check-tailscale-sources.sh"
XCCONFIG="$MOBILE/ios/App/Signing.local.xcconfig"
ENV=development
CHECK_ONLY=0
PUB_SHA=""
while [ $# -gt 0 ]; do
  case "$1" in
    --production) ENV=production ;;
    --check-source) ENV=production; CHECK_ONLY=1 ;;
    --public-commit)
      [ $# -ge 2 ] && [[ -n "$2" && "$2" != --* ]] || { echo "--public-commit necesita un commit" >&2; exit 2; }
      PUB_SHA="$2"
      shift
      ;;
    *) echo "unknown option: $1" >&2; exit 2 ;;
  esac
  shift
done
if [ -n "$PUB_SHA" ] && [ "$ENV" != production ]; then echo "--public-commit solo vale con --production o --check-source" >&2; exit 2; fi
# What goes to TestFlight or the App Store comes from the repository: the Mac release (desktop/scripts/release-mac.sh)
# makes the same checks. Done before anything is built.
if [ "$ENV" = production ]; then
  unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
  export GIT_NO_REPLACE_OBJECTS=1
  source_commit="$(git -C "$ROOT" rev-parse HEAD)"
  dirty="$(git -C "$ROOT" status --porcelain --untracked-files=normal)"
  if [ -n "$dirty" ]; then
    head -20 <<< "$dirty" >&2
    echo "Hay cambios sin commit: lo que se sube a App Store Connect tiene que salir de un commit." >&2
    exit 2
  fi
  if ! tree="$(bash "$ROOT/scripts/public-tree-check.sh" "$ROOT" "${FARO_PUBLIC_DIR:-$ROOT}" "$PUB_SHA")"; then
    echo "$(sed -n 's/^message=//p' <<< "$tree")" >&2
    echo "No se pudo verificar el código de la compilación para App Store Connect." >&2
    exit 2
  fi
  echo "$(sed -n 's/^message=//p' <<< "$tree")"
  if ! out="$(node "$ROOT/scripts/lockfile-check.mjs" "$ROOT" 2>&1)"; then
    head -10 <<< "$out" >&2
    echo "node_modules no es lo que dice package-lock.json: ejecuta npm ci en $ROOT y vuelve a empezar." >&2
    exit 2
  fi
  [ -f "$ROOT/.toolchain/env.sh" ] || { echo "Falta la cadena de Go del proyecto ($ROOT/.toolchain): native/tsnet/build.sh dice cómo instalarla." >&2; exit 2; }
  if ! out="$(source "$ROOT/.toolchain/env.sh" && node "$ROOT/scripts/gomod-check.mjs" "$ROOT/.toolchain/src/libtailscale" --ios 2>&1)"; then
    head -10 <<< "$out" >&2
    echo "Los módulos de Go de libtailscale no son lo que dice su go.sum: bórralos de .toolchain/gopath/pkg/mod y vuelve a bajarlos (GOPROXY= native/ios/build-tailscalekit.sh)." >&2
    exit 2
  fi
  "$ROOT/native/ios/check-libtailscale-clean.sh" "$ROOT/.toolchain/src/libtailscale" || exit 2
fi
# The tailnet framework is built apart (not in git): a build to distribute is not made with one older than the pinned
# libtailscale or the Go (they carry the fixes to Tailscale and to Go's own libraries); one to install only warns.
if ! "$MOBILE/../native/ios/check-tailscalekit.sh"; then
  [ "$ENV" != production ] || exit 2
  echo "warning: the app is built with the TailscaleKit that was there" >&2
fi
if [ "$CHECK_ONLY" = 1 ]; then
  echo "✓ Fuentes y dependencias de iOS verificadas."
  exit 0
fi
[ -n "${IOS_BUILD:-}" ] || IOS_BUILD="$(bash "$ROOT/scripts/build-number.sh")"
if ! [[ "$IOS_BUILD" =~ ^[0-9]+(\.[0-9]+){0,2}$ ]]; then
  echo "IOS_BUILD debe ser un número de compilación (cifras y puntos, como 12 o 1.2.3), no «${IOS_BUILD}»" >&2
  exit 2
fi
BUILD_NUMBER=("CURRENT_PROJECT_VERSION=$IOS_BUILD")
[ -f "$XCCONFIG" ] || { echo "Falta $XCCONFIG (copia Signing.example.xcconfig con tu equipo y tu bundle id)" >&2; exit 2; }
APP_ID="$(sed -n 's/^[[:space:]]*PRODUCT_BUNDLE_IDENTIFIER[[:space:]]*=[[:space:]]*\([^[:space:]]*\).*/\1/p' "$XCCONFIG" | tail -1)"
[ -n "$APP_ID" ] || { echo "Signing.local.xcconfig no tiene PRODUCT_BUNDLE_IDENTIFIER" >&2; exit 2; }
mkdir -p "$MOBILE/build"
# An -xcconfig setting reaches every target the build touches, and the App step processes the extension again: with
# the plain Signing.local.xcconfig the extension came out with the app's own id and iOS refused to install it. This
# derived one gives each target its id: the app's plus FARO_ID_SUFFIX (".notices" in the extension's own settings,
# empty in the app's).
SIGNING="$MOBILE/build/Signing.push.xcconfig"
printf '#include "%s"\nPRODUCT_BUNDLE_IDENTIFIER = %s$(FARO_ID_SUFFIX)\n' "$XCCONFIG" "$APP_ID" >"$SIGNING"
# The interface inside the app is the checkout's: built and synced here, never whatever an earlier sync left in
# ios/App/App/public (gitignored), which could be an older one under newer native code.
echo "=== ui build ==="
(cd "$ROOT" && npm run build -w ui)
echo "=== cap sync ios ==="
(cd "$MOBILE" && npx cap sync ios)
# The app carries the license texts of its native parts (written into ios/App/App/public, which cap sync fills): a
# build to install or to distribute never goes without them.
bash "$MOBILE/scripts/ios-licenses.sh"

TEAM="$(sed -n 's/^[[:space:]]*DEVELOPMENT_TEAM[[:space:]]*=[[:space:]]*\([^[:space:]]*\).*/\1/p' "$XCCONFIG" | tail -1)"
if [ "$ENV" = production ]; then
  [ -n "$TEAM" ] || { echo "Signing.local.xcconfig no tiene DEVELOPMENT_TEAM (hace falta para exportar con el perfil de distribución)" >&2; exit 2; }
fi

DISTRIBUTION=github
if [ "$ENV" = production ]; then DISTRIBUTION=app-store; fi

build() { # <scheme> <log> [settings...]
  local scheme="$1" log="$2"
  shift 2
  echo "=== xcodebuild: $scheme (push, $ENV) ==="
  set +e
  xcodebuild build \
    -project "$MOBILE/ios/App/App.xcodeproj" \
    -scheme "$scheme" \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -derivedDataPath "$MOBILE/build" \
    -xcconfig "$SIGNING" \
    -allowProvisioningUpdates \
    FARO_DISTRIBUTION="$DISTRIBUTION" FARO_PUSH=YES FARO_APS_ENVIRONMENT="$ENV" \
    ${BUILD_NUMBER[@]+"${BUILD_NUMBER[@]}"} \
    "$@" >"$log" 2>&1
  local rc=$?
  set -e
  grep -E "error:|BUILD (SUCCEEDED|FAILED)" "$log" | sort -u || true
  [ $rc -eq 0 ] || { echo "FAILED (log: $log)"; exit $rc; }
}

check_app() { # what any build of the app must carry
  local appex="$APP/PlugIns/FaroNoticesService.appex" ext_id
  [ -d "$appex" ] || { echo "La extensión no quedó dentro de la app" >&2; exit 1; }
  ext_id="$(/usr/libexec/PlistBuddy -c 'Print :CFBundleIdentifier' "$appex/Info.plist")"
  [ "$ext_id" = "$APP_ID.notices" ] || { echo "La extensión salió con el id $ext_id y no $APP_ID.notices: iOS no instalaría la app" >&2; exit 1; }
  for bundle in "$APP" "$appex"; do
    [ "$(/usr/libexec/PlistBuddy -c 'Print :FaroDistribution' "$bundle/Info.plist")" = "$DISTRIBUTION" ] || { echo "Canal de distribución incorrecto en $bundle" >&2; exit 1; }
  done
  codesign --verify --deep --strict "$APP" || { echo "La firma de la app no se verifica" >&2; exit 1; }
  # A Foundation function the SDK calls only from a given iOS on is bound weakly: a beta that reports that version
  # without the function sends the call to address 0 (`Date >= Date` on an iPadOS 27.2 beta, 10 Dec 2026).
  local weak
  weak="$(xcrun dyld_info -imports "$APP/App" "$appex/FaroNoticesService" | grep "weak-import" | grep "(from Foundation)" || true)"
  [ -z "$weak" ] || { printf 'La app llama a funciones de Foundation que una beta de iOS puede no tener:\n%s\n' "$weak" >&2; exit 1; }
  python3 "$MOBILE/scripts/verify-ios-export.py" --resources "$APP"
  # For TestFlight and the App Store, the interface's own texts too (cap sync copies them from ui/dist).
  if [ "$ENV" = production ]; then
    for f in THIRD_PARTY_LICENSES.md LICENSE.md NOTICE.md TRADEMARKS.md THIRD_PARTY_NOTICES.md; do
      [ -f "$APP/public/$f" ] || { echo "La app no lleva public/$f: npm run build -w ui y npx cap sync ios, y otra vez" >&2; exit 1; }
    done
  fi
  # Which binary this is, as the phone will show it: the version and the number of this build.
  echo "Faro para iPhone y iPad: versión $(/usr/libexec/PlistBuddy -c 'Print :CFBundleShortVersionString' "$APP/Info.plist") (build $(/usr/libexec/PlistBuddy -c 'Print :CFBundleVersion' "$APP/Info.plist"))"
}

# The extension is a separate build. Its binary is copied as-is into the app,
# so archive's usual stripping step would miss its local Swift object paths.
if [ "$ENV" = production ]; then
  build FaroNoticesService "$MOBILE/build/xcodebuild-push-extension.log" \
    DEPLOYMENT_POSTPROCESSING=YES DEPLOYMENT_LOCATION=NO STRIP_INSTALLED_PRODUCT=YES STRIP_STYLE=non-global
else
  build FaroNoticesService "$MOBILE/build/xcodebuild-push-extension.log"
fi
if [ "$ENV" = production ]; then
  # An archive, then an export with the App Store profile: `xcodebuild build` signs for development, whose profile
  # has aps-environment «development» and cannot be uploaded. The extension built above is embedded from where it is.
  ARCHIVE="$MOBILE/build/Faro.xcarchive"
  EXPORT="$MOBILE/build/export"
  rm -rf "$ARCHIVE" "$EXPORT"
  cat >"$MOBILE/build/ExportOptions.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>method</key><string>app-store-connect</string>
  <key>teamID</key><string>$TEAM</string>
  <key>signingStyle</key><string>automatic</string>
  <key>destination</key><string>export</string>
  <key>uploadSymbols</key><false/>
  <key>manageAppVersionAndBuildNumber</key><false/>
</dict></plist>
PLIST
  # Manual export supports an installed Apple Distribution identity without
  # cloud signing. Match the two UUIDs to their own targets, never guess them.
  EXPORT_AUTH=(-allowProvisioningUpdates)
  if [ -n "${IOS_APP_PROFILE:-}" ] || [ -n "${IOS_NOTICES_PROFILE:-}" ]; then
    python3 - "$MOBILE/build/ExportOptions.plist" "$APP_ID" <<'PY'
import os, plistlib, re, sys
from pathlib import Path
path, identifier = Path(sys.argv[1]), sys.argv[2]
app, notice = (os.getenv(key, '') for key in ('IOS_APP_PROFILE', 'IOS_NOTICES_PROFILE'))
if app.lower() == notice.lower() or not all(re.fullmatch(r'[0-9a-fA-F]{8}(?:-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}', s) for s in (app, notice)):
    sys.exit('IOS_APP_PROFILE e IOS_NOTICES_PROFILE deben ser dos UUID distintos.')
options = plistlib.loads(path.read_bytes())
options.update(signingStyle='manual', signingCertificate='Apple Distribution',
               provisioningProfiles={identifier: app, identifier + '.notices': notice})
path.write_bytes(plistlib.dumps(options))
PY
    EXPORT_AUTH=()
  fi
  echo "=== xcodebuild: App (archive, production) ==="
  set +e
  xcodebuild archive \
    -project "$MOBILE/ios/App/App.xcodeproj" \
    -scheme App \
    -configuration Release \
    -destination 'generic/platform=iOS' \
    -derivedDataPath "$MOBILE/build" \
    -archivePath "$ARCHIVE" \
    -xcconfig "$SIGNING" \
    -allowProvisioningUpdates \
    FARO_DISTRIBUTION="$DISTRIBUTION" FARO_PUSH=YES FARO_APS_ENVIRONMENT=production FARO_APPEX_DIR="$MOBILE/build/Build/Products/Release-iphoneos" \
    ${BUILD_NUMBER[@]+"${BUILD_NUMBER[@]}"} \
    >"$MOBILE/build/xcodebuild-push-archive.log" 2>&1
  rc=$?
  set -e
  grep -E "error:|ARCHIVE (SUCCEEDED|FAILED)" "$MOBILE/build/xcodebuild-push-archive.log" | sort -u || true
  [ $rc -eq 0 ] || { echo "FAILED (log: $MOBILE/build/xcodebuild-push-archive.log)"; exit $rc; }
  APP="$ARCHIVE/Products/Applications/App.app"
  check_app
  echo "=== xcodebuild: exportArchive (app-store-connect) ==="
  # A failed check must never leave an unverified IPA at the release path.
  staging="$(mktemp -d "$MOBILE/build/faro-export.XXXXXXXX")"
  trap 'rm -rf "$staging"' EXIT
  xcodebuild -exportArchive -archivePath "$ARCHIVE" -exportPath "$staging/export" -exportOptionsPlist "$MOBILE/build/ExportOptions.plist" ${EXPORT_AUTH[@]+"${EXPORT_AUTH[@]}"} >"$MOBILE/build/xcodebuild-push-export.log" 2>&1 \
    || { grep -E "error:" "$MOBILE/build/xcodebuild-push-export.log" | sort -u; echo "FAILED (log: $MOBILE/build/xcodebuild-push-export.log)"; exit 1; }
  [ -f "$staging/export/App.ipa" ] || { echo "La exportación no dejó App.ipa" >&2; exit 1; }
  python3 "$MOBILE/scripts/verify-ios-export.py" "$staging/export/App.ipa" "$APP_ID" "$TEAM" "$IOS_BUILD"
  if [ "$source_commit" != "$(git -C "$ROOT" rev-parse HEAD)" ] || [ -n "$(git -C "$ROOT" status --porcelain --untracked-files=normal)" ]; then
    echo "El código cambió durante la compilación. Vuelve a exportar desde un commit limpio." >&2
    exit 1
  fi
  [ ! -e "$EXPORT" ] || { echo "Otra exportación ocupa $EXPORT" >&2; exit 1; }
  mv "$staging/export" "$EXPORT"
  echo "App para TestFlight / App Store: $EXPORT/App.ipa"
else
  build App "$MOBILE/build/xcodebuild-push-app.log"
  APP="$MOBILE/build/Build/Products/Release-iphoneos/App.app"
  check_app
  echo "App con avisos push: $APP"
fi
