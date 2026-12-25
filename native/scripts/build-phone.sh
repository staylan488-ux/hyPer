#!/bin/bash
# Builds the native app for the owner's iPhone against the real account
# (production Supabase), checks the bundle, and with a device id installs and
# opens it. Ask the owner before installing.
#   native/scripts/build-phone.sh                # build and check only
#   native/scripts/build-phone.sh <device-id>    # then install and open
# By default it builds the test app "hyPer Native" (app.hyper.native), which
# installs beside the released hyPer app. HYPER_APP=release builds the
# released app (app.hyper.mobile), which REPLACES the installed hyPer app: only
# with the owner's approval. ios/ must be prebuilt for the same variant
# (HYPER_APP=… npx expo prebuild --platform ios --clean).
# `xcrun devicectl list devices` shows the device id.
#
# The Supabase URL, anon key and food photo worker URL come from the repository
# root .env (in the main checkout, which worktrees share) and go only into this
# build's environment; nothing is printed or written to the repo. Run
# `npx expo prebuild --platform ios --clean` in native/ first if ios/ is missing
# or the native setup changed. The Release frameworks stay in place afterwards:
# run `scripts/use-rn-core.sh Debug` before the next simulator build.
#
# Overrides: HYPER_ENV_FILE (another .env), HYPER_DERIVED_DATA (build folder).
set -euo pipefail

NATIVE="$(cd "$(dirname "$0")/.." && pwd)"
DEVICE="${1:-}"
MAIN_CHECKOUT="$(dirname "$(git -C "$NATIVE" rev-parse --path-format=absolute --git-common-dir)")"
ENV_FILE="${HYPER_ENV_FILE:-$MAIN_CHECKOUT/.env}"
DD="${HYPER_DERIVED_DATA:-${TMPDIR:-/tmp}/hyper-native-phone}"
LOG="$DD/build-phone.log"
PROJECT_HOST="nnwfaaxmyvqsdnfcdxom.supabase.co"
GREP=/usr/bin/grep

[ -f "$ENV_FILE" ] || { echo "No .env at $ENV_FILE (set HYPER_ENV_FILE)."; exit 1; }
[ -d "$NATIVE/ios/hyPerNative.xcworkspace" ] || {
  echo "No iOS project: run npx expo prebuild --platform ios --clean in native/."
  exit 1
}

read_env() {
  "$GREP" -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" | tail -1 |
    sed -E 's/^[^=]*=[[:space:]]*//; s/^"//; s/"[[:space:]]*$//; s/^'"'"'//; s/'"'"'[[:space:]]*$//'
}
url="$(read_env VITE_SUPABASE_URL)"
key="$(read_env VITE_SUPABASE_ANON_KEY)"
# The food photo and describe worker; optional (Photo then asks for its URL).
worker="$(read_env VITE_PHOTO_WORKER_URL || true)"
[ -n "$url" ] && [ -n "$key" ] || { echo "Missing Supabase settings in $ENV_FILE."; exit 1; }
case "$url" in
  "https://$PROJECT_HOST"*) ;;
  *) echo "The .env points at an unexpected Supabase project."; exit 1 ;;
esac
team="$(node -p 'require(process.argv[1]).expo.ios.appleTeamId' "$NATIVE/app.json")"
bundle_id="$(cd "$NATIVE" && npx expo config --type public --json 2>/dev/null | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).ios.bundleIdentifier))')"
"$GREP" -q "PRODUCT_BUNDLE_IDENTIFIER = \"\?$bundle_id\"\?;" "$NATIVE/ios/hyPerNative.xcodeproj/project.pbxproj" || {
  echo "ios/ was prebuilt for another variant than $bundle_id: run HYPER_APP=${HYPER_APP:-} npx expo prebuild --platform ios --clean in native/."
  exit 1
}

mkdir -p "$DD"
"$NATIVE/scripts/use-rn-core.sh" Release > /dev/null
# Xcode's copies of the frameworks stay good while the frameworks do.
frameworks="$NATIVE/ios/Pods/.hyper-rn-core"
if ! cmp -s "$frameworks" "$DD/frameworks-built"; then
  rm -rf "$DD/Build/Products/Release-iphoneos/XCFrameworkIntermediates" "$DD/frameworks-built"
fi
echo "Building Release for the phone (log: $LOG)..."
if ! (
  cd "$NATIVE/ios" &&
    EXPO_PUBLIC_HYPER_PREVIEW=0 EXPO_PUBLIC_SUPABASE_URL="$url" EXPO_PUBLIC_SUPABASE_ANON_KEY="$key" EXPO_PUBLIC_PHOTO_WORKER_URL="$worker" LANG=en_US.UTF-8 \
      xcodebuild -workspace hyPerNative.xcworkspace -scheme hyPerNative -configuration Release \
      -destination 'generic/platform=iOS' -derivedDataPath "$DD" -allowProvisioningUpdates \
      DEVELOPMENT_TEAM="$team" build > "$LOG" 2>&1
); then
  "$GREP" -E 'error:' "$LOG" | sort -u | head -20
  echo "Build failed; see $LOG."
  exit 1
fi
[ ! -f "$frameworks" ] || cp "$frameworks" "$DD/frameworks-built"

APP="$DD/Build/Products/Release-iphoneos/hyPerNative.app"
BUNDLE="$APP/main.jsbundle"
# The bundle must point at production and carry no local test backend.
"$GREP" -a -q -F "$PROJECT_HOST" "$BUNDLE" || { echo "The bundle has no production host."; exit 1; }
# A local backend is a 192.168 address after http(s):// or ws(s)://, Supabase's
# local port or Docker's host name. A bare 192.168 is not enough: Sentry's
# crash reporting carries 192.168.0.1 and 192.168.1.1 as documentation examples.
if "$GREP" -a -q -E ':54321|host\.docker|(https?|wss?)://192\.168\.' "$BUNDLE"; then
  echo "The bundle mentions a local test backend."
  exit 1
fi
echo "Built $APP (production host present, no local test backend)."

[ -n "$DEVICE" ] || exit 0
xcrun devicectl device install app --device "$DEVICE" "$APP" > /dev/null
echo "Installed on $DEVICE."
if xcrun devicectl device process launch --device "$DEVICE" --terminate-existing "$bundle_id" > /dev/null 2>&1; then
  echo "Opened on the phone."
else
  echo "Installed, but iOS refused to open it (usually a locked phone). Open it on the phone."
fi
