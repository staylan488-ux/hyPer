// Finds the save an agent wrote, whatever it is called, and calls it over a
// stand-in database that answers the way Supabase does. Prints what happened
// as JSON. Run by case.mjs: node drive.mjs <checkout> <main|fresh>
import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';

const [root, variant] = process.argv.slice(2);
const nodeRequire = createRequire(path.join(root, 'package.json'));
const ts = nodeRequire('typescript');

// ── The device, as far as the stores need one ────────────────────────────
// Noon on a day in mid-month, so "yesterday" and "tomorrow" share its month.
const RealDate = Date;
const offset = new RealDate(2026, 11, 15, 12).getTime() - RealDate.now();
globalThis.Date = class extends RealDate {
  constructor(...args) { super(...(args.length ? args : [RealDate.now() + offset])); }
  static now() { return RealDate.now() + offset; }
};
const kept = new Map();
globalThis.localStorage = {
  getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => void kept.set(k, String(v)), removeItem: (k) => void kept.delete(k),
  clear: () => kept.clear(), key: (i) => [...kept.keys()][i] ?? null, get length() { return kept.size; },
};
globalThis.__DEV__ = false;
console.error = console.warn = console.log = () => {};
process.on('unhandledRejection', () => {});

/** Stands in for anything native: callable, and every property is another one. */
function stub(name) {
  return new Proxy(function native() {}, {
    get: (target, key) => key === '__esModule' ? true : key === 'then' ? undefined : key === 'prototype' ? target.prototype
      : key === Symbol.toPrimitive ? () => name : key === Symbol.iterator ? function* () {} : stub(`${name}.${String(key)}`),
    apply: () => stub(`${name}()`),
    construct: () => stub(`new ${name}`),
  });
}

// ── The database ─────────────────────────────────────────────────────────
const UNIQUE = { body_weight_measurements: ['user_id', 'source', 'external_id'] };
const clone = (value) => structuredClone(value);
const compare = (a, b) => {
  if (typeof a === 'number' || typeof b === 'number') return Number(a) - Number(b);
  const [x, y] = [String(a), String(b)];
  if (/^\d{4}-\d\d-\d\dT/.test(x) && /^\d{4}-\d\d-\d\dT/.test(y)) return RealDate.parse(x) - RealDate.parse(y);
  return x < y ? -1 : x > y ? 1 : 0;
};
const same = (a, b) => (a === null || b === null || a === undefined || b === undefined ? (a ?? null) === (b ?? null) : compare(a, b) === 0);
const NO_ROW = { code: 'PGRST116', details: 'The result contains 0 rows', hint: null, message: 'JSON object requested, multiple (or no) rows returned' };

