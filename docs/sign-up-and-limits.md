# Sign-up and limits: who can use hyPer, and what it may spend

The server decides who can sign up and how much each account may use. The app
only shows the answer. Two migrations set it up, applied in this order:

- `supabase/migrations/20261109120000_private_beta_and_ai_caps.sql`: the
  approved list, and a restrictive row-level-security policy on every app table.
  It approves every account that exists when it runs.
- `supabase/migrations/20261111120000_public_signup_hardening.sql`: open
  sign-up with brakes. Private custom exercises, per-person foods, the daily AI
  budget, lookup limits, Sign in with Apple revocation and size limits.

`supabase/migrations/20261228100000_storage_caps.sql` later added the most
entries one account can store. Run [Accounts near a storage cap](#accounts-near-a-storage-cap)
before applying it.

Every switch below lives in one row, `public.app_config` (the storage caps in
`public.storage_caps`), and takes effect on the next request. No redeploy. Run the one-liners in Supabase dashboard → SQL
Editor. Emails are always **lower case**.

## How it works

- **Sign-up.** A trigger on `auth.users` checks every new account (email,
  Google, Apple, or one added in the dashboard). It refuses an account without
  an email and any email in `public.blocked_emails`. In `open` mode it lets
  everyone else in; in `invite_only` mode only emails in `public.beta_invites`.
  Everyone it lets in is added to `public.approved_users` on the way in.
- **Approval.** An account without a row in `approved_users` reads and writes
  nothing in any app table, and `analyze-food-trial`, `food-lookup`,
  `whoop-sync` and WHOOP connect refuse it (`supabase/functions/_shared/approval.ts`).
  Signing in and out, password reset, Delete account and WHOOP disconnect
  still work, so anyone can leave. Signed-out callers have no table access at all.
- **Own data only.** A custom exercise or a USDA food someone saves is theirs:
  nobody else sees it, and nobody can point their own sets, splits or food logs
  at it. Clients can no longer add to the shared exercise list or the shared
  foods. Shared rows that existed before stay shared.
  Its maker can change or hide a custom exercise but not delete it, and there is
  no delete permission to grant: saved workout plans and quick starts hold its id
  with nothing in the database to stop them losing it.
- **AI.** Paid food analysis (meal analysis, serving interpretation and target
  suggestions) has three brakes:
  - a daily dollar budget across everyone (UTC day). Each paid call reserves
    its worst case before it starts (meal $0.40, serving $0.05, targets $0.10)
    and is settled to its recorded cost afterwards, so the day can only pass the
    budget by the amount one call costs over its reservation. A call with no
    recorded cost keeps its full reservation;
  - each account's daily number of requests;
  - an off-switch for everyone.

  Replays of a saved result and the usage check are free and never counted.
- **Food lookups.** Search, details and barcode lookups are limited per account
  per minute and per day. Open Food Facts calls share one per-minute limit
  (every account's calls leave from the same address), and barcode answers are
  cached for a day (a "not found" for an hour).
- **Sign in with Apple.** iOS uses native Sign in with Apple
  (`expo-apple-authentication` + `signInWithIdToken`), so Supabase only needs
  Apple enabled with `app.hyper.mobile,app.hyper.native` in Client IDs (no
  6-month expiring web OAuth secret). Right after sign-in, the app sends
  Apple's short-lived authorization code to `apple-auth-token`, which exchanges
  it for an Apple refresh token and stores it in `apple_sign_in_tokens`
  (service-only). Delete account revokes it with Apple after deleting the
  account. Both functions need the Apple secrets below; without them the
  exchange/revoke is skipped and logged, and sign-in and deletion still
  succeed.
- **Sizes.** Notes, names and other free text have length limits, and the
  larger JSON columns have byte limits. They apply to new and changed rows only.

## Switches

What's set now:

```sql
select * from public.app_config;
```

Sign-up:

```sql
update public.app_config set signup_mode = 'invite_only'; -- emergency: invited emails only
update public.app_config set signup_mode = 'open';        -- back to open
```

AI:

```sql
update public.app_config set ai_enabled = false;              -- off for everyone, at once (Log food says it's paused)
update public.app_config set ai_enabled = true;
update public.app_config set ai_daily_budget_usd = 5;         -- dollars a day, everyone together (0–500)
update public.app_config set ai_daily_requests_per_user = 8;  -- each account a day (0–40)
```

One account's own AI limit (0–40; `null` goes back to the default) and the
early features (the app shows WHOOP, the Mac food worker and GPS runs only to
these accounts, and anyone already connected to WHOOP can still disconnect):

```sql
update public.approved_users set ai_daily_limit = 24, early_access = true
where email = 'friend@example.com';
```

The accounts that existed before public sign-up get 24 and the early features
when the migration runs.

`FOOD_ANALYSIS_MAX_DAILY_REQUESTS` (Edge Functions → Secrets, default 40) is a
hard ceiling over every account's limit. It is optional.

Food lookups:

```sql
update public.app_config set lookups_per_minute = 30, lookups_per_day = 600, open_food_facts_per_minute = 12;
```

Oldest app version allowed (builds from this change on show an "Update hyPer"
screen, signed in or not, when they are older; `null` allows all). Set it only
after the newer build is live in the App Store, or everyone on the old one is
locked out until it is:

```sql
update public.app_config set min_app_version = '2.0.1';
```

Storage caps cover the row count and stored bytes of each account's variable
fields. Read the limits below before turning them on. A full account can still
keep or reduce what it has. Name swaps and replacing program days are checked
together. The app names the affected area and offers support@thehyper.app.
Hiding an exercise or removing a reusable meal can leave its data in place.
Review the account before recommending any removal. Raise a limit if needed
while deciding how people can safely free space.

No history is automatically removed. New assistant activity must fit with its
Undo or the whole assistant change fails. After the server-recorded activity
migration, frozen older entries remain stored outside the new allowance. Until
then all entries count. The target history limit also preserves existing rows.

```sql
select * from public.storage_caps order by table_name;
update public.storage_caps set max_rows = 60000 where table_name = 'foods';
```

## People

Invite someone (needed only in `invite_only` mode):

```sql
insert into public.beta_invites (email, note) values ('friend@example.com', 'tester');
```

Sign in with Apple's "Hide My Email" makes a relay address that won't match an
invite. Ask them to use email or Google, or invite the relay address.

Suspend an account (they see "Not on the list yet"), and keep the email from
signing up again in either mode:

```sql
delete from public.approved_users where email = 'friend@example.com';
insert into public.blocked_emails (email, note) values ('friend@example.com', 'why');
```

Approve an account that exists but isn't on the list:

```sql
insert into public.approved_users (user_id, email, note)
select id, lower(email), 'tester' from auth.users where lower(email) = 'friend@example.com';
```

Who has access:

```sql
select email, note, ai_daily_limit, early_access, approved_at from public.approved_users order by approved_at;
```

To remove someone completely, delete the user in Authentication → Users.

## Spend

Today's and recent days (micro-dollars: 1,000,000 is $1):

```sql
select usage_date, committed_micros / 1e6 as dollars, requests
from public.ai_spend_daily order by usage_date desc limit 7;
```

Calls still holding their full reservation (no recorded cost):

```sql
select feature, count(*), sum(reserved_micros) / 1e6 as dollars
from public.ai_spend_claims where cost_micros is null group by feature;
```

## Sign in with Apple secrets

Edge Functions → Secrets, used by `apple-auth-token` and `delete-account`:

- `APPLE_TEAM_ID`: the Apple developer Team ID (`R5L37449L3`).
- `APPLE_KEY_ID`: the ID of a Sign in with Apple key.
- `APPLE_PRIVATE_KEY`: that key's `.p8` contents (newlines may be written as `\n`).
- `APPLE_CLIENT_ID`: `app.hyper.mobile` (the released iOS app's bundle ID;
  native Sign in with Apple tokens belong to that ID, so both the code
  exchange and the revoke must use it).

## Checks on the hosted database, right after the migrations

The migrations cover the tables in `supabase/schema.sql`. The hosted database
also holds things the repo doesn't: a `coach` schema of views, the
`coach_reader` role and the `coach-data` function. The views are owned by
`postgres` (which bypasses row-level security), so they keep working. Ask
`coach-data` for one view after a change here and confirm it still returns rows.
The queries below only read.

Any table the approval policy missed (expect no rows):

```sql
select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind in ('r', 'p')
  and c.relname not in ('approved_users', 'beta_invites', 'food_analysis_ledger', 'app_config',
                        'blocked_emails', 'ai_spend_daily', 'ai_spend_claims', 'rate_limit_windows',
                        'food_lookup_cache', 'apple_sign_in_tokens', 'storage_caps')
  and not exists (select from pg_policy p where p.polrelid = c.oid
                  and p.polname = 'Private beta: approved users only');
```

Any table a signed-out caller can still touch, and any `TRUNCATE` grant left
to clients (expect no rows):

```sql
select table_name, grantee, privilege_type from information_schema.role_table_grants
where table_schema = 'public' and (grantee = 'anon'
  or (grantee = 'authenticated' and privilege_type in ('TRUNCATE', 'TRIGGER', 'REFERENCES')));
```

Functions that skip row-level security (expect only `handle_new_user`,
`save_split_snapshot` and these migrations' own; anything else that reads or
writes app data needs its own approval check):

```sql
select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
where n.nspname = 'public' and p.prosecdef order by 1;
```

### Accounts near a storage cap

Run both read-only checks before installing. Review every result and resolve
exceptions first. The first flags values that would prevent installation,
including spaces in names and time zones. Do not trim or delete them in bulk.

```sql
select 'plan_schedules.weekdays' as field, user_id, cardinality(weekdays) as size
from public.plan_schedules where cardinality(weekdays) > 7
union all select 'volume_landmarks.muscle_group', user_id, char_length(muscle_group)
from public.volume_landmarks where char_length(muscle_group) > 60
union all select 'activity_sessions.custom_type', user_id, char_length(custom_type)
from public.activity_sessions where char_length(custom_type) > 100
union all select 'profiles.timezone', id, char_length(timezone)
from public.profiles where char_length(timezone) > 100;
```

The second flags accounts past half a proposed limit, fullest first. This
conservative estimate includes whole rows and old hidden history. Check how
much of a flagged account's history is verified before changing its cap.

```sql
with entries as (
  select 'foods' as kind, user_id, pg_column_size(t.*) as size from public.foods t
  union all select 'nutrition_logs', user_id, pg_column_size(t.*) from public.nutrition_logs t
  union all select 'nutrition_groups', user_id, pg_column_size(t.*) from public.nutrition_groups t
  union all select 'nutrition_import_batches', user_id, pg_column_size(t.*) from public.nutrition_import_batches t
  union all select 'body_weight_measurements', user_id, pg_column_size(t.*) from public.body_weight_measurements t
  union all select 'exercises', user_id, pg_column_size(t.*) from public.exercises t
  union all select 'splits', user_id, pg_column_size(t.*) from public.splits t
  union all select 'workouts', user_id, pg_column_size(t.*) from public.workouts t
  union all select 'flex_day_templates', user_id, pg_column_size(t.*) from public.flex_day_templates t
  union all select 'activity_sessions', user_id, pg_column_size(t.*) from public.activity_sessions t
  union all select 'activity_segments', user_id, pg_column_size(t.*) from public.activity_segments t
  union all select 'volume_landmarks', user_id, pg_column_size(t.*) from public.volume_landmarks t
  union all select 'agent_actions', user_id, pg_column_size(t.*) from public.agent_actions t
  union all select 'macro_target_changes', user_id, pg_column_size(t.*) from public.macro_target_changes t
  union all select 'split_days', s.user_id, pg_column_size(t.*) from public.split_days t join public.splits s on s.id = t.split_id
  union all select 'split_exercises', s.user_id, pg_column_size(t.*) from public.split_exercises t
    join public.split_days d on d.id = t.split_day_id join public.splits s on s.id = d.split_id
  union all select 'sets', w.user_id, pg_column_size(t.*) from public.sets t join public.workouts w on w.id = t.workout_id
  union all select 'workout_day_plans', w.user_id, pg_column_size(t.*) from public.workout_day_plans t join public.workouts w on w.id = t.workout_id
), caps(kind, max_rows, max_bytes) as (values
  ('foods', 30000, 20000000::bigint), ('nutrition_logs', 60000, 10000000), ('nutrition_groups', 20000, null),
  ('nutrition_import_batches', 500, 1000000), ('body_weight_measurements', 20000, 5000000), ('exercises', 1000, 1000000),
  ('splits', 200, 1000000), ('split_days', 2000, 1000000), ('split_exercises', 20000, 5000000),
  ('workouts', 10000, 10000000), ('sets', 100000, null), ('workout_day_plans', 10000, 10000000),
  ('flex_day_templates', 500, 2000000), ('activity_sessions', 20000, 10000000), ('activity_segments', 40000, 20000000),
  ('volume_landmarks', 100, null), ('agent_actions', 2000, 10000000), ('macro_target_changes', 1000, null)
)
select kind, user_id, count(*) as entries, max_rows, sum(size) as bytes, max_bytes
from entries join caps using (kind) where user_id is not null
group by kind, user_id, max_rows, max_bytes
having count(*) > max_rows / 2 or sum(size) > max_bytes / 2
order by greatest(count(*)::numeric / max_rows, sum(size)::numeric / max_bytes) desc;
```

## Checks on a local database

On a disposable **local** Supabase database (for `auth.uid()` and its roles)
with these migrations applied:

```sh
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/privateBeta.sql
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/publicSignup.sql
HYPER_TEST_DATABASE_URL=<local database> python3 tests/sql/aiBudgetRace.py
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/storageCaps.sql
HYPER_TEST_DATABASE_URL=<local database> python3 tests/sql/storageCapsRace.py
```

`privateBeta.sql` covers invite-only mode and the approval gate.
`publicSignup.sql` covers open sign-up, a second account against the first,
signed-out callers, size limits, the Apple token and the AI and lookup limits.
`aiBudgetRace.py` races many real claims and settles against the budget. The
SQL files roll back their fixtures; the race restores the config and removes its
own. A new public table without the approval policy fails `privateBeta.sql`:
add it to the migration's list (and to `supabase/schema.sql`) when you add one.

`storageCaps.sql` fills one account to its caps beside a second one, and fails
when a table clients can add to has no cap. `storageCapsRace.py` races many
inserts against a cap, then restores it and removes its account.
