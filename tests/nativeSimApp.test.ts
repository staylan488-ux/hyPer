// A simulator app built in one checkout is reused in another only when
// everything compiled into it is the same (native/scripts/sim-app.mjs).
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Source = { type: string; filePath?: string; id?: string; hash: string | null };
type Script = {
  native: string;
  widgetSources: (root?: string) => { type: string; filePath: string }[];
  names: (sources: Source[], from: { xcode: string; config: string[]; files: string[]; copied: string[][] }) => { app: string; project: string };
  debugFrameworks: (pods: string) => boolean;
  find: (app: string, folder: string) => string | null;
  keep: (app: string, built: string, folder: string) => void;
};
const path = '../native/scripts/sim-app.mjs';
const { native, widgetSources, names, debugFrameworks, find, keep } = (await import(/* @vite-ignore */ path)) as Script;
const { copiedFiles } = createRequire(import.meta.url)('../native/plugins/withHyperWidgets.js') as { copiedFiles: string[] };

let work: string, folder: string;
beforeEach(() => {
  work = mkdtempSync(join(tmpdir(), 'hyper-sim-app-'));
  folder = join(work, 'kept');
});
afterEach(() => rmSync(work, { recursive: true, force: true }));

function built(name: string) {
  const app = join(work, `${name}.app`);
  mkdirSync(app, { recursive: true });
  writeFileSync(join(app, 'Info.plist'), name);
  return app;
}

describe('kept simulator apps', () => {
  it('hands back the app that was built, and nothing for another', () => {
    expect(find('a', folder)).toBeNull();
    keep('a', built('one'), folder);
    expect(readFileSync(join(find('a', folder)!, 'Info.plist'), 'utf8')).toBe('one');
    expect(find('b', folder)).toBeNull();
  });

  it('never hands back half an app', () => {
    mkdirSync(join(folder, 'a.app'), { recursive: true });
    expect(find('a', folder)).toBeNull();
    expect(() => keep('b', join(work, 'missing.app'), folder)).toThrow();
    expect(readdirSync(folder)).toEqual(['a.app']);
  });

  it('keeps the three used last', () => {
    for (const [index, app] of ['a', 'b', 'c'].entries()) {
      keep(app, built(app), folder);
      utimesSync(join(folder, `${app}.app`), 1000 + index, 1000 + index);
    }
    find('a', folder);
    keep('d', built('d'), folder);
    expect(readdirSync(folder).sort()).toEqual(['a.app', 'c.app', 'd.app']);
  });
});

describe('the frameworks a build links', () => {
  const folders = ['React-Core-prebuilt', 'hermes-engine', 'ExpoCamera/artifacts'];
  const mark = (at: string, configuration: string) => writeFileSync(join(work, at, '.last_build_configuration'), `${configuration}\n`);
  beforeEach(() => {
    for (const at of folders) mkdirSync(join(work, at), { recursive: true });
    mark(folders[0], 'Debug');
    mark(folders[1], 'Debug');
    mark(folders[2], 'debug');
  });

  it('are left alone when all of them are the Debug ones', () => {
    expect(debugFrameworks(work)).toBe(true);
  });

  it('are swapped after a phone build or a pod install by hand', () => {
    for (const at of folders) {
      mark(at, 'release');
      expect(debugFrameworks(work), at).toBe(false);
      rmSync(join(work, at, '.last_build_configuration'));
      expect(debugFrameworks(work), at).toBe(false);
      mark(at, 'debug');
    }
    expect(debugFrameworks(work)).toBe(true);
  });
});

describe('what a build came from', () => {
  const sources: Source[] = [
    { type: 'contents', id: 'expoConfig', hash: '1' },
    { type: 'dir', filePath: 'modules/hyper-run/ios', hash: '2' },
    { type: 'dir', filePath: 'targets/widgets', hash: '3' },
  ];
  const from = {
    xcode: 'Xcode 26.6',
    config: ['version 2.1.0'],
    files: ['hyper-run/ios/RunRecorder.swift'],
    copied: [['modules/hyper-run/ios/RunActivityAttributes.swift', 'x']],
  };
  const base = names(sources, from);
  const changed = (index: number) => sources.map((source, at) => (at === index ? { ...source, hash: 'new' } : source));

  it('is the same whatever order the sources come in', () => {
    expect(names([...sources].reverse(), from)).toEqual(base);
  });

  it('is the same before and after a checkout has generated ios/', () => {
    expect(names([...sources, { type: 'dir', filePath: 'ios', hash: null }], from)).toEqual(base);
  });

  it('needs a build but no new project for an edit to a module, and both for config or widgets', () => {
    const edited = names(changed(1), from);
    expect(edited.app).not.toBe(base.app);
    expect(edited.project).toBe(base.project);
    for (const index of [0, 2]) {
      const next = names(changed(index), from);
      expect(next.app).not.toBe(base.app);
      expect(next.project).not.toBe(base.project);
    }
  });

  it('needs a new project for a file added to a module, or an edit to one the widgets plugin copies', () => {
    expect(names(sources, { ...from, files: [...from.files, 'hyper-run/ios/New.swift'] }).project).not.toBe(base.project);
    expect(names(sources, { ...from, copied: [[from.copied[0][0], 'y']] }).project).not.toBe(base.project);
  });

  it('needs a build after an Xcode update, and for a new version number, which About shows', () => {
    expect(names(sources, { ...from, xcode: 'Xcode 26.7' }).app).not.toBe(base.app);
    const next = names(sources, { ...from, config: ['version 2.1.1'] });
    expect(next.app).not.toBe(base.app);
    expect(next.project).not.toBe(base.project);
  });

  it('sees every file the widgets plugin compiles into the app', () => {
    const seen = widgetSources().map((source) => source.filePath);
    expect(seen).toContain('targets/widgets');
    const config = readFileSync(join(native, 'app.json'), 'utf8');
    expect(copiedFiles.length).toBeGreaterThan(8);
    for (const file of copiedFiles) {
      expect(existsSync(join(native, file)), file).toBe(true);
      // Expo's own fingerprint covers each module's ios folder and the fonts in app.json.
      const covered = /^modules\/[^/]+\/ios\//.test(file) || config.includes(file) || seen.some((one) => file.startsWith(`${one}/`));
      expect(covered, `${file} is not part of the fingerprint`).toBe(true);
    }
  });
});
