import { describe, it, expect, vi, afterEach } from 'vitest';
vi.mock('@/preview/flag', () => ({ isPreviewActive: () => false }));
import { aiLimitOf, interpretFoodServing, analyzeFoodTrial, getFoodTrialStatus, getFoodAnalysisMode, saveFoodAnalysisMode, previewFoodTrialResult, servingNeedsAi } from '@/lib/foodTrial';
afterEach(() => vi.unstubAllGlobals());
// Typed like fetch so tests can read the request URL and body they sent.
type FetchStub = (url: string, init: { body: string }) => Promise<Response>;
describe('hosted food trial transport', () => {
  it('uses the hosted endpoint for text-only without worker settings and leaves review unconfirmed', async () => {
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify(previewFoodTrialResult)));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' });
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toContain('/functions/v1/analyze-food-trial');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ images: [], hint: 'six samosas' });
    expect(result.items[0].amountConfirmed).toBe(false);
  });
  it('does not retry a network failure that may already have been billed', async () => {
    const fetcher = vi.fn(async () => { throw new TypeError('Network failed'); });
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('same input');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('says a failure without the service’s own words plainly, never as a status code alone', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response('', { status: 503 })));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('Food analysis isn’t available right now. Try again in a moment.');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Daily limit reached.' }), { status: 429 })));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('Daily limit reached.');
  });
  it('names the reason when the AI can’t take a request today', async () => {
    const refusal = async (code: string, status: number) => {
      vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code, error: 'No.' }), { status })));
      return analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' }).catch((error: unknown) => error);
    };
    expect(aiLimitOf(await refusal('daily_quota_exhausted', 429))).toBe('daily');
    expect(aiLimitOf(await refusal('global_quota_exhausted', 429))).toBe('everyone');
    expect(aiLimitOf(await refusal('analysis_paused', 503))).toBe('paused');
    expect(aiLimitOf(await refusal('analysis_unavailable', 503))).toBeNull();
    expect(aiLimitOf(new Error('Network failed'))).toBeNull();
  });
  it('does not fallback when the model is unavailable or substituted', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, model: 'different-model' }))));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('unexpected model');
  });
  it('rejects the old Google research service even with the correct model', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, researchProvider: undefined }))));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('needs an update');
  });
  it('maps provenance after filtering unsafe URLs and preserves supplied amounts', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult,
      sources: [{ title: 'unsafe', url: 'javascript:alert(1)' }, { title: 'label', url: 'https://example.com/label' }],
      items: [{ ...previewFoodTrialResult.items[0], sourceIndexes: [0, 1], amountConfirmed: true }],
      searchSuggestionsHtml: '<script>ignored</script>',
    }))));
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' });
    expect(result.sources).toEqual([{ title: 'label', url: 'https://example.com/label' }]);
    expect(result.items[0].sourceIndexes).toEqual([0]);
    expect(result.items[0].amountConfirmed).toBe(true);
    expect(result.searchSuggestionsHtml).toBeNull();
  });
  it('accepts one clarification with no foods and rejects a contradictory saveable result', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, items: [], clarification: 'Which package size?' })));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' });
    expect(result.clarification).toBe('Which package size?');
    expect(result.items).toEqual([]);
    fetcher.mockImplementation(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, clarification: 'Which package size?' })));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token' })).rejects.toThrow('clarification details');
  });
  it('marks an answered or skipped clarification as consumed for the hosted model', async () => {
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify(previewFoodTrialResult)));
    vi.stubGlobal('fetch', fetcher);
    const hint = 'Lunch\nQuestion: What is the main food?\nAnswer: Chicken';
    const result = await analyzeFoodTrial({ images: [], hint, accessToken: 'user-token', clarificationUsed: true });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ images: [], hint, clarificationUsed: true });
    expect(result.items).toHaveLength(1);
  });
  it('never forwards a second question from a stale or noncompliant backend', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, items: [], clarification: 'Could you add the exact package nutrition label?' })));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeFoodTrial({ images: [], hint: 'Chicken with sauce; use an estimate', accessToken: 'user-token', clarificationUsed: true })).rejects.toThrow('couldn’t make an estimate');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('does not turn an empty final estimate into another clarification screen', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, items: [], clarification: null }))));
    await expect(analyzeFoodTrial({ images: [], hint: 'Unknown lunch', accessToken: 'user-token', clarificationUsed: true })).rejects.toThrow('No food could be identified');
  });
  it('rejects empty inputs before network and sends photos plus hint', async () => {
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify(previewFoodTrialResult)));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeFoodTrial({ images: [], hint: '', accessToken: 'user-token' })).rejects.toThrow('description');
    expect(fetcher).not.toHaveBeenCalled();
    const images = [{ angle: 'top' as const, imageBase64: 'AAAA', mimeType: 'image/jpeg' }];
    await analyzeFoodTrial({ images, hint: 'rice', accessToken: 'user-token' });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ images, hint: 'rice' });
  });
  it('status is read only and food mode does not overwrite the worker/coach provider', async () => {
    const stored = new Map([['hyper.photo-worker.provider', 'anthropic']]);
    vi.stubGlobal('localStorage', { getItem: (k: string) => stored.get(k) ?? null, setItem: (k: string, v: string) => stored.set(k, v) });
    saveFoodAnalysisMode('gemini');
    expect(getFoodAnalysisMode()).toBe('gemini');
    expect(stored.get('hyper.photo-worker.provider')).toBe('anthropic');
    const fetcher = vi.fn<FetchStub>(async () => new Response('{}'));
    vi.stubGlobal('fetch', fetcher);
    await getFoodTrialStatus('token');
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ action: 'status', summaryOnly: true });
  });
});


