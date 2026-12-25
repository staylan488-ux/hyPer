// scripts/checks-passed.sh decides whether a ship may skip its own tests, and
// scripts/ship.sh acts on it. gh and every other tool here is a stand-in:
// nothing is installed, built or uploaded.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const scripts = fileURLToPath(new URL('../scripts/', import.meta.url));
const COMMIT = 'a'.repeat(40);
let home: string;

const write = (file: string, contents: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode });
};
const tool = (name: string, body: string) => write(path.join(home, 'bin', name), `#!/bin/bash\nset -eu\n${body}\n`, 0o755);
const events = () => fs.readFileSync(path.join(home, 'events'), 'utf8').trim().split('\n').filter(Boolean);
/** What gh prints on each call in turn; the last one repeats. */
const github = (...answers: string[]) => {
  write(path.join(home, 'answers'), `${answers.join('\n')}\n`);
  tool('gh', `echo "gh $*" >> "$TEST_ROOT/asked"
n=$(wc -l < "$TEST_ROOT/asked"); all=$(wc -l < "$TEST_ROOT/answers")
[ "$n" -le "$all" ] || n=$all
sed -n "$((n))p" "$TEST_ROOT/answers"`);
};
const run = (file: string, args: string[] = []) => {
  const result = spawnSync('/bin/bash', [file, ...args], {
    cwd: home,
    // HYPER_SHIP_FROM_MAIN: already running main's own copy, so no fetch.
    env: { HOME: home, TEST_ROOT: home, PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, HYPER_SHIP_FROM_MAIN: '1', CHECKS_WAIT_SECONDS: '0' },
    encoding: 'utf8',
    timeout: 14_000,
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, output: result.stdout + result.stderr };
};
const passed = (commit = COMMIT) => run(path.join(scripts, 'checks-passed.sh'), [commit]);

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-checks-passed-'));
  write(path.join(home, 'events'), '');
  // A real gh in /usr/bin must never be reached from a test.
  tool('gh', 'exit 1');
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('checks-passed.sh', () => {
  it('says yes only to a green run of this commit, pushed to main', () => {
    github(`${COMMIT} completed success`);
    expect(passed().status).toBe(0);
    const asked = fs.readFileSync(path.join(home, 'asked'), 'utf8');
    expect(asked).toContain(`--workflow checks.yml --commit ${COMMIT} --branch main --event push`);
  });

  it('waits for a run that has not finished', () => {
    github(`${COMMIT} queued `, `${COMMIT} in_progress `, `${COMMIT} completed success`);
    expect(passed().status).toBe(0);
  });

  it.each([
    ['a failed run', `${COMMIT} completed failure`],
    ['a cancelled run', `${COMMIT} completed cancelled`],
    ['no run', ''],
    ['a run of another commit', `${'b'.repeat(40)} completed success`],
    ['a run that never finishes', `${COMMIT} in_progress `],
  ])('says no to %s', (_, answer) => {
    github(answer);
    expect(passed().status).toBe(1);
  });

  it('says no when gh fails, and to a shortened commit id', () => {
    expect(passed().status).toBe(1);
    github(`${COMMIT} completed success`);
    expect(passed('aaaaaaa').status).toBe(1);
  });
});

describe('ship.sh', () => {
  const clone = () => path.join(home, '.hyper-ship/build');
  const ship = () => run(path.join(scripts, 'ship.sh'));

  beforeEach(() => {
    write(path.join(home, '.hyper-ship/config.env'), '');
    write(path.join(clone(), '.env'), 'VITE_SUPABASE_URL=https://example.invalid\nVITE_SUPABASE_ANON_KEY=test\n');
    write(path.join(clone(), 'scripts/checks-passed.sh'), fs.readFileSync(path.join(scripts, 'checks-passed.sh'), 'utf8'));
    fs.mkdirSync(path.join(clone(), '.git'));
    fs.mkdirSync(path.join(clone(), 'native'));
    // Plenty of space, for a ship that checks it.
    tool('df', 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/disk1 1 1 99999999 1%% /\\n"');
    tool('git', `[ "$*" = "rev-parse HEAD" ] && echo ${COMMIT} || echo aaaaaaa`);
    tool('npm', '[ "$1" = ci ] || echo "npm $*" >> "$TEST_ROOT/events"');
    tool('npx', 'echo "npx $*" >> "$TEST_ROOT/events"\n[ ! -e "$TEST_ROOT/npx-fails" ]');
    tool('fastlane', 'echo "fastlane $*" >> "$TEST_ROOT/events"');
  });

  it("takes GitHub's result and runs only the test that needs a Mac", () => {
    github(`${COMMIT} completed success`);
    expect(ship().status).toBe(0);
    expect(events()).toEqual(['npx vitest run tests/nativeLaunchMailbox.test.ts', 'fastlane beta']);
  });

  it('runs everything itself when GitHub cannot vouch for the commit', () => {
    github(`${COMMIT} completed failure`);
    expect(ship().status).toBe(0);
    expect(events()).toEqual(['npm run test', 'npx eslint .', 'npx tsc --noEmit', 'fastlane beta']);
  });

  it.each([`${COMMIT} completed success`, ''])('never builds after a failed check of its own (GitHub: "%s")', (answer) => {
    github(answer);
    write(path.join(home, 'npx-fails'), '');
    expect(ship().status).not.toBe(0);
    expect(events()).not.toContain('fastlane beta');
  });
});
