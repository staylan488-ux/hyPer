#!/bin/bash
# Builds and runs main.swift with the app's renderer. See its first lines.
set -euo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
ios="$here/../../modules/hyper-glass-field/ios"
out="${TMPDIR:-/tmp}/hyper-lift-shots"
mkdir -p "$out"
sources=("$ios/LiftScene.swift" "$ios/LiftShaders.swift" "$ios/LiftWorld.swift" "$here/main.swift")
for source in "${sources[@]}"; do
  if [ ! -x "$out/lift-shots" ] || [ "$source" -nt "$out/lift-shots" ]; then
    swiftc -swift-version 5 -O -o "$out/lift-shots" "${sources[@]}"
    break
  fi
done
exec "$out/lift-shots" "$@"
