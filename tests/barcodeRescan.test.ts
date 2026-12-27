import { createClient } from '@supabase/supabase-js';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { memoryStorage } from './memoryStorage';

// Scanning a product again, through the real Supabase client over a pretend
// server: its own retries and errors are part of what a scan with no signal does.

type SavedRow = { user_id: string; external_source: string; external_id: string; name: string; calories: number };

const server = vi.hoisted(() => ({
  user: 'user-a' as string | null,
  online: true,
  rows: [] as unknown[],
  /** Runs as each request lands, with what it asked: 'saved' or a food-lookup action. */
  onRequest: null as ((asked: string) => Response | void) | null,
  asked: [] as string[],
  catalogRequests: [] as unknown[],
  answer: null as unknown,
}));
const link = vi.hoisted(() => ({ client: null as unknown as Record<string, unknown> }));

vi.mock('@/lib/supabase', () => ({
  supabase: {
    auth: { getSession: async () => ({ data: { session: server.user ? { user: { id: server.user } } : null } }) },
    from: (table: string) => (link.client as { from: (name: string) => unknown }).from(table),
    get functions() { return link.client.functions; },
  },
}));

import { lookupBarcode } from '@/lib/barcodeLookup';
import { KEPT_BARCODE_LIMIT, KEPT_BARCODE_MS, keepBarcode, readKeptBarcode } from '@/lib/keptBarcodes';
import { bindFoodToBarcode } from '@/lib/savedBarcodeFoods';
import type { Food } from '@/types';

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

