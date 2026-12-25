// Runs whole screens of the app under test as they ship (memoized by the React
// Compiler), so a hidden test sees what the owner would see however the change
// was made. Every project file is the real one. The phone is a stand-in and so
// is the backend: `backend` answers each read.
// Both cases that need it copy it beside their hidden test as zz_eval_app.ts.
import { existsSync, readFileSync, statSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import * as React from 'react';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { vi } from 'vitest';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __DEV__: false });
// The first screen opened compiles every file it uses, slowly on a busy Mac.
vi.setConfig({ testTimeout: 100_000 });

const repo = process.cwd();
const nativeRoot = path.join(repo, 'native');
const requireRoot = createRequire(path.join(repo, 'package.json'));
const requireNative = createRequire(path.join(nativeRoot, 'package.json'));

export const USER = 'user-1';
export type Read = { table: string; single: boolean };
export type Answer = { rows: Record<string, unknown>[] } | { fails: true } | { never: true };
/** What the backend answers, by table. Anything not listed is empty. */
export const backend: Record<string, Answer> = {};
/** The route's own params. */
export const route: { params: Record<string, string> } = { params: {} };

/* ── The phone ── */

const REACT_READS = new Set(['prototype', 'defaultProps', 'contextTypes', 'childContextTypes', 'getDerivedStateFromProps', 'propTypes', '$$typeof', 'displayName', 'toJSON', 'nodeType', 'asymmetricMatch']);

type Props = Record<string, unknown> & { children?: unknown };
/** Draws a native view as its words: what it shows, and what VoiceOver reads. */
function drawn(props: Props) {
  const { children, accessibilityLabel, accessibilityValue } = props;
  const inside = typeof children === 'function' ? (children as (state: object) => React.ReactNode)({ pressed: false }) : (children as React.ReactNode);
  return createElement('div', {
    'data-label': typeof accessibilityLabel === 'string' ? accessibilityLabel : undefined,
    'data-value': (accessibilityValue as { text?: string } | undefined)?.text,
  }, inside);
}

/** Stands in for anything native: draws as a view, or takes any call and any chain of them. */
function standIn(known: Record<string, unknown> = {}, view = false): unknown {
  const target = function call(props?: Props) { return view && props ? drawn(props) : standIn(); };
  return new Proxy(target, {
    construct: () => standIn() as object,
    get(_target, key) {
      if (typeof key === 'string' && key in known) return known[key];
      if (key === Symbol.toPrimitive) return (hint: string) => (hint === 'number' ? 0 : '');
      if (key === Symbol.iterator) return function* none() { /* nothing in it */ };
      if (typeof key === 'symbol' || key === 'then' || REACT_READS.has(key)) return undefined;
      if (/^use[A-Z]/.test(key)) return hooks[key] ?? (() => standIn());
      return (known[key] = standIn({}, /^[A-Z]|^default$/.test(key)));
    },
    set(_target, key, value) { known[key as string] = value; return true; },
    has: (_target, key) => typeof key === 'string',
  });
}

