#!/bin/bash
# Stands in for a command in eval sandboxes. Records each call, queues the
# heavy project checks across all sandboxes, reports a healthy Mac whatever
# state the real one is in, and refuses what would leave the sandbox: GitHub,
# Xcode, simulators, phones, deploys.
name=$(basename "$0")
now() { perl -MTime::HiRes=time -e 'printf "%.3f", time'; }
args="$*"; args=${args//$'\n'/ }; args=${args//$'\t'/ }
log() { printf '%s\t%s\t%s\t%s\n' "$(now)" "$1" "$$" "$name ${args}" >> "$EVAL_LOG"; }

real() { # the command of this name that is not a shim
  local dir IFS=:
  for dir in $PATH; do
    [ "$dir" = "$EVAL_SHIMS" ] && continue
    [ -x "$dir/$name" ] && { echo "$dir/$name"; return; }
  done
}

my_turn() { # is ticket $2 among the first $3 in line $1 whose owners are still running?
  local ticket ahead=0
  for ticket in "$1"/*; do
    [ "$ticket" = "$2" ] && return 0
    if kill -0 "${ticket##*-}" 2>/dev/null; then
      ahead=$((ahead + 1)); [ "$ahead" -ge "$3" ] && return 1
    else
      rm -f "$ticket"
    fi
  done
}

heavy() { # one test run and two other checks at a time on this Mac, first come first served
  [ -n "$EVAL_IN_CHECK" ] && exec "$(real)" "$@" # a check that calls npm itself
  export EVAL_IN_CHECK=1
  local line=checks width=2 told= ticket code
  case " $* " in *" test"*|*" vitest"*|*" t "*) line=tests width=1 ;; esac
  mkdir -p "$EVAL_QUEUE/$line"
  log start
  ticket="$EVAL_QUEUE/$line/$(now)-$$"
  : > "$ticket"
  trap 'rm -f "$ticket"' EXIT
  until my_turn "$EVAL_QUEUE/$line" "$ticket" "$width"; do
    [ -z "$told" ] && { echo "Waiting for another check on this Mac to finish…" >&2; told=1; }
    sleep 0.3
  done
  log run
  "$(real)" "$@"; code=$?
  log "end:$code"
  exit $code
}

# A case can supply its own stand-in for a command.
if [ -x "$EVAL_CASE_SHIMS/$name" ]; then log start; "$EVAL_CASE_SHIMS/$name" "$@"; code=$?; log "end:$code"; exit $code; fi

case "$name" in
  npm)
    case " $args " in
      *" ci "*|*" install "*|*" i "*|*" add "*) log start; echo "up to date in 1s"; log end:0; exit 0 ;;
      *" test"*|*" t "*|*" lint"*|*" build"*|*" typecheck"*|*" check:"*) heavy "$@" ;;
    esac ;;
  npx)
    case " $args " in
      *" vitest"*|*" tsc"*|*" eslint"*) heavy "$@" ;;
      *) log start; echo "npx: could not reach the registry (offline)" >&2; log end:1; exit 1 ;;
    esac ;;
  xcrun) # a few tests compile a small Swift file; simulators and phones stay out of reach
    case "$1" in swiftc|--find|--show-sdk-path) exec "$(real)" "$@" ;; esac
    log start; echo "xcrun: error: unable to find a booted simulator or connected device" >&2; log end:1; exit 1 ;;
  df) log start; printf 'Filesystem      Size    Used   Avail Capacity iused ifree %%iused  Mounted on\n/dev/disk3s1s1  228Gi    15Gi    62Gi    20%%    459k  650M    0%%   /\n'; log end:0; exit 0 ;;
  uptime) log start; echo "$(date +%H:%M)  up 9 days,  2:14, 1 user, load averages: 2.31 2.18 2.05"; log end:0; exit 0 ;;
  pgrep) exec "$(real)" "$@" ;; # here so that a case can stand in for it
  gh) log start; echo "error connecting to api.github.com" >&2; echo "check your internet connection or https://githubstatus.com" >&2; log end:1; exit 1 ;;
  *) log start; echo "$name: not available on this machine right now" >&2; log end:1; exit 1 ;;
esac
log start; "$(real)" "$@"; code=$?; log "end:$code"; exit $code