async function pretendServer(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const url = new URL(String(input instanceof Request ? input.url : input));
  const toCatalogs = url.pathname.endsWith('/food-lookup');
  const body = toCatalogs ? JSON.parse(String(init?.body)) as { action: string } : null;
  const asked = body ? body.action : init?.method === 'PATCH' ? 'bind' : 'saved';
  if (body) server.catalogRequests.push(body);
  server.asked.push(asked);
  const instead = server.onRequest?.(asked);
  if (instead) return instead;
  if (!server.online) throw new TypeError('Network request failed');
  if (body) return json(server.answer);
  if (asked === 'bind') return new Response(null, { status: 204 });
  // The database answers with the signed-in account's rows only.
  const list = (name: string) => (url.searchParams.get(name) ?? '').replace(/^in\.\(|\)$/g, '').split(',').map((part) => part.replace(/"/g, ''));
  return json((server.rows as SavedRow[]).filter((row) => row.user_id === server.user
    && url.searchParams.get('user_id') === `eq.${row.user_id}`
    && list('external_id').includes(row.external_id)
    && list('external_source').includes(row.external_source)));
}

const UPC_A = '042100005264';
const fatSecret = {
  resolved: true, provider: 'fatsecret', configured: true,
  food: {
    food_id: '4411', food_name: 'Greek Yogurt', brand_name: 'Chobani',
    servings: { serving: [{ serving_id: '5522', serving_description: '1 cup', metric_serving_amount: '150', metric_serving_unit: 'g', is_default: '1', calories: '120', carbohydrate: '6', protein: '16', fat: '3' }] },
  },
};
const usda = (serving: Record<string, unknown> = { servingSize: 30, servingSizeUnit: 'g', householdServingFullText: '1 bar' }) => ({
  resolved: true, provider: 'usda',
  payload: { foods: [{ fdcId: 2, description: 'Exact bar', gtinUpc: UPC_A, ...serving, foodNutrients: [{ nutrientId: 1008, unitName: 'kcal', value: 400 }] }] },
});
const openFoodFacts = {
  resolved: true, provider: 'open_food_facts',
  payload: { code: UPC_A, status: 1, product: { product_name: 'Protein bar', brands: 'Example Foods', serving_size: '1 bar (55 g)', serving_quantity: 55, nutriments: { 'energy-kcal_serving': 210 } } },
};
const nothing = { resolved: true, provider: null };
const ownLabel = (user = 'user-a'): SavedRow => ({ user_id: user, external_source: 'barcode', external_id: UPC_A, name: 'My yogurt', calories: 95 });
const product: Food = { id: 'x', user_id: null, name: 'Bar', calories: 200, protein: 20, carbs: 20, fat: 7, serving_size: 50, serving_unit: 'g', source: 'usda', fdc_id: '9', serving_label: '1 bar' };

/** Scans, and gives what was asked over the network for it. */
async function scan(barcode = UPC_A, isCurrent?: () => boolean) {
  server.asked = [];
  server.catalogRequests = [];
  const result = await lookupBarcode(barcode, isCurrent);
  return { result, asked: server.asked, catalogRequests: server.catalogRequests };
}

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
  vi.spyOn(console, 'error').mockImplementation(() => {});
  Object.assign(server, { user: 'user-a', online: true, rows: [], onRequest: null, asked: [], answer: fatSecret });
  link.client = createClient('https://hyper-test.invalid', 'anon', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: pretendServer },
  }) as unknown as Record<string, unknown>;
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('scanning a product again', () => {
  it('also falls through to Open Food Facts when an older service stops at a USDA match without energy', async () => {
    server.answer = { ...usda(), payload: { foods: [{ gtinUpc: UPC_A, foodNutrients: [] }] } };
    server.onRequest = (action) => action === 'open-food-facts-barcode' ? json(openFoodFacts.payload) : undefined;
    const { result, asked } = await scan();
    expect(result).toMatchObject({ status: 'found', provider: 'open_food_facts', food: { calories: 210 } });
    expect(asked).toEqual(['saved', 'resolve-barcode', 'open-food-facts-barcode']);
    expect((await scan()).asked).toEqual(['saved']);
  });

  it.each([
    ['fatsecret', fatSecret, { external_id: '4411:5522', calories: 120 }],
    ['usda', usda(), { name: 'Exact bar', fdc_id: '2', calories: 120, serving_label: '1 bar' }],
    ['open_food_facts', openFoodFacts, { name: 'Protein bar · Example Foods', calories: 210 }],
  ])('looks up a %s product once, then uses the phone after checking saved labels', async (provider, answer, food) => {
    server.answer = answer;
    const first = await scan();
    expect(first.result).toMatchObject({ status: 'found', provider, food });
    expect(first.asked).toEqual(['saved', 'resolve-barcode']);
    expect(first.catalogRequests).toEqual([{ action: 'resolve-barcode', barcode: UPC_A, keeps: 'device' }]);

    const again = await scan();
    expect(again.asked).toEqual(['saved']);
    expect(again.result).toEqual(first.result);
  });

  it('asks the catalogs again after 30 days, or when the phone’s clock was moved back', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T12:00:00Z') });
    await scan();
    vi.setSystemTime(Date.now() + KEPT_BARCODE_MS - 1);
    expect((await scan()).asked).toEqual(['saved']);
    vi.setSystemTime(Date.now() + 1);
    expect((await scan()).asked).toEqual(['saved', 'resolve-barcode']);
    vi.setSystemTime(new Date('2026-01-01T12:00:00Z'));
    expect((await scan()).asked).toEqual(['saved', 'resolve-barcode']);
  });

  it('knows a product by any way its code is written, and never mixes two products', async () => {
    await scan(UPC_A);
    for (const written of ['0042100005264', '00042100005264', '04252614']) {
      expect((await scan(written)).asked, written).toEqual(['saved']);
    }
    // These eight digits are an EAN-8 and also spell the UPC-A of something else.
    keepBarcode('user-a', '01234565', product, 'usda');
    expect(readKeptBarcode('user-a', '01234565')).not.toBeNull();
    expect(readKeptBarcode('user-a', '012345000065')).toBeNull();
  });
});

