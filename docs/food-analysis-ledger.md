# Food analysis ledger and account deletion

New `analyze-food-trial` records use `public.food_analysis_ledger`, not Storage.
The service-only table stores the existing path and JSON value for **all**
claims, quota slots and results. Its `auth.users` FK makes deletion atomic with
late inserts: a committed insert is cascaded; an insert after deletion fails.
The analysis pipeline, request hashes, daily limits and replay format are unchanged.
The app never receives service-role credentials or direct table access.

The old private bucket is a **read-only fallback**. Existing results still replay;
legacy claims/slots still prevent duplicate paid calls. Database or Storage errors
fail closed, with no automatic provider retry or fallback Storage write.

`delete-account` removes and verifies the legacy prefix **before** deleting auth.
A failed list, remove, or final empty-prefix check returns 503 while the account can
still retry. WHOOP revocation remains best-effort. New database rows are removed by
the auth cascade even when an analysis is still running. A crash before auth deletion
does not report success; a crash after it cannot strand already-cleared legacy data.

## In production

The cutover is done: production records the `food_analysis_ledger`
migration as applied, and `analyze-food-trial`, `delete-account` and
`apple-auth-token` were all deployed on 2026-12-13. Not confirmed since: that
`FOOD_ANALYSIS_DATABASE_LEDGER_READY` is set there, and that an account deletion
works end to end.

What still matters for a later deploy:

- `delete-account` answers 503 unless `FOOD_ANALYSIS_BUCKET` and
  `FOOD_ANALYSIS_DATABASE_LEDGER_READY=true` are set. There is no mode that skips
  the legacy cleanup.
- `FOOD_ANALYSIS_BUCKET` must stay the **original private bucket**. A replacement
  hides old records and daily limits.
- `analyze-food-trial` answers 503 for everyone on a project without the sign-up
  migrations ([sign-up and limits](sign-up-and-limits.md)).
- On a new project, apply the migrations first, then deploy
  `analyze-food-trial`, and turn deletion on last.
- Without the four `APPLE_*` secrets, the Apple token exchange and revocation are
  skipped and logged; sign-in and deletion still succeed.

Rollback: disable deletion first. Never restore Storage writers while the new
deletion path is enabled. Keep the database table/data and read compatibility;
dropping the table or blindly reverting the writer loses quotas and replay safety.

## Local checks

`npx vitest run tests/deleteAccount.test.ts tests/foodAccountDeletion.test.ts tests/foodDatabaseLedger.test.ts tests/foodTrialGateway.test.ts`

On a disposable **local** PostgreSQL/Supabase database with the migration applied:

```sh
psql -X -v ON_ERROR_STOP=1 -h 127.0.0.1 -p 55432 -d hyper_ledger_test \
  -f tests/sql/foodAnalysisLedger.sql
python3 tests/sql/foodAnalysisLedgerRace.py
```

The SQL regression rolls back its fixtures and checks real FK cascades, late-write
rejection, ownership constraints, unique reservations, grants and deny-by-default
RLS. The Python check uses `psql` on PATH and two real transactions: insert first,
delete first, and deletion rollback. It observes the FK lock before releasing the
first transaction, then verifies the outcome and removes its unique fixtures.
A minimal PostgreSQL fixture needs `auth.users(id uuid primary key)` and the
`anon`, `authenticated`, and `service_role` roles (the latter with `BYPASSRLS`).
This does not substitute for testing hosted Storage/API behavior before rollout.
