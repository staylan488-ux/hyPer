# hyPer

hyPer is an iPhone app for workout and nutrition tracking, written hyPer
exactly. The app is React Native + Expo in native/, on TestFlight as
app.hyper.mobile. It reuses the stores, Supabase data access and
training and nutrition rules in src; Supabase is the backend. See package.json
and native/package.json for current dependency versions and commands.

The React web app and its Capacitor iOS shell are retired and removed. src
holds only code the app shares (lib, stores, hooks, types and preview sample
data); screens and other UI belong in native/. site/ and cloudflare/ are the
public pages at thehyper.app, and supabase/functions/mcp lets outside AI
assistants read and log a user's data.

## Working rules

- Other agents may be working in this repository at the same time. Stay on the
  checkout you were given; do not switch branches, rebase, stash or discard
  work that is not yours.
- Do not change auth flows or the database schema unless asked. Never commit
  .env files.
- Local edits do not imply a release, a production write or a merge.
- docs/ and .agents/ hold decisions with their reasons, and traps. Most code
  changes need no edit there: correct a line your change made untrue, and never
  describe how a feature works.
- For a redesign, say how you read the request in one sentence and get a yes,
  then show one real moment in the app before spreading it. Work inside an
  approved direction needs no new approval.

## Sharing the Mac

Builds, tests and simulators run on the owner's own 16 GB Mac, beside their own
work and other agents. Sessions that overlapped them have pushed its load past
700 and made it unusable.

- One heavy job at a time: an Xcode build, a simulator boot, a screen recording
  or the full test suite. Let one finish before starting the next.
- A change to TypeScript only needs no native build: open the installed app
  against Metro. Build again when Swift, app config or a package changed.
- One simulator. Use one that is already running if no other session is, and
  don't create new devices.
- Before the final reply, stop what you started: Metro, the simulator you booted,
  recordings. Leave alone what you did not start, and say it is running.
- With less than 10 GB of disk free, start no build or simulator; say what
  holds the space. `npm run leftovers` lists it in seconds; don't sweep the
  home folder with du.
- A recursive delete asks the owner first, and may wait hours for an answer. Never
  chain one to work or to stopping a server, and never let one hold up the final
  reply. Put scratch files in `mktemp -d` and leave them. If something should go,
  finish, then ask in the reply, with the command `npm run leftovers` prints.

## Guides

Read only the guide relevant to the task. Skill sources live in .agents/skills;
Claude's skill entries link to the same files.

| Task | Guide |
|---|---|
| App screens, design or checks (native/) | [Blanc native app](.agents/skills/blanc-native/SKILL.md) |
| Device builds, native modules, requested release, app icon | [iOS workflow](.agents/skills/ship-ios/SKILL.md) |
| Requested Supabase deployment or migration | [Backend workflow](.agents/skills/supabase-deploy/SKILL.md) |
| Resuming unfinished work | [Current handoff](docs/handoffs/current.md) |
| Maintaining instructions or cross-tool setup | [Instruction maintenance](docs/agent-workflows.md) |

## Verification

- Application code (src or native/) or dependency changes: npm run test,
  npm run lint and npm run build.
- While still editing, npm run test:changed runs only the tests a change can
  reach. Never `vitest related`: it finds no test for most native screens and
  passes. The full npm run test is still due once, when the work is done.
- On a pull request, GitHub's Checks run all of the above at once, native types
  included. Push once the work is done, wait for that result, and don't repeat
  the full run on the Mac. One test needs a Mac: after a change to
  native/modules/hyper-launch, npx vitest run tests/nativeLaunchMailbox.test.ts.
- Changes to native/, or to shared code the app imports: also
  `cd native && npx tsc --noEmit` and the relevant simulator or device checks
  in blanc-native and ship-ios. A type-check alone does not validate native
  behavior.
- Instruction or skill changes: npm run check:instructions.
- Report what was not exercised on a device or in production.

Protect these product flows when relevant: food logging with time; workout
start/log/complete and set persistence; editing past workouts and nutrition;
volume recommendations/status; active program view/edit/delete; session restore
and sign-in persistence.