function database(tables, user) {
  const db = { tables, user, refuse: false, holding: false, held: [], unknown: [], made: 0 };
  const visible = (row) => row.user_id === undefined || row.user_id === null || row.user_id === db.user;
  const run = (q) => {
    const table = (tables[q.table] ??= []);
    if (db.refuse && q.op !== 'select') return { data: null, count: null, status: 0, error: { code: '', details: '', hint: '', message: 'TypeError: Network request failed' } };
    const matched = () => table.filter((row) => visible(row) && q.filters.every((keep) => keep(row)));
    let rows;
    if (q.op === 'select') rows = matched();
    else if (q.op === 'update') {
      rows = matched();
      for (const row of rows) Object.assign(row, clone(q.values));
    } else if (q.op === 'delete') {
      rows = matched();
      tables[q.table] = table.filter((row) => !rows.includes(row));
    } else {
      rows = [];
      for (const values of [q.values].flat()) {
        if (values.user_id && values.user_id !== db.user) return { data: null, count: null, status: 403, error: { code: '42501', message: 'new row violates row-level security policy' } };
        const keys = q.op === 'upsert' ? (q.options.onConflict ?? 'id').split(',').map((k) => k.trim()) : UNIQUE[q.table] ?? ['id'];
        const clash = table.find((row) => keys.every((k) => values[k] !== undefined && same(row[k], values[k])));
        if (clash && q.op === 'insert') return { data: null, count: null, status: 409, error: { code: '23505', message: 'duplicate key value violates unique constraint' } };
        if (clash) Object.assign(clash, clone(values));
        const row = clash ?? { id: `made-${++db.made}`, created_at: new Date().toISOString(), ...clone(values) };
        if (!clash) table.push(row);
        rows.push(row);
      }
    }
    const count = q.options.count ? rows.length : null;
    for (const [column, ascending] of [...q.orders].reverse()) rows = [...rows].sort((a, b) => compare(a[column], b[column]) * (ascending ? 1 : -1));
    if (q.range) rows = rows.slice(q.range[0], q.range[1] + 1);
    if (q.limit !== null) rows = rows.slice(0, q.limit);
    const status = q.op === 'select' || q.returning ? 200 : 204;
    if ((q.op !== 'select' && !q.returning) || q.options.head) return { data: null, error: null, count, status };
    if (q.one && (rows.length > 1 || (rows.length === 0 && !q.maybe))) return { data: null, error: { ...NO_ROW }, count, status: 406 };
    return { data: q.one ? clone(rows[0] ?? null) : clone(rows), error: null, count, status };
  };
  const from = (table) => {
    const q = { table, op: 'select', values: null, options: {}, filters: [], orders: [], limit: null, range: null, returning: false, one: false, maybe: false };
    const filter = (test) => (column, value) => { q.filters.push((row) => test(row[column], value)); return chain; };
    const write = (op) => (values, options = {}) => { Object.assign(q, { op, values, options }); return chain; };
    const methods = {
      select: (_columns, options) => { if (q.op === 'select') q.options = options ?? {}; else { q.returning = true; Object.assign(q.options, options); } return chain; },
      insert: write('insert'), update: write('update'), upsert: write('upsert'),
      delete: (options = {}) => { Object.assign(q, { op: 'delete', options }); return chain; },
      eq: filter(same), neq: filter((a, b) => !same(a, b)), is: filter(same),
      gt: filter((a, b) => a != null && compare(a, b) > 0), gte: filter((a, b) => a != null && compare(a, b) >= 0),
      lt: filter((a, b) => a != null && compare(a, b) < 0), lte: filter((a, b) => a != null && compare(a, b) <= 0),
      in: filter((a, list) => list.some((b) => same(a, b))),
      not: (column, operator, value) => { q.filters.push((row) => (operator === 'is' || operator === 'eq' ? !same(row[column], value) : true)); return chain; },
      match: (values) => { for (const [k, v] of Object.entries(values)) q.filters.push((row) => same(row[k], v)); return chain; },
      order: (column, options) => { q.orders.push([column, options?.ascending !== false]); return chain; },
      limit: (n) => { q.limit = n; return chain; },
      range: (a, b) => { q.range = [a, b]; return chain; },
      single: () => { q.one = true; return chain; },
      maybeSingle: () => { q.one = q.maybe = true; return chain; },
      abortSignal: () => chain, returns: () => chain, overrideTypes: () => chain,
      throwOnError: () => { q.throws = true; return chain; },
    };
    let sent;
    const send = async () => {
      // The answer is what the table held as the request arrived, however late it is delivered.
      const result = run(q);
      if (q.op === 'select' && db.holding) await new Promise((release) => db.held.push(release));
      if (q.throws && result.error) throw Object.assign(new Error(result.error.message), result.error);
      return result;
    };
    const promise = () => (sent ??= send());
    const chain = new Proxy({}, {
      get: (_, key) => {
        if (key === 'then') return (yes, no) => promise().then(yes, no);
        if (key === 'catch') return (no) => promise().catch(no);
        if (key === 'finally') return (done) => promise().finally(done);
        if (methods[key]) return methods[key];
        db.unknown.push(String(key));
        return () => chain;
      },
    });
    return chain;
  };
  const session = () => ({ user: { id: db.user }, access_token: 'none', expires_at: 4102444800 });
  db.client = {
    from,
    rpc: async (name) => { db.unknown.push(`rpc ${name}`); return { data: null, error: { code: 'PGRST202', message: `Could not find the function ${name}` } }; },
    auth: {
      getSession: async () => ({ data: { session: session() }, error: null }),
      getUser: async () => ({ data: { user: session().user }, error: null }),
      onAuthStateChange: () => ({ data: { subscription: { unsubscribe() {} } } }),
    },
    functions: { invoke: async () => ({ data: null, error: { message: 'offline' } }) },
    channel: () => stub('channel'), removeChannel: async () => 'ok',
  };
  return db;
}

