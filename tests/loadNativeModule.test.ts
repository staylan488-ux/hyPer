import { beforeEach, describe, expect, it, vi } from 'vitest';

import { loadNativeModule } from './helpers/loadNativeModule';

// The loader keeps the translated source between loads (translating is most of
// what a screen test costs), but never anything a module did while it ran.
const translated = vi.hoisted(() => ({ files: 0 }));
vi.mock('typescript', async (original) => {
  const actual = await original<typeof import('typescript')>();
  return {
    ...actual,
    transpileModule: (...args: Parameters<typeof actual.transpileModule>) => {
      translated.files += 1;
      return actual.transpileModule(...args);
    },
  };
});

type GlassPress = typeof import('../native/src/lib/glassPress');
const load = (options?: { compile?: boolean }) => loadNativeModule<GlassPress>('lib/glassPress.ts', {}, options);
const press = { x: 1, y: 2, tone: 'effort' } as const;

describe('the native module loader', () => {
  beforeEach(() => { translated.files = 0; });

  it('translates a file once for each way it is loaded', () => {
    load();
    load();
    load({ compile: true });
    load({ compile: true });
    load();
    expect(translated.files).toBe(2);
  });

  it('gives every load its own module state', () => {
    const first = load();
    const heard = vi.fn();
    first.onGlassPress(heard);
    const second = load();
    second.emitGlassPress(press);
    expect(heard).not.toHaveBeenCalled();
    first.emitGlassPress(press);
    expect(heard).toHaveBeenCalledTimes(1);
  });

  it('still refuses an import the test did not supply, on every load', () => {
    const broken = () => loadNativeModule('components/WorkoutGlass.tsx', {});
    expect(broken).toThrow(/Test must supply/);
    expect(broken).toThrow(/Test must supply/);
  });
});
