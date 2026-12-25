#!/usr/bin/env bash
# Succeeds only when GitHub's Checks (.github/workflows/checks.yml) passed for
# exactly this commit as pushed to main:
#   scripts/checks-passed.sh <full commit id>
# It waits while they are still running. Anything else, a failure, no run, no
# network or no gh, is a "no", and the caller runs the checks itself.
set -uo pipefail

commit="${1:?usage: checks-passed.sh COMMIT}"
[[ "$commit" =~ ^[0-9a-f]{40}$ ]] || { echo "Not a full commit id: $commit"; exit 1; }
wait_seconds="${CHECKS_WAIT_SECONDS:-10}"

for _ in $(seq 18); do
  # The run's own commit is read back rather than trusted from the filter.
  run="$(gh run list --repo staylan488-ux/hyPer --workflow checks.yml --commit "$commit" \
    --branch main --event push --limit 1 --json headSha,status,conclusion \
    --jq '.[0] // empty | "\(.headSha) \(.status) \(.conclusion)"' 2>/dev/null)" || {
    echo "GitHub did not answer."
    exit 1
  }
  case "$run" in
    "$commit completed success") echo "GitHub's checks passed for $commit."; exit 0 ;;
    '') echo "GitHub has no checks for $commit."; exit 1 ;;
    "$commit completed "*) echo "GitHub's checks did not pass for $commit."; exit 1 ;;
    "$commit "*) sleep "$wait_seconds" ;;
    *) echo "GitHub answered for another commit."; exit 1 ;;
  esac
done
echo "GitHub's checks are still running."
exit 1
