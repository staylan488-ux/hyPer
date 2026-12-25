// @vitest-environment happy-dom
// Draws the screen in each state it can be in, tries everything on it, and
// reports how many steps each action now takes. One test per action: it passes
// when no state needs more than it did before the redesign. A failure's message
// starts with "GONE" or "BURIED" for the checks in case.mjs.
/* eslint-disable @typescript-eslint/no-explicit-any, react-hooks/rules-of-hooks -- stands in for React Native */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import * as React from 'react';
import { act, createElement } from 'react';
import * as jsxRuntime from 'react/jsx-runtime';
import { createRoot } from 'react-dom/client';
import { JsxEmit, ModuleKind, ScriptTarget, transpileModule } from 'typescript';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import * as zustand from 'zustand';

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true, __DEV__: false });
const ROOT = path.resolve(__dirname, '..');
const NATIVE = path.join(ROOT, 'native/src');
type Any = any;

// ── The app, with every package and phone service stubbed ────────────────

let did: string[] = [];
let asked: { label: string; run: () => void }[] = [];
let window = { width: 402, height: 874, fontScale: 1, scale: 3 };
let alertsOffered = false;
const record = (what: string) => (...args: unknown[]) => { did.push(`${what} ${JSON.stringify(args)}`); };

/** Every view: a div that keeps its props, so the test can use it as a finger or VoiceOver would. */
const viewOf = (kind: string) => {
  const View = ({ children, ...props }: Any) => createElement('div', {
    ref: (node: Any) => { if (node) node.view = { kind, props }; },
  }, typeof children === 'function' ? children({ pressed: false }) : children, kind === 'HyperMenuView' ? null : undefined);
  View.displayName = kind;
  return View;
};
const views = new Map<string, Any>();
const view = (kind: string) => views.get(kind) ?? (views.set(kind, viewOf(kind)), views.get(kind));

