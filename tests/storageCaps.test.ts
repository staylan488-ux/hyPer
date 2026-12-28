import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const read = (path: string) => readFileSync(join(__dirname, '..', path), 'utf8');
const migration = read('supabase/migrations/20261228100000_storage_caps.sql');

// tests/sql/storageCaps.sql fills an account against a real database. These
// keep the three written copies of the caps from drifting apart.
describe('storage caps', () => {
  it('are the same in a new database as after the migration', () => {
    const body = migration.slice(migration.indexOf('-- ─── 1. The caps'));
    expect(body.length).toBeGreaterThan(5000);
    expect(read('supabase/schema.sql')).toContain(body.trimEnd());
  });

  it('are the numbers the check before applying compares with', () => {
    const caps = (sql: string) => Array.from(sql.matchAll(/\('(\w+)', (\d+), (\d+|null)(?:::bigint)?\)/gi), ([, table, rows, bytes]) => `${table} ${rows} ${bytes.toLowerCase()}`);
    const inMigration = caps(migration);
    expect(inMigration.length).toBeGreaterThanOrEqual(18);
    const docs = read('docs/sign-up-and-limits.md');
    expect(caps(docs.slice(docs.indexOf('### Accounts near a storage cap')))).toEqual(inMigration);
  });
});