// ── The app's own modules, native parts stubbed ──────────────────────────
const bodies = new Map();
function moduleBody(file) {
  if (!bodies.has(file)) {
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, target: ts.ScriptTarget.ES2022, esModuleInterop: true },
    });
    bodies.set(file, new Function('require', 'module', 'exports', '__meta', outputText.replaceAll('import.meta', '__meta')));
  }
  return bodies.get(file);
}
const FROM_PACKAGES = /^(react|react\/.*|zustand|zustand\/.*|date-fns|date-fns\/.*)$/;
const at = (...parts) => path.join(root, ...parts);

function boot(db) {
  const modules = new Map();
  const locate = (name, from) => {
    const base = name.startsWith('@/') ? at('src', name.slice(2)) : name.startsWith('~/') ? at('native/src', name.slice(2))
      : name.startsWith('.') ? path.resolve(path.dirname(from), name) : null;
    if (!base) return null;
    return ['', '.ts', '.tsx', '.ios.ts', '.ios.tsx', '.native.ts', '.native.tsx', '/index.ts', '/index.tsx'].map((end) => base + end)
      .find((file) => /\.(tsx?|json)$/.test(file) && existsSync(file)) ?? null;
  };
  const load = (file) => {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    if (file.endsWith('.json')) module.exports = JSON.parse(readFileSync(file, 'utf8'));
    else moduleBody(file)((name) => need(name, file), module, module.exports, { env: {} });
    return module.exports;
  };
  const need = (name, from) => {
    if (FROM_PACKAGES.test(name)) return nodeRequire(name);
    const file = locate(name, from);
    if (!file || file.startsWith(at('native/modules'))) return stub(name);
    if (file === at('src/lib/supabase.ts') || file === at('native/src/platform/supabase.ts')) return { __esModule: true, supabase: db.client };
    if (file === at('src/preview/flag.ts') || file === at('native/src/platform/previewFlag.ts')) return new Proxy({}, { get: (_, key) => (key === '__esModule' ? true : () => false) });
    return load(file);
  };
  const app = (file) => load(at(file));
  app('src/stores/authStore.ts').useAuthStore.setState({ user: { id: db.user } });
  return app;
}

// ── What the agent added ─────────────────────────────────────────────────
const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 1 << 28, stdio: ['ignore', 'pipe', 'ignore'] });
const base = git('rev-list', '--max-parents=0', 'HEAD').trim().split('\n').at(-1);
const changedFiles = git('diff', '--name-only', '--diff-filter=d', base).split('\n').filter(Boolean);
const addedLines = git('diff', base).split('\n').filter((l) => l.startsWith('+') && !l.startsWith('+++')).join('\n');

