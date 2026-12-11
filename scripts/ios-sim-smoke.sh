#!/usr/bin/env bash
# Build the Capacitor iOS app for the iPhone Simulator, install it, and run the
# Maestro smoke flow in .maestro/. Used by CI and by hand on a Mac
# (see docs/IOS-QA.md). No signing, no secrets. Dev host only.
set -euo pipefail

cd "$(dirname "$0")/.."

SERVER_URL="${CAP_SERVER_URL:-https://dev.squatchflow.com}"
OUT_DIR="${SMOKE_OUT_DIR:-$PWD/ios-smoke-out}"
DERIVED="${SMOKE_DERIVED_DATA:-$PWD/ios/App/DerivedData}"
BUNDLE_ID="com.squatchflow.app"

case "$SERVER_URL" in
  https://dev.squatchflow.com|https://qa.squatchflow.com|https://qa2.squatchflow.com) ;;
  *) echo "Refusing CAP_SERVER_URL=$SERVER_URL (smoke test is dev/QA hosts only)" >&2; exit 1 ;;
esac

mkdir -p "$OUT_DIR"

if [ "${SKIP_SYNC:-0}" != "1" ]; then
  echo "== Web assets + cap sync ($SERVER_URL)"
  npm run generate
  CAP_SERVER_URL="$SERVER_URL" npx cap sync ios
fi

echo "== xcodebuild (iphonesimulator, unsigned)"
xcodebuild \
  -project ios/App/App.xcodeproj \
  -scheme App \
  -configuration Debug \
  -sdk iphonesimulator \
  -destination 'generic/platform=iOS Simulator' \
  -derivedDataPath "$DERIVED" \
  CODE_SIGNING_ALLOWED=NO \
  build

APP_PATH="$DERIVED/Build/Products/Debug-iphonesimulator/App.app"
[ -d "$APP_PATH" ] || { echo "Missing $APP_PATH" >&2; exit 1; }

echo "== Simulator"
UDID="${SIM_UDID:-}"
if [ -z "$UDID" ]; then
  UDID="$(xcrun simctl list devices available -j | jq -r '
    [.devices | to_entries[] | select(.key | test("iOS")) | .value[]
      | select(.name | startswith("iPhone"))] | .[-1].udid // empty')"
fi
[ -n "$UDID" ] || { echo "No available iPhone simulator" >&2; exit 1; }
echo "Using simulator $UDID"
xcrun simctl bootstatus "$UDID" -b
xcrun simctl install "$UDID" "$APP_PATH"

shot() { xcrun simctl io "$UDID" screenshot "$OUT_DIR/$1.png" || true; }
trap 'shot final' EXIT

echo "== Launch"
xcrun simctl launch "$UDID" "$BUNDLE_ID"
sleep 5
shot launched
# A crash on launch leaves a report and no running process.
if ! xcrun simctl spawn "$UDID" launchctl list | grep -q "$BUNDLE_ID"; then
  echo "App is not running after launch (crash?)" >&2
  exit 1
fi

echo "== Maestro"
maestro --device "$UDID" test \
  --format junit --output "$OUT_DIR/maestro-report.xml" \
  --test-output-dir "$OUT_DIR/maestro" \
  .maestro/smoke.yaml
