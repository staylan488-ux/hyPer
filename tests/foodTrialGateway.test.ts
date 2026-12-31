import { afterEach, describe, expect, it, vi } from 'vitest';
import { ANALYSIS_VERSION, RESERVE_USD, createTrialHandler, normalizeInput, recordedCostUsd, validateConfig } from '../supabase/functions/analyze-food-trial/gateway';
import type { MealInput } from '../supabase/functions/analyze-food-trial/model';
import type { AiAccess, TrialConfig, TrialLedger } from '../supabase/functions/analyze-food-trial/gateway';
import { FOOD_TRIAL_MODEL, analyzeMeal } from '../supabase/functions/analyze-food-trial/model';
import { interpretServing } from '../supabase/functions/analyze-food-trial/serving';
import { suggestTargets } from '../supabase/functions/analyze-food-trial/coach';
import { memoryBudget } from './helpers/memoryBudget';
import { createStorageLedger } from '../supabase/functions/analyze-food-trial/storageLedger';
import type { ProgressListener } from '../supabase/functions/analyze-food-trial/progress';

const USER = '11111111-1111-4111-8111-111111111111';
const FRIEND = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-09-05T12:00:00Z');
const config: TrialConfig = {
  maxAttempts: 3, allowedOrigins: ['http://localhost:5173', 'http://localhost:8081'],
};
const photo = { angle: 'top', mimeType: 'image/jpeg', imageBase64: btoa('\xff\xd8\xffmeal') };

function harness(overrides: Partial<TrialConfig> = {}, budgetUsd = 5, shares: Parameters<typeof memoryBudget>[2] = {}) {
  const objects = new Map<string, unknown>();
  const ledger: TrialLedger = {
    assertPrivate: vi.fn(async () => {}),
    insert: vi.fn(async (path, value) => {
      if (objects.has(path)) return false;
      objects.set(path, structuredClone(value));
      return true;
    }),
    read: vi.fn(async path => objects.get(path) ?? null),
  };
  const analyze = vi.fn<(input: MealInput, onProgress?: ProgressListener) => Promise<Record<string, unknown>>>(async () => ({ items: [{ name: 'Meal' }], usage: { inputTokens: 20, outputTokens: 10, thinkingTokens: 5 } }));
  const interpretServing = vi.fn(async () => ({ provider: 'gemini', interpretation: { status: 'resolved', quantity: 6, optionId: 'defined', servings: 1.2, unit: 'piece', basisQuantity: 5 } }));
  const authenticate = vi.fn(async token => token === 'friend' ? FRIEND : token === 'valid' ? USER : token === 'other' ? '33333333-3333-4333-8333-333333333333' : null);
  let time = NOW;
  // Followed analyses the runtime is asked to keep alive.
  const work: Promise<unknown>[] = [];
  // Approved unless a test says otherwise, with room up to config.maxAttempts.
  const access = vi.fn<(userId: string) => Promise<AiAccess>>(async () => ({ approved: true, dailyLimit: 40 }));
  const budget = memoryBudget(ledger, budgetUsd, shares, objects);
  vi.spyOn(budget, 'status');
  vi.spyOn(budget, 'claim');
  vi.spyOn(budget, 'settle');
  const handler = createTrialHandler({ config: { ...config, ...overrides }, ledger, analyze, interpretServing, authenticate, access, budget, now: () => time, waitUntil: promise => { work.push(promise); } });
  const request = (body: unknown, token = 'valid', origin = 'http://localhost:8081') => handler(new Request('http://trial', {
    method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', origin }, body: JSON.stringify(body),
  }));
  return { objects, ledger, analyze, interpretServing, authenticate, access, budget, handler, request, work, setTime: (value: number) => { time = value; } };
}

/** An up-front check that finds room in both shares. */
const ROOM = { accountLeftUsd: 100, newAccountsLeftUsd: null };

/** The data of each server-sent event in a followed response. */
async function streamed(response: Response): Promise<Record<string, unknown>[]> {
  return (await response.text()).split('\n\n').filter(Boolean).map(block => JSON.parse(block.replace(/^data: /, '')));
}

describe('a followed meal analysis', () => {
  it('streams each step, then the saved outcome, and replays it to plain and followed requests alike', async () => {
    const h = harness();
    h.analyze.mockImplementationOnce(async (_input, onProgress) => {
      onProgress?.({ step: 'look' });
      onProgress?.({ step: 'search', products: ['Fixture samosas'] });
      return { items: [{ name: 'Samosas' }], usage: { thinkingTokens: 7 } };
    });
    const response = await h.request({ hint: 'six samosas', progress: true });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/event-stream');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
    const events = await streamed(response);
    expect(events.slice(0, 2)).toEqual([{ type: 'progress', step: 'look' }, { type: 'progress', step: 'search', products: ['Fixture samosas'] }]);
    expect(events[2]).toMatchObject({ type: 'result', status: 200, body: { items: [{ name: 'Samosas' }], usage: { thinkingTokens: 7 }, analysisVersion: ANALYSIS_VERSION } });
    expect(events).toHaveLength(3);
    // The option is not part of the meal: one analysis, one result.
    const plain = await h.request({ hint: 'six samosas' });
    expect(plain.headers.get('content-type')).toBe('application/json');
    expect(await plain.json()).toMatchObject({ replayed: true, requestId: (events[2].body as { requestId: string }).requestId });
    expect(await (await h.request({ hint: 'six samosas', progress: true })).json()).toMatchObject({ replayed: true });
    expect(h.analyze).toHaveBeenCalledOnce();
    expect(h.analyze.mock.calls[0][0]).toEqual({ images: [], hint: 'six samosas', clarificationUsed: false });
  });

  it('runs to its saved result after the app goes away', async () => {
    const h = harness();
    let finish!: (value: Record<string, unknown>) => void;
    h.analyze.mockImplementationOnce((_input, onProgress) => new Promise(done => { onProgress?.({ step: 'look' }); finish = done; }));
    const response = await h.request({ hint: 'six samosas', progress: true });
    await response.body!.cancel();
    finish({ items: [{ name: 'Samosas' }], usage: {} });
    expect(h.work).toHaveLength(1);
    await Promise.all(h.work);
    expect(await (await h.request({ hint: 'six samosas' })).json()).toMatchObject({ replayed: true, items: [{ name: 'Samosas' }] });
    expect(h.analyze).toHaveBeenCalledOnce();
  });

  it('streams a failure as its saved outcome, without upstream text', async () => {
    const h = harness();
    h.analyze.mockRejectedValueOnce(Object.assign(new Error('secret upstream response'), { usage: { thinkingTokens: 3 } }));
    const events = await streamed(await h.request({ hint: 'six samosas', progress: true }));
    expect(events.at(-1)).toMatchObject({ type: 'result', status: 502, body: { code: 'analysis_failed', usage: { thinkingTokens: 3 } } });
    expect(JSON.stringify(events)).not.toContain('secret');
    expect((await h.request({ hint: 'six samosas' })).status).toBe(502);
  });

  it('answers refusals, the daily limit and the other actions with plain JSON', async () => {
    const h = harness({ maxAttempts: 1 });
    expect((await h.request({ hint: 'six samosas', progress: 'yes' })).status).toBe(400);
    expect((await h.request({ hint: 'six samosas', progress: true }, 'bad')).status).toBe(401);
    await (await h.request({ hint: 'first meal', progress: true })).text();
    const limited = await h.request({ hint: 'second meal', progress: true });
    expect(limited.status).toBe(429);
    expect(limited.headers.get('content-type')).toBe('application/json');
    const serving = await h.request({ action: 'interpret-serving', progress: true, food: { name: 'Samosas', serving_size: 5, serving_unit: 'piece', calories: 300, protein: 10, carbs: 30, fat: 15 }, text: 'six of them, I think' }, 'friend');
    expect(serving.headers.get('content-type')).toBe('application/json');
    expect(h.analyze).toHaveBeenCalledOnce();
  });
});

