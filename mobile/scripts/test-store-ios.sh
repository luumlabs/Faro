#!/bin/bash
# Supply an existing simulator's UDID as a model. Only the new, disposable simulator is modified.
set -euo pipefail
mobile="$(cd "$(dirname "$0")/.." && pwd)"
project="$mobile/ios/App/App.xcodeproj"
template="${1:?Usage: bash mobile/scripts/test-store-ios.sh <iOS-simulator-UDID>}"
model="$(xcrun simctl list devices available -j | node -e '
  let input = ""; process.stdin.on("data", data => input += data);
  process.stdin.on("end", () => {
    for (const [runtime, devices] of Object.entries(JSON.parse(input).devices)) {
      const device = devices.find(item => item.udid === process.argv[1]);
      if (device && runtime.includes(".iOS-")) { console.log(device.deviceTypeIdentifier, runtime); return; }
    }
    console.error("No available iOS simulator matches that UDID."); process.exitCode = 1;
  });' "$template")"
read -r device_type runtime <<< "$model"
scratch="$(mktemp -d "${TMPDIR:-/tmp}/faro-store-test.XXXXXX")"
device="$(xcrun simctl create "Faro Free Access QA" "$device_type" "$runtime")"
cleanup() {
  xcrun simctl shutdown "$device" >/dev/null 2>&1 || true
  xcrun simctl delete "$device" || true
  rm -rf "$scratch/DerivedData"
}
trap cleanup EXIT
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b > "$scratch/boot.log"
(cd "$mobile/.." && npm run build -w ui && npm run sync -w mobile) > "$scratch/ui.log" 2>&1
args=(-project "$project" -scheme StoreTests -derivedDataPath "$scratch/DerivedData" -clonedSourcePackagesDirPath "$mobile/build/SourcePackages" -destination "platform=iOS Simulator,id=$device" -parallel-testing-enabled NO -test-timeouts-enabled YES -default-test-execution-time-allowance 60 -maximum-test-execution-time-allowance 90)
run_xcode() {
  local step="$1"
  shift
  if ! xcodebuild "$@" "${args[@]}" > "$scratch/$step.log" 2>&1; then
    grep -E 'error:|failed|TEST FAILED' "$scratch/$step.log" | tail -12 >&2 || true
    echo "Xcode log: $scratch/$step.log" >&2
    return 1
  fi
}
for channel in app-store github; do
  run_xcode "$channel" test -only-testing:StoreTests/LaunchScreenTests -only-testing:StoreTests/FreeAccessTests -only-testing:StoreTests/ScheduleTests -only-testing:StoreTests/KeychainTests FARO_DISTRIBUTION="$channel"
  info="$scratch/DerivedData/Build/Products/Debug-iphonesimulator/App.app/Info.plist"
  [[ "$(/usr/libexec/PlistBuddy -c 'Print :FaroDistribution' "$info")" == "$channel" ]]
  # xcodebuild also succeeds when XCTest skips a test. Require each promised check.
  for check in LaunchScreenTests.testCoastMatchesTheFirstWebFrame \
    FreeAccessTests.testNewInstallCanPairAndAnExpiredInstallationKeepsItsSessionAndNotices \
    ScheduleTests.testUnpairCancelsScheduledNoticesFromThePreviousBase \
    ScheduleTests.testEditsReplacePendingReminderAndCancellationLeavesOtherRequestsAlone \
    KeychainTests.testReplacingAndDeletingOneItemPreservesItsNeighbor; do
    if ! grep -F "StoreTests.${check%.*} ${check#*.}]' passed" "$scratch/$channel.log"; then
      echo "Missing or skipped test $check for $channel. See $scratch/$channel.log" >&2
      exit 1
    fi
  done
done
echo "Verified launch screen, free access, legacy pairing, Keychain storage and notifications in both iOS editions. Logs: $scratch"