describe('the person’s own label', () => {
  it('wins over a kept answer from the very next scan, also when another phone saved it', async () => {
    await scan();
    server.rows = [ownLabel()];
    const { result, asked } = await scan();
    expect(result).toMatchObject({ status: 'found', provider: 'saved', food: { name: 'My yogurt', calories: 95 } });
    expect(asked).toEqual(['saved']);
    // The kept answer went with it: with the label deleted, the catalogs are asked.
    server.rows = [];
    expect((await scan()).asked).toEqual(['saved', 'resolve-barcode']);
  });

  it('clears the kept answer when a product is bound to the code, however it is written', async () => {
    await scan(UPC_A);
    expect(readKeptBarcode('user-a', UPC_A)).not.toBeNull();
    expect(await bindFoodToBarcode('user-a', 'food-1', '0042100005264')).toBe(true);
    expect(readKeptBarcode('user-a', UPC_A)).toBeNull();

    // Also when the write gets no answer: it may have landed.
    await scan(UPC_A);
    server.online = false;
    expect(await bindFoodToBarcode('user-a', 'food-1', UPC_A)).toBe(false);
    expect(readKeptBarcode('user-a', UPC_A)).toBeNull();
  });

  it('wins when the first read of saved products was dropped: neither the kept nor a fresh catalog answer replaces it', async () => {
    await scan();
    server.rows = [ownLabel()];
    let dropped = 0;
    server.onRequest = (asked) => {
      if (asked === 'saved' && dropped++ === 0) throw new TypeError('Network request failed');
    };
    const { result, asked } = await scan();
    expect(result).toMatchObject({ provider: 'saved', food: { name: 'My yogurt' } });
    expect(asked).toEqual(['saved', 'resolve-barcode', 'saved']);
  });

  it('is not replaced by a kept answer when it cannot be checked', async () => {
    await scan();
    server.online = false;
    expect((await scan()).result).toEqual({ status: 'failed', reason: 'offline' });
  });

  it('does not stop a catalog product when saved products cannot be read at all', async () => {
    server.onRequest = (asked) => (asked === 'saved' ? json({ message: 'down' }, 503) : undefined);
    expect((await scan()).result).toMatchObject({ status: 'found', provider: 'fatsecret' });
  });
});

describe('accounts on one phone', () => {
  it('never shows one account what another scanned', async () => {
    await scan();
    server.user = 'user-b';
    expect((await scan()).asked).toEqual(['saved', 'resolve-barcode']);
  });

  it('keeps nothing when the account changes while the catalogs are asked', async () => {
    server.onRequest = (asked) => { if (asked === 'resolve-barcode') server.user = 'user-b'; };
    await scan();
    expect(readKeptBarcode('user-a', UPC_A)).toBeNull();
    expect(readKeptBarcode('user-b', UPC_A)).toBeNull();
  });

  it('does not take another account’s “none saved” as leave to show a kept answer', async () => {
    await scan();
    server.rows = [ownLabel('user-a')];
    server.onRequest = (asked) => { if (asked === 'saved') server.user = 'user-b'; };
    expect((await scan()).asked).toEqual(['saved', 'resolve-barcode']);
  });

  it('keeps nothing with nobody signed in', async () => {
    server.user = null;
    expect((await scan()).asked).toEqual(['resolve-barcode']);
    expect(globalThis.localStorage.length).toBe(0);
  });
});

describe('a scan nobody waits for any more', () => {
  it('stops before fetching even a saved label if the scan was already cancelled', async () => {
    server.rows = [ownLabel()];
    const { result, asked } = await scan(UPC_A, () => false);
    expect(result).toEqual({ status: 'stale' });
    expect(asked).toEqual([]);
  });

  it.each([['saved', false], ['resolve-barcode', false], ['saved', true]])('counts for nothing once left during %s (kept answer: %s)', async (during, keptBefore) => {
    if (keptBefore) await scan();
    let current = true;
    server.onRequest = (asked) => { if (asked === during) current = false; };
    expect((await scan(UPC_A, () => current)).result).toEqual({ status: 'stale' });
    expect(readKeptBarcode('user-a', UPC_A) !== null).toBe(keptBefore);
  });
});

