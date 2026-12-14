import type { TrialLedger } from './gateway.ts';

const PATH = /^food-v1\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d{4}-\d{2}-\d{2})\/(?:claims|results|slots)\/[a-z0-9]+\.json$/;
const PREFIX = /^food-v1\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/(\d{4}-\d{2}-\d{2})\/(?:(?:claims|results|slots)\/)?$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

/** Insert-only, service-only rows cascade from auth.users. Storage is read-only
 * during cutover so old claims/quota/results still count, but cannot resurrect.
 * Once `legacyCutoverDate` (UTC YYYY-MM-DD) is configured, dates strictly after
 * cutover skip legacy Storage fallback reads completely.
 */
export function createDatabaseLedger(options: {
  url: string;
  serviceRoleKey: string;
  legacy: Pick<TrialLedger, 'assertPrivate' | 'read'>;
  legacyCutoverDate?: string;
  fetch?: typeof fetch;
}): TrialLedger {
  const send = options.fetch ?? fetch;
  const root = `${options.url.replace(/\/$/, '')}/rest/v1/food_analysis_ledger`;
  const headers = { Authorization: `Bearer ${options.serviceRoleKey}`, apikey: options.serviceRoleKey };
  const cutover = options.legacyCutoverDate?.trim();
  const legacyCutoverDate = cutover && ISO_DATE.test(cutover) ? cutover : null;
  const skipLegacy = (date: string) => legacyCutoverDate !== null && date > legacyCutoverDate;
  const parsePath = (path: string) => {
    const match = PATH.exec(path);
    if (!match) throw new Error('Invalid ledger path');
    return { userId: match[1], date: match[2] };
  };
  const request = async (query: string, init: RequestInit = {}) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 10_000);
    try {
      const response = await send(`${root}${query}`, { ...init, headers: { ...headers, ...init.headers }, signal: controller.signal });
      const text = await response.text();
      if (text.length > 1_000_000) throw new Error('Oversized ledger response');
      const data: unknown = text ? JSON.parse(text) : null;
      return { response, data };
    } finally { clearTimeout(timer); }
  };
  let privateVerified = false;
  let privateCheck: Promise<void> | null = null;
  return {
    async assertPrivate() {
      if (privateVerified) return;
      if (!privateCheck) {
        privateCheck = (async () => {
          await options.legacy.assertPrivate();
          // RLS and explicit grants are installed by the migration. Fail closed if
          // that migration is missing, rather than spend against untracked quota.
          const { response, data } = await request('?select=path&limit=0');
          if (!response.ok || !Array.isArray(data)) throw new Error('Database ledger is unavailable');
          privateVerified = true;
        })().finally(() => { privateCheck = null; });
      }
      return privateCheck;
    },
    async insert(path, value) {
      const { userId, date } = parsePath(path);
      // A legacy reservation may already have incurred a charge. Never reclaim it.
      if (!skipLegacy(date) && await options.legacy.read(path) !== null) return false;
      const { response, data } = await request('', {
        method: 'POST', headers: { 'Content-Type': 'application/json', Prefer: 'return=minimal' },
        body: JSON.stringify({ path, user_id: userId, value }),
      });
      if (response.ok) return true;
      // Only a unique-key violation proves this request/slot was already claimed.
      if (response.status === 409 && data && typeof data === 'object' && 'code' in data && data.code === '23505') return false;
      throw new Error('Ledger claim failed');
    },
    async read(path) {
      const { userId, date } = parsePath(path);
      const query = new URLSearchParams({ path: `eq.${path}`, user_id: `eq.${userId}`, select: 'value', limit: '1' });
      const { response, data } = await request(`?${query}`);
      if (!response.ok || !Array.isArray(data)) throw new Error('Ledger read failed');
      if (!data.length) return skipLegacy(date) ? null : options.legacy.read(path);
      const value: unknown = data[0]?.value;
      if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid ledger record');
      return value;
    },
    hasLegacyFallback(date) {
      return !skipLegacy(date);
    },
    async listPrefix(prefix) {
      const match = PREFIX.exec(prefix);
      if (!match) throw new Error('Invalid ledger path');
      const userId = match[1];
      const query = new URLSearchParams({
        path: `like.${prefix}*`,
        user_id: `eq.${userId}`,
        select: 'path,value',
        order: 'path.asc',
      });
      const { response, data } = await request(`?${query}`);
      if (!response.ok || !Array.isArray(data)) throw new Error('Ledger list failed');
      return data.map((row): { path: string; value: unknown } => {
        if (!row || typeof row !== 'object' || Array.isArray(row)) throw new Error('Invalid ledger record');
        const { path, value } = row as { path?: unknown; value?: unknown };
        if (typeof path !== 'string' || !path.startsWith(prefix) || !value || typeof value !== 'object' || Array.isArray(value)) {
          throw new Error('Invalid ledger record');
        }
        return { path, value };
      });
    },
  };
}
