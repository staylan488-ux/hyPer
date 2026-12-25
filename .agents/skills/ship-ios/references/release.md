# TestFlight release

Running [scripts/ship.sh](../../../../scripts/ship.sh) performs the upload, and
every upload needs the owner's approval. It resets an isolated clone to remote
main, runs that clone's own copy of the script, tests, lints and type-checks,
then prebuilds, archives, checks and uploads `native/` as `app.hyper.mobile`
through [native/fastlane](../../../../native/fastlane/Fastfile).

- It ships whatever remote main is when it runs, never uncommitted work or the
  current branch, and it does not pin a commit. If the approval was for an exact
  commit, check main's tip first and stop if it moved.
- The version is the latest upload's with its last digit raised by one, and the
  build number the latest plus one. `native/app.json`'s version is the floor:
  raise it there to start a new line. Nothing is written back to the repository.
- [check-release.sh](../../../../native/scripts/check-release.sh) refuses an
  archive with wrong bundle IDs, mismatched versions, no production host or a
  local test backend.
- Xcode keeps what it compiled in `~/.hyper-ship/xcode-cache` (about 1.7 GB, 4 GB
  at most) and the next ship reuses it. It only starts with 8 GB free. If a build
  ever looks wrong, ask the owner to delete that folder; the next ship makes it again.
- Each run's output is in `~/.hyper-ship/logs/`. Its settings live outside the
  repository; check that they exist without printing values.
- If an upload's status is uncertain, look at the existing submission before
  retrying. An upload that succeeded is not yet a build testers can install;
  report only what you saw.
- The bot in [scripts/ship-bot](../../../../scripts/ship-bot/) runs as a launchd
  service. Never start a second one by hand.
