import { vi } from 'vitest';
import { deferred } from './deferred';

type Result = { data: unknown; error: unknown; status?: number };
type Write = { table: string; op: string; payload: unknown; filters: unknown[][] };
const queues = new Map<string, Array<() => Promise<Result>>>();

function enqueue(table: string, next: () => Promise<Result>) {
  const queue = queues.get(table) ?? [];
  queue.push(next);
  queues.set(table, queue);
}

export function answer(table: string, data: unknown, error: unknown = null, status?: number) {
  enqueue(table, async () => ({ data, error, status }));
}

export function reject(table: string, reason: unknown) {
  enqueue(table, () => Promise.reject(reason));
}

export function hold(table: string) {
  const pending = deferred<Result>();
  enqueue(table, () => pending.promise);
  return pending.resolve;
}

// Building a query and sending it are distinct events. A write can be requested
// before the app awaits it, and awaiting one query twice uses only one reply.
export const backend = {
  calls: [] as string[],
  mutations: [] as string[],
  inserted: {} as Record<string, unknown>,
  sent: [] as string[],
  writes: [] as Write[],
  reset() {
    queues.clear();
    this.calls.length = 0;
    this.mutations.length = 0;
    this.sent.length = 0;
    this.writes.length = 0;
    this.inserted = {};
    supabase.auth.getSession.mockReset();
    supabase.rpc.mockReset();
  },
};

export const supabase = {
  rpc: vi.fn(),
  auth: { getSession: vi.fn(async () => ({ data: { session: { user: { id: 'user-1' } } }, error: null })) },
  from(table: string) {
    backend.calls.push(table);
    let op = 'select';
    let payload: unknown;
    const filters: unknown[][] = [];
    let result: Promise<Result> | undefined;
    const settle = () => {
      if (!result) {
        backend.sent.push(`${table}.${op}`);
        if (op !== 'select') backend.writes.push({ table, op, payload, filters });
        result = queues.get(table)?.shift()?.() ?? Promise.resolve({ data: null, error: null, status: 200 });
      }
      return result;
    };
    const query: Record<string, unknown> = {};
    for (const method of ['select', 'neq', 'in', 'gte', 'lte', 'order', 'limit', 'abortSignal']) query[method] = () => query;
    query.eq = (...args: unknown[]) => { filters.push(args); return query; };
    for (const method of ['insert', 'update', 'upsert', 'delete']) {
      query[method] = (value?: unknown) => {
        backend.mutations.push(`${table}.${method}`);
        if (method === 'insert') backend.inserted[table] = value;
        op = method;
        payload = value;
        return query;
      };
    }
    query.single = settle;
    query.maybeSingle = settle;
    query.then = (resolve: (value: Result) => unknown, reject: (error: unknown) => unknown) => settle().then(resolve, reject);
    return query;
  },
};

// Let session lookup and the pending request start before the next action.
export const flush = () => new Promise<void>((resolve) => setTimeout(resolve, 0));