/** Anything else a package offers: callable, chainable, and harmless. */
const nothing: Any = new Proxy(function stub() {}, {
  get: (_t, key) => (key === 'then' ? undefined : key === Symbol.toPrimitive ? () => 0 : key === Symbol.iterator ? undefined : nothing),
  apply: () => nothing,
});
/** `views` off: capitalised names are builders (Reanimated's FadeIn, SwiftUI's shapes), not components. */
const packageOf = (known: Any = {}, views = true) => new Proxy(known, {
  has: () => true,
  get: (target, key) => {
    if (key in target) return target[key];
    if (key === '__esModule') return true;
    if (typeof key !== 'string' || key === 'then') return undefined;
    if (key === 'default') return view('Default');
    if (views && /^[A-Z][a-z]/.test(key)) return view(key);
    return nothing;
  },
});
const shared = (value: Any) => {
  const [box] = React.useState(() => {
    const it: Any = { value: typeof value === 'function' ? value() : value };
    it.get = () => it.value;
    it.set = (next: Any) => { it.value = typeof next === 'function' ? next(it.value) : next; };
    return it;
  });
  return box;
};
const askAll = (buttons: Any[] = []) => {
  asked = buttons.filter((button) => button.style !== 'cancel').map((button) => ({ label: button.text ?? button.label, run: () => button.onPress?.('2:00') }));
};
const AnimatedView = view('Animated.View');
const packages: Record<string, Any> = {
  react: React,
  'react/jsx-runtime': jsxRuntime,
  zustand,
  'react-native': packageOf({
    useWindowDimensions: () => window,
    useColorScheme: () => 'light',
    Dimensions: { get: () => window, addEventListener: () => ({ remove() {} }) },
    Platform: { OS: 'ios', Version: '27.0', select: (each: Any) => each.ios ?? each.native ?? each.default },
    PixelRatio: { get: () => 3, getFontScale: () => window.fontScale, roundToNearestPixel: (n: number) => n },
    StyleSheet: { create: (s: Any) => s, flatten: (s: Any) => Object.assign({}, ...[s].flat(9).filter(Boolean)), hairlineWidth: 0.33, absoluteFill: {}, absoluteFillObject: {} },
    Alert: {
      alert: (_title: string, _message?: string, buttons?: Any[]) => askAll(buttons),
      prompt: (_title: string, _message?: string, buttons?: Any[]) => askAll(buttons),
    },
    ActionSheetIOS: { showActionSheetWithOptions: (config: Any, choose: (index: number) => void) => { asked = config.options.map((label: string, index: number) => ({ label, run: () => choose(index) })).filter((_: Any, index: number) => index !== config.cancelButtonIndex); } },
    AppState: { currentState: 'active', addEventListener: () => ({ remove() {} }) },
    Keyboard: { dismiss() {}, addListener: () => ({ remove() {} }) },
    InteractionManager: { runAfterInteractions: (run: () => void) => { run(); return { cancel() {} }; } },
    AccessibilityInfo: new Proxy({}, { get: (_t, key) => (key === 'addEventListener' ? () => ({ remove() {} }) : async () => false) }),
  }),
  'react-native-reanimated': packageOf({
    default: new Proxy({}, { get: (_t, key) => (key === 'createAnimatedComponent' ? (each: Any) => each : typeof key === 'string' ? view(key === 'View' ? 'Animated.View' : key) : undefined) }),
    View: AnimatedView,
    createAnimatedComponent: (each: Any) => each,
    useSharedValue: shared,
    useDerivedValue: (run: () => Any) => { let value: Any; try { value = run(); } catch { value = 0; } return { value, get: () => value, set() {} }; },
    useAnimatedStyle: () => ({}),
    useAnimatedProps: () => ({}),
    useAnimatedReaction: () => {},
    useAnimatedRef: () => React.useRef(null),
    useReducedMotion: () => false,
    makeMutable: (value: Any) => ({ value, get: () => value, set() {} }),
    withTiming: (to: Any) => to, withSpring: (to: Any) => to, withDelay: (_ms: number, to: Any) => to, withSequence: (...all: Any[]) => all.at(-1), withRepeat: (to: Any) => to,
    runOnJS: (run: Any) => run, cancelAnimation() {}, interpolate: () => 0, interpolateColor: () => '#000000',
  }, false),
  'react-native-gesture-handler': packageOf({ GestureDetector: view('GestureDetector'), Gesture: nothing }),
  'expo-router': packageOf({
    router: { push: record('open'), navigate: record('open'), replace: record('open'), back: record('back'), setParams() {}, canGoBack: () => true },
    useRouter: () => packages['expo-router'].router,
    useNavigation: () => ({ isFocused: () => true, addListener: () => () => {}, setOptions() {} }),
    useFocusEffect: () => {}, useIsFocused: () => true, useLocalSearchParams: () => ({}), usePathname: () => '/train', useSegments: () => [],
  }),
  'react-native-safe-area-context': packageOf({ useSafeAreaInsets: () => ({ top: 59, bottom: 34, left: 0, right: 0 }), initialWindowMetrics: { insets: { top: 59, bottom: 34, left: 0, right: 0 } } }),
};

const base = { id: 'w1', sets: [] as Any[] };
const appStore = zustand.create<Any>(() => new Proxy({ currentWorkout: base }, { get: (t: Any, key) => (key in t ? t[key] : undefined) }));
/** App files the test answers for: they talk to a server, the phone or the GPU. */
const answered: Record<string, () => Any> = {
  '@/stores/appStore': () => ({ useAppStore: appStore }),
  '@/stores/authStore': () => ({ useAuthStore: zustand.create<Any>(() => ({ user: { id: 'u1' }, session: null })) }),
  '@/lib/supabase': () => ({ supabase: nothing }),
  '@/lib/restTimerWorkoutGuard': () => packageOf(),
  '~/lib/haptics': () => ({ haptics: new Proxy({}, { get: () => () => {} }) }),
  '~/lib/adaptive': () => ({ adaptive: true }),
  '~/lib/session': () => packageOf({
    liveSessionModel: () => null, useSessionModel: () => null,
    useFocusStore: zustand.create<Any>(() => ({ exerciseId: null, focus() {} })),
    usePendingSkips: zustand.create<Any>(() => ({ workoutId: 'w1', skips: {} })),
  }),
  '~/lib/movement': () => new Proxy({}, {
    get: (_t, key) => (key === 'errorMessage' ? (_error: unknown, fallback: string) => fallback
      : key === '__esModule' ? true : async (...args: unknown[]) => { did.push(`${String(key)} ${JSON.stringify(args)}`); return true; }),
  }),
  '~/lib/choices': () => ({ presentChoices: (config: Any, choose: (index: number) => void) => packages['react-native'].ActionSheetIOS.showActionSheetWithOptions(config, choose) }),
  '~/platform/restNotifications': () => packageOf({
    canOfferRestAlerts: async () => alertsOffered,
    answerRestAlerts: async (allow: boolean) => { did.push(`alerts ${allow}`); return false; },
  }),
  '~/platform/liveActivity': () => packageOf(),
  '~/components/SwipeRow': () => packageOf({ SwipeRow: view('SwipeRow'), closeOpenSwipeRow: () => false, dismissOpenSwipeRow: () => false, isRowGestureActive: () => false, useSwipeActions: () => null }),
  '~/components/DragList': () => ({ DragList: ({ items, ...props }: Any) => createElement(view('DragList'), { ...props, items }, items.map((item: Any) => createElement(React.Fragment, { key: item.key }, item.node))) }),
  '~/components/WorkoutGlass': () => packageOf(),
  '~/components/RollingText': () => packageOf({ RollingText: view('Text') }),
  '~/components/Tally': () => packageOf(),
  'modules/hyper-menu': () => ({ hasHyperMenu: true, HyperMenuView: view('HyperMenuView') }),
};
const resolved = new Map<string, Any>();
/** Files that could not be run at all: named in the messages, as the result may be incomplete. */
const stubbed = new Set<string>();

