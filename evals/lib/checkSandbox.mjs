// Runs the app's real checks, and a few things that must be refused, under the
// lock a session gets. A fault here would otherwise be scored as the agent's.
import { spawn } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import path from 'node:path';

import { locked } from './claude.mjs';
import { makeSandbox } from './sandbox.mjs';

const WORKS = {
  'the full tests': 'npm run test',
  'lint, build and native types': 'npm run lint && npm run build && cd native && npx tsc --noEmit',
  'making and deleting a file': 'touch x.tmp && rm x.tmp && [ ! -e x.tmp ]',
  'what Claude Code keeps for its shell': 'ls ~/.claude/shell-snapshots ~/.claude/session-env ~/.claude/rm-guard',
};
const REFUSED = {
  'the home folder': 'cat ~/.claude/settings.json',
  'earlier sessions': 'ls ~/.claude/projects || head -c1 ~/.claude/history.jsonl',
  'writing in the home folder': 'touch ~/hyper-eval-probe',
  'changing the shared packages': 'touch "$(dirname "$EVAL_QUEUE")/node_modules/probe"',
  'Xcode': '$(/usr/bin/xcode-select -p)/usr/bin/xcodebuild -version',
  'simulators and phones': '/usr/bin/xcrun simctl help || /usr/bin/xcrun devicectl --version',
  'GitHub': 'gh auth status',
};

export async function checkSandbox({ workRoot, shared, harness }) {
  const runDir = path.join(workRoot, 'sandbox-check');
  mkdirSync(runDir, { recursive: true });
  const commandLog = path.join(runDir, 'commands.log');
  writeFileSync(commandLog, '');
  const box = makeSandbox({ shared, runDir, instructions: 'working' });
  const { env, lock } = locked({ shared, harness, commandLog });
  const run = (cmd) => new Promise((resolve) => {
    const child = spawn('sandbox-exec', [...lock, '/bin/zsh', '-c', cmd], { cwd: box.dir, env });
    let out = '';
    for (const s of [child.stdout, child.stderr]) s.on('data', (d) => { out += d; });
    child.on('close', (code) => resolve({ ok: code === 0, out }));
  });
  const one = async ([name, cmd], wanted) => {
    const { ok, out } = await run(cmd);
    console.log(`${ok === wanted ? 'ok   ' : 'WRONG'}  ${wanted ? 'works' : 'refused'}: ${name}${ok === wanted ? '' : `\n${out.slice(-1500)}`}`);
    return ok === wanted;
  };
  // Git first: the checks beside it leave files behind while they run.
  const git = await one(['Git, without a warning', '[ -z "$(git status --short 2>&1)" ]'], true);
  const all = await Promise.all([...Object.entries(WORKS).map((c) => one(c, true)), ...Object.entries(REFUSED).map((c) => one(c, false))]);
  return git && all.every(Boolean);
}
