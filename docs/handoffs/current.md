# Current state

Rewritten 2026-12-21 at main e3bd2b8 (through #274). Keep this to what the code,
GitHub and TestFlight cannot tell you, and delete a line once it stops being
true. When handing over unfinished work, add a short section: branch, what was
decided, what is left.

## What is live

- TestFlight has 2.1.2, build 88, built from e3bd2b8 on 2026-12-15 Pacific.
- Production (Supabase project Hypertrophy-App) was brought up to date on
  2026-12-13: every app function was redeployed that day, and every migration
  from `20261108220000` to `20261213000000` is recorded as applied. Older
  history still differs from the repo; see the
  [migration notes](../../.agents/skills/supabase-deploy/references/migrations.md).
- On 2026-12-25 every function except `mcp` was redeployed, so that they refuse a
  connected assistant's sign-in. `mcp` is still the 2026-12-13 one.
- Not confirmed: that Delete account works end to end in production
  ([ledger notes](../food-analysis-ledger.md)).
- The retired web app's last build stays online until the Vercel project
  `hy-per` is deleted. `vercel.json` only stops new builds; delete it after that.

## Open problems

Recorded in November 2026 and not re-tested since, so confirm one before
working on it.

- Needs the owner's call, because it changes sign-in: signing out offline can
  undo itself, and a launch offline with an expired token waits about 25 s.
- Needs a schema change: Recent shows old numbers after a saved meal is
  replaced; a program edited from the launch copy before the program read lands
  can overwrite a change made on another install, or by an assistant.
- Needs a one-time data repair: products edited or deleted before #175 may
  still answer scans with their old numbers.
- Unconfirmed: a Fuel reminder may be planned twice after travelling east
  (`fuelReminderPlan.ts`).
- Never measured: the glass background's battery cost over a day.
- Never checked on a phone: VoiceOver across the app, and Alex's features
  (WHOOP connect, a real GPS run with its sound cues and lock-screen card).

## Moving the Coach bot to the MCP server

The owner's Coach bot reads through `coach-data`, which is not in the repo. The
MCP server's `get_programs`, `get_activity_history`, `get_weekly_set_limits`,
`get_nutrition_profile` and the `workouts` list in `get_workout_history` cover
what only it had. `create_program` and `update_program` let it change programs
as well, behind a choice of its own (Program changes) that is off for every
connection until its owner turns it on. Not released. In this order, each step
with the owner's yes:

1. Publish `site/`, with the policy's date set to that day.
2. Apply `20261225120000_agent_programs_activities_profile.sql`. The moment it
   runs divides connections: earlier ones keep what they were approved for.
3. Apply `20261226120000_agent_program_changes.sql`. Until then, choosing
   Program changes on the consent page ends in "Couldn't confirm access".
4. Release an app build with Program changes in Connections. Older builds work,
   but show neither that choice nor an assistant's program changes to undo.
5. Deploy `mcp`. Before step 3 every request to it would fail.
6. Connect Coach with Food read, full weight history and Workouts read, and
   compare its answers with `coach-data`. The columns of the `coach` views were
   never checked against these tools.
7. Then retire `coach-data`, and separately the `coach_reader` role and views.