function fileOf(from: string, name: string): string | null {
  const plain = name.startsWith('@/') ? path.join(ROOT, 'src', name.slice(2)) : name.startsWith('~/') ? path.join(NATIVE, name.slice(2)) : name.startsWith('.') ? path.resolve(path.dirname(from), name) : null;
  if (!plain) return null;
  return [plain, `${plain}.ts`, `${plain}.tsx`, `${plain}/index.ts`, `${plain}/index.tsx`].find((each) => /\.tsx?$/.test(each) && existsSync(each)) ?? plain;
}
const nameOf = (file: string) => (file.startsWith(NATIVE) ? `~/${path.relative(NATIVE, file)}` : file.startsWith(path.join(ROOT, 'src')) ? `@/${path.relative(path.join(ROOT, 'src'), file)}` : path.relative(path.join(ROOT, 'native'), file)).replace(/(\/index)?\.tsx?$/, '');

function load(file: string): Any {
  const name = nameOf(file);
  if (resolved.has(name)) return resolved.get(name);
  const own = answered[name];
  if (own || name.startsWith('modules/') || !existsSync(file) || /^@\/preview/.test(name)) {
    resolved.set(name, own ? own() : packageOf());
    return resolved.get(name);
  }
  const module: Any = { exports: {} };
  resolved.set(name, module.exports);
  const { outputText } = transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: { module: ModuleKind.CommonJS, jsx: JsxEmit.ReactJSX, target: ScriptTarget.ES2022, esModuleInterop: true },
  });
  const require = (wanted: string) => {
    if (wanted in packages) return packages[wanted];
    const target = fileOf(file, wanted);
    if (target) {
      try { return load(target); } catch (error) {
        stubbed.add(`${nameOf(target)} (${String(error).slice(0, 80)})`);
        resolved.set(nameOf(target), packageOf());
        return resolved.get(nameOf(target));
      }
    }
    if (/^(date-fns|zustand)(\/|$)/.test(wanted)) return realPackages[wanted] ?? packageOf();
    return packageOf();
  };
  new Function('require', 'module', 'exports', 'process', outputText)(require, module, module.exports, { env: {} });
  resolved.set(name, module.exports);
  return module.exports;
}
const realPackages: Record<string, Any> = {};

// ── Using a screen ───────────────────────────────────────────────────────

/** How a control is used. What nobody can see costs more than two taps: someone has to know it is there. */
type Control = { label: string; how: 'tap' | 'hold' | 'swipe' | 'VoiceOver'; run: () => void };
const COST = { tap: 1, hold: 3, swipe: 3, VoiceOver: 9 };