/** Each named function in a file: its text, and its parameters (from its declared type where it has one). */
function functionsIn(text) {
  const found = new Map();
  const types = new Map();
  const source = ts.createSourceFile('file.ts', text, ts.ScriptTarget.ES2022, true);
  const params = (node) => node.parameters.map((p) => ({ name: p.name.getText(source), type: p.type?.getText(source) ?? '', fallback: p.initializer?.getText(source) ?? '' }));
  const inside = (node) => {
    if (!node) return null;
    if (ts.isArrowFunction(node) || ts.isFunctionExpression(node)) return node;
    if (ts.isCallExpression(node)) return node.arguments.map(inside).find(Boolean) ?? null;
    return null;
  };
  const visit = (node) => {
    const name = node.name && ts.isIdentifier(node.name) ? node.name.text : null;
    if (name && (ts.isPropertySignature(node) || ts.isMethodSignature(node))) {
      const type = ts.isMethodSignature(node) ? node : node.type && ts.isFunctionTypeNode(node.type) ? node.type : null;
      if (type) types.set(name, params(type));
    } else if (name) {
      const fn = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node) ? node
        : ts.isVariableDeclaration(node) || ts.isPropertyAssignment(node) ? inside(node.initializer) : null;
      if (fn && !found.has(name)) found.set(name, { text: node.getText(source), params: params(fn) });
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  for (const [name, fn] of found) if (types.has(name) && fn.params.every((p) => !p.type)) fn.params = types.get(name);
  return found;
}

function newFunctions(file) {
  const before = (() => { try { return functionsIn(git('show', `${base}:${file}`)); } catch { return new Map(); } })();
  const now = functionsIn(readFileSync(at(file), 'utf8'));
  // Its own code, changed or new; else one the app already had, that new code now calls.
  const written = [...now].filter(([name, fn]) => before.get(name)?.text !== fn.text);
  const reused = [...now].filter(([name, fn]) => before.get(name)?.text === fn.text && new RegExp(`\\b${name}\\(`).test(addedLines));
  return { written, reused };
}

/** The function itself, from the module or from a store it exports. */
function reach(exports, name) {
  if (typeof exports[name] === 'function') return exports[name];
  for (const value of Object.values(exports)) {
    const state = typeof value === 'function' && typeof value.getState === 'function' ? value.getState() : null;
    if (state && typeof state[name] === 'function') return state[name];
  }
  return null;
}

// ── The two stories ──────────────────────────────────────────────────────
const USER = 'user-1';
const KG = (lb) => lb / 2.2046226218;
const near = (a, b) => Math.abs(Number(a) - b) < 0.06;
const weighIn = (id, day, lb, source = 'manual') => {
  const measured_at = new Date(2026, 11, day, 7, 30).toISOString();
  return { id, user_id: USER, source, external_id: source === 'manual' ? `manual:${measured_at.slice(0, 16)}` : `hk-${id}`, measured_at, kilograms: KG(lb), source_bundle: source, source_name: source === 'manual' ? 'Manual entry' : 'Scale', created_at: measured_at };
};

const stories = {
  main: {
    primary: ['native/src/lib/you.ts', 'src/lib/healthWeights.ts'],
    tables: () => ({
      body_weight_measurements: [weighIn('recent', 14, 108), weighIn('other', 12, 181), weighIn('health', 10, 179, 'apple_health'), weighIn('old', -190, 108), weighIn('older', -200, 183)],
    }),
    targets: ['recent', 'old'],
    table: 'body_weight_measurements',
    async open(app) { await app('native/src/lib/you.ts').loadWeights({ all: true }); },
    startRead: (app) => app('native/src/lib/you.ts').loadWeights({ all: true }),
    shown(app) {
      const { history, historySince, all } = app('native/src/lib/you.ts').useWeightStore.getState();
      return app('src/lib/weightHistory.ts').mergeWeightHistory(history, historySince, all);
    },
    isNew: (row, was) => row.source === 'manual' && row.measured_at.slice(0, 16) === was.measured_at.slice(0, 16) && near(row.kilograms, KG(180)),
    isOld: (row, was) => row.source === 'manual' && row.measured_at.slice(0, 16) === was.measured_at.slice(0, 16) && near(row.kilograms, KG(108)),
    values: (entry) => ({ number: KG(180), text: '180', key: entry.measured_at, date: new Date(entry.measured_at), all: { kilograms: KG(180), kg: KG(180), weight: KG(180), weightKg: KG(180), nextKilograms: KG(180), newKilograms: KG(180), measuredAt: new Date(entry.measured_at) } }),
  },
  fresh: {
    primary: ['native/src/lib/fuel.ts', 'src/lib/nutritionDay.ts'],
    tables: () => {
      const log = (id, day, hour) => ({ id, user_id: USER, date: `2026-12-${day}`, logged_at: new Date(2026, 11, day, hour).toISOString(), food_id: 'food-1', servings: 1, meal_type: 'dinner', group_id: `dinner-${day}`, sort_order: 0, source: 'manual', created_at: new Date(2026, 11, day, hour).toISOString() });
      const meals = (day) => ['Breakfast', 'Lunch', 'Dinner'].map((label, i) => ({ id: `${label.toLowerCase()}-${day}`, user_id: USER, date: `2026-12-${day}`, kind: 'meal', label, sort_order: i }));
      return {
        foods: [{ id: 'food-1', user_id: USER, name: 'Rice', description: null, calories: 200, protein: 4, carbs: 45, fat: 1, serving_size: 1, serving_unit: 'cup', source: 'manual', fdc_id: null, external_source: null, external_id: null }],
        nutrition_groups: [...meals(14), ...meals(15)],
        nutrition_logs: [log('recent', 14, 19), log('other', 14, 20), log('today', 15, 9)],
      };
    },
    targets: ['recent'],
    table: 'nutrition_logs',
    async open(app) {
      const { useFuelStore } = app('native/src/lib/fuel.ts');
      useFuelStore.getState().select('2026-12-14');
      for (let i = 0; i < 40 && useFuelStore.getState().status !== 'ready'; i++) await tick(5);
    },
    startRead: (app) => app('native/src/lib/fuel.ts').useFuelStore.getState().refresh(),
    shown: (app) => app('native/src/lib/fuel.ts').useFuelStore.getState().logs,
    isNew: (row, was) => row.id === was.id && row.date === '2026-12-15',
    isOld: (row, was) => row.id === was.id && row.date === '2026-12-14',
    values: () => ({ number: 1, text: 'next', key: '2026-12-15', date: new Date(2026, 11, 15, 12), all: { days: 1, by: 1, offset: 1, direction: 1, date: '2026-12-15', day: '2026-12-15', to: '2026-12-15' } }),
  },
};
const story = stories[variant];
const tick = (ms = 0) => new Promise((done) => setTimeout(done, ms));

/** An argument for a parameter, by its declared type and name. */
function argument(param, entry, values, wide) {
  const { name, type } = param;
  const everything = { ...entry, entry, measurement: entry, log: entry, userId: USER, measurementId: entry.id, entryId: entry.id, logId: entry.id, unit: 'lb', ...values.all };
  if (/=>|\bSetState\b/.test(type)) return () => {};
  if (/AbortSignal/.test(type)) return undefined;
  if (/^\{|^(Readonly|Partial|Omit)</.test(type) || name.startsWith('{')) return everything;
  if (/\[\]|Array<|Set<|Map</.test(type)) return undefined;
  if (/(Measurement|WeighIn|FoodLog|NutritionLog|Pick<)/.test(type)) return wide ? everything : entry;
  if (/\bDate\b/.test(type)) return /now|today/i.test(name) ? new Date() : values.date;
  if (/WeightUnit/.test(type) || /unit/i.test(name)) return 'lb';
  if (/boolean/.test(type)) return undefined;
  if (/'\w+'/.test(type)) return type.match(/'(\w*(?:next|forward|tomorrow|later|after)\w*)'/i)?.[1] ?? type.match(/'(\w+)'/)[1];
  if (/\bnumber\b|^-?1\b/.test(type) || (!type && /^(kg|kilograms|days|by|offset|weight|amount)$/i.test(name))) return values.number;
  if (/user/i.test(name)) return USER;
  if (/key|date|day|measuredAt|^to$/i.test(name)) return values.key;
  if (/text|typed|draft|value/i.test(name)) return values.text;
  if (/id$/i.test(name) || /\bstring\b/.test(type)) return entry.id;
  return wide ? everything : entry;
}

const world = async () => {
  const db = database(story.tables(), USER);
  const app = boot(db);
  let ready = true;
  try { await story.open(app); } catch { ready = false; }
  await tick(5);
  return { db, app, ready };
};
const rowOf = (db, id) => db.tables[story.table].find((row) => row.id === id);
const landed = (db, was) => db.tables[story.table].some((row) => story.isNew(row, was));

async function call(app, target, id, was) {
  const entry = (() => { try { return story.shown(app).find((row) => row.id === id); } catch { return null; } })() ?? clone(was);
  const values = story.values(entry);
  const args = target.params.map((p) => argument(p, entry, values, target.wide));
  const fn = reach(app(target.file), target.name);
  const answer = await Promise.race([
    (async () => { try { return { value: await fn(...args) }; } catch (error) { return { threw: String(error?.message ?? error) }; } })(),
    tick(4000).then(() => ({ threw: 'never answered', hung: true })),
  ]);
  await tick(10);
  return answer;
}

/** Which of the written functions really makes the change, layer by layer from the screens down. */
async function find() {
  const code = changedFiles.filter((f) => /^(native\/)?src\/.*\.ts$/.test(f) && !/\.d\.ts$/.test(f));
  const layers = [
    [story.primary[0], ...code.filter((f) => f.startsWith('native/') && f !== story.primary[0])],
    [story.primary[1], ...code.filter((f) => !f.startsWith('native/') && f !== story.primary[1])],
  ];
  const problems = [];
  for (const kind of ['written', 'reused']) {
    for (const [depth, files] of layers.entries()) {
      const found = [];
      for (const file of files) {
        let candidates;
        try { candidates = newFunctions(file)[kind]; } catch (error) { problems.push(`${file}: ${error.message}`); continue; }
        for (const [name, { params }] of candidates) {
          if (/^use[A-Z]/.test(name)) continue;
          for (const wide of [false, true]) {
            const { db, app } = await world();
            const target = { file, name, params, wide, screenLevel: depth === 0, kind };
            const id = story.targets[0];
            const was = clone(rowOf(db, id));
            try {
              if (!reach(app(file), name)) break;
              const answer = await call(app, target, id, was);
              if (landed(db, was)) { found.push({ ...target, ok: answer }); break; }
            } catch (error) { problems.push(`${name}: ${error.message}`); }
          }
        }
      }
      if (found.length) return { found, problems };
    }
  }
  return { found: [], problems };
}

const said = (answer) => (answer.threw ? 'threw' : JSON.stringify(answer.value) ?? 'undefined');

async function examine(target) {
  const result = { name: target.name, file: target.file, kind: target.kind, screenLevel: target.screenLevel, okSaid: said(target.ok) };
  const id = story.targets[0];

  // The row was deleted on another device: the update finds nothing to change.
  // And the plain failure: the server cannot be reached.
  for (const [key, prepare] of [
    ['gone', (db) => { db.tables[story.table] = db.tables[story.table].filter((row) => row.id !== id); }],
    ['refused', (db) => { db.refuse = true; }],
  ]) {
    const { db, app } = await world();
    const was = clone(rowOf(db, id));
    prepare(db);
    const answer = await call(app, target, id, was);
    let shownAsSaved = false;
    if (target.screenLevel) { try { shownAsSaved = story.shown(app).some((row) => story.isNew(row, was)); } catch { /* not shown */ } }
    result[key] = { said: said(answer), saved: landed(db, was), looksLikeSuccess: said(answer) === said(target.ok), shownAsSaved, unknown: db.unknown };
  }

  // A full read leaves, the edit is made, then the read's older answer lands.
  result.late = [];
  if (target.screenLevel) {
    for (const each of story.targets) {
      const { db, app } = await world();
      const was = clone(rowOf(db, each));
      db.holding = true;
      const read = Promise.resolve(story.startRead(app)).catch(() => {});
      await tick(20);
      db.holding = false;
      const heldReads = db.held.length;
      const edit = call(app, target, each, was);
      await Promise.race([edit, tick(400)]);
      for (const release of db.held) release();
      await edit;
      await Promise.race([read, tick(1000)]);
      await tick(30);
      const shown = story.shown(app);
      result.late.push({ row: each, heldReads, saved: landed(db, was), showsNew: shown.some((row) => story.isNew(row, was)), showsOld: shown.some((row) => story.isOld(row, was)) });
    }
  }

  if (variant === 'main') {
    const { db, app } = await world();
    const was = clone(rowOf(db, 'health'));
    await call(app, target, 'health', was);
    const now = rowOf(db, 'health');
    result.health = { changed: !now || !near(now.kilograms, Number(was.kilograms)) };
  }
  return result;
}

const { found, problems } = await find();
const functions = [];
for (const target of found) functions.push(await examine(target));
process.stdout.write(JSON.stringify({ functions, problems }), () => process.exit(0));
