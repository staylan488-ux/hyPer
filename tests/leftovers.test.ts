// `npm run leftovers` names what can be deleted (scripts/leftovers.mjs). Calling
// something idle that a session still needs would cost its owner the work.
import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

type Found = { at: string; busy: string | null };
type From = { checkouts: { folder: string; touched: number }[]; derived: { at: string; workspace: string }[]; open: string[]; now: number };
const script = '../scripts/leftovers.mjs';
const { leftovers } = (await import(/* @vite-ignore */ script)) as { leftovers: (from: From) => Found[] };

const now = Date.UTC(2026, 11, 24);
const daysAgo = (days: number) => now - days * 86_400_000;
let root: string;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'hyper-leftovers-'));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

const make = (path: string) => {
  mkdirSync(join(root, path), { recursive: true });
  return join(root, path);
};
const idle = (from: Partial<From>) =>
  leftovers({ checkouts: [], derived: [], open: [], now, ...from }).filter((one) => !one.busy).map((one) => one.at.slice(root.length + 1));

describe('what builds and installs left behind', () => {
  it('lists only what an install or a build makes again, and only if it is there', () => {
    const folder = make('old');
    for (const name of ['src', '.git', '.env', 'node_modules', 'native/ios', 'native/src']) make(`old/${name}`);
    expect(idle({ checkouts: [{ folder, touched: daysAgo(9) }] })).toEqual(['old/node_modules', 'old/native/ios']);
  });

  it('keeps a checkout touched in the last two days, for a session that is paused', () => {
    make('a/node_modules');
    const at = (days: number) => idle({ checkouts: [{ folder: join(root, 'a'), touched: daysAgo(days) }] });
    expect(at(0)).toEqual([]);
    expect(at(1.9)).toEqual([]);
    expect(at(2)).toEqual(['a/node_modules']);
  });

  it('keeps a checkout a program is open in, however old', () => {
    make('a/node_modules');
    make('ab/node_modules');
    const checkouts = ['a', 'ab'].map((name) => ({ folder: join(root, name), touched: daysAgo(30) }));
    expect(idle({ checkouts, open: [join(root, 'a/native')] })).toEqual(['ab/node_modules']);
  });

  it('does not take a program in an inner checkout for one in the outer', () => {
    make('main/node_modules');
    make('main/.claude/worktrees/x/node_modules');
    const inner = join(root, 'main/.claude/worktrees/x');
    const checkouts = [join(root, 'main'), inner].map((folder) => ({ folder, touched: daysAgo(30) }));
    expect(idle({ checkouts, open: [inner] })).toEqual(['main/node_modules']);
  });

  it('judges an Xcode build folder by the checkout it was built from', () => {
    const [used, old, gone, elsewhere] = ['used', 'old', 'gone', 'elsewhere'].map((name) => make(`derived/${name}`));
    make('elsewhere/ios/App.xcworkspace');
    const checkouts = [
      { folder: join(root, 'busy'), touched: daysAgo(0) },
      { folder: join(root, 'quiet'), touched: daysAgo(5) },
    ];
    const derived = [
      { at: used, workspace: join(root, 'busy/native/ios/App.xcworkspace') },
      { at: old, workspace: join(root, 'quiet/native/ios/App.xcworkspace') },
      { at: gone, workspace: join(root, 'deleted/native/ios/App.xcworkspace') },
      { at: elsewhere, workspace: join(root, 'elsewhere/ios/App.xcworkspace') },
    ];
    expect(idle({ checkouts, derived })).toEqual(['derived/old', 'derived/gone']);
  });

  it('never deletes anything itself', () => {
    const text = readFileSync(new URL('../scripts/leftovers.mjs', import.meta.url), 'utf8');
    expect(text).not.toMatch(/\brm(?:dir)?(?:Sync)?\(|unlink|'rm'/);
  });
});
