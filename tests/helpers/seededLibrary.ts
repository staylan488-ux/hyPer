import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Exercise, MuscleGroup } from '@/types';

const root = join(__dirname, '../..');
const read = (path: string) => readFileSync(join(root, path), 'utf8');

const ROW = /^\s*\('((?:[^']|'')+)', '(\w+)', (NULL|'\w+'), '([^']+)', (true|false)(?:, '(\w+)')?\)/gm;
const coverage = read('supabase/migrations/20261227100000_gym_exercise_coverage.sql');
const tag = (value: string) => value === 'NULL' ? null : value.slice(1, -1) as MuscleGroup;

function rows(sql: string): Exercise[] {
  return Array.from(sql.matchAll(ROW), ([, name, muscle, secondary, equipment, compound, category]) => ({
    id: `seed-${name.replace(/''/g, "'").toLowerCase()}`,
    user_id: null,
    name: name.replace(/''/g, "'"),
    muscle_group: muscle as MuscleGroup,
    muscle_group_secondary: tag(secondary),
    equipment,
    is_compound: compound === 'true',
    category: (category as Exercise['category']) ?? 'gym',
  }));
}

/**
 * The reference seed plus the shared library updates, with synthetic ids.
 * The SQL fixture separately exercises the guards on older and private rows.
 */
export function previousLibrary(): Exercise[] {
  const schema = read('supabase/schema.sql');
  const seedStart = schema.indexOf('INSERT INTO exercises');
  const seed = schema.slice(seedStart, schema.indexOf('ON CONFLICT', seedStart));
  const staples = read('supabase/migrations/20261012120000_add_exercise_category_and_gym_staples.sql');
  const curated = read('supabase/migrations/20261111110000_curate_exercise_library.sql');

  const retiredStart = curated.indexOf('UPDATE exercises SET retired_at = NOW()\nWHERE retired_at IS NULL AND name IN (');
  const retiredBlock = curated.slice(retiredStart, curated.indexOf('\n);', retiredStart));
  const retired = new Set(Array.from(retiredBlock.matchAll(/'((?:[^']|'')+)'/g), (match) => match[1].toLowerCase()));

  const byName = new Map<string, Exercise>();
  for (const row of [...rows(seed), ...rows(staples), ...rows(curated)]) {
    if (!byName.has(row.name.toLowerCase())) byName.set(row.name.toLowerCase(), row);
  }
  // The November curation cleared a tag the original seed still carries.
  const hammer = byName.get('hammer curl');
  if (hammer) hammer.muscle_group_secondary = null;
  return [...byName.values()].filter((row) => !retired.has(row.name.toLowerCase()));
}

export function seededLibrary(): Exercise[] {
  const library = [...previousLibrary(), ...rows(coverage)];
  const changes = /^\s*\('([^']+)', '([^']+)', '(\w+)', (NULL|'\w+'), (NULL|'\w+')\)/gm;
  for (const [, name, equipment, primary, before, after] of coverage.matchAll(changes)) {
    const row = library.find((exercise) => exercise.name === name);
    if (row && row.equipment === equipment && row.muscle_group === primary && row.muscle_group_secondary === tag(before)) {
      row.muscle_group_secondary = tag(after);
    }
  }
  return library;
}
