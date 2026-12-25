// use-rn-core.sh puts React Native's Debug or Release frameworks in place, and
// leaves them alone only when it put the same ones there and nothing has
// touched them since. React Native's and Expo's own swap scripts are stand-ins.
import { execFileSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';

let native: string;
const pods = (...parts: string[]) => join(native, 'ios/Pods', ...parts);
const markers = ['React-Core-prebuilt', 'hermes-engine', 'ExpoCamera/artifacts'].map((folder) => `${folder}/.last_build_configuration`);
const swaps = () => readFileSync(join(native, 'swaps'), 'utf8').trim().split('\n').filter(Boolean);
const run = (config: string) => {
  writeFileSync(join(native, 'swaps'), '');
  execFileSync(join(native, 'scripts/use-rn-core.sh'), [config], { stdio: 'pipe' });
  return swaps();
};
const write = (file: string, text: string) => {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, text);
};
/** Notes its configuration and writes its marker, as the real one does. */
const swapper = (marker: string) => `
const fs = require('fs'), args = process.argv, config = args[args.indexOf('-c') + 1];
fs.appendFileSync(${JSON.stringify(join(native, 'swaps'))}, ${JSON.stringify(marker.split('/')[0])} + ' ' + config + '\\n');
fs.writeFileSync(${JSON.stringify(pods(marker))}, config);`;

beforeEach(() => {
  native = mkdtempSync(join(tmpdir(), 'hyper-rn-core-'));
  mkdirSync(join(native, 'scripts'));
  cpSync(join(import.meta.dirname, '../native/scripts/use-rn-core.sh'), join(native, 'scripts/use-rn-core.sh'));
  const rn = join(native, 'node_modules/react-native');
  write(join(rn, 'package.json'), '{"version":"0.88.0"}');
  const plist = pods('React-Core-prebuilt/React.xcframework/Info.plist');
  write(join(rn, 'scripts/replace-rncore-version.js'), `${swapper(markers[0])}\nfs.writeFileSync(${JSON.stringify(plist)}, '');`);
  write(join(rn, 'sdks/hermes-engine/utils/replace_hermes_version.js'), swapper(markers[1]));
  write(join(native, 'node_modules/expo-modules-autolinking/scripts/ios/replace-xcframework.js'), swapper(markers[2]));
  for (const config of ['debug', 'release']) {
    write(pods(`hermes-engine-artifacts/hermes-ios-250829098.0.10-${config}.tar.gz`), '');
    write(pods(`ExpoCamera/artifacts/ExpoCamera-${config}.tar.gz`), '');
  }
  write(plist, '');
  write(pods('hermes-engine/destroot/bin'), '');
  write(pods('ExpoCamera/ExpoCamera.xcframework/Info.plist'), '');
});
afterEach(() => rmSync(native, { recursive: true, force: true }));

const all = (config: string) => [`React-Core-prebuilt ${config}`, `hermes-engine ${config}`, `ExpoCamera ${config.toLowerCase()}`];

it('swaps the first time, then leaves the same frameworks and their dates alone', () => {
  expect(run('Release')).toEqual(all('Release'));
  const plist = pods('React-Core-prebuilt/React.xcframework/Info.plist');
  utimesSync(plist, 1000, 1000);
  expect(run('Release')).toEqual([]);
  expect(statSync(plist).mtimeMs).toBe(1_000_000);
});

it('swaps for the other configuration, and back', () => {
  run('Release');
  expect(run('Debug')).toEqual(all('Debug'));
  expect(run('Release')).toEqual(all('Release'));
});

it.each(markers)('swaps after a pod install removed %s, or a build rewrote it', (marker) => {
  run('Release');
  rmSync(pods(marker));
  expect(run('Release')).toEqual(all('Release'));
  // Debug and back to Release inside builds: the same words with a new date.
  utimesSync(pods(marker), 2000, 2000);
  expect(run('Release')).toEqual(all('Release'));
  expect(run('Release')).toEqual([]);
});

it('swaps after a React Native or Hermes update, or when a framework is gone', () => {
  run('Release');
  write(join(native, 'node_modules/react-native/package.json'), '{"version":"0.88.1"}');
  expect(run('Release')).toEqual(all('Release'));
  rmSync(pods('React-Core-prebuilt/React.xcframework/Info.plist'));
  expect(run('Release')).toEqual(all('Release'));
});