describe('serving interpretation transport', () => {
  const food = { name: 'Samosas', serving_size: 5, serving_unit: 'pieces' };
  it('sends only serving context and recomputes a returned multiplier', async () => {
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify({ provider: 'gemini', model: previewFoodTrialResult.model,
      interpretation: { status: 'resolved', quantity: 6, optionId: 'defined', servings: 999, calories: 999 } })));
    vi.stubGlobal('fetch', fetcher);
    const result = await interpretFoodServing({ ...food, calories: 250 } as typeof food, 'six of them, I think', 'token');
    expect(result).toMatchObject({ servings: 1.2, quantity: 6 });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ action: 'interpret-serving', food, text: 'six of them, I think' });
  });
  it('converts a plain amount on the device without a request', async () => {
    const fetcher = vi.fn<FetchStub>();
    vi.stubGlobal('fetch', fetcher);
    const juice = { name: 'Orange Juice', serving_size: 1, serving_unit: 'serving', serving_label: '1 cup' };
    const result = await interpretFoodServing(juice, '272 ML', 'token');
    expect(result.status === 'resolved' && result.servings).toBeCloseTo(1.15, 2);
    expect(await interpretFoodServing(food, 'I ate 6 pieces', 'token')).toMatchObject({ servings: 1.2 });
    expect(fetcher).not.toHaveBeenCalled();
  });
  it('keeps decimal commas, leading decimals and mixed fractions on the phone', async () => {
    const oats = { name: 'Oats', serving_size: 1, serving_unit: 'cup', calories: 140 };
    const token = vi.fn(async () => 'test-token');
    const fetcher = vi.fn<FetchStub>();
    vi.stubGlobal('fetch', fetcher);
    for (const [text, servings] of [
      ['1,5 cups', 1.5], ['0,25 cups', 0.25], ['.5 cup', 0.5], ['1½ cups', 1.5],
      ['2 ¼ cups', 2.25], ['I had 1,5 servings', 1.5], ['125,5 cal', 0.896], ['1,200.5 cal', 8.575],
    ] as const) {
      expect(servingNeedsAi(oats, text)).toBe(false);
      expect(await interpretFoodServing(oats, text, token)).toMatchObject({ status: 'resolved', servings });
    }
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    for (const text of ['1,000 cups', '1,2,3 cups', '1.2,3 cal', '1½ cups and a bit', '1½–2 cups', '1,5 handfuls']) {
      expect(servingNeedsAi(oats, text)).toBe(true);
    }
  });
  it('keeps a measured glass on-device and requests a token only for an ambiguous amount', async () => {
    const glass = { name: 'Orange juice (no pulp)', serving_size: 1, serving_unit: 'glass (8 fl oz)' };
    const token = vi.fn(async () => 'test-token');
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify({
      provider: 'gemini', model: previewFoodTrialResult.model,
      interpretation: { status: 'clarification', message: 'How much juice?' },
    })));
    vi.stubGlobal('fetch', fetcher);
    for (const text of ['340ml', '340g']) {
      expect(servingNeedsAi(glass, text)).toBe(false);
      expect(await interpretFoodServing(glass, text, token)).toMatchObject({ status: 'resolved', quantity: 340 });
    }
    expect(token).not.toHaveBeenCalled();
    expect(fetcher).not.toHaveBeenCalled();
    expect(servingNeedsAi(glass, 'some juice')).toBe(true);
    expect(await interpretFoodServing(glass, 'some juice', token)).toMatchObject({ status: 'clarification' });
    expect(token).toHaveBeenCalledOnce();
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('knows which amounts need the AI, so only those ask permission first', () => {
    const juice = { name: 'Orange Juice', serving_size: 1, serving_unit: 'serving', serving_label: '1 cup' };
    expect(servingNeedsAi(juice, '272 ML')).toBe(false);
    expect(servingNeedsAi(juice, 'a big glass, mostly ice')).toBe(true);
  });
  it('preserves ambiguity without a multiplier and never retries a network failure', async () => {
    const fetcher = vi.fn(async () => new Response(JSON.stringify({ provider: 'gemini', model: previewFoodTrialResult.model,
      interpretation: { status: 'clarification', message: 'How many pieces?' } })));
    vi.stubGlobal('fetch', fetcher);
    expect(await interpretFoodServing(food, 'a handful', 'token')).toEqual({ status: 'clarification', message: 'How many pieces?' });
    fetcher.mockImplementation(async () => { throw new TypeError('offline'); });
    await expect(interpretFoodServing(food, 'six-ish pieces', 'token')).rejects.toThrow('Retry the same description');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects a stale service response without changing the amount', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify(previewFoodTrialResult))));
    await expect(interpretFoodServing(food, 'six-ish pieces', 'token')).rejects.toThrow('service update');
  });
});