describe('authenticated food analysis gateway', () => {
  it('fails closed on broad origins or excessive daily request limits', () => {
    for (const override of [{ maxAttempts: 41 }, { maxAttempts: 0 }, { maxAttempts: 1.5 }, { allowedOrigins: ['*'] }, { allowedOrigins: ['capacitor://localhost'] }]) {
      expect(() => validateConfig({ ...config, ...override })).toThrow();
    }
    expect(() => validateConfig(config)).not.toThrow();
    // The app sends no Origin, so no browser origin at all is fine.
    expect(() => validateConfig({ ...config, allowedOrigins: [] })).not.toThrow();
  });

  it('accepts any normally authenticated user and rejects unsigned requests/origins before storage or model access', async () => {
    const h = harness();
    expect((await h.request({ hint: 'six samosas' }, 'bad')).status).toBe(401);
    expect((await h.request({ hint: 'six samosas' }, 'valid', 'https://evil.example')).status).toBe(403);
    expect(h.ledger.assertPrivate).not.toHaveBeenCalled();
    for (const token of ['valid', 'friend', 'other']) {
      const response = await h.request({ hint: 'six samosas' }, token);
      expect(response.status).toBe(200);
      expect(response.headers.get('access-control-allow-origin')).toBe('http://localhost:8081');
      expect(response.headers.get('cache-control')).toBe('no-store');
    }
    expect(h.analyze).toHaveBeenCalledTimes(3);
  });

  it('allows authenticated text-only and photo-only meals without storing submitted payloads', async () => {
    const h = harness();
    expect((await h.request({ hint: '  six chicken samosas  ' })).status).toBe(200);
    expect(h.analyze).toHaveBeenNthCalledWith(1, { images: [], hint: 'six chicken samosas', clarificationUsed: false });
    expect((await h.request({ images: [photo] })).status).toBe(200);
    expect(h.analyze).toHaveBeenNthCalledWith(2, { images: [photo], hint: '', clarificationUsed: false });
    expect(JSON.stringify([...h.objects.values()])).not.toContain('imageBase64');
    expect(JSON.stringify([...h.objects.values()])).not.toContain('six chicken samosas');
  });

  it('rejects malformed/oversized descriptions, image encodings and actual file type mismatches', () => {
    for (const body of [{}, { hint: 'rice' }, { hint: 'x'.repeat(1501) }, { images: [photo, photo, photo] },
      { images: [{ ...photo, imageBase64: '!!!!' }] }, { images: [{ ...photo, imageBase64: 'YQ==' }] },
      { images: [{ ...photo, mimeType: 'image/gif' }] }, { images: [{ ...photo, angle: 'front' }] },
      { images: [{ ...photo, imageBase64: 'A'.repeat(4_400_004) }] }, { hint: 123 }]) {
      expect(() => normalizeInput(body)).toThrow();
    }
    expect(normalizeInput({ images: [{ angle: 'top', mimeType: 'image/png', imageBase64: btoa('\x89PNG\r\n\x1a\n') }] }).images).toHaveLength(1);
    expect(normalizeInput({ images: [{ angle: 'side', mimeType: 'image/webp', imageBase64: btoa('RIFF1234WEBP') }] }).images).toHaveLength(1);
  });

  it('validates image signatures from only the first 16 base64 chars without full atob/btoa roundtrip', () => {
    const jpegBase64 = btoa(`\xff\xd8\xff${'A'.repeat(3000)}`);
    const pngBase64 = btoa(`\x89PNG\r\n\x1a\n${'B'.repeat(3000)}`);
    const webpBase64 = btoa(`RIFF1234WEBP${'C'.repeat(3000)}`);
    const atobSpy = vi.spyOn(globalThis, 'atob');
    const btoaSpy = vi.spyOn(globalThis, 'btoa');
    try {
      const normalized = normalizeInput({
        images: [
          { angle: 'top', mimeType: 'image/jpeg', imageBase64: jpegBase64 },
          { angle: 'side', mimeType: 'image/webp', imageBase64: webpBase64 },
        ],
      });
      expect(normalized.images).toEqual([
        { angle: 'side', mimeType: 'image/webp', imageBase64: webpBase64 },
        { angle: 'top', mimeType: 'image/jpeg', imageBase64: jpegBase64 },
      ]);
      expect(normalizeInput({ images: [{ angle: 'top', mimeType: 'image/png', imageBase64: pngBase64 }] }).images[0].imageBase64).toBe(pngBase64);
      expect(atobSpy).toHaveBeenCalledTimes(3);
      for (const [slice] of atobSpy.mock.calls) {
        expect(slice.length).toBeLessThanOrEqual(16);
      }
      expect(btoaSpy).not.toHaveBeenCalled();
    } finally {
      atobSpy.mockRestore();
      btoaSpy.mockRestore();
    }
  });

  it('normalizes the clarification budget and rejects non-boolean values', () => {
    expect(normalizeInput({ hint: 'six samosas' }).clarificationUsed).toBe(false);
    expect(normalizeInput({ hint: 'six samosas', clarificationUsed: true }).clarificationUsed).toBe(true);
    for (const clarificationUsed of ['true', 'false', 1, null, {}]) {
      expect(() => normalizeInput({ hint: 'six samosas', clarificationUsed })).toThrow();
    }
  });

  it('uses a separate request identity after the one clarification while preserving replay and daily accounting', async () => {
    const h = harness();
    const first = await (await h.request({ hint: 'six samosas' })).json();
    const explicitUnused = await (await h.request({ hint: 'six samosas', clarificationUsed: false })).json();
    expect(explicitUnused).toMatchObject({ requestId: first.requestId, replayed: true });
    const answered = await (await h.request({ hint: 'six samosas', clarificationUsed: true })).json();
    expect(answered.requestId).not.toBe(first.requestId);
    expect(h.analyze).toHaveBeenNthCalledWith(2, { images: [], hint: 'six samosas', clarificationUsed: true });
    expect((await (await h.request({ hint: 'six samosas', clarificationUsed: true })).json()).replayed).toBe(true);
    expect(h.analyze).toHaveBeenCalledTimes(2);
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 2 });
  });

  it('does not replay a v1 label-question dead end under the updated analysis version', async () => {
    const h = harness({ maxAttempts: 2 });
    const input = { images: [], hint: 'six samosas' };
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify({ version: 'gemini-tavily-v1', input })));
    const oldRequestId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const base = `food-v1/${USER}/2026-09-05`;
    h.objects.set(`${base}/slots/0.json`, { requestId: oldRequestId, analysisVersion: 'gemini-tavily-v1', createdAt: new Date(NOW).toISOString() });
    h.objects.set(`${base}/results/${oldRequestId}.json`, { status: 200, body: { requestId: oldRequestId, items: [], clarification: 'Could you add the exact package nutrition label?' } });
    const result = await (await h.request(input)).json();
    expect(result.requestId).not.toBe(oldRequestId);
    expect(result.analysisVersion).not.toBe('gemini-tavily-v1');
    expect(result.items).toHaveLength(1);
    expect(h.analyze).toHaveBeenCalledOnce();
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 2 });
  });

  it('bounds streamed bodies even without content-length and rejects invalid JSON/method', async () => {
    const h = harness();
    const headers = { authorization: 'Bearer valid', 'content-type': 'application/json' };
    const huge = new Request('http://trial', { method: 'POST', headers, body: ' '.repeat(9_000_001) });
    expect((await h.handler(huge)).status).toBe(413);
    expect((await h.handler(new Request('http://trial', { method: 'POST', headers, body: '{bad' }))).status).toBe(400);
    expect((await h.handler(new Request('http://trial'))).status).toBe(405);
    expect((await h.handler(new Request('http://trial', { method: 'OPTIONS', headers: { origin: 'http://localhost:8081' } }))).status).toBe(204);
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('atomically claims concurrent identical requests and replays the saved outcome without another paid call', async () => {
    const h = harness();
    let resolve!: (value: { foods: { name: string }[]; usage: { inputTokens: number; outputTokens: number; thinkingTokens: number } }) => void;
    h.analyze.mockImplementationOnce(() => new Promise(done => { resolve = done; }));
    const first = h.request({ hint: 'six samosas' });
    await vi.waitFor(() => expect(h.analyze).toHaveBeenCalledTimes(1));
    const pending = await h.request({ hint: '  six samosas ' });
    expect(pending.status).toBe(409);
    const { requestId } = await pending.json();
    expect((await h.request({ action: 'status', requestId })).status).toBe(409);
    resolve({ foods: [{ name: 'Samosas' }], usage: { inputTokens: 50, outputTokens: 25, thinkingTokens: 10 } });
    expect((await first).status).toBe(200);
    const replay = await (await h.request({ hint: 'six samosas' })).json();
    expect(replay).toMatchObject({ requestId, replayed: true, usage: { thinkingTokens: 10 } });
    expect((await h.request({ action: 'status', requestId }, 'friend')).status).toBe(404);
    expect((await h.request({ action: 'status', requestId })).status).toBe(200);
    expect((await h.request({ hint: 'six samosas' })).status).toBe(200);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });

  it('enforces the daily fixed-slot quota under concurrent distinct requests and reports usage', async () => {
    const h = harness({ maxAttempts: 2 });
    const results = await Promise.all(Array.from({ length: 10 }, (_, n) => h.request({ hint: `meal number ${n}` })));
    expect(results.filter(response => response.status === 200)).toHaveLength(2);
    expect(results.filter(response => response.status === 429)).toHaveLength(8);
    expect(h.analyze).toHaveBeenCalledTimes(2);
    const status = await (await h.request({ action: 'status' })).json();
    expect(status).toMatchObject({ date: '2026-09-05', maxAttempts: 2, attemptsUsed: 2 });
    expect(status.attempts).toHaveLength(2);
    expect(status.attempts[0].usage).toMatchObject({ thinkingTokens: 5 });
  });

  it('retains failed calls and their usage, sanitizes errors and never refunds a slot', async () => {
    const h = harness({ maxAttempts: 1 });
    h.analyze.mockRejectedValueOnce(Object.assign(new Error('secret key and upstream response'), { usage: { thinkingTokens: 99 } }));
    const first = await h.request({ hint: 'six samosas' });
    expect(first.status).toBe(502);
    const body = await first.json();
    expect(body.usage).toEqual({ thinkingTokens: 99 });
    expect(JSON.stringify(body)).not.toContain('secret');
    expect((await h.request({ hint: 'six samosas' })).status).toBe(502);
    expect((await h.request({ hint: 'other meal' })).status).toBe(429);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });

  it('fails closed on ambiguous storage errors before paid call; a lost saved result never repeats a paid call', async () => {
    const h = harness();
    vi.mocked(h.ledger.insert).mockRejectedValueOnce(new Error('network failed during claim'));
    expect((await h.request({ hint: 'six samosas' })).status).toBe(503);
    expect(h.analyze).not.toHaveBeenCalled();
    const original = h.ledger.insert;
    h.ledger.insert = async (path, value) => {
      if (path.includes('/results/')) throw new Error('lost write response');
      return original(path, value);
    };
    expect((await h.request({ hint: 'six samosas' })).status).toBe(503);
    expect((await h.request({ hint: 'six samosas' })).status).toBe(409);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });

  it('does not proceed if the private bucket check fails', async () => {
    const h = harness();
    vi.mocked(h.ledger.assertPrivate).mockRejectedValueOnce(new Error('public bucket'));
    expect((await h.request({ hint: 'six samosas' })).status).toBe(503);
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('versions Tavily request identity without resetting quota consumed by old Google requests', async () => {
    const h = harness({ maxAttempts: 2 });
    const input = normalizeInput({ hint: 'six samosas' });
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(JSON.stringify(input)));
    const oldRequestId = Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
    const base = `food-v1/${USER}/2026-09-05`;
    h.objects.set(`${base}/slots/0.json`, { requestId: oldRequestId, createdAt: new Date(NOW).toISOString() });
    h.objects.set(`${base}/results/${oldRequestId}.json`, { status: 200, body: { requestId: oldRequestId, summary: 'Old grounded answer', usage: { estimatedTokenUsd: 0.001, searchUsdIfAllowanceExhausted: 0.014 } } });
    const response = await (await h.request({ hint: 'six samosas' })).json();
    expect(response.requestId).not.toBe(oldRequestId);
    expect(response.analysisVersion).toBe(ANALYSIS_VERSION);
    expect(response.summary).not.toBe('Old grounded answer');
    expect(h.analyze).toHaveBeenCalledTimes(1);
    expect((await h.request({ hint: 'another meal' })).status).toBe(429);
    const status = await (await h.request({ action: 'status' })).json();
    expect(status.attemptsUsed).toBe(2);
    expect(status.attempts.map((attempt: { analysisVersion: string }) => attempt.analysisVersion)).toEqual(['legacy-google', ANALYSIS_VERSION]);
    expect(status.attempts[0].usage.searchUsdIfAllowanceExhausted).toBe(0.014);
    expect((await (await h.request({ hint: 'six samosas' })).json()).replayed).toBe(true);
    expect(h.analyze).toHaveBeenCalledTimes(1);
  });

  it('stores normalized meal provenance and usage, excluding internal research payload fields', async () => {
    const h = harness();
    h.analyze.mockResolvedValueOnce({ provider: 'gemini', researchProvider: 'tavily', model: 'gemini-3.8-flash',
      summary: 'Meal ready.', items: [{ name: 'Samosas', calories: 180 }], sources: [{ title: 'Product', url: 'https://example.com/food' }],
      originalText: '{"summary":"Meal ready.","items":[{"name":"Samosas","calories":180}]}',
      usage: { modelCalls: 3, estimatedTokenUsd: 0.013, webResearch: { provider: 'tavily', reportedCredits: 2, complete: true } },
      fetchedPages: ['FULL SOURCE PAGE MUST NOT BE RETAINED'], toolTranscript: ['INTERNAL RESEARCH'], searchSuggestionsHtml: '<div>OLD GOOGLE SUGGESTIONS</div>',
    });
    const result = await (await h.request({ hint: 'six samosas' })).json();
    expect(result.researchProvider).toBe('tavily');
    expect(result.usage.modelCalls).toBe(3);
    expect(result.sources).toEqual([{ title: 'Product', url: 'https://example.com/food' }]);
    const stored = JSON.stringify([...h.objects.values()]);
    expect(stored).not.toContain('FULL SOURCE PAGE');
    expect(stored).not.toContain('INTERNAL RESEARCH');
    expect(stored).not.toContain('OLD GOOGLE SUGGESTIONS');
  });

  it('isolates owners and resets the request quota at the next UTC date without enrollment configuration', async () => {
    const h = harness({ maxAttempts: 1 });
    const first = await (await h.request({ hint: 'six samosas' })).json();
    expect(first.limits).toEqual({ date: '2026-09-05', maxAttempts: 1 });
    expect((await h.request({ hint: 'different meal' })).status).toBe(429);
    expect((await h.request({ action: 'status', requestId: first.requestId }, 'other')).status).toBe(404);
    expect((await h.request({ hint: 'different meal', userId: USER }, 'other')).status).toBe(200);
    const ownStatus = await (await h.request({ action: 'status' })).json();
    expect(ownStatus.attemptsUsed).toBe(1);
    h.setTime(Date.parse('2026-09-06T00:00:00Z'));
    const fresh = await (await h.request({ action: 'status' })).json();
    expect(fresh).toMatchObject({ date: '2026-09-06', attemptsUsed: 0 });
    expect((await h.request({ action: 'status', requestId: first.requestId })).status).toBe(404);
    expect((await h.request({ hint: 'six samosas' })).status).toBe(200);
    expect(h.analyze).toHaveBeenCalledTimes(3);
    expect([...h.objects.keys()].filter(path => path.includes('/slots/'))).toEqual(expect.arrayContaining([
      `food-v1/${USER}/2026-09-05/slots/0.json`,
      'food-v1/33333333-3333-4333-8333-333333333333/2026-09-05/slots/0.json',
      `food-v1/${USER}/2026-09-06/slots/0.json`,
    ]));
  });
});

describe('Supabase storage ledger adapter', () => {
  const ledger = (response: Response) => {
    const send = vi.fn<typeof fetch>(async () => response);
    return { send, api: createStorageLedger({ url: 'https://project.supabase.co', serviceRoleKey: 'server-secret', bucket: 'food-trial', fetch: send }) };
  };
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

  it('uses insert-only uploads and recognizes only explicit object collisions', async () => {
    const ok = ledger(json({ Key: 'claim' }));
    expect(await ok.api.insert('trial/user/slots/0.json', { requestId: 'hash' })).toBe(true);
    expect(ok.send.mock.calls[0]?.[1]).toMatchObject({ method: 'POST', headers: { 'x-upsert': 'false' } });
    for (const error of [{ code: 'ResourceAlreadyExists' }, { error: 'Duplicate', message: 'The resource already exists' }]) {
      expect(await ledger(json(error, 400)).api.insert('claim', {})).toBe(false);
    }
    for (const error of [{ error: 'Bad Request' }, { code: 'AccessDenied' }, { code: 'NoSuchBucket' }]) {
      await expect(ledger(json(error, 400)).api.insert('claim', {})).rejects.toThrow('Ledger claim failed');
    }
  });

  it('requires an existing private bucket, caches verification per instance, and distinguishes missing objects from storage failure', async () => {
    const ok = ledger(json({ id: 'food-trial', public: false }));
    await expect(ok.api.assertPrivate()).resolves.toBeUndefined();
    await expect(ok.api.assertPrivate()).resolves.toBeUndefined();
    expect(ok.send).toHaveBeenCalledTimes(1);
    await expect(ledger(json({ id: 'food-trial', public: true })).api.assertPrivate()).rejects.toThrow();
    await expect(ledger(json({ code: 'NoSuchBucket' }, 404)).api.read('claim')).rejects.toThrow();
    expect(await ledger(json({ code: 'NoSuchKey' }, 404)).api.read('claim')).toBeNull();
    expect(await ledger(json({ error: 'not_found', message: 'Object not found' }, 400)).api.read('claim')).toBeNull();
  });
});


describe('serving interpretation through the shared gateway', () => {
  const food = { name: 'Samosas', serving_size: 5, serving_unit: 'pieces' };
  const input = { action: 'interpret-serving', text: 'six of them, I think', food };
  const localInput = { action: 'interpret-serving', text: 'I ate 6 pieces', food };
  it('authenticates, dispatches without meal research, and replays identical requests', async () => {
    const h = harness();
    expect((await h.request(input, 'bad')).status).toBe(401);
    expect(h.interpretServing).not.toHaveBeenCalled();
    const first = await (await h.request(input)).json();
    const again = await (await h.request(input)).json();
    expect(first).toMatchObject({ analysisVersion: 'gemini-serving-v1', interpretation: { servings: 1.2 } });
    expect(again).toMatchObject({ replayed: true, requestId: first.requestId });
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.interpretServing).toHaveBeenCalledOnce();
    const changedFood = await (await h.request({ ...input, food: { ...food, serving_size: 3 } })).json();
    expect(changedFood.requestId).not.toBe(first.requestId);
    expect(h.interpretServing).toHaveBeenCalledTimes(2);
  });
  it('shares meal quota and rejects invalid definitions before a paid call', async () => {
    const h = harness({ maxAttempts: 1 });
    expect((await h.request({ ...input, food: { ...food, serving_size: 0 } })).status).toBe(400);
    expect(h.interpretServing).not.toHaveBeenCalled();
    expect((await h.request(input)).status).toBe(200);
    expect((await h.request({ hint: 'rice and chicken' })).status).toBe(429);
    expect(h.analyze).not.toHaveBeenCalled();
  });
  it('resolves plain amounts locally without claiming quota, leaking budget or calling Gemini', async () => {
    const h = harness({ maxAttempts: 1 }, 0.01);
    h.budget.setEnabled(false);
    const response = await h.request(localInput);
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      provider: 'gemini',
      model: FOOD_TRIAL_MODEL,
      analysisVersion: 'gemini-serving-v1',
      interpretation: { status: 'resolved', quantity: 6, optionId: 'defined', servings: 1.2, unit: 'piece', basisQuantity: 5 },
    });
    expect(h.interpretServing).not.toHaveBeenCalled();
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.budget.claim).not.toHaveBeenCalled();
    expect(h.budget.committedUsd('2026-09-05')).toBe(0);
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 0 });
    // Even with zero daily allowance, plain unit conversions stay free for approved accounts.
    h.access.mockResolvedValue({ approved: true, dailyLimit: 0 });
    const juice = { name: 'Pulp Free Orange Juice', serving_size: 1, serving_unit: 'serving', serving_label: '1 cup' };
    const converted = await (await h.request({ action: 'interpret-serving', text: '272 ML', food: juice })).json();
    expect(converted.interpretation.status).toBe('resolved');
    expect(converted.interpretation.servings).toBeCloseTo(1.1497, 3);
    for (const text of ['1,5 cups', '1½ cups']) {
      const result = await (await h.request({ ...localInput, text, food: juice })).json();
      expect(result.interpretation).toMatchObject({ status: 'resolved', servings: 1.5 });
    }
    expect(h.interpretServing).not.toHaveBeenCalled();
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.budget.claim).not.toHaveBeenCalled();
    // Unapproved callers are still rejected before local resolution.
    h.access.mockResolvedValue({ approved: false, dailyLimit: 0 });
    expect((await h.request(localInput)).status).toBe(403);
  });
});

