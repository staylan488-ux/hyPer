// `npm run test:changed` runs the tests a change can reach (scripts/test-changed.mjs).
// A test it leaves out by mistake is a failure nobody sees until the full run.
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const script = '../scripts/test-changed.mjs';
const { reach, repoFiles } = (await import(/* @vite-ignore */ script)) as {
  reach: (changed: string[], files: string[], root?: string) => { tests: string[]; unreached: string[] };
  repoFiles: () => string[];
};

let root: string;
let files: string[];
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hyper-test-changed-'));
  files = [];
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function add(file: string, text = '') {
  mkdirSync(dirname(join(root, file)), { recursive: true });
  writeFileSync(join(root, file), text);
  files.push(file);
}
const picks = (...changed: string[]) => reach(changed, files, root).tests;

describe('the tests a change can reach', () => {
  it('follows imports through shared code, aliases and dynamic imports', () => {
    add('src/lib/low.ts', 'export const low = 1;');
    add('src/lib/mid.ts', "export { low } from './low';");
    add('native/src/lib/top.ts', "export { low } from '@/lib/mid';");
    add('tests/direct.test.ts', "import { low } from '../native/src/lib/top';");
    add('tests/later.test.ts', "const { low } = await import('@/lib/mid');");
    add('tests/other.test.ts', "import { x } from '@/lib/other';");
    expect(picks('src/lib/low.ts')).toEqual(['tests/direct.test.ts', 'tests/later.test.ts']);
  });

  it('finds a native screen a test loads by its path, and code a helper loads', () => {
    add('native/src/app/(tabs)/fuel/index.tsx');
    add('native/src/components/Row.tsx');
    add('tests/helpers/row.ts', "loadNativeModule('components/Row.tsx', {});");
    add('tests/fuel.test.ts', "loadNativeModule('app/(tabs)/fuel/index.tsx', {});");
    add('tests/row.test.ts', "import './helpers/row';");
    expect(picks('native/src/app/(tabs)/fuel/index.tsx')).toEqual(['tests/fuel.test.ts']);
    expect(picks('native/src/components/Row.tsx')).toEqual(['tests/row.test.ts']);
  });

  it('finds files read as text: by folder, by a built name, by a script, or without an extension', () => {
    for (const file of ['native/targets/widgets/Card.swift', 'supabase/functions/mcp/index.ts', 'scripts/staples.json', 'site/_headers']) add(file);
    add('scripts/build.mjs', "read(new URL('./staples.json', import.meta.url));");
    add('tests/widgets.test.ts', "const at = 'targets/widgets';");
    add('tests/mcp.test.ts', 'read(`../supabase/functions/${name}/index.ts`);');
    add('tests/staples.test.ts', "import '../scripts/build.mjs';");
    add('tests/site.test.ts', "read(join(SITE, '_headers'));");
    expect(picks('native/targets/widgets/Card.swift')).toEqual(['tests/widgets.test.ts']);
    expect(picks('supabase/functions/mcp/index.ts')).toEqual(['tests/mcp.test.ts']);
    expect(picks('scripts/staples.json')).toEqual(['tests/staples.test.ts']);
    expect(picks('site/_headers')).toEqual(['tests/site.test.ts']);
  });

  it('always runs a test that lists folders, and every test when packages or settings change', () => {
    add('src/lib/new.ts');
    add('tests/scan.test.ts', "for (const file of readdirSync(at)) check(file);");
    add('tests/plain.test.ts');
    expect(picks('src/lib/new.ts')).toEqual(['tests/scan.test.ts']);
    for (const file of ['package.json', 'native/package-lock.json', 'vitest.config.ts', 'tsconfig.test.json']) {
      expect(picks(file), file).toEqual(['tests/scan.test.ts', 'tests/plain.test.ts']);
    }
  });

  it('runs a changed test, and the tests that used a file that is gone', () => {
    add('tests/a.test.ts', "import '@/lib/gone';");
    add('tests/b.test.ts');
    expect(picks('tests/b.test.ts')).toEqual(['tests/b.test.ts']);
    expect(picks('src/lib/gone.ts')).toEqual(['tests/a.test.ts']);
  });

  it('names a changed file no test reaches, so passing is not mistaken for tested', () => {
    add('src/lib/alone.ts');
    add('tests/a.test.ts');
    expect(reach(['src/lib/alone.ts'], files, root)).toEqual({ tests: [], unreached: ['src/lib/alone.ts'] });
  });

  it('finds the tests of a real screen, which `vitest related` misses', () => {
    const { tests } = reach(['native/src/components/HistoryShelves.tsx'], repoFiles());
    expect(tests).toEqual(expect.arrayContaining(['tests/nativeHistoryLiveTally.test.ts', 'tests/nativeHistoryShelvesPage.test.ts']));
  });
});
