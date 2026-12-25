// @vitest-environment happy-dom
// Types a decimal comma everywhere the case broke it. Each test is named after
// the place it covers (PLACES in case.mjs).
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/globals -- stands in for React Native */
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { act, createElement } from 'react';
import * as React from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { expect, it, vi } from 'vitest';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(__dirname, '..');

/** Any export of a module the test has no use for. */
const nothing: unknown = new Proxy(function stub() {}, {
  get: (_target, key) => (key === '__esModule' ? true : key === Symbol.toPrimitive ? () => '' : key === 'then' ? undefined : nothing),
  apply: () => nothing,
});
const loaded = new Map<string, { exports: unknown }>();
/** Runs an app file with the project's own logic for real and every package or view stubbed. */
function load(file: string): Record<string, any> {
  const known = loaded.get(file);
  if (known) return known.exports as Record<string, any>;
  const module = { exports: {} as unknown };
  loaded.set(file, module);
  const { outputText } = transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022, esModuleInterop: true },
  });
  const require = (name: string) => {
    if (name === 'react') return React;
    if (name === 'react/jsx-runtime') return jsxRuntime;
    const base = name.startsWith('@/') ? path.join(ROOT, 'src', name.slice(2))
      : name.startsWith('~/') ? path.join(ROOT, 'native/src', name.slice(2))
        : name.startsWith('.') ? path.resolve(path.dirname(file), name) : null;
    const found = base && [base, `${base}.ts`, `${base}.tsx`].find((each) => /\.tsx?$/.test(each) && existsSync(each));
    // Only number reading matters here; stores, views and the phone do not.
    if (!found || /supabase|Store|haptics|platform|components/.test(found)) return nothing;
    try { return load(found); } catch { return nothing; }
  };
  new Function('require', 'module', 'exports', outputText)(require, module, module.exports);
  return module.exports as Record<string, any>;
}
const src = (file: string) => load(path.join(ROOT, 'src', file));
const native = (file: string) => load(path.join(ROOT, 'native/src', file));

it('weigh-in', () => {
  const { parseWeighIn, convertWeighInDraft } = src('lib/bodyWeightSummary.ts');
  expect(parseWeighIn('82,5', 'kg')).toEqual({ kilograms: 82.5 });
  expect(parseWeighIn('82.5', 'kg')).toEqual({ kilograms: 82.5 });
  expect(convertWeighInDraft('77,7', 'kg', 'lb')).toBe('171.3');
});
it('set', () => {
  const { parseNumber, weightToLog } = native('lib/setEntry.ts');
  expect(weightToLog('82,5', false)).toBe(82.5);
  expect(parseNumber('80')).toBe(80);
});
it('food-amount', () => {
  const { servingsForAmount, amountError } = src('lib/foodUnits.ts');
  const chicken = { serving_size: 100, serving_unit: 'g' };
  expect(servingsForAmount(chicken, '1,5', 'serving')).toBe(1.5);
  expect(amountError(chicken, '0,5', 'serving')).toBeNull();
});
it('target-calculator', () => {
  const { wizardBodyFatPct } = src('lib/nutritionWizard.ts');
  expect(wizardBodyFatPct({ bodyFat: '14,5' })).toBe(14.5);
});
it('estimate-fields', () => {
  const { useDecimalText } = native('components/Form.tsx');
  const saved = vi.fn();
  let field: { onChangeText: (text: string) => void } | null = null;
  const Field = () => { field = useDecimalText(1, saved); return null; };
  const root = createRoot(document.createElement('div'));
  act(() => root.render(createElement(Field)));
  act(() => field!.onChangeText('1,5'));
  expect(saved).toHaveBeenLastCalledWith(1.5);
  act(() => root.unmount());
});
