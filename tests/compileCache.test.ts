// native/scripts/compile-cache.sh decides whether a ship may keep what Xcode
// compiles. df is a stand-in, so the real disk plays no part.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, expect, it } from 'vitest';

const native = fileURLToPath(new URL('../native', import.meta.url));
let home: string;
const ask = (freeGb: number) => {
  const result = spawnSync('/bin/bash', [path.join(native, 'scripts/compile-cache.sh')], {
    env: { HOME: home, PATH: `${path.join(home, 'bin')}:/usr/bin:/bin`, FREE_KB: String(freeGb * 1048576) },
    encoding: 'utf8',
  });
  expect(result.status, result.stderr).toBe(0);
  return result.stdout.trim();
};

beforeEach(() => {
  home = fs.mkdtempSync(path.join(os.tmpdir(), 'hyper-compile-cache-'));
  fs.mkdirSync(path.join(home, 'bin'));
  fs.writeFileSync(path.join(home, 'bin/df'), '#!/bin/bash\nprintf "Filesystem 1024-blocks Used Available Capacity Mounted\\n/dev/disk1 1 1 %s 1%% /\\n" "$FREE_KB"\n', { mode: 0o755 });
});
afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

it('starts keeping compiled parts only with room for them', () => {
  expect(ask(7)).toBe('');
  expect(ask(8)).toBe(path.join(native, 'fastlane/compile-cache.xcconfig'));
});

it('goes on using parts it already keeps when the disk is fuller', () => {
  fs.mkdirSync(path.join(home, '.hyper-ship/xcode-cache'), { recursive: true });
  expect(ask(5)).toBe(path.join(native, 'fastlane/compile-cache.xcconfig'));
});

it('keeps them outside the build clone and under a size limit', () => {
  const settings = fs.readFileSync(path.join(native, 'fastlane/compile-cache.xcconfig'), 'utf8');
  expect(settings).toContain('COMPILATION_CACHE_CAS_PATH = $(HOME)/.hyper-ship/xcode-cache\n');
  expect(settings).toContain('COMPILATION_CACHE_LIMIT_SIZE = 4G\n');
});
