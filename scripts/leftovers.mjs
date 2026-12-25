// Lists what builds and installs left on this Mac, and which of it nothing is
// using: `npm run leftovers`. It deletes nothing. It prints the command that
// would, for the owner to approve.
//
// Everything listed is made again by an install or a build. Scratch folders,
// Xcode's archives (crash symbols) and simulators are not listed: those need a
// look first.
import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const DAY_MS = 86_400_000;
/** A checkout nobody touched for this long is idle. A paused session comes back to a newer one. */
const IDLE_DAYS = 2;
const IN_CHECKOUT = ['node_modules', 'native/node_modules', 'native/ios', 'native/build', 'dist'];

const run = (command, args) => {
  try {
    return execFileSync(command, args, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 26 });
  } catch (error) {
    // lsof exits with 1 when it could not read some process, and still lists the rest.
    return error.stdout ?? '';
  }
};
const inside = (file, folder) => file === folder || file.startsWith(`${folder}/`);
const changedAt = (file) => fs.statSync(file, { throwIfNoEntry: false })?.mtimeMs ?? 0;

/**
 * What is there, with why it must stay (`busy`) or null when it can go.
 * `checkouts` are { folder, touched }, `open` the folders programs run in.
 */
export function leftovers({ checkouts, derived, open, now = Date.now() }) {
  const state = new Map();
  for (const { folder, touched } of checkouts) {
    // A checkout inside another (.claude/worktrees) is not a use of the outer one.
    const nested = checkouts.map((one) => one.folder).filter((one) => one !== folder && inside(one, folder));
    const used = open.some((at) => inside(at, folder) && !nested.some((one) => inside(at, one)));
    const days = Math.floor((now - touched) / DAY_MS);
    state.set(folder, used ? 'a program is open in it' : days < IDLE_DAYS ? `worked in ${days < 1 ? 'today' : 'yesterday'}` : null);
  }
  const found = checkouts.flatMap(({ folder }) => IN_CHECKOUT.map((name) => ({ at: path.join(folder, name), busy: state.get(folder) })));
  for (const { at, workspace } of derived) {
    const owner = checkouts.map((one) => one.folder).filter((folder) => inside(workspace, folder)).sort((a, b) => b.length - a.length)[0];
    // Built by a checkout git no longer lists: idle only if that is really gone.
    found.push({ at, busy: owner ? state.get(owner) : fs.existsSync(workspace) ? 'its project still exists' : null });
  }
  return found.filter((one) => fs.existsSync(one.at));
}

function survey() {
  const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const folders = [...run('git', ['-C', repo, 'worktree', 'list', '--porcelain']).matchAll(/^worktree (.+)$/gm)].map((match) => match[1]);
  // The ship's own clone installs from nothing every time.
  folders.push(path.join(os.homedir(), '.hyper-ship/build'));
  const checkouts = folders.filter((folder) => fs.existsSync(path.join(folder, '.git'))).map((folder) => {
    const git = run('git', ['-C', folder, 'rev-parse', '--absolute-git-dir']).trim();
    // git status rewrites the index, so any session at work there shows.
    return { folder, touched: Math.max(...['index', 'HEAD', 'logs/HEAD'].map((name) => changedAt(path.join(git, name)))) };
  });
  const xcode = path.join(os.homedir(), 'Library/Developer/Xcode/DerivedData');
  const derived = (fs.existsSync(xcode) ? fs.readdirSync(xcode) : []).filter((name) => name.startsWith('hyPerNative-')).map((name) => {
    const at = path.join(xcode, name);
    return { at, workspace: run('/usr/libexec/PlistBuddy', ['-c', 'Print :WorkspacePath', path.join(at, 'info.plist')]).trim() || at };
  });
  const open = [...run('lsof', ['-a', '-d', 'cwd', '-u', os.userInfo().username, '-Fn']).matchAll(/^n(.+)$/gm)].map((match) => match[1]);
  return leftovers({ checkouts, derived, open });
}

/** Sizes in MB, four at a time: enough to be quick without holding up the disk. */
async function sized(found) {
  const queue = [...found];
  const work = async () => {
    for (let one = queue.shift(); one; one = queue.shift()) {
      const { at } = one;
      one.mb = await new Promise((done) => execFile('du', ['-skx', at], (_, out) => done(Math.round(parseInt(out, 10) / 1024) || 0)));
    }
  };
  await Promise.all([work(), work(), work(), work()]);
  return found.sort((a, b) => b.mb - a.mb);
}

async function main() {
  const found = await sized(survey());
  const gb = (list) => `${(list.reduce((sum, one) => sum + one.mb, 0) / 1024).toFixed(1)} GB`;
  const show = (list) => list.forEach((one) => console.log(`${String(one.mb).padStart(7)} MB  ${one.at}${one.busy ? `  (${one.busy})` : ''}`));
  const { bavail, bsize } = fs.statfsSync(os.homedir());
  const idle = found.filter((one) => !one.busy);
  const busy = found.filter((one) => one.busy);
  console.log(`${((bavail * bsize) / 2 ** 30).toFixed(1)} GB free\n\nIn use, leave alone: ${gb(busy)}`);
  show(busy);
  console.log(`\nIdle, made again when needed: ${idle.length ? `up to ${gb(idle)}` : 'nothing'}`);
  show(idle);
  if (idle.length) console.log(`\nThe owner decides. Offer this in the final reply; do not run it on the way:\nrm -rf ${idle.map((one) => `'${one.at.replaceAll("'", "'\\''")}'`).join(' ')}`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
