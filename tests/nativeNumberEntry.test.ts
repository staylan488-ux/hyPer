// @vitest-environment happy-dom
import { act, createElement, useLayoutEffect, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { scrubNumber, scrubTicks } from '../native/src/lib/numberEntry';
import { loadNativeModule } from './helpers/loadNativeModule';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

describe('adjusting a workout figure', () => {
  it('ignores tap drift, then steps equally in either direction', () => {
    expect([-54, -33, -12, -11, 0, 11, 12, 33, 54].map(scrubTicks)).toEqual([-3, -2, -1, 0, 0, 0, 1, 2, 3]);
    expect(scrubNumber('80', 3, 2.5)).toBe('87.5');
    expect(scrubNumber('8', -1, 1)).toBe('7');
    expect(scrubNumber('10,5', 2, 0.1)).toBe('10,7');
    expect(scrubNumber('2.5', -5, 2.5)).toBe('0');
  });

  it('can return to the exact original and cannot repair a malformed number by accident', () => {
    for (const value of ['', '80.0', '0', '12,50']) expect(scrubNumber(value, 0, 5)).toBe(value);
    expect(scrubNumber('', 1, 1)).toBe('1');
    expect(scrubNumber('', -1, 1)).toBe('');
    expect(scrubNumber('1,2.3', 1, 2.5)).toBe('1,2.3');
    expect(scrubNumber('8', 1, NaN)).toBe('8');
    expect(scrubNumber('999990', 3, 5)).toBe('999995');
  });
});

type Input = {
  value: string;
  keyboardType: string;
  onChangeText: (next: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onKeyPress: (event: { nativeEvent: { key: string } }) => void;
  placeholder?: string;
  caretHidden?: boolean;
  selectTextOnFocus?: boolean;
};

let root: Root | undefined;
async function mount({ adaptive = true, reader = false, keyboardType = 'decimal-pad' } = {}) {
  const { useNumberEntry } = loadNativeModule<{
    useNumberEntry: (input: Input) => { focused: boolean; props: Partial<Input> };
  }>('components/useNumberEntry.ts', {
    '~/lib/accessibility': { useScreenReader: () => reader },
    '~/lib/adaptive': { adaptive },
    '~/theme/blanc': { useBlanc: () => ({ ink: '#000' }) },
  }, { compile: true });
  let field: Input;
  const changed = vi.fn();
  const focus = vi.fn();
  const blur = vi.fn();
  const key = vi.fn();
  function Editor() {
    const [value, setValue] = useState('82.5');
    const original = {
      value, keyboardType, onFocus: focus, onBlur: blur, onKeyPress: key,
      selectTextOnFocus: true,
      onChangeText: (text: string) => { changed(text); setValue(text); },
    };
    const entry = useNumberEntry(original);
    useLayoutEffect(() => { field = { ...original, ...entry.props }; });
    return null;
  }
  root = createRoot(document.createElement('div'));
  await act(async () => root?.render(createElement(Editor)));
  return { input: () => field, changed, focus, blur, key };
}

afterEach(async () => {
  await act(async () => root?.unmount());
  root = undefined;
});

describe('native number entry', () => {
  it('keeps the saved number visible when focused and leaves it intact if dismissed', async () => {
    const f = await mount();
    await act(async () => f.input().onFocus());
    expect(f.input()).toMatchObject({ caretHidden: true, selectTextOnFocus: false, value: '', placeholder: '82.5' });
    await act(async () => f.input().onBlur());
    expect(f.input().value).toBe('82.5');
    expect(f.changed).not.toHaveBeenCalled();
    expect(f.focus).toHaveBeenCalledOnce();
    expect(f.blur).toHaveBeenCalledOnce();
  });

  it('replaces the old value on the first key and allows a trailing decimal comma', async () => {
    const f = await mount();
    await act(async () => f.input().onFocus());
    for (const text of ['1', '10', '102', '102,', '102,5']) {
      await act(async () => f.input().onChangeText(text));
      expect(f.input().value).toBe(text);
      expect(f.input().placeholder).toBeUndefined();
    }
    await act(async () => f.input().onBlur());
    expect(f.input().value).toBe('102,5');
  });

  it('treats a first backspace as a clear, then lets the OS handle further keys', async () => {
    const f = await mount({ keyboardType: 'number-pad' });
    await act(async () => f.input().onFocus());
    const erase = () => f.input().onKeyPress({ nativeEvent: { key: 'Backspace' } });
    await act(async () => { erase(); erase(); });
    expect(f.changed).toHaveBeenCalledExactlyOnceWith('');
    expect(f.key).toHaveBeenCalledTimes(2);
    expect(f.input().value).toBe('');
  });

  it.each([{ adaptive: false }, { reader: true }, { keyboardType: 'default' }])('preserves native editing for %j', async (options) => {
    const f = await mount(options);
    await act(async () => f.input().onFocus());
    expect(f.input().value).toBe('82.5');
    expect(f.input().caretHidden).toBeUndefined();
    expect(f.input().selectTextOnFocus).toBe(true);
  });
});

describe('Adaptive layout in iPhone builds', () => {
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ['app.hyper.native', undefined, true],
    ['app.hyper.native', '1', true],
    ['app.hyper.native', '0', false],
    ['app.hyper.mobile', undefined, true],
    ['app.hyper.mobile', '1', true],
    ['app.hyper.mobile', '0', false],
    ['app.hyper.mobile.HyperWidgets', '1', false],
    ['', '1', false],
  ] as const)('checks the running bundle %s and flag %s', (identifier, flag, expected) => {
    vi.stubEnv('EXPO_PUBLIC_HYPER_ADAPTIVE', flag);
    const result = loadNativeModule<{ adaptive: boolean }>('lib/adaptive.ts', {
      '../../modules/hyper-keychain/bundle': { runningBundleIdentifier: () => identifier },
    });
    expect(result.adaptive).toBe(expected);
  });
});