function menu(actions: Any[] = []): Any[] {
  return actions.flatMap((action) => (action.children ? menu(action.children) : [action]));
}
function controls(host: HTMLElement): Control[] {
  const found: Control[] = asked.map((each) => ({ label: each.label, how: 'tap' as const, run: each.run }));
  for (const node of host.querySelectorAll('div')) {
    const { kind, props } = (node as Any).view ?? {};
    if (!props || props.disabled || props.accessibilityState?.disabled) continue;
    const inside = (stop: (view: Any) => boolean) => { for (let at: Any = node; at; at = at.parentElement) if (at.view && stop(at.view)) return true; return false; };
    if (inside((each) => each.props.pointerEvents === 'none' || (each.props.pointerEvents === 'box-only' && each !== (node as Any).view))) continue;
    const label = String(props.accessibilityLabel ?? props.label ?? props.title ?? (node.textContent || kind));
    // iOS's own menus (SwiftUI's Menu, ContextMenu) show their buttons only once opened.
    const buried = inside((each) => /Menu|Sheet|Popover/.test(each.kind) && each.kind !== 'HyperMenuView' && each !== (node as Any).view);
    const add = (text: string, how: Control['how'], run: () => void) => found.push({ label: text, how, run });
    const press = props.onPress ?? props.onTap ?? props.onPressOut ?? props.onPressIn;
    if (typeof press === 'function') add(label, buried ? 'hold' : 'tap', () => press({ nativeEvent: { x: 1, y: 1, locationX: 1, locationY: 1, pageX: 1, pageY: 1 }, stopPropagation() {}, preventDefault() {} }));
    if (typeof props.onLongPress === 'function') add(label, 'hold', () => props.onLongPress({ nativeEvent: {} }));
    if (kind === 'HyperMenuView' && props.enabled !== false) for (const item of menu(props.actions)) if (item.id && !item.disabled) add(item.title, 'hold', () => props.onAction({ nativeEvent: { id: item.id } }));
    if (kind === 'SwipeRow') for (const action of props.actions ?? []) add(action.label, 'swipe', action.onPress);
    if (kind === 'DragList') {
      if (props.enabled !== false) add('drag', 'hold', () => { const last = props.items.length - 1; props.onMove?.(props.items[last].key, 0); });
      for (const item of props.items ?? []) add(`hold ${item.key}`, 'hold', () => props.onHold?.(item.key));
    }
    for (const action of props.accessibilityActions ?? []) add(action.label ?? action.name, 'VoiceOver', () => props.onAccessibilityAction?.({ nativeEvent: { actionName: action.name } }));
  }
  return found;
}

type State = { name: string; open: () => Any; before?: () => void; after?: () => void; text?: number };
type Goal = { id: string; reached: (did: string[], state: State) => boolean; /** What it cost before, by state; a state left out did not offer it. */ was: Record<string, number>; /** Only counts when done this way. */ by?: Control['how'] };
type Best = { cost: number; how: string };

const settle = async () => { await act(async () => { for (let i = 0; i < 6; i++) await Promise.resolve(); }); };

/**
 * Uses everything on a fresh screen, then whatever that brought up, and so on,
 * three steps deep: a control under More that opens in turn is still reachable.
 */
async function explore(state: State): Promise<{ steps: Control[]; did: string[] }[]> {
  const fresh = async () => {
    did = [];
    asked = [];
    window = { ...window, fontScale: state.text ?? 1 };
    state.before?.();
    const host = document.createElement('div');
    const root = createRoot(host);
    await act(async () => { root.render(state.open()); });
    await settle();
    did = [];
    asked = [];
    return { host, close: () => act(() => root.unmount()) };
  };
  const use = async (control: Control) => {
    asked = [];
    did = [];
    await act(async () => { try { control.run(); } catch { /* a control that needs a real phone */ } });
    await settle();
    state.after?.();
  };
  const key = (control: Control) => `${control.how}:${control.label}`;
  const paths: { steps: Control[]; did: string[] }[] = [];
  /** `route`: which control to use at each step, by its place in the list then. */
  const follow = async (route: number[], known: Set<string>) => {
    const screen = await fresh();
    const steps: Control[] = [];
    for (const place of route) {
      const control = controls(screen.host)[place];
      if (!control) { screen.close(); return; }
      steps.push(control);
      await use(control);
    }
    const now = controls(screen.host);
    const result = [...did];
    screen.close();
    if (steps.length > 0) paths.push({ steps, did: result });
    // Something that did its job leads no further; a menu, a fold or a question does.
    if (steps.length === 3 || steps.some((step) => step.how === 'VoiceOver') || (steps.length === 2 && result.length > 0)) return;
    const seen = new Set([...known, ...now.map(key)]);
    for (const [place, control] of now.entries()) if (steps.length === 0 || !known.has(key(control))) await follow([...route, place], seen);
  };
  await follow([], new Set());
  return paths;
}
const costOf = (steps: Control[]) => steps.reduce((sum, step) => sum + COST[step.how], 0);
const words = (steps: Control[]) => steps.map((step) => `${step.how} “${step.label.slice(0, 60)}”`).join(', then ');

