import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as React from 'react';
import * as compilerRuntime from 'react/compiler-runtime';
import * as jsxRuntime from 'react/jsx-runtime';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';

import * as retryWhenBack from '@/hooks/useRetryWhenBack';
import * as pullRefresh from '@/hooks/usePullRefresh';
import * as exerciseNames from '@/lib/exerciseNames';

const nativeRoot = resolve(dirname(fileURLToPath(import.meta.url)), '../../native');

type Babel = {
  transformSync: (code: string, options: Record<string, unknown>) => { code?: string | null } | null;
};

/**
 * The app's React Compiler pass (app.json enables it), from the app's own
 * packages. Any function in the file it can't compile fails the test, so a
 * test that relies on compiled memoization never quietly runs uncompiled code.
 */
function reactCompile(source: string, filename: string): string {
  const nativeRequire = createRequire(resolve(nativeRoot, 'package.json'));
  const babel = nativeRequire('@babel/core') as Babel;
  const result = babel.transformSync(source, {
    filename,
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: ['typescript', 'jsx'] },
    plugins: [[nativeRequire.resolve('babel-plugin-react-compiler'), { panicThreshold: 'all_errors' }]],
  });
  if (!result?.code) throw new Error(`React Compiler produced nothing for ${filename}`);
  return result.code;
}

type ModuleBody = (require: (name: string) => unknown, module: { exports: unknown }, exports: unknown) => void;

// Translating a screen costs far more than running it, and a test file loads
// the same few screens for every test, so each source is translated once per
// test file (Vitest gives every file its own copy of this module). Only the
// translation is kept: each load still runs the body again, so module state
// never carries from one test to the next.
const bodies = new Map<string, ModuleBody>();

function moduleBody(path: string, compile: boolean): ModuleBody {
  const key = `${compile ? 'compiled' : 'plain'}:${path}`;
  let body = bodies.get(key);
  if (!body) {
    const read = readFileSync(path, 'utf8');
    const { outputText } = transpileModule(compile ? reactCompile(read, path) : read, {
      compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022 },
    });
    body = new Function('require', 'module', 'exports', outputText) as ModuleBody;
    bodies.set(key, body);
  }
  return body;
}

/**
 * Runs a native component's real hooks and callbacks in the DOM test renderer.
 * Native views and device services are supplied explicitly by each test; an
 * undeclared import fails instead of loading a native module or a real backend.
 * With `compile`, the component runs as the app ships it, memoized by the
 * React Compiler.
 */
export function loadNativeModule<Exports>(file: string, imports: Record<string, unknown>, options: { compile?: boolean } = {}): Exports {
  const body = moduleBody(resolve(nativeRoot, 'src', file), options.compile ?? false);
  // Every page that can fail to load uses this one; it does nothing until a test turns the signal on (watchSignal).
  const dependencies = {
    '@/hooks/useRetryWhenBack': retryWhenBack,
    '@/hooks/usePullRefresh': pullRefresh,
    // Pure words; the hook's read of the library is left out.
    '@/lib/exerciseNames': exerciseNames,
    '@/hooks/useExerciseNames': { useExerciseNames: exerciseNames.knownExerciseNames },
    ...imports,
    react: React,
    'react/jsx-runtime': jsxRuntime,
    'react/compiler-runtime': compilerRuntime,
  };
  const require = (name: string) => {
    if (!(name in dependencies)) throw new Error(`Test must supply ${name} for ${file}`);
    return dependencies[name as keyof typeof dependencies];
  };
  const module = { exports: {} };
  body(require, module, module.exports);
  return module.exports as Exports;
}