describe('approval, each account’s limit, the daily budget and the off-switch', () => {
  const serving = { action: 'interpret-serving', text: 'six of them, I think', food: { name: 'Samosas', serving_size: 5, serving_unit: 'pieces' } };
  const slots = (h: ReturnType<typeof harness>, user = USER) => [...h.objects.keys()].filter(path => path.startsWith(`food-v1/${user}/2026-09-05/slots/`));

  it('refuses an account that is not approved before reading, claiming or paying for anything', async () => {
    const h = harness();
    h.access.mockResolvedValue({ approved: false, dailyLimit: 0 });
    for (const body of [{ hint: 'six samosas' }, { hint: 'six samosas', progress: true }, { action: 'status' }, serving]) {
      const response = await h.request(body);
      expect(response.status).toBe(403);
      expect(response.headers.get('content-type')).toBe('application/json');
      expect(await response.json()).toMatchObject({ code: 'not_approved' });
    }
    expect(h.access).toHaveBeenCalledWith(USER);
    expect(h.ledger.assertPrivate).not.toHaveBeenCalled();
    expect(h.ledger.read).not.toHaveBeenCalled();
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.budget.claim).not.toHaveBeenCalled();
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.interpretServing).not.toHaveBeenCalled();
  });

  it('fails closed when approval cannot be checked', async () => {
    const h = harness();
    h.access.mockRejectedValue(new Error('database down'));
    const response = await h.request({ hint: 'six samosas' });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ code: 'analysis_unavailable' });
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.analyze).not.toHaveBeenCalled();
  });

  it('uses each account’s own daily limit, capped by the configured ceiling', async () => {
    const h = harness({ maxAttempts: 3 });
    h.access.mockResolvedValue({ approved: true, dailyLimit: 1 });
    expect((await h.request({ hint: 'first meal' })).status).toBe(200);
    const limited = await h.request({ hint: 'second meal' });
    expect(limited.status).toBe(429);
    expect(await limited.json()).toMatchObject({ code: 'daily_quota_exhausted' });
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ maxAttempts: 1, attemptsUsed: 1 });
    // A raised limit (the owner's 24) still stops at the ceiling.
    h.access.mockResolvedValue({ approved: true, dailyLimit: 24 });
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ maxAttempts: 3 });
    expect(h.analyze).toHaveBeenCalledOnce();
  });

  it('refuses an account with no allowance before claiming anything', async () => {
    const h = harness();
    h.access.mockResolvedValue({ approved: true, dailyLimit: 0 });
    const response = await h.request({ hint: 'first meal' });
    expect(response.status).toBe(429);
    expect(await response.json()).toMatchObject({ code: 'daily_quota_exhausted' });
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.budget.claim).not.toHaveBeenCalled();
  });

  it('reserves once per paid action, settles to the recorded cost, and never charges a replay or a status check', async () => {
    const h = harness();
    h.analyze.mockResolvedValueOnce({ items: [{ name: 'Samosas' }], usage: { estimatedTokenUsd: 0.02, webResearch: { estimatedUsd: 0.016 } } });
    await h.request({ hint: 'six samosas' });
    await h.request({ hint: 'six samosas' });
    await h.request({ hint: 'six samosas', progress: true }).then(response => response.text());
    // The serving fake reports no cost, so its reservation stands.
    await h.request(serving);
    const status = await (await h.request({ action: 'status' })).json();
    expect(status).toMatchObject({ attemptsUsed: 2, globalLimitReached: false, aiEnabled: true });
    expect(h.budget.claim).toHaveBeenCalledTimes(2);
    expect(h.budget.claims.size).toBe(2);
    expect(h.budget.committedUsd('2026-09-05')).toBeCloseTo(0.036 + RESERVE_USD['interpret-serving'], 5);
    expect(h.analyze).toHaveBeenCalledOnce();
  });

  it('stops paid calls for everyone at the budget, without using up anyone’s own count', async () => {
    // Room for two meal reservations, not three.
    const h = harness({}, 0.87);
    expect((await h.request({ hint: 'first meal' })).status).toBe(200);
    expect((await h.request({ hint: 'friend meal' }, 'friend')).status).toBe(200);
    const refused = await h.request({ hint: 'second meal' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'global_quota_exhausted', error: expect.stringContaining('everyone') });
    expect(h.analyze).toHaveBeenCalledTimes(2);
    // Refused before any claim: this account still has two of its three left.
    expect(slots(h)).toHaveLength(1);
    // A cheaper action still fits.
    expect((await h.request(serving)).status).toBe(200);
    // An earlier result still replays at the ceiling, free.
    expect(await (await h.request({ hint: 'first meal' })).json()).toMatchObject({ replayed: true });
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ globalLimitReached: true });
    // The next UTC date starts over.
    h.setTime(Date.parse('2026-09-06T00:00:01Z'));
    expect((await h.request({ hint: 'second meal' })).status).toBe(200);
    expect(h.analyze).toHaveBeenCalledTimes(3);
  });

  it('frees the unused part of a reservation for the next request', async () => {
    const h = harness({}, 0.85);
    h.analyze.mockResolvedValue({ items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: 0.05, webResearch: { estimatedUsd: 0 } } });
    for (const meal of ['one', 'two', 'three', 'four']) expect((await h.request({ hint: `meal ${meal}` }, meal === 'one' ? 'valid' : 'friend')).status).toBe(200);
    expect(h.budget.committedUsd('2026-09-05')).toBeCloseTo(0.2, 6);
  });

  it('never reserves past the budget under concurrent requests from many accounts', async () => {
    const h = harness({}, 1);
    // Every request passes the up-front check before any claim lands.
    h.budget.status = vi.fn(async () => ({ enabled: true, budgetUsd: 1, committedUsd: 0, ...ROOM }));
    const tokens = ['valid', 'friend', 'other'];
    const responses = await Promise.all(Array.from({ length: 9 }, (_, index) => h.request({ hint: `meal number ${index}` }, tokens[index % 3])));
    const statuses = responses.map(response => response.status);
    // $0.40 each: two fit in $1.00, a third would not.
    expect(statuses.filter(status => status === 200)).toHaveLength(2);
    expect(statuses.filter(status => status === 429)).toHaveLength(7);
    expect(h.analyze).toHaveBeenCalledTimes(2);
    expect(h.budget.committedUsd('2026-09-05')).toBeLessThanOrEqual(1);
    // A refusal leaves no saved failure. It can run as soon as there is room.
    const refusedIndex = statuses.findIndex(status => status === 429);
    const again = await h.request({ hint: `meal number ${refusedIndex}` }, tokens[refusedIndex % 3]);
    expect(again.status).toBe(429);
    expect(await again.json()).not.toHaveProperty('replayed');
    expect(h.analyze).toHaveBeenCalledTimes(2);
    expect([...h.objects.keys()].filter(path => path.includes('/slots/'))).toHaveLength(2);
    h.budget.setBudget(2);
    expect((await h.request({ hint: `meal number ${refusedIndex}` }, tokens[refusedIndex % 3])).status).toBe(200);
  });

  it('keeps spending within the budget when every request costs up to its reservation', async () => {
    const h = harness({ maxAttempts: 40 }, 2);
    h.budget.status = vi.fn(async () => ({ enabled: true, budgetUsd: 2, committedUsd: 0, ...ROOM }));
    let spent = 0;
    let call = 0;
    h.analyze.mockImplementation(async () => {
      // Spread from free to the full reservation, the same on every run.
      const cost = ((call++ * 37) % 101) / 100 * RESERVE_USD['food-analysis'];
      spent += cost;
      return { items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: cost } };
    });
    const tokens = ['valid', 'friend', 'other'];
    await Promise.all(Array.from({ length: 60 }, (_, index) => h.request({ hint: `meal number ${index}` }, tokens[index % 3])));
    expect(spent).toBeLessThanOrEqual(2);
    // Recorded in whole millionths of a dollar, rounded up.
    expect(h.budget.committedUsd('2026-09-05')).toBeCloseTo(spent, 3);
  });

  it('stops every paid call at once when AI is switched off, and still replays saved results', async () => {
    const h = harness();
    expect((await h.request({ hint: 'first meal' })).status).toBe(200);
    h.budget.setEnabled(false);
    const paused = await h.request({ hint: 'second meal' });
    expect(paused.status).toBe(503);
    expect(await paused.json()).toMatchObject({ code: 'analysis_paused' });
    expect((await h.request(serving)).status).toBe(503);
    expect(slots(h)).toHaveLength(1);
    expect(await (await h.request({ hint: 'first meal' })).json()).toMatchObject({ replayed: true });
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ aiEnabled: false });
    // Switched back on: the refused meal was never counted, so it runs.
    h.budget.setEnabled(true);
    expect((await h.request({ hint: 'second meal' })).status).toBe(200);
    expect(h.analyze).toHaveBeenCalledTimes(2);
  });

  it('fails closed, without a paid call, when the budget cannot be read or claimed', async () => {
    const h = harness();
    h.budget.status = vi.fn(async () => { throw new Error('rpc down'); });
    expect((await h.request({ hint: 'first meal' })).status).toBe(503);
    expect(h.ledger.insert).not.toHaveBeenCalled();
    // The status check still answers; it just leaves the shared parts out.
    const status = await (await h.request({ action: 'status' })).json();
    expect(status).toMatchObject({ attemptsUsed: 0 });
    expect(status).not.toHaveProperty('globalLimitReached');
    expect(status).not.toHaveProperty('aiEnabled');

    const g = harness();
    g.budget.claim = vi.fn(async () => { throw new Error('rpc down'); });
    const failed = await g.request({ hint: 'first meal', progress: true });
    expect(failed.status).toBe(503);
    expect(failed.headers.get('content-type')).toBe('application/json');
    expect(g.objects.size).toBe(0);
    expect(await (await g.request({ hint: 'first meal' })).json()).toMatchObject({ code: 'analysis_unavailable' });
    expect(g.analyze).not.toHaveBeenCalled();
  });

  it('keeps the reservation when settling fails', async () => {
    const h = harness();
    h.budget.settle = vi.fn(async () => { throw new Error('rpc down'); });
    h.analyze.mockResolvedValueOnce({ items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: 0.01 } });
    expect((await h.request({ hint: 'first meal' })).status).toBe(200);
    expect(h.budget.committedUsd('2026-09-05')).toBeCloseTo(RESERVE_USD['food-analysis'], 6);
  });
});