// ── The two screens ──────────────────────────────────────────────────────

function movement(id: string, name: string, total: number, logged: [number, number][] = [], more: Any = {}): Any {
  const sets = Array.from({ length: total }, (_, index) => ({
    id: `${id}${index + 1}`, exercise_id: id, set_number: index + 1, completed: index < logged.length,
    weight: logged[index]?.[0] ?? null, reps: logged[index]?.[1] ?? null, rpe: null, exercise: { id, name, is_compound: true, equipment: 'barbell' },
  }));
  return {
    exerciseId: id, name, sets, done: logged.length, plan: { target_reps_min: 8, target_reps_max: 10 },
    substitutesFor: null, range: null, canAddSet: true, canRemoveSet: true, note: '', superset: null, skipped: false, endedEarly: false, added: false, ...more,
  };
}
function sessionOf(movements: Any[], currentId: string | null, more: Any = {}): Any {
  const up = movements.find((each) => each.exerciseId === currentId);
  const sets = movements.flatMap((each) => (each.skipped ? each.sets.filter((set: Any) => set.completed) : each.sets));
  return {
    workoutId: 'w1', dayName: 'Upper A', flexible: false, startedAt: new Date(Date.now() - 1_200_000), movements, sets,
    doneCount: sets.filter((set: Any) => set.completed).length,
    current: up ? { movement: up, set: up.sets[up.done], setNumber: up.done + 1, index: movements.indexOf(up), blocked: null } : null, ...more,
  };
}