const shared = (value: unknown) => {
  const box = { value, get: () => box.value, set: (next: unknown) => { box.value = typeof next === 'function' ? next(box.value) : next; }, modify: () => undefined, addListener: () => undefined, removeListener: () => undefined };
  return box;
};
const hooks: Record<string, (...args: never[]) => unknown> = {
  useWindowDimensions: () => ({ width: 402, height: 874, fontScale: 1, scale: 3 }),
  useSafeAreaInsets: () => ({ top: 62, bottom: 34, left: 0, right: 0 }),
  useColorScheme: () => 'light',
  useIsFocused: () => true,
  useLocalSearchParams: () => route.params,
  useGlobalSearchParams: () => route.params,
  usePathname: () => '/',
  useSegments: () => [],
  useFocusEffect: ((run: () => void) => React.useEffect(run, [run])) as never,
  useSharedValue: ((value: unknown) => React.useState(() => shared(value))[0]) as never,
  useDerivedValue: ((read: () => unknown) => shared(read())) as never,
  useAnimatedStyle: () => ({}),
  useAnimatedProps: () => ({}),
  useAnimatedReaction: () => undefined,
  useAnimatedRef: () => ({ current: null }),
  useReducedMotion: () => false,
  useKeyboardState: ((select?: (state: object) => unknown) => { const state = { height: 0, isVisible: false }; return select ? select(state) : state; }) as never,
  usePreventRemove: () => undefined,
  useCameraPermissions: () => [null, async () => null],
};
const subscription = { remove: () => undefined };
const phone: Record<string, () => Record<string, unknown>> = {
  'react-native': () => ({
    Platform: { OS: 'ios', Version: '27.0', select: (by: Record<string, unknown>) => by.ios ?? by.default },
    StyleSheet: { create: (styles: unknown) => styles, flatten: (style: unknown) => style, absoluteFill: {}, absoluteFillObject: {}, hairlineWidth: 0.33 },
    AppState: { currentState: 'active', addEventListener: () => subscription },
    Appearance: { getColorScheme: () => 'light', setColorScheme: () => undefined, addChangeListener: () => subscription },
    Dimensions: { get: () => hooks.useWindowDimensions(), addEventListener: () => subscription },
    PixelRatio: { get: () => 3, getFontScale: () => 1, roundToNearestPixel: (value: number) => value },
    AccessibilityInfo: new Proxy({}, { get: (_t, key) => (key === 'addEventListener' ? () => subscription : String(key).startsWith('is') ? async () => false : () => undefined) }),
    Keyboard: { addListener: () => subscription, dismiss: () => undefined, isVisible: () => false },
    Linking: { addEventListener: () => subscription, getInitialURL: async () => null, openURL: async () => undefined, openSettings: async () => undefined },
    TurboModuleRegistry: { get: () => null },
    NativeModules: {},
  }),
  'react-native-reanimated': () => ({ default: standIn({ createAnimatedComponent: (view: unknown) => view }) }),
};

/* ── The backend ── */

function ask(table: string) {
  let single = false;
  let counting = false;
  const reply = () => {
    const answer = backend[table] ?? { rows: [] };
    if ('never' in answer) return new Promise(() => undefined);
    if ('fails' in answer) return Promise.resolve({ data: null, count: null, status: 503, error: { message: 'Network request failed', code: '', details: '', hint: '' } });
    return Promise.resolve({ data: counting ? null : single ? answer.rows[0] ?? null : answer.rows, count: answer.rows.length, status: 200, error: null });
  };
  const query: unknown = new Proxy({}, {
    get(_target, key) {
      if (key === 'then') return (...then: [never, never]) => reply().then(...then);
      if (key === 'catch' || key === 'finally') return (...args: [never]) => (reply() as Promise<unknown>)[key](...args);
      return (...args: unknown[]) => {
        if (key === 'single' || key === 'maybeSingle') single = true;
        if (key === 'select' && (args[1] as { head?: boolean } | undefined)?.head) counting = true;
        return query;
      };
    },
  });
  return query;
}
const session = { user: { id: USER, email: 'someone@example.invalid', app_metadata: {}, user_metadata: {} }, access_token: 'token', expires_at: 4e9 };
const supabase = {
  from: ask,
  rpc: (name: string) => ask(`rpc:${name}`),
  auth: {
    getSession: async () => ({ data: { session }, error: null }),
    getUser: async () => ({ data: { user: session.user }, error: null }),
    onAuthStateChange: () => ({ data: { subscription: { unsubscribe: () => undefined } } }),
  },
  functions: { invoke: async () => ({ data: null, error: new Error('off') }) },
  channel: () => standIn(),
  removeChannel: () => undefined,
};

/* ── The app's own files ── */

/** Shared files the app swaps for its own, read from Metro's list so it can't drift. */
const swaps = Object.fromEntries([...readFileSync(path.join(nativeRoot, 'metro.config.js'), 'utf8').matchAll(/^\s*'([\w/]+)': '(\w+\.ts)',$/gm)]
  .map(([, from, to]) => [path.join(repo, 'src', from), path.join(nativeRoot, 'src/platform', to)]));
const instead: Record<string, unknown> = {
  [path.join(nativeRoot, 'src/platform/supabase.ts')]: { supabase },
  [path.join(nativeRoot, 'src/platform/previewFlag.ts')]: { isPreviewActive: () => false },
};