describe('recorded cost of a request', () => {
  it('adds model and web research cost, and is unknown when any part is', () => {
    expect(recordedCostUsd({ estimatedTokenUsd: 0.02, webResearch: { estimatedUsd: 0.016 } })).toBeCloseTo(0.036, 9);
    expect(recordedCostUsd({ estimatedTokenUsd: 0.001 })).toBe(0.001);
    expect(recordedCostUsd({ estimatedTokenUsd: null, knownEstimatedTokenUsd: 0.01 })).toBeNull();
    // A call that was never answered is charged at the most it can have cost.
    expect(recordedCostUsd({ estimatedTokenUsd: null, maxTokenUsd: 0.05, webResearch: { estimatedUsd: 0.008 } })).toBeCloseTo(0.058, 9);
    expect(recordedCostUsd({ estimatedTokenUsd: 0.02, webResearch: {} })).toBeNull();
    expect(recordedCostUsd({ estimatedTokenUsd: -1 })).toBeNull();
    expect(recordedCostUsd(undefined)).toBeNull();
  });
});

describe('a fair share of the daily budget', () => {
  const DAY = '2026-09-05';
  const OTHER = '33333333-3333-4333-8333-333333333333';
  const cheap = { items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: 0.05 } };
  /** Analyses that run until told to finish. */
  const held = (h: ReturnType<typeof harness>) => {
    const finish: Array<(value: Record<string, unknown>) => void> = [];
    h.analyze.mockImplementation(() => new Promise(done => { finish.push(done); }));
    return finish;
  };

  it('refuses an account at its own share while another account still runs', async () => {
    const h = harness({ maxAttempts: 40 }, 5, { accountUsd: 1.25 });
    // The mock reports no cost, so each request keeps its $0.40: three fit.
    for (const meal of ['one', 'two', 'three']) expect((await h.request({ hint: `meal ${meal}` })).status).toBe(200);
    const refused = await h.request({ hint: 'meal four' });
    expect(refused.status).toBe(429);
    expect(await refused.json()).toMatchObject({ code: 'daily_quota_exhausted', error: expect.stringContaining('your share') });
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 3, accountLimitReached: true, globalLimitReached: false });
    // Nothing was claimed for the refused meal, and nobody else notices.
    expect([...h.objects.keys()].filter(path => path.includes('/claims/'))).toHaveLength(3);
    expect(await (await h.request({ action: 'status' }, 'friend')).json()).toMatchObject({ accountLimitReached: false, globalLimitReached: false });
    expect((await h.request({ hint: 'meal four' }, 'friend')).status).toBe(200);
    expect(h.analyze).toHaveBeenCalledTimes(4);
  });

  it('holds one account to its share when its requests all arrive at once', async () => {
    const h = harness({ maxAttempts: 40 }, 5, { accountUsd: 1.25 });
    h.budget.status = vi.fn(async () => ({ enabled: true, budgetUsd: 5, committedUsd: 0, ...ROOM }));
    const responses = await Promise.all(Array.from({ length: 12 }, (_, index) => h.request({ hint: `meal number ${index}` })));
    expect(responses.filter(response => response.status === 200)).toHaveLength(3);
    expect(h.budget.committedUsd(DAY)).toBeCloseTo(1.2, 6);
    expect((await h.request({ hint: 'friend meal' }, 'friend')).status).toBe(200);
  });

  it('uses only three attempts when four meals race and lets the fourth meal retry', async () => {
    const h = harness({ maxAttempts: 4 }, 5, { accountUsd: 1.25 });
    h.budget.status = vi.fn(async () => ({ enabled: true, budgetUsd: 5, committedUsd: 0, ...ROOM }));
    const finish = held(h);
    const hints = ['meal one', 'meal two', 'meal three', 'meal four'];
    const responses = hints.map(hint => h.request({ hint }));
    await vi.waitFor(() => expect(finish).toHaveLength(3));
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 3 });
    finish.forEach(done => done(cheap));
    const rejected = (await Promise.all(responses)).findIndex(r => r.status === 429);
    expect(rejected).toBeGreaterThanOrEqual(0);
    h.analyze.mockResolvedValue(cheap);
    expect((await h.request({ hint: hints[rejected] })).status).toBe(200);
    expect(await (await h.request({ action: 'status' })).json()).toMatchObject({ attemptsUsed: 4 });
  });

  it('gives the room back as soon as its own analyses finish, and the same meal then runs', async () => {
    const h = harness({ maxAttempts: 40 }, 5, { accountUsd: 1.25 });
    const finish = held(h);
    const running = ['one', 'two', 'three'].map(meal => h.request({ hint: `meal ${meal}` }));
    await vi.waitFor(() => expect(finish).toHaveLength(3));
    expect((await h.request({ hint: 'meal four' })).status).toBe(429);
    finish.forEach(done => done(cheap));
    await Promise.all(running);
    h.analyze.mockResolvedValue(cheap);
    expect((await h.request({ hint: 'meal four' })).status).toBe(200);
  });

  it('keeps new accounts, however many, out of the part everyone else has', async () => {
    const h = harness({ maxAttempts: 40 }, 5, { accountUsd: 1.25, newAccountsUsd: 2.5, newAccounts: [USER, OTHER] });
    // Two new accounts, five requests each: $2.50 holds six reservations.
    const statuses: number[] = [];
    for (let index = 0; index < 10; index++) statuses.push((await h.request({ hint: `meal number ${index}` }, index % 2 ? 'valid' : 'other')).status);
    expect(statuses.filter(status => status === 200)).toHaveLength(6);
    const g = harness({ maxAttempts: 40 }, 5, { newAccountsUsd: 0.4, newAccounts: [USER, OTHER] });
    expect((await g.request({ hint: 'meal one' })).status).toBe(200);
    const refused = await g.request({ hint: 'meal two' }, 'other');
    expect(await refused.json()).toMatchObject({ code: 'new_accounts_exhausted', error: expect.stringContaining('new accounts') });
    expect(await (await g.request({ action: 'status' }, 'other')).json()).toMatchObject({ globalLimitReached: false, accountLimitReached: false, newAccountsLimitReached: true });
    // An account that is not new is not affected.
    expect(await (await g.request({ action: 'status' }, 'friend')).json()).toMatchObject({ globalLimitReached: false });
    expect((await g.request({ hint: 'meal two' }, 'friend')).status).toBe(200);
  });

  it('writes nothing for an account that is out of requests, however often it asks', async () => {
    const h = harness({ maxAttempts: 2 });
    h.ledger.listPrefix = vi.fn(async (prefix: string) =>
      [...h.objects].filter(([path]) => path.startsWith(prefix)).map(([path, value]) => ({ path, value })));
    for (const meal of ['one', 'two']) expect((await h.request({ hint: `meal ${meal}` })).status).toBe(200);
    const rows = h.objects.size;
    for (let index = 0; index < 5; index++) {
      const refused = await h.request({ hint: `another meal ${index}` });
      expect(refused.status).toBe(429);
      expect(await refused.json()).toMatchObject({ code: 'daily_quota_exhausted' });
    }
    expect(h.objects.size).toBe(rows);
    expect(h.budget.claim).toHaveBeenCalledTimes(2);
  });
});

