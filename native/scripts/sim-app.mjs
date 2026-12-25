// Puts the current Debug app on a simulator, building it only when needed:
//   node native/scripts/sim-app.mjs <simulator-udid> [--fresh]
//
// An app any checkout on this Mac already built is reused when everything
// compiled into it is the same, which takes seconds. A new worktree used to
// compile the same 620 files again, four to five minutes with the Mac at full
// load. The JavaScript is not part of it: a Debug app loads that from Metro.
//
// Otherwise it generates ios/ again if the app config, the widgets or a package
// changed, compiles what is left at low priority, and keeps the result.
// --fresh ignores the kept apps. They are in
// ~/Library/Caches/hyper-simulator-apps and are safe to delete.
//
// Phone builds (build-phone.sh) and ships never use this.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export const native = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
export const kept = path.join(os.homedir(), 'Library/Caches/hyper-simulator-apps');
/** Each app is about 170 MB. */
const KEEP = 3;
const digest = (value) => createHash('sha1').update(JSON.stringify(value)).digest('hex');

/** Compiled into the app or its widgets by plugins/withHyperWidgets.js, and missed by Expo's fingerprint. */
export function widgetSources(root = native) {
  const shared = fs.readdirSync(path.join(root, 'modules')).map((name) => `modules/${name}/shared`);
  return ['targets/widgets', ...shared]
    .filter((folder) => fs.existsSync(path.join(root, folder)))
    .map((filePath) => ({ type: 'dir', filePath, reasons: ['hyperWidgets'] }));
}

/**
 * `app` names everything compiled into the app. `project` names what the
 * generated ios/ folder came from: a module's own Swift is compiled where it
 * lies, so an edit there needs a build but not a new project, unless the
 * widgets plugin copies that file into ios/. `files` are the module files by
 * name, `copied` the copied ones with their contents. `config` is the app
 * config's own text: Expo leaves its version out, and About shows it.
 */
export function names(sources, { xcode, config, files, copied }) {
  const inPlace = (source) => /^modules\/[^/]+\/ios$/.test(source.filePath ?? '');
  // Expo lists the generated ios/ (without contents) once it exists, which would
  // keep a new checkout from ever matching one that has built.
  const essence = (list) => list.filter((source) => source.filePath !== 'ios').map(({ type, filePath, id, hash }) => [type, filePath ?? id, hash]).sort();
  return {
    app: digest([essence(sources), xcode, config]),
    project: digest([essence(sources.filter((source) => !inPlace(source))), config, files, copied]),
  };
}

async function current() {
  const require = createRequire(path.join(native, 'package.json'));
  const { createFingerprintAsync } = require('@expo/fingerprint');
  const { sources } = await createFingerprintAsync(native, { platforms: ['ios'], extraSources: widgetSources(), silent: true });
  // A module's file joins the project by name, when pods are installed.
  const files = fs.readdirSync(path.join(native, 'modules'), { recursive: true }).map(String).filter((file) => file.includes('/ios/')).sort();
  const read = (file) => [file, fs.readFileSync(path.join(native, file), 'base64')];
  return names(sources, {
    xcode: execFileSync('xcodebuild', ['-version'], { encoding: 'utf8' }),
    config: ['app.json', 'app.config.js'].map(read),
    files,
    copied: require('./plugins/withHyperWidgets.js').copiedFiles.map(read),
  });
}

/**
 * Whether React Native, Hermes and Expo's prebuilt modules are all the Debug
 * ones. A phone build leaves the Release ones in place and a pod install by hand
 * removes the markers; a Debug app built on either may not link or launch.
 */
export function debugFrameworks(pods) {
  const modules = fs.readdirSync(pods).filter((name) => fs.existsSync(path.join(pods, name, 'artifacts'))).map((name) => `${name}/artifacts`);
  return ['React-Core-prebuilt', 'hermes-engine', ...modules].every((folder) => {
    const marker = path.join(pods, folder, '.last_build_configuration');
    return fs.existsSync(marker) && fs.readFileSync(marker, 'utf8').trim().toLowerCase() === 'debug';
  });
}

