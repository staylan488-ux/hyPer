# Sign-up and limits: who can use hyPer, and what it may spend

The server decides who can sign up and how much each account may use. The app
only shows the answer. Three migrations set it up, applied in this order:

- `supabase/migrations/20261109120000_private_beta_and_ai_caps.sql`: the
  approved list, and a restrictive row-level-security policy on every app table.
  It approves every account that exists when it runs.
- `supabase/migrations/20261111120000_public_signup_hardening.sql`: open
  sign-up with brakes. Private custom exercises, per-person foods, the daily AI
  budget, lookup limits, Sign in with Apple revocation and size limits.
- `supabase/migrations/20261228090000_ai_budget_shares.sql`: a share of the AI
  budget for each account and for new accounts together. Apply it before
  deploying the `analyze-food-trial` that asks for shares, which answers 503 to
  everyone without it.

Every switch below lives in one row, `public.app_config`, and takes effect on
the next request. No redeploy. Run the one-liners in Supabase dashboard → SQL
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
  suggestions) has these brakes:
  - a firm $5 ceiling per UTC day, or the configured amount if lower.
    Each paid request takes an attempt and a reservation together (meal $0.40,
    serving $0.07, targets $0.10). The service checks the complete prompt size
    before generation. A refusal for lack of budget leaves the meal retryable.
    A saved result also records the cost if the separate update fails. After
    15 minutes an unresolved request keeps the full reservation as an estimate
    until a confirmed cost arrives, even across midnight;
  - each account's share of that budget, $1.25 a day: three meals running at
    once, or 8 researched meals one after another at 2027 prices;
  - accounts in their first 7 days share half the budget, which keeps the other
    half for everyone else however many sign up. A deleted account's spend
    counts here too;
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
update public.app_config set ai_daily_budget_usd = 5;         -- dollars a day, everyone together (effective maximum 5)
update public.app_config set ai_daily_requests_per_user = 8;  -- each account a day (0–40)
update public.app_config set ai_daily_budget_per_user_usd = 1.25;   -- dollars a day, each account
update public.app_config set ai_new_accounts_budget_percent = 50;   -- of the budget, all new accounts together (0–100)
```

A meal needs $0.40 of room, so a share, or the new accounts' part, below that
switches meal analysis off for whoever it covers.

One account's own AI limit (0–40; `null` goes back to the default) and the
early features (the app shows WHOOP, the Mac food worker and GPS runs only to
these accounts, and anyone already connected to WHOOP can still disconnect):

```sql
update public.approved_users set ai_daily_limit = 24, early_access = true
where email = 'friend@example.com';
```

The accounts that existed before public sign-up get 24 and the early features
when the migration runs.

One account's own share of the budget (`null` goes back to the default):

```sql
update public.approved_users set ai_daily_budget_usd = 3 where email = 'friend@example.com';
```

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

Each account's part of today:

```sql
select coalesce(a.email, 'deleted account') as who, count(*) as requests,
       sum(coalesce(c.cost_micros, c.reserved_micros)) / 1e6 as dollars
from public.ai_spend_claims c left join public.approved_users a on a.user_id = c.user_id
where c.usage_date = (now() at time zone 'utc')::date group by 1 order by dollars desc;
```

Running requests and estimates awaiting a confirmed cost, including earlier days

```sql
select feature, count(*), sum(coalesce(cost_micros, reserved_micros)) / 1e6 as dollars
from public.ai_spend_claims where cost_micros is null or provisional group by feature;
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
                        'food_lookup_cache', 'apple_sign_in_tokens')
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

## Checks on a local database

On a disposable **local** Supabase database (for `auth.uid()` and its roles)
with these migrations applied:

```sh
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/privateBeta.sql
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/publicSignup.sql
psql -X -v ON_ERROR_STOP=1 <local database> -f tests/sql/aiBudgetShares.sql
HYPER_TEST_DATABASE_URL=<local database> python3 tests/sql/aiBudgetRace.py
```

`privateBeta.sql` covers invite-only mode and the approval gate.
`publicSignup.sql` covers open sign-up, a second account against the first,
signed-out callers, size limits, the Apple token and the AI and lookup limits.
`aiBudgetShares.sql` covers each account's share, the new accounts' part and
requests that died. `aiBudgetRace.py` races many real claims and settles against
the budget and both shares. The SQL files roll back their fixtures; the race
restores the config and removes its own. A new public table without the approval policy fails `privateBeta.sql`:
add it to the migration's list (and to `supabase/schema.sql`) when you add one.
