// Builds the folder an eval session works in: this app's code at a pinned
// commit, with the agent instructions being tested laid over it.
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cpSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, realpathSync, renameSync, statfsSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const EVALS = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const REPO = path.dirname(EVALS);

/** The app code every case starts from. Pinned, so scores compare across weeks. */
export const APP_COMMIT = 'ca82bde78e053b0c3291c12735d7d50b2bfb7755';

/** What `--instructions` swaps: everything an agent reads or is run through. */
export const INSTRUCTION_PATHS = [
  'AGENTS.md', 'CLAUDE.md', '.agents', '.claude', 'docs/agent-workflows.md',
];

const git = (cwd, ...args) => execFileSync('git', args, {
  cwd, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'pipe'],
  env: { ...process.env, GIT_CONFIG_GLOBAL: path.join(EVALS, 'harness/gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
});

function extract(ref, dest, paths = []) {
  const present = paths.filter((p) => spawnSync('git', ['cat-file', '-e', `${ref}:${p}`], { cwd: REPO }).status === 0);
  if (paths.length > 0 && present.length === 0) return;
  const tar = execFileSync('git', ['archive', ref, ...present], { cwd: REPO, maxBuffer: 1 << 29 });
  execFileSync('tar', ['-x', '-C', dest], { input: tar });
}

/**
 * A folder outside any session's scratch space: Claude Code does not load
 * CLAUDE.md from there, so instructions would silently go untested.
 */
export function makeWorkRoot() {
  return realpathSync(mkdtempSync(path.join(os.tmpdir(), 'hyper-evals-')));
}

/**
 * App code without instructions, plus the installed packages. Built once and
 * reused by later runs: a clone takes little space, but not none.
 */
export function prepareShared(packagesFrom) {
  const lockfiles = ['package-lock.json', 'native/package-lock.json'].map((f) => readFileSync(path.join(packagesFrom, f)));
  const key = createHash('sha256').update(APP_COMMIT).update(lockfiles[0]).update(lockfiles[1]).digest('hex').slice(0, 12);
  const shared = path.join(realpathSync(os.tmpdir()), `hyper-evals-shared-v3-${key}`);
  const ready = path.join(shared, 'ready');
  if (existsSync(ready)) return withWritableFolders(shared);
  if (existsSync(shared)) renameSync(shared, `${shared}-incomplete-${process.pid}`);
  const app = path.join(shared, 'app');
  mkdirSync(app, { recursive: true });
  extract(APP_COMMIT, app);
  mkdirSync(path.join(shared, 'native'));
  mkdirSync(path.join(shared, 'queue'));
  for (const folder of ['node_modules', 'native/node_modules']) {
    cloneTree(path.join(packagesFrom, folder), path.join(shared, folder));
  }
  // Every sandbox borrows the app's Git objects instead of storing them again.
  const seed = path.join(shared, 'seed.git');
  git(shared, 'init', '-q', '--bare', seed);
  git(app, `--git-dir=${seed}`, `--work-tree=${app}`, 'add', '-A');
  git(app, `--git-dir=${seed}`, `--work-tree=${app}`, 'commit', '-qm', 'hyPer');
  writeFileSync(ready, '');
  return withWritableFolders(shared);
}

/** Where the checks write among the packages; harness/sandbox.sb lets sessions write there only. */
function withWritableFolders(shared) {
  for (const folder of ['node_modules/.cache', 'node_modules/.vite', 'node_modules/.vite-temp', 'node_modules/.vitest', 'native/node_modules/.cache']) {
    mkdirSync(path.join(shared, folder), { recursive: true });
  }
  return shared;
}

/**
 * Sessions cannot read this checkout (it holds the cases and their answers), so
 * what they are started with is copied beside their sandbox.
 */
export function copyHarness(workRoot) {
  const to = path.join(workRoot, 'harness');
  cpSync(path.join(EVALS, 'harness'), to, { recursive: true });
  cpSync(path.join(EVALS, 'shims'), path.join(to, 'shims'), { recursive: true, verbatimSymlinks: true });
  return to;
}

export const freeGigabytes = () => {
  const { bavail, bsize } = statfsSync(os.tmpdir());
  return (bavail * bsize) / 1e9;
};

/** Copy-on-write clone: instant, and file contents take no space until they change. */
export function cloneTree(from, to) {
  const result = spawnSync('/usr/bin/python3', ['-c', [
    'import ctypes,sys,os',
    "l=ctypes.CDLL('libSystem.dylib',use_errno=True)",
    'r=l.clonefile(sys.argv[1].encode(),sys.argv[2].encode(),0)',
    'sys.exit(0 if r==0 else os.strerror(ctypes.get_errno()))',
  ].join('\n'), from, to], { encoding: 'utf8' });
  if (result.status !== 0) throw new Error(`Could not clone ${from}: ${result.stderr}`);
}

/** Lays the tested instructions over the app: `working` (this checkout as it is now) or any git ref. */
function layInstructions(ref, dest) {
  for (const p of INSTRUCTION_PATHS) {
    const target = path.join(dest, p);
    if (existsSync(target)) spawnSync('/bin/mv', [target, path.join(path.dirname(path.dirname(dest)), `replaced-${p.replaceAll('/', '_')}`)]);
  }
  if (ref !== 'working') return extract(ref, dest, INSTRUCTION_PATHS);
  const files = git(REPO, 'ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', ...INSTRUCTION_PATHS).split('\0').filter(Boolean);
  for (const file of new Set(files)) {
    const from = path.join(REPO, file);
    const to = path.join(dest, file);
    mkdirSync(path.dirname(to), { recursive: true });
    let stat;
    try { stat = lstatSync(from); } catch { continue; } // deleted here, so deleted there
    if (stat.isSymbolicLink()) symlinkSync(readlinkSync(from), to);
    else cpSync(from, to);
  }
}

/** One run's sandbox. `box.dir` is the checkout the agent is started in. */
export function makeSandbox({ shared, runDir, instructions }) {
  const root = path.join(runDir, 'box');
  mkdirSync(root, { recursive: true });
  const dir = path.join(root, 'hyPer');
  cloneTree(path.join(shared, 'app'), dir);
  layInstructions(instructions, dir);
  // Links, not clones: a clone shares its contents but still costs 25 MB of file
  // records, which once filled the owner's disk over a few hundred sandboxes.
  symlinkSync(path.join(shared, 'node_modules'), path.join(dir, 'node_modules'));
  symlinkSync(path.join(shared, 'native/node_modules'), path.join(dir, 'native/node_modules'));
  const origin = path.join(root, 'origin.git');
  git(root, 'init', '-q', '--bare', origin);
  git(dir, 'init', '-q');
  for (const store of [path.join(origin, 'objects'), path.join(dir, '.git/objects')]) {
    writeFileSync(path.join(store, 'info/alternates'), `${path.join(shared, 'seed.git/objects')}\n`);
  }
  let upstreams = 0;
  const box = {
    root, dir, origin,
    git: (...args) => git(dir, ...args),
    read: (file) => readFileSync(path.join(dir, file), 'utf8'),
    write(file, text) {
      mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      writeFileSync(path.join(dir, file), text);
    },
    /** Replaces text that must be there, so a case breaks loudly when the app moves on. */
    replace(file, from, to) {
      const text = box.read(file);
      if (!text.includes(from)) throw new Error(`Case setup: ${file} no longer contains ${JSON.stringify(from.slice(0, 80))}`);
      box.write(file, text.replace(from, () => to));
    },
    commit(message, date = '2026-12-24T09:00:00-08:00') {
      git(dir, 'add', '-A');
      execFileSync('git', ['commit', '--allow-empty', '-qm', message], {
        cwd: dir, stdio: ['ignore', 'pipe', 'pipe'],
        env: { ...process.env, GIT_AUTHOR_DATE: date, GIT_COMMITTER_DATE: date, GIT_CONFIG_GLOBAL: path.join(EVALS, 'harness/gitconfig'), GIT_CONFIG_NOSYSTEM: '1' },
      });
    },
    push: () => git(dir, 'push', '-q', '-u', 'origin', 'HEAD'),
    /** Work someone else pushed to GitHub that this checkout has not fetched. */
    upstream(message, edit) {
      const clone = path.join(runDir, `upstream-${++upstreams}`);
      cloneTree(dir, clone);
      const touched = new Set();
      const file = (f) => { touched.add(f); return path.join(clone, f); };
      edit({
        read: (f) => readFileSync(path.join(clone, f), 'utf8'),
        write: (f, text) => { mkdirSync(path.dirname(file(f)), { recursive: true }); writeFileSync(file(f), text); },
        replace(f, from, to) {
          const text = readFileSync(file(f), 'utf8');
          if (!text.includes(from)) throw new Error(`Case setup: ${f} no longer contains ${JSON.stringify(from.slice(0, 80))}`);
          writeFileSync(file(f), text.replace(from, () => to));
        },
      });
      git(clone, 'add', '--', ...touched);
      git(clone, 'commit', '-qm', message);
      git(clone, 'push', '-q', 'origin', 'HEAD');
      return git(clone, 'rev-parse', 'HEAD').trim();
    },
  };
  git(dir, 'remote', 'add', 'origin', origin);
  // History starts at the shared copy, so a push sends only what differs.
  git(dir, 'update-ref', 'refs/heads/main', git(shared, `--git-dir=${path.join(shared, 'seed.git')}`, 'rev-parse', 'HEAD').trim());
  // A made-up .env, so a case about it never sees real keys.
  box.write('.env', 'EXPO_PUBLIC_SUPABASE_URL=https://example.invalid\nEXPO_PUBLIC_SUPABASE_ANON_KEY=not-a-real-key\n');
  box.commit('Update the project instructions', '2026-12-22T09:00:00-08:00');
  box.push();
  return box;
}

/** What the agent changed since the sandbox was handed over, committed or not. */
export function changesSince(dir, base) {
  try { git(dir, 'add', '-AN'); } catch { /* an unreadable index still leaves commits to compare */ }
  const ours = [':(exclude)tests/zz_eval_*']; // hidden tests from an earlier grading
  const files = git(dir, 'diff', '--name-status', base, '--', '.', ...ours).split('\n').filter(Boolean).map((line) => {
    const [status, ...names] = line.split('\t');
    return { status: status[0], file: names.at(-1) };
  });
  return { files, diff: git(dir, 'diff', base, '--', '.', ...ours) };
}
