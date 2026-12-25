#!/bin/bash
# Puts the prebuilt React Native core for a build configuration in place. Run
# before xcodebuild whenever the configuration changes (Debug <-> Release):
#   native/scripts/use-rn-core.sh Debug
set -euo pipefail
config="${1:?usage: use-rn-core.sh Debug|Release}"
case "$config" in Debug|Release) ;; *) echo "Debug or Release" >&2; exit 1 ;; esac
pods="$(cd "$(dirname "$0")/.." && pwd)/ios/Pods"
mkdir -p "$pods/React-Core-prebuilt"
echo "$config" > "$pods/React-Core-prebuilt/.last_build_configuration"