describe('every reservation is released', () => {
  const DAY = '2026-09-05';
  const HINT = { hint: 'six samosas' };
  const gemini = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
  /** The gateway with the real meal, serving or target adapter and a scripted Google. */
  function live(fetcher: typeof fetch) {
    vi.stubGlobal('fetch', fetcher);
    const h = harness();
    h.analyze.mockImplementation(async (input, onProgress) => ({ ...await analyzeMeal(input, 'gemini-key', 'tavily-key', onProgress) }));
    const handler = createTrialHandler({
      config, ledger: h.ledger, analyze: h.analyze, authenticate: h.authenticate, access: h.access, budget: h.budget, now: () => NOW,
      interpretServing: input => interpretServing(input, 'gemini-key'), suggestTargets: input => suggestTargets(input, 'gemini-key'),
    });
    const request = (body: unknown) => handler(new Request('http://trial', {
      method: 'POST', headers: { authorization: 'Bearer valid', 'content-type': 'application/json' }, body: JSON.stringify(body),
    }));
    return { ...h, request };
  }
  const serving = { action: 'interpret-serving', text: 'six of them, I think', food: { name: 'Samosas', serving_size: 5, serving_unit: 'pieces' } };
  const targets = {
    action: 'suggest-targets', goals: 'Lose a little fat and keep my strength.',
    context: { sex: 'male', age: 30, height_cm: 180, activity: 'moderately_active', current_goal: 'cut' },
  };
  afterEach(() => vi.unstubAllGlobals());

  it.each([400, 429, 500, 503])('charges nothing when Google refuses the request (%s)', async status => {
    for (const body of [HINT, serving, targets]) {
      const h = live(vi.fn(async () => gemini({ error: { message: 'no' } }, status)));
      expect((await h.request(body)).status).toBe(502);
      expect(h.budget.claims.size).toBe(1);
      expect(h.budget.committedUsd(DAY)).toBe(0);
    }
  });

  it('charges nothing for a prompt Google blocks', async () => {
    const h = live(vi.fn(async () => gemini({ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' }, usageMetadata: { promptTokenCount: 300 } })));
    expect((await h.request(HINT)).status).toBe(502);
    expect(h.budget.committedUsd(DAY)).toBe(0);
  });

  it.each([
    ['2026-12-30', [53220, 30180, 37860]],
    ['2027-01-01', [106440, 60360, 75720]],
  ] as const)('fully reserves and prices every timeout on %s', async (when, costs) => {
    vi.useFakeTimers({ toFake: ['Date'] });
    try {
      vi.setSystemTime(new Date(when));
      const h = live(vi.fn(async () => { throw new DOMException('timed out', 'TimeoutError'); }));
      for (const body of [HINT, serving, targets]) expect((await h.request(body)).status).toBe(502);
      const claims = [...h.budget.claims.values()];
      expect(claims.map(c => c.cost)).toEqual(costs);
      for (const claim of claims) expect(claim.cost!).toBeLessThanOrEqual(claim.reserved);
    } finally { vi.useRealTimers(); }
  });

  it('charges a half-finished analysis for the part that ran', async () => {
    const planned = { candidates: [{ finishReason: 'STOP', content: { parts: [{ text: JSON.stringify({ products: [], needsFoodIdentity: false }) }] } }],
      usageMetadata: { promptTokenCount: 4000, candidatesTokenCount: 1000, thoughtsTokenCount: 1000 } };
    const h = live(vi.fn().mockResolvedValueOnce(gemini(planned)).mockResolvedValueOnce(gemini({}, 503)));
    expect((await h.request(HINT)).status).toBe(502);
    expect(h.budget.committedUsd(DAY)).toBeGreaterThan(0);
    expect(h.budget.committedUsd(DAY)).toBeLessThan(0.03);
  });

  it('settles even when the result cannot be saved, as when the account was just deleted', async () => {
    for (const progress of [false, true]) {
      const h = harness();
      h.analyze.mockResolvedValue({ items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: 0.02 } });
      const insert = h.ledger.insert;
      h.ledger.insert = vi.fn(async (path, value) => {
        if (path.includes('/results/')) throw new Error('Ledger claim failed');
        return insert(path, value);
      });
      const response = await h.request({ ...HINT, progress });
      if (progress) expect((await streamed(response)).at(-1)).toMatchObject({ type: 'result', status: 503 });
      else expect(response.status).toBe(503);
      expect(h.budget.committedUsd(DAY)).toBeCloseTo(0.02, 6);
    }
  });

  it('settles after the app goes away, with or without steps', async () => {
    for (const progress of [false, true]) {
      const h = harness();
      let finish!: (value: Record<string, unknown>) => void;
      h.analyze.mockImplementationOnce(() => new Promise(done => { finish = done; }));
      const response = h.request({ ...HINT, progress });
      await vi.waitFor(() => expect(h.work).toHaveLength(1));
      if (progress) await (await response).body!.cancel();
      finish({ items: [{ name: 'Meal' }], usage: { estimatedTokenUsd: 0.02 } });
      // The runtime was asked to keep the work alive, so it settles on its own.
      await Promise.all(h.work);
      expect(h.budget.committedUsd(DAY)).toBeCloseTo(0.02, 6);
    }
  });

  it('gives back a reservation whose confirmation was lost', async () => {
    const h = harness();
    const claim = h.budget.claim.bind(h.budget);
    h.budget.claim = vi.fn(async request => { await claim(request); throw new Error('connection lost'); });
    expect((await h.request(HINT)).status).toBe(503);
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.budget.claims.size).toBe(0);
    expect(h.objects.size).toBe(0);
    expect(h.budget.committedUsd(DAY)).toBe(0);
    h.budget.claim = claim;
    expect((await h.request(HINT)).status).toBe(200);
  });

  it('saves a result with characters the database refuses, without them', async () => {
    const h = harness();
    h.analyze.mockResolvedValueOnce({ items: [{ name: 'Sam\0osa', notes: 'cut \ud83c' }], summary: '\udf55 fine 🍕', usage: { estimatedTokenUsd: 0.02 } });
    const body = await (await h.request(HINT)).json();
    expect(body).toMatchObject({ items: [{ name: 'Samosa', notes: 'cut ' }], summary: ' fine 🍕' });
    const saved = JSON.stringify([...h.objects].find(([path]) => path.includes('/results/'))![1]);
    expect(saved).not.toMatch(/\\u0000|\\ud83c|\\udf55/);
  });
});

describe('gateway P1 optimizations (prefix listing, assertPrivate cache, EdgeRuntime settlement)', () => {
  it.each([false, true])('can show the same allowance without reading any meals (legacy fallback %s)', async (legacy) => {
    const h = harness({ maxAttempts: 3 });
    const base = `food-v1/${USER}/2026-09-05`;
    const slotPrefix = `${base}/slots/`;
    const requestId = 'a'.repeat(64);
    // One finished, one pending, a gap, and one outside the current allowance.
    h.objects.set(`${slotPrefix}0.json`, { requestId });
    h.objects.set(`${slotPrefix}2.json`, { requestId: 'b'.repeat(64) });
    h.objects.set(`${slotPrefix}3.json`, { requestId: 'c'.repeat(64) });
    h.objects.set(`${base}/results/${requestId}.json`, { status: 200, body: { usage: { outputTokens: 7 } } });
    h.ledger.hasLegacyFallback = () => legacy;
    h.ledger.listPrefix = vi.fn(async (prefix: string) =>
      [...h.objects].filter(([path]) => path.startsWith(prefix)).map(([path, value]) => ({ path, value })));
    h.budget.status = vi.fn(async () => ({ enabled: false, budgetUsd: 5, committedUsd: 5, ...ROOM }));
    const summary = await (await h.request({ action: 'status', summaryOnly: true })).json();
    expect(summary).toEqual({
      date: '2026-09-05', maxAttempts: 3, attemptsUsed: 2, aiEnabled: false, globalLimitReached: true, accountLimitReached: false,
    });
    if (legacy) {
      expect(h.ledger.listPrefix).not.toHaveBeenCalled();
      expect(vi.mocked(h.ledger.read).mock.calls.map(([path]) => path)).toEqual(
        [0, 1, 2].map((index) => `${slotPrefix}${index}.json`),
      );
    } else {
      expect(h.ledger.listPrefix).toHaveBeenCalledTimes(1);
      expect(h.ledger.listPrefix).toHaveBeenCalledWith(slotPrefix);
      expect(h.ledger.read).not.toHaveBeenCalled();
    }
    const detailed = await (await h.request({ action: 'status' })).json();
    expect(detailed).toMatchObject(summary);
    expect(detailed.attempts).toHaveLength(2);
    expect(detailed.attempts[0].usage).toEqual({ outputTokens: 7 });
    const replay = await (await h.request({ action: 'status', requestId, summaryOnly: true })).json();
    expect(replay).toEqual({ usage: { outputTokens: 7 }, replayed: true });
    expect(h.ledger.insert).not.toHaveBeenCalled();
    expect(h.analyze).not.toHaveBeenCalled();
    expect(h.budget.claim).not.toHaveBeenCalled();
  });

  it('caches assertPrivate across subsequent requests and status polls', async () => {
    const h = harness();
    expect((await h.request({ action: 'status' })).status).toBe(200);
    expect((await h.request({ hint: 'six samosas' })).status).toBe(200);
    expect((await h.request({ action: 'status' })).status).toBe(200);
    expect(h.ledger.assertPrivate).toHaveBeenCalledTimes(1);
  });

  it('uses listPrefix to jump directly to the next unused slot, retries on race collision, and reads status in one query', async () => {
    const h = harness({ maxAttempts: 40 });
    h.ledger.listPrefix = vi.fn(async (prefix: string) =>
      [...h.objects.entries()]
        .filter(([path]) => path.startsWith(prefix))
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([path, value]) => ({ path, value: structuredClone(value) })),
    );
    const base = `food-v1/${USER}/2026-09-05`;
    // Pre-populate 12 slots (0..11) to verify numeric ordering (10, 11 after 2..9) and skip probing.
    for (let i = 0; i < 12; i++) {
      const reqId = i.toString(16).padStart(64, '0');
      h.objects.set(`${base}/slots/${i}.json`, { requestId: reqId, createdAt: new Date(NOW + i * 1000).toISOString(), analysisVersion: ANALYSIS_VERSION });
      h.objects.set(`${base}/results/${reqId}.json`, { status: 200, body: { requestId: reqId, analysisVersion: ANALYSIS_VERSION, usage: { thinkingTokens: i } } });
    }

    // Status uses a single prefix query and zero individual reads, sorted numerically 0..11.
    const statusRes = await h.request({ action: 'status' });
    expect(statusRes.status).toBe(200);
    const status = await statusRes.json();
    expect(status.attemptsUsed).toBe(12);
    expect(status.attempts.map((a: { usage: { thinkingTokens: number } }) => a.usage.thinkingTokens)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    expect(h.ledger.listPrefix).toHaveBeenCalledTimes(1);
    expect(h.ledger.listPrefix).toHaveBeenCalledWith(`${base}/`);
    expect(h.ledger.read).not.toHaveBeenCalled();

    // New meal jumps straight to slot 12 (never probing 0..11). Simulate a race collision on slot 12 -> lands on slot 13.
    const origInsert = h.ledger.insert;
    const slotInserts: string[] = [];
    h.ledger.insert = vi.fn(async (path, value) => {
      if (path.includes('/slots/')) slotInserts.push(path);
      if (path === `${base}/slots/12.json`) return false;
      return origInsert(path, value);
    });
    const res = await h.request({ hint: 'thirteenth meal' });
    expect(res.status).toBe(200);
    expect(slotInserts).toEqual([`${base}/slots/12.json`, `${base}/slots/13.json`]);
  });

  it('falls back to per-slot read on status when hasLegacyFallback(date) is true, and uses listPrefix once past cutover', async () => {
    const h = harness({ maxAttempts: 2 });
    const listPrefix = vi.fn(async () => []);
    let legacyActive = true;
    h.ledger.listPrefix = listPrefix;
    h.ledger.hasLegacyFallback = () => legacyActive;
    const base = `food-v1/${USER}/2026-09-05`;
    const reqId = 'a'.repeat(64);
    h.objects.set(`${base}/slots/0.json`, { requestId: reqId, createdAt: new Date(NOW).toISOString(), analysisVersion: ANALYSIS_VERSION });
    h.objects.set(`${base}/results/${reqId}.json`, { status: 200, body: { requestId: reqId, analysisVersion: ANALYSIS_VERSION } });

    // Pre-cutover / unset cutover: must use ledger.read so legacy Storage slots are counted.
    const pre = await (await h.request({ action: 'status' })).json();
    expect(pre.attemptsUsed).toBe(1);
    expect(listPrefix).not.toHaveBeenCalled();

    // Post-cutover: switches to single listPrefix query.
    legacyActive = false;
    vi.mocked(h.ledger.read).mockClear();
    await h.request({ action: 'status' });
    expect(listPrefix).toHaveBeenCalledTimes(1);
    expect(h.ledger.read).not.toHaveBeenCalled();
  });

  it('offloads budget.settle onto EdgeRuntime.waitUntil so SSE results are not blocked on settlement', async () => {
    const h = harness();
    let finishSettle!: () => void;
    let settled = false;
    h.budget.settle = vi.fn(() => new Promise<void>(resolve => {
      finishSettle = () => { settled = true; resolve(); };
    }));
    h.analyze.mockResolvedValueOnce({ items: [{ name: 'Samosas' }], usage: { estimatedTokenUsd: 0.02 } });

    const bgWork: Promise<unknown>[] = [];
    vi.stubGlobal('EdgeRuntime', { waitUntil: (promise: Promise<unknown>) => { bgWork.push(promise); } });
    try {
      const response = await h.request({ hint: 'six samosas', progress: true });
      const events = await streamed(response);
      expect(events.at(-1)).toMatchObject({ type: 'result', status: 200 });
      // Final SSE event arrived BEFORE budget.settle resolved!
      expect(settled).toBe(false);
      expect(bgWork).toHaveLength(1);
      finishSettle();
      await Promise.all(bgWork);
      expect(settled).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});
