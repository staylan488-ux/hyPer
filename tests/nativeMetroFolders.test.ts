// The app shares a few files with the server's functions. Metro only finds a
// file in a folder it watches, and nothing but a phone build notices one it
// does not: the type-check and these tests read the file from disk.
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '..');
const sources = ['src', 'native/src'].flatMap((folder) =>
  readdirSync(path.join(ROOT, folder), { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file))
    .map((file) => path.join(ROOT, folder, file)));

it('lets the app find every server folder it imports from', () => {
  const shared = new Set(sources.flatMap((file) =>
    // Types are gone before Metro looks.
    [...readFileSync(file, 'utf8').matchAll(/^(?:import|export)(?! type)[^;]*? from '[./]+\/supabase\/functions\/([^/']+)\//gm)].map(([, folder]) => folder)));
  const metro = readFileSync(path.join(ROOT, 'native/metro.config.js'), 'utf8');
  const watched = metro.match(/config\.watchFolders = \[(.*)\];/)![1];
  expect(shared.size).toBeGreaterThan(0);
  for (const folder of shared) {
    const name = metro.match(new RegExp(`const (\\w+) = path\\.resolve\\(projectRoot, '\\.\\.', 'supabase', 'functions', '${folder}'\\)`))?.[1];
    expect(name, folder).toBeDefined();
    expect(watched, folder).toContain(name);
  }
});