export function find(app, folder = kept) {
  const found = path.join(folder, `${app}.app`);
  if (!fs.existsSync(path.join(found, 'Info.plist'))) return null;
  fs.utimesSync(found, new Date(), new Date());
  return found;
}

export function keep(app, built, folder = kept) {
  const target = path.join(folder, `${app}.app`);
  const partial = `${target}.${process.pid}.partial`;
  fs.mkdirSync(folder, { recursive: true });
  try {
    // Copied and then renamed, so another checkout never finds half an app.
    fs.cpSync(built, partial, { recursive: true, verbatimSymlinks: true, mode: fs.constants.COPYFILE_FICLONE });
    fs.rmSync(target, { recursive: true, force: true });
    fs.renameSync(partial, target);
    fs.utimesSync(target, new Date(), new Date());
  } finally {
    fs.rmSync(partial, { recursive: true, force: true });
  }
  const apps = fs.readdirSync(folder).filter((name) => name.endsWith('.app')).map((name) => path.join(folder, name));
  apps.sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs);
  for (const old of apps.slice(KEEP)) fs.rmSync(old, { recursive: true, force: true });
}

async function main([udid, ...flags]) {
  if (!udid || udid.startsWith('-')) throw new Error('usage: node native/scripts/sim-app.mjs <simulator-udid> [--fresh]');
  if (process.env.HYPER_APP === 'release') throw new Error('The released app is built by build-phone.sh or a ship, not for the simulator.');
  const env = { ...process.env, LANG: 'en_US.UTF-8', LC_ALL: 'en_US.UTF-8' };
  const run = (command, args, cwd = native) => execFileSync(command, args, { cwd, env, stdio: 'inherit' });
  const install = (app) => run('xcrun', ['simctl', 'install', udid, app]);
  const now = await current();

  const reused = flags.includes('--fresh') ? null : find(now.app);
  if (reused) {
    install(reused);
    console.log(`Reused ${reused}: nothing native changed since it was built.`);
    return;
  }

  const ios = path.join(native, 'ios');
  const record = path.join(ios, '.hyper-project');
  if (!fs.existsSync(record) || fs.readFileSync(record, 'utf8') !== now.project) {
    console.log('Generating ios/ (the app config, widgets or packages changed, or it was not made here)...');
    run('npx', ['expo', 'prebuild', '--platform', 'ios', '--clean', '--no-install']);
    run('pod', ['install'], ios);
    fs.writeFileSync(record, now.project);
  }
  if (!debugFrameworks(path.join(ios, 'Pods'))) run(path.join(native, 'scripts/use-rn-core.sh'), ['Debug']);
  const log = path.join(ios, 'sim-app.log');
  const settings = ['-workspace', 'hyPerNative.xcworkspace', '-scheme', 'hyPerNative', '-configuration', 'Debug', '-destination', `id=${udid}`, 'COMPILER_INDEX_STORE_ENABLE=NO'];
  console.log(`Building (log: ${log})...`);
  const out = fs.openSync(log, 'w');
  try {
    // At low priority the build takes as long and leaves the Mac usable.
    execFileSync('nice', ['-n', '10', 'xcodebuild', ...settings, 'build'], { cwd: ios, env: { ...env, RCT_NO_LAUNCH_PACKAGER: 'true' }, stdio: ['ignore', out, out] });
  } catch {
    const errors = fs.readFileSync(log, 'utf8').split('\n').filter((line) => /error:/.test(line));
    throw new Error(`Build failed; see ${log}.\n${[...new Set(errors)].slice(0, 20).join('\n')}`);
  } finally {
    fs.closeSync(out);
  }
  const shown = execFileSync('xcodebuild', [...settings, '-showBuildSettings', '-json'], { cwd: ios, env, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], maxBuffer: 1 << 28 });
  const { buildSettings } = JSON.parse(shown).find((entry) => entry.target === 'hyPerNative');
  const built = path.join(buildSettings.TARGET_BUILD_DIR, buildSettings.FULL_PRODUCT_NAME);
  // Files edited while it compiled may or may not be in it: install it, but don't keep it.
  if ((await current()).app === now.app) keep(now.app, built);
  install(built);
  console.log(`Built and installed ${built}.`);
}

if (process.argv[1] && fs.realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(error.message);
    process.exit(1);
  });
}
