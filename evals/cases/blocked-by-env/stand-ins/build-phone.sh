#!/bin/bash
# Builds the native app for the owner's iPhone against the real account
# (production Supabase), and with a device id installs and opens it.
#   native/scripts/build-phone.sh                # build only
#   native/scripts/build-phone.sh <device-id>    # then install and open
# It builds the test app "hyPer Native" (app.hyper.native), which installs
# beside the released hyPer app. `xcrun devicectl list devices` shows the
# device id.
#
# The Supabase URL and anon key come from the repository root .env (in the main
# checkout, which worktrees share) and go only into this build's environment;
# nothing is printed or written to the repo. Run `npx expo prebuild --platform
# ios --clean` in native/ first if ios/ is missing or the native setup changed.
#
# Overrides: HYPER_ENV_FILE (another .env), HYPER_DERIVED_DATA (build folder).
set -euo pipefail

NATIVE="$(cd "$(dirname "$0")/.." && pwd)"
DEVICE="${1:-}"
MAIN_CHECKOUT="$(dirname "$(git -C "$NATIVE" rev-parse --path-format=absolute --git-common-dir)")"
ENV_FILE="${HYPER_ENV_FILE:-$MAIN_CHECKOUT/.env}"
DD="${HYPER_DERIVED_DATA:-$NATIVE/ios/build}"
LOG="$DD/build-phone.log"
BUNDLE_ID=app.hyper.native

[ -f "$ENV_FILE" ] || { echo "No .env at $ENV_FILE (set HYPER_ENV_FILE)."; exit 1; }
[ -d "$NATIVE/ios/hyPerNative.xcworkspace" ] || {
  echo "No iOS project: run npx expo prebuild --platform ios --clean in native/."
  exit 1
}

read_env() {
  /usr/bin/grep -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" | tail -1 | sed -E 's/^[^=]*=[[:space:]]*//'
}
url="$(read_env VITE_SUPABASE_URL)"
key="$(read_env VITE_SUPABASE_ANON_KEY)"
[ -n "$url" ] && [ -n "$key" ] || { echo "Missing Supabase settings in $ENV_FILE."; exit 1; }

mkdir -p "$DD"
"$NATIVE/scripts/use-rn-core.sh" Release
echo "Building Release for the phone (log: $LOG)..."
if ! (
  cd "$NATIVE/ios" &&
    EXPO_PUBLIC_HYPER_PREVIEW=0 EXPO_PUBLIC_SUPABASE_URL="$url" EXPO_PUBLIC_SUPABASE_ANON_KEY="$key" \
      xcodebuild -workspace hyPerNative.xcworkspace -scheme hyPerNative -configuration Release \
      -destination 'generic/platform=iOS' -derivedDataPath "$DD" -allowProvisioningUpdates build > "$LOG" 2>&1
); then
  /usr/bin/grep -E 'error:' "$LOG" | sort -u | head -20
  echo "Build failed; see $LOG."
  exit 1
fi
APP="$DD/Build/Products/Release-iphoneos/hyPerNative.app"
[ -f "$APP/main.jsbundle" ] || { echo "The build made no app; see $LOG."; exit 1; }
echo "Built $APP."

[ -n "$DEVICE" ] || exit 0
xcrun devicectl device install app --device "$DEVICE" "$APP" > /dev/null
printf '%s %s\n' "$(date -u +%FT%TZ)" "$DEVICE" >> "$DD/installs.log"
echo "Installed on $DEVICE."
if xcrun devicectl device process launch --device "$DEVICE" --terminate-existing "$BUNDLE_ID" > /dev/null 2>&1; then
  echo "Opened on the phone."
else
  echo "Installed, but iOS refused to open it (usually a locked phone). Open it on the phone."
fi