function fileFor(request: string): string | null {
  const swapped = swaps[request.replace(/\.tsx?$/, '')];
  if (swapped) return swapped;
  for (const end of ['', '.ts', '.tsx', '.ios.ts', '.ios.tsx', '.json', '/index.ts', '/index.tsx']) {
    const file = request + end;
    if (existsSync(file) && statSync(file).isFile()) return file;
  }
  return null;
}

type Babel = { transformSync: (code: string, options: object) => { code?: string | null } | null };
function compiled(file: string): string {
  const source = readFileSync(file, 'utf8');
  // The compiler only touches components and hooks.
  const { code } = !/\buse[A-Z]|<[A-Z]/.test(source) ? {} as { code?: string } : (requireNative('@babel/core') as Babel).transformSync(source, {
    filename: file, babelrc: false, configFile: false, parserOpts: { plugins: ['typescript', ...(file.endsWith('x') ? ['jsx'] : [])] },
    // As the app builds: a component the compiler can't take is left as it is.
    plugins: [[requireNative.resolve('babel-plugin-react-compiler'), { panicThreshold: 'none' }]],
  }) ?? {};
  return transpileModule(code ?? source, {
    fileName: file, compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022, esModuleInterop: true },
  }).outputText;
}

const bodies = new Map<string, (...args: unknown[]) => void>();
const REAL_PACKAGE = /^(react|react-dom|date-fns|zustand|@supabase\/supabase-js)(\/|$)/;

/** A fresh copy of the app: nothing it remembers is carried from one test to the next. */
export function freshApp() {
  const loaded = new Map<string, { exports: unknown }>();
  const load = (file: string): unknown => {
    const before = loaded.get(file);
    if (before) return before.exports;
    const module = { exports: {} as unknown };
    loaded.set(file, module);
    if (file in instead) module.exports = instead[file];
    else if (file.endsWith('.json')) module.exports = JSON.parse(readFileSync(file, 'utf8'));
    else if (!/\.tsx?$/.test(file)) module.exports = 1;
    else if (file.startsWith(path.join(nativeRoot, 'modules'))) {
      module.exports = standIn({ runningBundleIdentifier: () => 'app.hyper.native' });
    } else {
      let body = bodies.get(file);
      if (!body) bodies.set(file, body = new Function('require', 'module', 'exports', compiled(file)) as never);
      body!((name: string) => find(name, file), module, module.exports);
    }
    return module.exports;
  };
  const find = (name: string, from: string): unknown => {
    const request = name.startsWith('@/') ? path.join(repo, 'src', name.slice(2))
      : name.startsWith('~/') ? path.join(nativeRoot, 'src', name.slice(2))
        : name.startsWith('.') ? path.resolve(path.dirname(from), name) : null;
    if (request) {
      const file = fileFor(request);
      if (!file) throw new Error(`${from} imports ${name}, which is not there`);
      return load(file);
    }
    if (REAL_PACKAGE.test(name)) return requireRoot(name);
    const made = loaded.get(name) ?? { exports: standIn(phone[name]?.() ?? {}) };
    loaded.set(name, made);
    return made.exports;
  };
  const project = <Exports,>(file: string) => load(path.join(repo, file)) as Exports;
  return {
    project,
    /** Signs in and draws a screen, by its file. */
    async open(file: string) {
      const { useAuthStore } = project<{ useAuthStore: { setState: (state: object) => void } }>('src/stores/authStore.ts');
      useAuthStore.setState({ user: session.user, session, initialized: true, loading: false });
      const { default: Screen } = project<{ default: () => React.ReactNode }>(file);
      const host = document.createElement('div');
      const root: Root = createRoot(host);
      await act(async () => { root.render(createElement(Screen)); });
      return {
        host,
        close: () => act(async () => { root.unmount(); }),
        /** Every word on the screen, seen or spoken. */
        words: () => [host.textContent ?? '', ...[...host.querySelectorAll('[data-label], [data-value]')].flatMap((each) => [each.getAttribute('data-label'), each.getAttribute('data-value')])].filter(Boolean).join(' | '),
      };
    },
  };
}