describe('following a hosted analysis', () => {
  /** A server-sent stream that arrives in small pieces, as a phone network delivers it. */
  const sse = (events: unknown[], pieceSize = 7) => {
    const text = events.map(event => `data: ${JSON.stringify(event)}\n\n`).join('');
    const bytes = new TextEncoder().encode(text);
    return new Response(new ReadableStream({
      start(controller) {
        for (let at = 0; at < bytes.length; at += pieceSize) controller.enqueue(bytes.slice(at, at + pieceSize));
        controller.close();
      },
    }), { headers: { 'content-type': 'text/event-stream; charset=utf-8' } });
  };
  it('asks to follow, hands over each valid step and returns the outcome', async () => {
    const fetcher = vi.fn<FetchStub>(async () => sse([
      { type: 'progress', step: 'look' },
      { type: 'progress', step: 'search', products: ['Fixture samosas – “6 pack”'] },
      { type: 'progress', step: 'warp-drive' },
      { type: 'result', status: 200, body: previewFoodTrialResult },
    ]));
    vi.stubGlobal('fetch', fetcher);
    const steps: unknown[] = [];
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: step => steps.push(step) });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ images: [], hint: 'six samosas', progress: true });
    expect(steps).toEqual([{ step: 'look' }, { step: 'search', products: ['Fixture samosas – “6 pack”'] }]);
    expect(result.items[0].name).toBe(previewFoodTrialResult.items[0].name);
  });
  it('reads a plain reply from a service without steps (older, replayed or refused)', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ ...previewFoodTrialResult, replayed: true }), { headers: { 'content-type': 'application/json' } })));
    const steps: unknown[] = [];
    expect((await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: step => steps.push(step) })).items).toHaveLength(1);
    expect(steps).toEqual([]);
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ error: 'Today’s limit has been reached.' }), { status: 429, headers: { 'content-type': 'application/json' } })));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: () => {} })).rejects.toThrow('Today’s limit');
  });
  it('shows a failed outcome’s own words, and a cut-off stream as an interrupted connection', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([{ type: 'progress', step: 'look' }, { type: 'result', status: 502, body: { code: 'analysis_failed', error: 'Analysis did not finish successfully.' } }])));
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: () => {} })).rejects.toThrow('Analysis did not finish successfully.');
    const fetcher = vi.fn(async () => sse([{ type: 'progress', step: 'look' }]));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: () => {} })).rejects.toThrow('Your analysis may still be running');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('asks for the one reply, without steps, where the runtime has no TextDecoder to read them', async () => {
    const fetcher = vi.fn<FetchStub>(async () => new Response(JSON.stringify(previewFoodTrialResult), { headers: { 'content-type': 'application/json' } }));
    vi.stubGlobal('fetch', fetcher);
    vi.stubGlobal('TextDecoder', undefined);
    const steps: unknown[] = [];
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: step => steps.push(step) });
    expect(JSON.parse(fetcher.mock.calls[0][1].body)).toEqual({ images: [], hint: 'six samosas' });
    expect(result.items).toHaveLength(1);
    expect(steps).toEqual([]);
  });
  it('keeps going when the screen fails to draw a step', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => sse([{ type: 'progress', step: 'look' }, { type: 'result', status: 200, body: previewFoodTrialResult }])));
    const result = await analyzeFoodTrial({ images: [], hint: 'six samosas', accessToken: 'user-token', onProgress: () => { throw new Error('unmounted'); } });
    expect(result.items).toHaveLength(1);
  });
});
