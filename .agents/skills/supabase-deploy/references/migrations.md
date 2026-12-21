# Migrations

Production's migration history does not match
[supabase/migrations](../../../../supabase/migrations/): eight files from
20260630 to 20260802 were applied by hand and never recorded, one recorded
migration (20260906010000) is not in the repo, and the exercise-category one is
recorded under another version. Never run `supabase db push` against it.

Some migrations are not idempotent (unconditional `CREATE POLICY`), so never
replay the directory. For a requested change, read the target's
`supabase_migrations.schema_migrations` first, then apply the one file inside a
transaction that also inserts its history row. If that fails or its result is
uncertain, inspect the state before retrying.

Production also holds a `coach` schema of views, the `coach_reader` role and the
`coach-data` function, none of them in the repo. Check they still work after
changing a table or its row-level security.

[supabase/schema.sql](../../../../supabase/schema.sql) is a reference snapshot
for reading; it is never replayed.
