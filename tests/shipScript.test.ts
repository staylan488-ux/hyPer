// scripts/ship.sh with every tool it calls replaced by a stand-in: nothing is
// installed, built or uploaded.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const source = fileURLToPath(new URL('../scripts/ship.sh', import.meta.url));
const JSI = 'native/node_modules/expo-modules-jsi/apple';
let home: string;
let clone: string;

const write = (file: string, contents: string, mode = 0o644) => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, contents, { mode });
};
const tool = (name: string, body: string) => write(path.join(home, 'bin', name), `#!/bin/bash\nset -eu\n${body}\n`, 0o755);
const events = () => fs.readFileSync(path.join(home, 'events'), 'utf8').trim().split('\n').filter(Boolean);

function ship(env: NodeJS.ProcessEnv = {}) {
  const result = spawnSync('/bin/bash', [source], {
    cwd: home,
    // HYPER_SHIP_FROM_MAIN: already running main's own copy, so no fetch.
    env: { HOME: home, TEST_ROOT: home, PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, HYPER_SHIP_FROM_MAIN: '1', FREE_KB: String(20 * 1048576), ...env },
    encoding: 'utf8',
    timeout: 20_000,
  });
  expect(result.error).toBeUndefined();
  return { status: result.status, output: result.stdout + result.stderr };
}

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-ship-'));
  clone = path.join(home, '.hyper-ship/build');
  fs.mkdirSync(path.join(clone, '.git'), { recursive: true });
  fs.mkdirSync(path.join(clone, 'native'), { recursive: true });
  write(path.join(home, 'events'), '');
  write(path.join(home, '.hyper-ship/config.env'), '');
  write(path.join(clone, '.env'), 'VITE_SUPABASE_URL=https://example.invalid\nVITE_SUPABASE_ANON_KEY=test\n');
  tool('git', 'echo abc1234');
  tool('df', 'printf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/disk1 1 1 %s 1%% /\\n" "$FREE_KB"');
  // Like npm ci: node_modules is removed and unpacked again, without what a build left in it.
  tool('npm', `echo "npm $* in $(basename "$PWD")" >> "$TEST_ROOT/events"
if [ "$1" = ci ]; then
  rm -rf node_modules
  [ "\${NPM_FAILS:-}" != "$(basename "$PWD")" ] || exit 9
  mkdir -p node_modules
  [ "$(basename "$PWD")" != native ] || mkdir -p node_modules/expo-modules-jsi/apple/Sources
fi`);
  tool('npx', 'echo "npx $*" >> "$TEST_ROOT/events"');
  tool('fastlane', `echo "fastlane $*" >> "$TEST_ROOT/events"
[ ! -f "$PWD/node_modules/expo-modules-jsi/apple/Products/built" ] || echo "jsi $(cat "$PWD/node_modules/expo-modules-jsi/apple/Products/built")" >> "$TEST_ROOT/events"`);
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

describe('ship.sh', () => {
  it('stops before any work when the Mac is nearly out of disk', () => {
    const { status, output } = ship({ FREE_KB: String(5 * 1048576) });
    expect(status).toBe(1);
    expect(output).toContain('only 5 GB free');
    expect(events()).toEqual([]);
  });

  it('lets the owner lower the limit for one ship', () => {
    expect(ship({ FREE_KB: String(5 * 1048576), HYPER_SHIP_MIN_FREE_GB: '4' }).status).toBe(0);
    expect(events()).toContain('fastlane beta');
  });

  it('installs, tests, lints and type-checks before the build, the first time too', () => {
    const { status } = ship();
    expect(status).toBe(0);
    expect(events()).toEqual([
      'npm ci --no-audit --no-fund in build',
      'npm ci --no-audit --no-fund in native',
      'npm run test in build',
      'npx eslint .',
      'npx tsc --noEmit',
      'fastlane beta',
    ]);
  });

  it("hands the last ship's compiled framework back after a clean install", () => {
    write(path.join(clone, JSI, 'Products/built'), 'last ship');
    write(path.join(clone, JSI, 'left-over'), 'gone after npm ci');
    expect(ship().status).toBe(0);
    expect(events().at(-1)).toBe('jsi last ship');
    expect(fs.existsSync(path.join(clone, JSI, 'left-over'))).toBe(false);
    expect(fs.existsSync(path.join(clone, '.git/hyper-ship-jsi'))).toBe(false);
  });

  it('still stops at a failed install, and forgets the framework it had set aside', () => {
    write(path.join(clone, JSI, 'Products/built'), 'last ship');
    expect(ship({ NPM_FAILS: 'native' }).status).toBe(9);
    expect(events()).not.toContain('fastlane beta');
    expect(ship().status).toBe(0);
    expect(events().at(-1)).toBe('fastlane beta');
  });
});