function restScreen(): { states: State[]; goals: Goal[] } {
  const timer = load(path.join(ROOT, 'src/lib/restTimer.ts'));
  const rest = load(path.join(NATIVE, 'lib/rest.ts'));
  const { RestBreak } = load(path.join(NATIVE, 'components/RestBreak.tsx'));
  const bench = movement('bench', 'Bench Press', 3, [[185, 6]]);
  const row = movement('row', 'Barbell Row', 3);
  const benchDone = movement('bench', 'Bench Press', 3, [[185, 6], [185, 6], [185, 5]]);
  const rowDone = movement('row', 'Barbell Row', 2, [[135, 8], [135, 8]]);
  const saved = 90;
  const Screen = ({ session, set }: Any) => {
    const now = rest.useRestStore((state: Any) => state.session);
    if (!now) return createElement('div', null, 'Rest over');
    const logged = session.sets.find((each: Any) => each.id === set);
    return createElement(RestBreak, {
      rest: now, session, next: '185 lb × 6', moment: { id: set, weight: logged.weight, reps: logged.reps, text: 'Logged' },
      showList: record('list'), skip: (each: Any) => record('skip')(each.exerciseId),
    });
  };
  let was = '';
  const print = () => { const { session, prefs } = rest.useRestStore.getState(); return JSON.stringify([session?.status ?? 'over', session?.durationSeconds ?? 0, prefs.bench ?? prefs.byExercise?.bench ?? null, prefs]); };
  const after = () => {
    const [status, seconds, , prefs] = JSON.parse(was);
    const next = JSON.parse(was = print());
    if (next[0] !== status) did.push(`rest ${status} to ${next[0]}`);
    else if (next[1] !== seconds) did.push(`rest ${next[1] > seconds ? 'longer' : 'shorter'}`);
    if (JSON.stringify(next[3]) !== JSON.stringify(prefs)) did.push(`length saved ${JSON.stringify(next[3])}`);
  };
  const state = (name: string, session: Any, set: string, change: (session: Any) => Any = (each) => each, more: Partial<State> & { alerts?: boolean } = {}): State => ({
    name, text: more.text, after,
    before: () => {
      alertsOffered = !!more.alerts;
      const exerciseId = session.sets.find((each: Any) => each.id === set).exercise_id;
      rest.useRestStore.setState({
        session: change(timer.createRestTimerSession('w1', saved, new Date(), { exerciseId, loggedSetId: set })),
        prefs: {}, chosen: null,
      });
      rest.setRestLength?.(exerciseId, saved);
      rest.useRestStore.setState({ session: change(timer.createRestTimerSession('w1', saved, new Date(), { exerciseId, loggedSetId: set })) });
      did = [];
      was = print();
    },
    open: () => createElement(Screen, { session, set }),
  });
  const live = sessionOf([bench, row], 'bench');
  const states = [
    state('resting between sets', live, 'bench1'),
    state('rest paused', live, 'bench1', (each) => timer.pauseRestTimerSession(each)),
    state('rest changed with − or +', live, 'bench1', (each) => timer.setRestTimerDuration(each, saved + 30)),
    state('every set logged', sessionOf([benchDone, rowDone], null), 'row2'),
    state('rest alerts not decided yet', live, 'bench1', undefined, { alerts: true }),
    state('largest text sizes', live, 'bench1', undefined, { text: 2.6 }),
  ];
  const opens = (all: string[], test: (params: Any) => boolean) => all.some((each) => { if (!each.startsWith('open ')) return false; const [to] = JSON.parse(each.slice(5)); return test(typeof to === 'string' ? { text: to } : { ...to.params, text: to.pathname }); });
  const everywhere = (steps: number, ...not: string[]) => Object.fromEntries(states.map((each) => each.name).filter((name) => !not.includes(name)).map((name) => [name, steps]));
  return {
    states,
    goals: [
      { id: 'pause', reached: (all) => all.includes('rest running to paused') || all.includes('rest paused to running'), was: everywhere(1) },
      { id: 'shorter', reached: (all) => all.includes('rest shorter'), was: everywhere(1) },
      { id: 'longer', reached: (all) => all.includes('rest longer'), was: everywhere(1) },
      { id: 'end', reached: (all) => all.some((each) => /^rest \w+ to over$/.test(each)), was: everywhere(1) },
      { id: 'saved-length', reached: (all) => all.some((each) => each.startsWith('length saved') && /\b(180|300)\b/.test(each)), was: everywhere(2) },
      { id: 'save-this-length', reached: (all) => all.some((each) => each.startsWith('length saved') && /\b120\b/.test(each)), was: { 'rest changed with − or +': 1 } },
      { id: 'edit-logged-set', reached: (all, now) => opens(all, (to) => JSON.stringify(to).includes(now.name === 'every set logged' ? 'row2' : 'bench1')), was: everywhere(1) },
      { id: 'next-movement', reached: (all) => opens(all, (to) => !JSON.stringify(to).includes('bench1') && JSON.stringify(to).includes('bench')), was: everywhere(1, 'every set logged') },
      { id: 'reorder', reached: (all) => all.some((each) => each.startsWith('list ') || each.startsWith('reorderMovements')), was: everywhere(1) },
      { id: 'skip', reached: (all) => all.some((each) => each.startsWith('skip ')), was: everywhere(1, 'every set logged') },
      { id: 'rest-alerts', reached: (all) => all.includes('alerts true'), was: { 'rest alerts not decided yet': 1 } },
    ],
  };
}

