// Runs only the tests that a change can reach:
//
//   npm run test:changed                    what differs from main, committed or not
//   npm run test:changed -- src/lib/x.ts    what these files reach
//
// For the loop while editing. The full `npm run test` is still the check before
// the work is done.
//
// `vitest related` is not enough here: most native screens are loaded by path
// (tests/helpers/loadNativeModule.ts) and other tests read source as text, and
// for those it finds no test and still passes. So a test counts as reaching a
// file that it imports, directly or not, or whose path it names.
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SOURCE = /\.(?:[cm]?[jt]s|tsx)$/;
/** These decide how every test runs. */
const EVERYTHING = /^(?:package(?:-lock)?\.json|native\/package(?:-lock)?\.json|vitest\.config\.ts|tsconfig[^/]*\.json)$/;
/** A test that lists folders can depend on any file in them, so it always runs. */
const LISTS_FOLDERS = /\breaddir(?:Sync)?\s*\(|\bglob(?:Sync)?\s*\(|\bopendir(?:Sync)?\s*\(/;

/** These two list only the temporary folders they make, and take 4 s each. */
const OWN_FOLDERS = new Set(['tests/checkRelease.test.ts', 'tests/prepareRelease.test.ts']);

/** Quoted text in a file that could name another. */
function named(text) {
  return [...text.matchAll(/(['"`])((?:(?!\1)[^\\\n]){3,200})\1/g)]
    .map((match) => match[2].replace(/^(?:\.{0,2}\/)+/, '').replace(/^[@~]\//, ''))
    .filter((name) => /^[\w@()[\]+./${}-]+$/.test(name));
}

/** Whether a name a test gives is this file, or a folder it is in. A name built with ${…} is matched by its fixed parts. */
function names(name, file) {
  const at = `/${file}`;
  const fixed = name.split(/\$\{[^}]*\}/).filter((part) => part.length > 2);
  if (fixed.length === 0) return false;
  if (name.includes('${')) return fixed.every((part) => at.includes(part));
  const bare = `/${name.replace(/\/$/, '')}`;
  // A plain word names only a file without an extension (site/_headers).
  if (!/[/.]/.test(name)) return at.endsWith(bare);
  return at.endsWith(bare) || at.replace(SOURCE, '').endsWith(bare) || (name.includes('/') && at.includes(`${bare}/`));
}

/** The test files, out of `files`, that a change to `changed` can reach. Paths are relative to `root`. */
export function reach(changed, files, root = repo) {
  const tests = files.filter((file) => /^tests\/.*\.test\.ts$/.test(file));
  if (changed.some((file) => EVERYTHING.test(file))) return { tests, unreached: [] };
  // A file that is gone still has importers, and they are what breaks.
  const known = new Set([...files, ...changed]);
  const texts = new Map();
  const text = (file) => {
    if (!texts.has(file)) texts.set(file, fs.existsSync(path.join(root, file)) ? fs.readFileSync(path.join(root, file), 'utf8') : '');
    return texts.get(file);
  };
  const resolve = (name, from) => {
    const base = name.startsWith('@/') ? `src/${name.slice(2)}` : name.startsWith('~/') ? `native/src/${name.slice(2)}` : name.startsWith('.') ? path.posix.join(path.posix.dirname(from), name) : null;
    if (!base) return null;
    return [base, ...['.ts', '.tsx', '.js', '.mjs', '.cjs', '/index.ts', '/index.tsx'].map((end) => base + end), base.replace(/\.js$/, '.ts')].find((file) => known.has(file)) ?? null;
  };
  const imports = new Map();
  const importsOf = (file) => {
    if (!imports.has(file)) {
      const found = SOURCE.test(file) ? ts.preProcessFile(text(file), true, true).importedFiles.map((one) => resolve(one.fileName, file)) : [];
      imports.set(file, found.filter(Boolean));
    }
    return imports.get(file);
  };
  /** The test and everything it imports, directly or not. */
  const closure = (test) => {
    const seen = new Set([test]);
    for (const file of seen) for (const next of importsOf(file)) seen.add(next);
    return seen;
  };

  const reached = new Set();
  const picked = tests.filter((test) => {
    const all = closure(test);
    // Tests, their helpers and scripts load files by name; app code imports them.
    const own = [...all].filter((file) => !/^(?:native\/)?src\//.test(file));
    const said = own.flatMap((file) => named(text(file)));
    const hits = changed.filter((file) => all.has(file) || said.some((name) => names(name, file)));
    hits.forEach((file) => reached.add(file));
    return hits.length > 0 || (!OWN_FOLDERS.has(test) && own.some((file) => LISTS_FOLDERS.test(text(file))));
  });
  return { tests: picked, unreached: changed.filter((file) => !reached.has(file)) };
}

const git = (...args) => execFileSync('git', args, { cwd: repo, encoding: 'utf8', maxBuffer: 1 << 26 }).split('\0').filter(Boolean);

export const repoFiles = () => git('ls-files', '-z', '--cached', '--others', '--exclude-standard');

function changedFiles() {
  const main = ['origin/main', 'main'].find((ref) => spawnSync('git', ['rev-parse', '-q', '--verify', ref], { cwd: repo }).status === 0);
  if (!main) throw new Error('No main branch to compare with. Name the changed files instead.');
  const base = execFileSync('git', ['merge-base', main, 'HEAD'], { cwd: repo, encoding: 'utf8' }).trim();
  return [...new Set([...git('diff', '--name-only', '--no-renames', '-z', base), ...git('ls-files', '-z', '--others', '--exclude-standard')])];
}

function main(args) {
  const given = args.filter((arg) => !arg.startsWith('-')).map((arg) => path.relative(repo, path.resolve(arg)));
  const changed = given.length ? given : changedFiles();
  if (changed.length === 0) {
    console.log('Nothing differs from main, so there is nothing to test.');
    return 0;
  }
  const { tests, unreached } = reach(changed, repoFiles());
  const code = unreached.filter((file) => SOURCE.test(file) && /^(?:src|native|supabase|scripts)\//.test(file));
  if (code.length) console.log(`No test reaches: ${code.join(', ')}`);
  console.log(`${tests.length} test files for ${changed.length} changed. Before the work is done, run them all: npm run test\n`);
  if (tests.length === 0) return 0;
  return spawnSync('npx', ['vitest', 'run', ...args.filter((arg) => arg.startsWith('-')), ...tests], { cwd: repo, stdio: 'inherit' }).status ?? 1;
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
