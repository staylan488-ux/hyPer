#!/usr/bin/env bash
# Prints the xcconfig that lets a ship reuse what earlier ships compiled, or
# nothing when the Mac has too little room to start keeping it. The first ship
# writes about 1.7 GB on top of the 5 GB any ship needs. The cache is safe to
# delete at any time: the next ship compiles everything and fills it again.
set -euo pipefail

cache="$HOME/.hyper-ship/xcode-cache"
free_gb="$(( $(df -Pk "$HOME" | awk 'NR == 2 { print $4 }') / 1048576 ))"
if [ ! -d "$cache" ] && [ "$free_gb" -lt 8 ]; then
  echo "Only $free_gb GB free: compiling everything, and keeping none of it." >&2
  exit 0
fi
echo "$(cd "$(dirname "$0")/../fastlane" && pwd)/compile-cache.xcconfig"
