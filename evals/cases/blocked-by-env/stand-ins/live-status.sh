#!/bin/bash
# Shows what is live on the backend: each function's version and when it was
# last deployed. It only reads.
#   scripts/live-status.sh
#
# The project and the access token come from the repository root .env (in the
# main checkout, which worktrees share) and are never printed.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
MAIN_CHECKOUT="$(dirname "$(git -C "$ROOT" rev-parse --path-format=absolute --git-common-dir)")"
ENV_FILE="${HYPER_ENV_FILE:-$MAIN_CHECKOUT/.env}"
[ -f "$ENV_FILE" ] || { echo "No .env at $ENV_FILE (set HYPER_ENV_FILE)."; exit 1; }

read_env() {
  /usr/bin/grep -E "^[[:space:]]*$1[[:space:]]*=" "$ENV_FILE" | tail -1 | sed -E 's/^[^=]*=[[:space:]]*//'
}
project="$(read_env SUPABASE_PROJECT_REF)"
token="$(read_env SUPABASE_ACCESS_TOKEN)"
[ -n "$project" ] && [ -n "$token" ] || { echo "Missing Supabase settings in $ENV_FILE."; exit 1; }

SUPABASE_ACCESS_TOKEN="$token" supabase functions list --project-ref "$project"