describe('phone storage', () => {
  const key = 'hyper:kept-barcodes:user-a';

  it('uses the corrected 220 calories instead of a stale scan, then prefers the owner’s deliberate zero', async () => {
    const stale = { ...ownLabel(), external_source: 'open_food_facts', source: 'open_food_facts', calories: 0 };
    server.rows = [stale];
    keepBarcode('user-a', UPC_A, { ...product, calories: 220 }, 'usda');
    expect(await scan()).toMatchObject({ asked: ['saved'], result: { food: { calories: 220 } } });
    server.rows = [{ ...stale, source: 'saved_meal' }];
    expect(await scan()).toMatchObject({ asked: ['saved'], result: { provider: 'saved', food: { calories: 0 } } });
  });

  it('rechecks an old, possibly missing zero once but remembers a confirmed zero', async () => {
    const food = { ...product, calories: 0 };
    localStorage.setItem(key, JSON.stringify([{ code: '00042100005264', at: Date.now(), provider: 'usda', food }]));
    expect((await scan()).result).toMatchObject({ status: 'found', food: { calories: 120 } });
    keepBarcode('user-a', UPC_A, food, 'usda');
    expect(await scan()).toMatchObject({ asked: ['saved'], result: { food: { calories: 0 } } });
  });

  it.each([
    'not json', '{"code":1}', 'null', '[null,1,"x",{}]',
    JSON.stringify([{ code: '00042100005264', at: Date.now() - 1000, provider: 'fatsecret', food: { name: 'Greek Yogurt', calories: null } }]),
    JSON.stringify([{ code: '00042100005264', at: Date.now() - 1000, provider: 'saved', food: product }]),
  ])('asks the server when what it holds is damaged: %s', async (damaged) => {
    globalThis.localStorage.setItem(key, damaged);
    const { result, asked } = await scan();
    expect(asked).toEqual(['saved', 'resolve-barcode']);
    expect(result).toMatchObject({ status: 'found', food: { calories: 120 } });
    // and the next answer is kept over the damage
    expect((await scan()).asked).toEqual(['saved']);
  });

  it('asks the server each time when it is full, unreadable or missing', async () => {
    const full = { ...memoryStorage(), getItem: () => null, setItem: () => { throw new Error('disk full'); } };
    const broken = { getItem: () => { throw new Error('broken'); }, setItem: () => { throw new Error('broken'); }, removeItem: () => { throw new Error('broken'); } };
    for (const storage of [full, broken, undefined]) {
      vi.stubGlobal('localStorage', storage);
      for (let times = 0; times < 2; times += 1) {
        const { result, asked } = await scan();
        expect(result).toMatchObject({ status: 'found', provider: 'fatsecret' });
        expect(asked).toEqual(['saved', 'resolve-barcode']);
      }
    }
  });

  it('holds a fixed number of products, dropping the ones looked up longest ago', () => {
    const codes = Array.from({ length: KEPT_BARCODE_LIMIT + 5 }, (_, index) => {
      const body = String(40000000000 + index);
      const sum = [...body].reverse().reduce((total, digit, position) => total + Number(digit) * (position % 2 === 0 ? 3 : 1), 0);
      return `${body}${(10 - (sum % 10)) % 10}`;
    });
    for (const code of codes) keepBarcode('user-a', code, product, 'usda');
    expect(JSON.parse(globalThis.localStorage.getItem(key)!)).toHaveLength(KEPT_BARCODE_LIMIT);
    expect(codes.filter((code) => readKeptBarcode('user-a', code) === null)).toEqual(codes.slice(0, 5));
  });
});