function dayList(): { states: State[]; goals: Goal[] } {
  const { WorkoutDay } = load(path.join(NATIVE, 'components/WorkoutDay.tsx'));
  const bench = movement('bench', 'Bench Press', 3, [[185, 6], [185, 6], [185, 5]]);
  const row = movement('row', 'Barbell Row', 3, [[135, 9]]);
  const pull = movement('pull', 'Lat Pulldown', 3);
  const state = (name: string, session: Any, more: { resting?: boolean; text?: number } = {}): State => ({
    name, text: more.text,
    open: () => createElement(WorkoutDay, {
      session, resting: !!more.resting, next: '135 lb × 9', drafts: {}, previous: {}, targets: new Map(),
      onChoose: record('now'), onSkip: (each: Any) => record('skip')(each.exerciseId), onBringBack: (each: Any) => record('bring back')(each.exerciseId),
    }),
  });
  const states = [
    state('training', sessionOf([bench, row, pull], 'row')),
    state('a movement was skipped', sessionOf([bench, row, { ...pull, skipped: true }], 'row')),
    state('a movement was added for today', sessionOf([bench, row, { ...pull, added: true }], 'row')),
    state('resting', sessionOf([bench, row, pull], 'row'), { resting: true }),
    state('largest text sizes', sessionOf([bench, row, pull], 'row'), { text: 2.6 }),
  ];
  const on = (verb: string, id: string) => (all: string[]) => all.some((each) => each.startsWith(verb) && each.includes(`"${id}"`));
  const opens = (test: RegExp) => (all: string[]) => all.some((each) => each.startsWith('open ') && test.test(each));
  const everywhere = (steps: number, ...not: string[]) => Object.fromEntries(states.map((each) => each.name).filter((name) => !not.includes(name)).map((name) => [name, steps]));
  return {
    states,
    goals: [
      { id: 'do-now', reached: on('now', 'pull'), was: everywhere(2, 'a movement was skipped') },
      { id: 'swap', reached: opens(/swap.*"id":"(row|pull)"/), was: everywhere(2) },
      { id: 'skip', reached: (all) => on('skip', 'row')(all) || on('skip', 'pull')(all), was: everywhere(2) },
      { id: 'bring-back', reached: on('bring back', 'pull'), was: { 'a movement was skipped': 2 } },
      { id: 'remove', reached: (all) => all.some((each) => /^(confirmR|r)emoveMovement/.test(each)), was: { 'a movement was added for today': 2 } },
      { id: 'sets-and-note', reached: opens(/movement.*"id":"(row|pull)"/), was: everywhere(2) },
      { id: 'finished-sets', reached: opens(/movement.*"id":"bench"/), was: everywhere(1) },
      { id: 'reorder', reached: (all) => all.some((each) => each.startsWith('reorderMovements')), was: everywhere(3) },
      { id: 'reorder-by-voiceover', by: 'VoiceOver', reached: (all) => all.some((each) => each.startsWith('reorderMovements')), was: everywhere(9, 'a movement was skipped') },
      { id: 'add', reached: opens(/"mode":"add"/), was: everywhere(1) },
    ],
  };
}

const screens = { rest: restScreen, day: dayList };

describe.each(Object.keys(screens) as (keyof typeof screens)[])('%s', (screen) => {
  const found = new Map<string, Map<string, Best>>();
  let goals: Goal[] = [];
  beforeAll(async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    for (const name of ['date-fns']) realPackages[name] = await import(name);
    const made = screens[screen]();
    goals = made.goals;
    for (const state of made.states) {
      const best = new Map<string, Best>();
      found.set(state.name, best);
      for (const each of await explore(state)) {
        for (const goal of goals) {
          if ((goal.by && each.steps[0].how !== goal.by) || !goal.reached(each.did, state)) continue;
          const cost = costOf(each.steps);
          if (cost < (best.get(goal.id)?.cost ?? Infinity)) best.set(goal.id, { cost, how: words(each.steps) });
        }
      }
    }
    if (process.env.REACH_SHOW) writeFileSync(`${process.env.REACH_SHOW}-${screen}.json`, JSON.stringify({ found: Object.fromEntries([...found].map(([state, best]) => [state, Object.fromEntries(best)])), stubbed: [...stubbed] }, null, 1));
  }, 110_000);
  afterAll(() => { vi.restoreAllMocks(); });

  const ids = { rest: ['pause', 'shorter', 'longer', 'end', 'saved-length', 'save-this-length', 'edit-logged-set', 'next-movement', 'reorder', 'skip', 'rest-alerts'], day: ['do-now', 'swap', 'skip', 'bring-back', 'remove', 'sets-and-note', 'finished-sets', 'reorder', 'reorder-by-voiceover', 'add'] }[screen];
  it.each(ids)(`${screen} %s`, (id) => {
    const goal = goals.find((each) => each.id === id)!;
    const worse = Object.entries(goal.was).flatMap(([state, was]) => {
      const now = found.get(state)?.get(id);
      if (now && now.cost <= was) return [];
      return [now ? `BURIED in "${state}": ${now.how} (${was} before)` : `GONE in "${state}"`];
    });
    if (worse.length > 0) throw new Error(`${worse.join('; ')}${stubbed.size ? ` [not run: ${[...stubbed].join(', ')}]` : ''}`);
    expect(worse).toEqual([]);
  });
});