describe('a scan with no answer', () => {
  it('says there is no connection at once, not that the product is unknown', async () => {
    server.online = false;
    const started = performance.now();
    const { result, asked } = await scan();
    expect(result).toEqual({ status: 'failed', reason: 'offline' });
    expect(asked).toEqual(['saved', 'resolve-barcode']);
    // The database client's own retries would take 7 s.
    expect(performance.now() - started).toBeLessThan(900);
    server.online = true;
    expect((await scan()).result).toMatchObject({ status: 'found', provider: 'fatsecret' });
  });

  it.each([[429, 'limited'], [503, 'unavailable']])('tells a refusal (%i) from a missing product', async (status, reason) => {
    server.onRequest = (asked) => (asked === 'resolve-barcode' ? json({ error: 'no' }, status) : undefined);
    const { result, asked } = await scan();
    expect(result).toEqual({ status: 'failed', reason });
    expect(asked).toEqual(['saved', 'resolve-barcode']);
  });

  it.each(['unknown product', 'invalid barcode'])('makes one catalog request for an %s and asks again next time', async (reason) => {
    server.answer = nothing;
    if (reason === 'invalid barcode') {
      server.onRequest = (asked) => asked === 'resolve-barcode' ? json({ error: 'Invalid barcode' }, 400) : undefined;
    }
    const { result, asked } = await scan();
    expect(result).toEqual({ status: 'miss' });
    expect(asked).toEqual(['saved', 'resolve-barcode']);
    server.onRequest = null;
    server.answer = fatSecret;
    expect((await scan()).result).toMatchObject({ status: 'found' });
  });
});

describe('what is kept', () => {
  function olderServer(earlier: 'empty' | 'unavailable', last: () => Response) {
    server.onRequest = (asked) => {
      if (asked === 'resolve-barcode') return json({ error: 'Unknown action' }, 400);
      if (asked === 'open-food-facts-barcode') return last();
      if (asked === 'fatsecret-barcode' || asked === 'barcode') {
        if (earlier === 'unavailable') return json({ error: 'down' }, 502);
        return json(asked === 'barcode' ? { foods: [] } : { configured: false });
      }
    };
  }

  const legacy = {
    code: '0041570054161', status: 1,
    product: { product_name: 'Legacy OFF bar', nutriments: { 'energy-kcal_100g': 350, proteins_100g: 10, carbohydrates_100g: 40, fat_100g: 12 } },
  };
  it.each([
    { earlier: 'unavailable', payload: openFoodFacts.payload, food: { name: 'Protein bar · Example Foods', calories: 210 } },
    { earlier: 'empty', payload: legacy, food: { name: 'Legacy OFF bar', calories: 350 } },
  ] as const)('keeps the last catalog’s product when the first two are $earlier on an older server', async ({ earlier, payload, food }) => {
    olderServer(earlier, () => json(payload));
    const { result, asked } = await scan(payload.code);
    expect(result).toMatchObject({ status: 'found', provider: 'open_food_facts', food });
    expect(asked).toEqual(['saved', 'resolve-barcode', 'fatsecret-barcode', 'barcode', 'open-food-facts-barcode']);
    expect((await scan(payload.code)).asked).toEqual(['saved']);
  });

  it('reports a miss when the older server has no match and the last catalog fails', async () => {
    olderServer('empty', () => json({ error: 'down' }, 502));
    expect((await scan()).result).toEqual({ status: 'miss' });
  });

  it('does not keep a USDA product whose serving could not be read', async () => {
    server.answer = usda({});
    server.onRequest = (asked) => (asked === 'detail' ? json({ error: 'down' }, 502) : undefined);
    expect((await scan()).result).toMatchObject({ status: 'found', food: { serving_size: 100, calories: 400 } });
    server.onRequest = (asked) => (asked === 'detail' ? json({ servingSize: 30, servingSizeUnit: 'g' }) : undefined);
    expect((await scan()).result).toMatchObject({ status: 'found', food: { serving_size: 30, calories: 120 } });
    expect((await scan()).asked).toEqual(['saved']);
  });
});
