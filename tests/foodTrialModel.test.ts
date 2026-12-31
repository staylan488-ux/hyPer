import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { analyzeMeal, buildMealRequest, buildPlanningRequest, mealUsage, parseMealResponse, trialFoodTotals, validateTrialItems, MealAnalysisError } from '../supabase/functions/analyze-food-trial/model';
const input = { images: [], hint: 'six Fixture samosas' };
const labelText = 'Fixture samosas\nServing 3 pieces\nCalories 180\nProtein 6 g\nCarbs 24 g\nFat 7 g';
const source = { title: 'Manufacturer', url: 'https://example.com/samosas', description: 'Fixture samosas', content: labelText };
const labelSupport = { origin: 'web', sourceIndex: 0, productQuote: 'Fixture samosas', servingQuote: 'Serving 3 pieces', caloriesQuote: 'Calories 180', proteinQuote: 'Protein 6 g', carbsQuote: 'Carbs 24 g', fatQuote: 'Fat 7 g' };
const item = { productIndex: 0, name: 'Fixture samosas', quantity: 6, unit: 'piece', basisQuantity: 3, calories: 180, protein: 6, carbs: 24, fat: 7, evidence: 'label', notes: 'Six pieces reported; preparation not specified.', amountQuote: 'six Fixture samosas', labelSupport };
const meal = (items: unknown[] = [item], summary = 'Six pieces ready to review.') => ({ summary, clarification: null, items });
const usageMetadata = { promptTokenCount: 5000, candidatesTokenCount: 1000, thoughtsTokenCount: 1000, cachedContentTokenCount: 0, totalTokenCount: 7000, toolUsePromptTokenCount: 0 };
const envelope = (body: unknown, extra = {}) => ({ candidates: [{ finishReason: 'STOP', content: { parts: [{ thought: true, text: 'hidden thoughts' }, { text: JSON.stringify(body) }] } }], usageMetadata, ...extra });
const json = (value: unknown, status = 200) => new Response(JSON.stringify(value), { status });
const plan = { products: [{ brand: 'Fixture', product: 'samosas', variant: '' }], clarification: null };
function researchFetch(final = meal(), planning: object = plan) {
  return vi.fn()
    .mockResolvedValueOnce(json(envelope(planning)))
    .mockResolvedValueOnce(json({ results: [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }))
    .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
    .mockResolvedValueOnce(json({ results: [{ url: source.url, raw_content: `${labelText}\nPRIVATE FULL PAGE MARKER` }], usage: { credits: 0 } }))
    .mockResolvedValueOnce(json(envelope(final)));
}
beforeEach(() => { vi.useFakeTimers({ toFake: ['Date'] }); vi.setSystemTime(new Date('2026-09-05')); });
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); vi.useRealTimers(); });
describe('Gemini + independent web food pipeline', () => {
  it('uses exact REST format with medium reasoning, no Google grounding or unsupported sampling', () => {
    const body = buildMealRequest(input);
    expect(body.contents[0].parts[0]).toEqual({ text: input.hint });
    expect(body).not.toHaveProperty('tools');
    expect(body.store).toBe(false);
    expect(body.generationConfig).toMatchObject({ thinkingConfig: { thinkingLevel: 'MEDIUM' }, maxOutputTokens: 8192, responseFormat: { text: { mimeType: 'APPLICATION_JSON' } } });
    expect(body.generationConfig).not.toHaveProperty('temperature');
    expect(body.generationConfig.responseFormat.text.schema).toMatchObject({ properties: { clarification: { type: 'null' } } });
  });
  it('uses a simpler final wire grammar while enforcing bounds locally', () => {
    const schema = JSON.stringify(buildMealRequest(input).generationConfig.responseFormat.text.schema);
    expect(schema).not.toMatch(/minimum|maximum|maxItems/);
    expect(() => validateTrialItems(Array.from({ length: 13 }, () => item))).toThrow('food list');
    expect(() => validateTrialItems([{ ...item, calories: 10001 }])).toThrow('nutrition numbers');
    expect(() => validateTrialItems([{ ...item, quantity: 0 }])).toThrow('portion basis');
  });
  it('preserves bounded finalizer error diagnostics and usage without provider text or retries', async () => {
    const upstream = { error: { code: 400, status: 'INVALID_ARGUMENT', message: 'Response schema is too complex. PRIVATE PROMPT gemini-key https://private.example/full-page' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], clarification: null }))).mockResolvedValueOnce(json(upstream, 400));
    vi.stubGlobal('fetch', fetcher);
    const error = await analyzeMeal(input, 'gemini-key', 'tavily-key').catch(e => e) as MealAnalysisError;
    expect(error.diagnostic).toEqual({ provider: 'gemini', phase: 'finalizer', httpStatus: 400, status: 'INVALID_ARGUMENT', category: 'schema_complexity' });
    // Google does not bill the refused call, so the cost is the first one's.
    expect(error.usage).toMatchObject({ modelCalls: 2, estimatedTokenUsd: 0.01125, knownEstimatedTokenUsd: 0.01125 });
    expect(JSON.stringify(error)).not.toMatch(/PRIVATE|gemini-key|private.example|too complex/);
    expect(error.message).not.toContain('schema');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('sends photos with description to Gemini', () => {
    const body = buildMealRequest({ hint: 'a plate', images: [{ angle: 'top', imageBase64: 'AAAA', mimeType: 'image/jpeg' }] });
    expect(body.contents[0].parts).toContainEqual({ inlineData: { data: 'AAAA', mimeType: 'image/jpeg' } });
  });
  it('preserves label serving values, deterministic arithmetic and explicit user amount', () => {
    const result = parseMealResponse(envelope(meal()), new Date(), 0, input, [source]);
    expect(result.items[0]).toMatchObject({ evidence: 'label', sourceIndexes: [0], amountConfirmed: true });
    expect(trialFoodTotals(result.items[0])).toEqual({ calories: 360, protein: 12, carbs: 48, fat: 14 });
    expect(trialFoodTotals({ ...result.items[0], quantity: 4.5 })).toEqual({ calories: 270, protein: 9, carbs: 36, fat: 10.5 });
    expect(result.originalText).not.toContain('hidden thoughts');
    expect(result.originalText).not.toContain('labelSupport');
  });
  it('rejects live-style bare nutrient quotes even when the values occur on the page', () => {
    const bareSupport = { ...labelSupport, caloriesQuote: '180', proteinQuote: '6 g', carbsQuote: '24 g', fatQuote: '7 g' };
    const result = parseMealResponse(envelope(meal([{ ...item, labelSupport: bareSupport }])), new Date(), 0, input, [source]);
    expect(result.items[0].evidence).toBe('estimate');
    expect(result.items[0].sourceIndexes).toEqual([]);
    const instruction = buildMealRequest(input).systemInstruction.parts[0].text;
    expect(instruction).toContain('must begin with its actual nutrient name');
    expect(instruction).toContain('SAME serving-basis field');
    expect(instruction).toContain('Copy the source exactly');
  });
  it('researches exact products and returns only compact factual provenance', async () => {
    const fetcher = researchFetch(); vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ ...input, hint: 'I am Sinan, lean bulking. I ate six Fixture samosas.' }, 'gemini-key', 'tavily-key');
    expect(result.items[0].evidence).toBe('label');
    expect(result.researchProvider).toBe('tavily');
    expect(result.sources).toEqual([{ title: source.title, url: source.url }]);
    expect(result).not.toHaveProperty('searchSuggestionsHtml');
    expect(result).not.toHaveProperty('groundingSupports');
    expect(JSON.stringify(result)).not.toContain('PRIVATE FULL PAGE MARKER');
    expect(JSON.stringify(result)).not.toContain('labelSupport');
    const requests = fetcher.mock.calls.map(([url, init]) => ({ url, body: JSON.parse(init.body) }));
    const gemini = requests.filter(r => r.url.includes('googleapis'));
    expect(gemini).toHaveLength(3);
    expect(gemini.every(r => r.url.endsWith('/gemini-3.8-flash:generateContent') && r.body.store === false && !r.body.tools)).toBe(true);
    // Medium thinking for the food reasoning; low for picking which pages to read.
    expect(gemini.map(r => r.body.generationConfig.thinkingConfig.thinkingLevel)).toEqual(['MEDIUM', 'LOW', 'MEDIUM']);
    const search = requests.find(r => r.url.endsWith('/search'))!.body;
    expect(search).toMatchObject({ query: 'Fixture samosas nutrition facts serving size', auto_parameters: false, include_answer: false, include_usage: true, search_depth: 'basic' });
    expect(JSON.stringify(requests.filter(r => r.url.includes('tavily')))).not.toMatch(/Sinan|bulking|gemini-key|imageBase64/);
    expect(result.usage).toMatchObject({ modelCalls: 3, promptTokens: 15000, thinkingTokens: 3000, estimatedTokenUsd: 0.03375, knownEstimatedTokenUsd: 0.03375,
      searchQueries: 0, webResearch: { searchRequests: 1, extractedUrls: 1, reportedCredits: 1, knownReportedCredits: 1, estimatedCredits: 1.4, complete: true } });
  });
  it.each(['text', 'photo'])('returns familiar eggs from the first %s interpretation with no web research or second model call', async kind => {
    const hint = kind === 'text' ? 'two boiled eggs' : '';
    const images = kind === 'photo' ? [{ angle: 'top' as const, mimeType: 'image/jpeg', imageBase64: 'AAAA' }] : [];
    const eggs = { ...item, productIndex: null, name: 'Boiled eggs', quantity: 2, basisQuantity: 1,
      calories: 72, protein: 6, carbs: 0.4, fat: 5, evidence: 'estimate', notes: 'Assumed two large eggs.',
      amountQuote: hint, labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: false,
      ...meal([eggs], 'Two eggs, using a typical large egg.') }, { modelVersion: 'gemini-3.8-flash', responseId: 'first-response' })));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ hint, images }, 'g', 't');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(fetcher.mock.calls[0][0]).toContain('/gemini-3.8-flash:generateContent');
    expect(result).toMatchObject({ clarification: null, modelVersion: 'gemini-3.8-flash', responseId: 'first-response', sources: [] });
    expect(result.items[0]).toMatchObject({ name: 'Boiled eggs', evidence: 'estimate', amountConfirmed: kind === 'text', sourceIndexes: [] });
    expect(trialFoodTotals(result.items[0])).toEqual({ calories: 144, protein: 12, carbs: 0.8, fat: 10 });
    expect(result.usage).toMatchObject({ modelCalls: 1, promptTokens: 5000, thinkingTokens: 1000, estimatedTokenUsd: 0.01125, knownEstimatedTokenUsd: 0.01125,
      webResearch: { searchRequests: 0, extractedUrls: 0, reportedCredits: 0, knownReportedCredits: 0, estimatedCredits: 0, complete: true } });
    expect(result.originalText).not.toMatch(/hidden thoughts|labelSupport/);
  });
  it('reports each step of a researched meal as it starts, and how long each took', async () => {
    vi.stubGlobal('fetch', researchFetch());
    const steps: unknown[] = [];
    const result = await analyzeMeal({ ...input, hint: 'I ate six Fixture samosas.' }, 'gemini-key', 'tavily-key', step => steps.push(step));
    expect(steps).toEqual([
      { step: 'look' },
      { step: 'search', products: ['Fixture samosas'] },
      { step: 'compare', pages: 1 },
      { step: 'read', sites: ['example.com'] },
      { step: 'estimate' },
    ]);
    expect(Object.keys(result.usage.stepMs ?? {}).sort()).toEqual(['extract', 'finalizer', 'planner', 'search', 'selection']);
    expect(Object.values(result.usage.stepMs ?? {}).every(ms => Number.isInteger(ms) && ms >= 0)).toBe(true);
    // Steps hold public product names and hostnames only, never the person's words or the page.
    expect(JSON.stringify(steps)).not.toMatch(/I ate|PRIVATE|example\.com\/samosas/);
  });
  it('reports only the first look for a familiar meal, and a failing listener never stops the analysis', async () => {
    const eggs = { ...item, productIndex: null, name: 'Boiled eggs', quantity: 2, basisQuantity: 1, evidence: 'estimate', amountQuote: '', labelSupport: { ...labelSupport, origin: 'none' } };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: false, ...meal([eggs]) }))));
    const listener = vi.fn(() => { throw new Error('screen gone'); });
    const result = await analyzeMeal({ hint: 'two boiled eggs', images: [] }, 'g', 't', listener);
    expect(listener.mock.calls).toEqual([[{ step: 'look' }]]);
    expect(result.items[0].name).toBe('Boiled eggs');
    expect(Object.keys(result.usage.stepMs ?? {})).toEqual(['planner']);
  });
  it('includes the same nutrition basis rules when the first interpretation can complete the meal', () => {
    const body = buildPlanningRequest({ hint: 'two eggs', images: [] });
    const instruction = body.systemInstruction.parts[0].text;
    expect(body).toMatchObject({ store: false, generationConfig: { thinkingConfig: { thinkingLevel: 'MEDIUM' }, responseFormat: { text: { mimeType: 'APPLICATION_JSON' } } } });
    expect(body).not.toHaveProperty('tools');
    expect(instruction).toContain('basisQuantity');
    expect(instruction).toContain('evidence=estimate');
    expect(instruction).toContain('amountQuote');
    expect(instruction).toContain('must begin with its actual nutrient name');
  });
  it('uses supplied label nutrition immediately without researching an already provided product', async () => {
    const supplied = { ...item, productIndex: null, labelSupport: { ...labelSupport, origin: 'description', sourceIndex: null } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: false, ...meal([supplied]) })));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ images: [], hint: `${input.hint}\n${labelText}` }, 'g', 't');
    expect(fetcher).toHaveBeenCalledOnce();
    expect(result.items[0]).toMatchObject({ evidence: 'label', sourceIndexes: [], amountConfirmed: true });
    expect(trialFoodTotals(result.items[0]).calories).toBe(360);
    expect(result.usage).toMatchObject({ modelCalls: 1, webResearch: { searchRequests: 0, extractedUrls: 0 } });
  });
  it('still researches an identified product when planning also includes a premature inline estimate', async () => {
    const premature = meal([{ ...item, calories: 999, evidence: 'estimate' }]);
    const fetcher = researchFetch(meal(), { ...plan, needsFoodIdentity: false, ...premature });
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(fetcher).toHaveBeenCalledTimes(5);
    expect(result.items[0]).toMatchObject({ calories: 180, evidence: 'label' });
    expect(result.usage).toMatchObject({ modelCalls: 3, webResearch: { searchRequests: 1, extractedUrls: 1 } });
  });
  it.each([
    meal([], 'Nothing identified.'),
    { ...meal([]), clarification: 'Could you add a package label?' },
    meal([{ ...item, calories: undefined }]),
    meal([{ ...item, basisQuantity: 0 }]),
    { ...meal(), items: 'not a food list' },
  ])('rejects an invalid inline meal without researching or making a paid retry %#', async inlineMeal => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: false, ...inlineMeal })));
    vi.stubGlobal('fetch', fetcher);
    const error = await analyzeMeal(input, 'g', 't').catch(value => value) as MealAnalysisError;
    expect(error).toBeInstanceOf(MealAnalysisError);
    expect(error.usage).toMatchObject({ modelCalls: 1, knownEstimatedTokenUsd: 0.01125, webResearch: { searchRequests: 0, extractedUrls: 0 } });
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('handles generic photo meals with no searches, clearly estimated portions', async () => {
    const estimate = { ...item, productIndex: null, evidence: 'estimate', amountQuote: '', notes: 'Assumed portion; oil unknown.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], clarification: null }))).mockResolvedValueOnce(json(envelope(meal([estimate], 'Estimated portion; hidden oil is unknown.'))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ hint: '', images: [{ angle: 'top', mimeType: 'image/jpeg', imageBase64: 'AAAA' }] }, 'g', 't');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(result.items[0]).toMatchObject({ evidence: 'estimate', amountConfirmed: false });
    expect(result.summary).toContain('oil');
    expect(result.usage.webResearch?.searchRequests).toBe(0);
  });
  it('accepts supplied label transcription without web provenance, but a plate alone is no proof', () => {
    const supplied = { ...item, labelSupport: { ...labelSupport, origin: 'description', sourceIndex: null } };
    expect(parseMealResponse(envelope(meal([supplied])), new Date(), 0, { images: [], hint: `${input.hint}\n${labelText}` }).items[0].evidence).toBe('label');
    expect(parseMealResponse(envelope(meal()), new Date(), 0, { hint: '', images: [{ angle: 'top', imageBase64: 'AAAA', mimeType: 'image/jpeg' }] }).items[0].evidence).toBe('estimate');
  });
  it.each([
    { sourceIndex: 999 }, { caloriesQuote: 'Calories 999' }, { proteinQuote: 'Fat 7 g' }, { servingQuote: 'Serving 3 grams' }, { productQuote: 'Unrelated product' },
  ])('rejects unsubstantiated label source/value/unit claims %j', overrides => {
    const result = parseMealResponse(envelope(meal([{ ...item, labelSupport: { ...labelSupport, ...overrides } }])), new Date(), 0, input, [source]);
    expect(result.items[0].evidence).toBe('estimate');
    expect(result.summary).toMatch(/estimat/i);
    expect(`${result.summary} ${result.items[0].notes}`).not.toMatch(/check.*package|add.*label/i);
  });
  it('binds quantities to their actual units and nutrients to their own numeric fields', () => {
    const mixed = { ...source, content: 'Fixture samosas\\nServing 3 pieces (100 g)\\nCalories 180 Protein 6 g Carbs 24 g Fat 7 g' };
    const support = { ...labelSupport, servingQuote: 'Serving 3 pieces (100 g)', proteinQuote: 'Protein 6 g Carbs 24 g' };
    const badServing = { ...item, basisQuantity: 100, labelSupport: support };
    expect(parseMealResponse(envelope(meal([badServing])), new Date(), 0, input, [mixed]).items[0].evidence).toBe('estimate');
    const wrongProtein = { ...item, protein: 24, labelSupport: support };
    expect(parseMealResponse(envelope(meal([wrongProtein])), new Date(), 0, input, [mixed]).items[0].evidence).toBe('estimate');
    const valid = { ...item, labelSupport: support };
    expect(parseMealResponse(envelope(meal([valid])), new Date(), 0, input, [mixed]).items[0].evidence).toBe('label');
    const mass = { ...item, unit: 'g', basisQuantity: 100, labelSupport: support };
    expect(parseMealResponse(envelope(meal([mass])), new Date(), 0, input, [mixed]).items[0].evidence).toBe('label');
  });
  it('accepts plural Fats and table separators without binding adjacent nutrient values', () => {
    const tableText = 'Fixture samosas\nServing 3 pieces\n| Calories | 180 |\nProtein : 6 g\nCarbs — 24 g\nFats | 10g | 13%';
    const tableSource = { ...source, content: tableText };
    const tableItem = { ...item, fat: 10, labelSupport: { ...labelSupport, caloriesQuote: '| Calories | 180 |', proteinQuote: 'Protein : 6 g', carbsQuote: 'Carbs — 24 g', fatQuote: 'Fats | 10g | 13%' } };
    expect(parseMealResponse(envelope(meal([tableItem])), new Date(), 0, input, [tableSource]).items[0].evidence).toBe('label');
    const badItem = { ...tableItem, fat: 13 };
    expect(parseMealResponse(envelope(meal([badItem])), new Date(), 0, input, [tableSource]).items[0].evidence).toBe('estimate');
    const wrongField = { ...tableItem, fat: 6, labelSupport: { ...tableItem.labelSupport, fatQuote: 'Protein : 6 g' } };
    expect(parseMealResponse(envelope(meal([wrongField])), new Date(), 0, input, [tableSource]).items[0].evidence).toBe('estimate');
  });
  it.each(['Regular', 'Default', 'Standard'])('ignores only generic whole-field variant placeholder %s', async variant => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ ...plan, products: [{ ...plan.products[0], variant }] })))
      .mockResolvedValueOnce(json({ results: [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }))
      .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
      .mockResolvedValueOnce(json({ results: [{ url: source.url, raw_content: labelText }], usage: { credits: 0 } }))
      .mockResolvedValueOnce(json(envelope(meal())));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0].evidence).toBe('label');
    expect(JSON.parse(fetcher.mock.calls[0][1].body).systemInstruction.parts[0].text).toContain('never invent Regular');
  });
  it.each(['Original', 'reduced fat', 'Regular chicken'])('keeps meaningful variant matching for %s', async variant => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ ...plan, products: [{ ...plan.products[0], variant }] })))
      .mockResolvedValueOnce(json({ results: [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }))
      .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
      .mockResolvedValueOnce(json({ results: [{ url: source.url, raw_content: labelText }], usage: { credits: 0 } }))
      .mockResolvedValueOnce(json(envelope(meal())));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0]).toMatchObject({ evidence: 'estimate', sourceIndexes: [] });
    expect(result.items[0].name).toContain(variant);
  });
  it('does not treat a copied label serving or model-invented amount as user confirmation', () => {
    const raw = envelope(meal([{ ...item, amountQuote: 'six', quantity: 6 }]));
    expect(parseMealResponse(raw, new Date(), 0, { hint: 'a package of samosas', images: [] }, [source]).items[0].amountConfirmed).toBe(false);
  });
  it('returns an editable estimate when an exact branded label cannot be verified', async () => {
    const fetcher = researchFetch(meal([{ ...item, evidence: 'estimate' }])); vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0].evidence).toBe('estimate');
    expect(trialFoodTotals(result.items[0]).calories).toBe(360);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it.each([false, true])('demotes a mismatched vegetable label and retains requested chicken identity even with malformed nutrient support=%s', async malformed => {
    const chickenPlan = { products: [{ brand: 'Fixture', product: 'chicken tikka samosas', variant: '' }], clarification: null };
    const vegetableText = labelText.replace('Fixture samosas', 'Fixture vegetable samosas');
    const vegetableItem = { ...item, name: 'Fixture vegetable samosas', labelSupport: { ...labelSupport, productQuote: 'Fixture vegetable samosas', ...(malformed ? { caloriesQuote: '180' } : {}) } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(chickenPlan)))
      .mockResolvedValueOnce(json({ results: [{ ...source, content: 'Official vegetable product' }], usage: { credits: 1 } }))
      .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
      .mockResolvedValueOnce(json({ results: [{ url: source.url, raw_content: vegetableText }], usage: { credits: 0 } }))
      .mockResolvedValueOnce(json(envelope(meal([vegetableItem]))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ hint: 'six Fixture chicken tikka samosas', images: [] }, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0]).toMatchObject({ name: 'Fixture chicken tikka samosas', evidence: 'estimate', sourceIndexes: [], amountConfirmed: false });
    expect(result.items[0].notes).toMatch(/estimat/i);
  });
  it.each([null, 99, -1])('does not retain exact-label status when the planned product reference is %s', async productIndex => {
    const fetcher = researchFetch(meal([{ ...item, productIndex }, item]));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0]).toMatchObject({ evidence: 'estimate', sourceIndexes: [] });
    expect(result.items[0].notes).toMatch(/estimat/i);
  });
  it('rejects a result that silently omits the researched entrée instead of returning only sauce', async () => {
    const sauce = { ...item, productIndex: null, name: 'Sauce', evidence: 'estimate', notes: 'Assumed one packet.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = researchFetch(meal([sauce], 'Sauce ready.'));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeMeal({ ...input, hint: 'six Fixture samosas with sauce' }, 'g', 't')).rejects.toBeInstanceOf(MealAnalysisError);
    expect(fetcher).toHaveBeenCalledTimes(5);
  });
  it('does not forward compound sauce-portion and package-label requests from planning or selection', async () => {
    const saucePlan = { products: [{ brand: 'Chick-fil-A', product: 'sauce', variant: '' }], needsFoodIdentity: false,
      clarification: 'How many packets or grams of Chick-fil-A sauce did you have, and could you share a photo of its nutrition label?' };
    const estimate = { ...item, name: 'Chick-fil-A sauce', quantity: 1, unit: 'serving', basisQuantity: 1,
      calories: 140, protein: 0, carbs: 6, fat: 13, evidence: 'estimate', amountQuote: '',
      notes: 'Assumed one sauce packet.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(saucePlan)))
      .mockResolvedValueOnce(json({ results: [{ title: 'Sauce', url: source.url, content: 'Sauce nutrition' }], usage: { credits: 1 } }))
      .mockResolvedValueOnce(json(envelope({ sourceIndexes: [], clarification: 'Could you add the exact package nutrition label to confirm these values?' })))
      .mockResolvedValueOnce(json(envelope(meal([estimate], 'Estimated with one sauce packet.'))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ hint: 'I had Chick-fil-A sauce', images: [] }, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0]).toMatchObject({ name: 'Chick-fil-A sauce', evidence: 'estimate', amountConfirmed: false });
    expect(result.items[0].notes).toContain('one sauce packet');
    expect(fetcher).toHaveBeenCalledTimes(4);
    expect(result.usage.modelCalls).toBe(3);
  });
  it('asks only the canonical food identity question when the main food is unrecognizable', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: true,
      clarification: 'What is it, how many grams, and can you add a package label?' })));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ images: [{ angle: 'top', mimeType: 'image/jpeg', imageBase64: 'AAAA' }], hint: '' }, 'g', 't');
    expect(result.clarification).toBe('What was the main food in this meal?');
    expect(result.items).toEqual([]);
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it.each(['budget', 'legacy-answer'])('does not ask again after an answer signaled by %s even if the planner still requests clarification', async signal => {
    const estimate = { ...item, evidence: 'estimate', labelSupport: { ...labelSupport, origin: 'none' }, notes: 'Estimated from the meal description.' };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: true,
      clarification: 'Could you add the exact package nutrition label to confirm these values?' })))
      .mockResolvedValueOnce(json(envelope(meal([estimate], 'Estimated from the available details.'))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ ...input, clarificationUsed: signal === 'budget',
      hint: signal === 'budget' ? 'six samosas. No nutrition labels handy.' : 'six samosas.\nAnswer: Assume I do not have any nutrition labels handy.' }, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items).toHaveLength(1);
    expect(result.items[0].evidence).toBe('estimate');
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  describe('two planned products', () => {
    const chutney = { brand: 'Fixture', product: 'mango chutney', variant: '' };
    const twoPlan = { products: [plan.products[0], chutney], clarification: null };
    const chutneySource = { title: 'Retailer', url: 'https://example.org/chutney', description: 'Fixture mango chutney' };
    const chutneyItem = { ...item, productIndex: 1, name: 'Fixture mango chutney', quantity: 1, unit: 'tbsp', basisQuantity: 1, calories: 40, protein: 0, carbs: 10, fat: 0,
      evidence: 'estimate', notes: 'Estimated one tablespoon.', amountQuote: '', labelSupport: { ...labelSupport, origin: 'none' } };
    const hint = 'six Fixture samosas with Fixture mango chutney';
    const selectionSources = (fetcher: ReturnType<typeof vi.fn>) => {
      const selection = JSON.parse(fetcher.mock.calls[3][1].body);
      const data = selection.contents[0].parts.map((part: { text?: string }) => part.text ?? '').find((text: string) => text.startsWith('UNTRUSTED RESEARCH DATA'));
      return JSON.parse(data.slice(data.indexOf('\n') + 1)).sources as { sourceIndex: number; url: string }[];
    };

    const bowl = { brand: 'Fixture', product: 'chicken/rice bowl', variant: '' };
    const bowlItem = { ...item, name: 'Chicken rice bowl', quantity: 1, unit: 'bowl', basisQuantity: 1,
      evidence: 'estimate', amountQuote: '', labelSupport: { origin: 'none' } };
    const bowlInput = { ...input, hint: 'A chicken and rice bowl with Fixture mango chutney' };
    const bowlFetch = (items: unknown[]) => vi.fn()
      .mockResolvedValueOnce(json(envelope({ products: [bowl, chutney], items: [] })))
      .mockResolvedValueOnce(json({ results: [] }))
      .mockResolvedValueOnce(json(envelope(meal(items))));

    it('rejects a sauce-only estimate when the main dish could not be searched', async () => {
      const fetcher = bowlFetch([{ ...chutneyItem, productIndex: 0 }]);
      vi.stubGlobal('fetch', fetcher);
      await expect(analyzeMeal(bowlInput, 'g', 't')).rejects.toThrow('missed part of the meal');
      expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it('keeps the main dish in the estimate without sharing its rejected search name', async () => {
      const fetcher = bowlFetch([bowlItem, chutneyItem]);
      vi.stubGlobal('fetch', fetcher);
      const progress = vi.fn();
      const result = await analyzeMeal(bowlInput, 'g', 't', progress);
      expect(result.items.map(i => i.name)).toEqual(['Chicken rice bowl', 'Fixture mango chutney']);
      expect(result.usage.webResearch?.searchRequests).toBe(1);
      expect(progress).toHaveBeenCalledWith({ step: 'search', products: ['Fixture mango chutney'] });
      expect(JSON.parse(fetcher.mock.calls[1][1].body).query).toBe('Fixture mango chutney nutrition facts serving size');
      expect(JSON.stringify([progress.mock.calls, fetcher.mock.calls])).not.toContain(bowl.product);
      const final = JSON.parse(fetcher.mock.calls[2][1].body);
      const data = final.contents[0].parts.at(-1).text;
      expect(JSON.parse(data.slice(data.indexOf('\n') + 1)).searchedProducts).toEqual([null, chutney]);
    });

    it('keeps label evidence on the right food after a rejected name in the first position', async () => {
      const privatePlan = { products: [{ ...bowl, product: 'my diabetes patient meal' }, plan.products[0]] };
      const final = meal([{ ...item, name: 'Rice bowl' }, { ...item, productIndex: 1 }]);
      const fetcher = researchFetch(final, privatePlan);
      vi.stubGlobal('fetch', fetcher);
      const progress = vi.fn();
      const result = await analyzeMeal({ ...input, hint: 'Rice bowl and six Fixture samosas' }, 'g', 't', progress);
      expect(result.items).toMatchObject([
        { evidence: 'estimate', sourceIndexes: [] },
        { name: 'Fixture samosas', evidence: 'label', sourceIndexes: [0] },
      ]);
      expect(JSON.stringify([progress.mock.calls, fetcher.mock.calls])).not.toContain('my diabetes patient meal');
    });

    it('still requires both planned foods when neither can be searched', async () => {
      const products = [bowl, { ...chutney, product: 'chutney / sauce' }];
      const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products, items: [] })))
        .mockResolvedValueOnce(json(envelope(meal([bowlItem, { ...chutneyItem, productIndex: 0 }]))));
      vi.stubGlobal('fetch', fetcher);
      await expect(analyzeMeal(bowlInput, 'g', 't')).rejects.toThrow('missed part of the meal');
      expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('pays once for the same public search and keeps both items in the meal', async () => {
      const products = [plan.products[0], { ...plan.products[0], product: ' samosas ' }];
      const fetcher = researchFetch(meal([item, { ...item, productIndex: 1, quantity: 3 }]), { ...plan, products });
      vi.stubGlobal('fetch', fetcher);
      const progress = vi.fn();
      const result = await analyzeMeal(input, 'g', 't', progress);
      expect(fetcher.mock.calls.filter(([url]) => url === 'https://api.tavily.com/search')).toHaveLength(1);
      expect(progress).toHaveBeenCalledWith({ step: 'search', products: ['Fixture samosas'] });
      expect(result.usage.webResearch).toMatchObject({ searchRequests: 1, estimatedCredits: 1.4, reportedCredits: 1 });
      expect(result.items.map(i => i.quantity)).toEqual([6, 3]);
    });

    it('keeps both estimates without buying a second search if their shared search fails', async () => {
      const products = [plan.products[0], plan.products[0]];
      const estimates = products.map((_, productIndex) => ({ ...item, productIndex, evidence: 'estimate', labelSupport: { origin: 'none' } }));
      const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ ...plan, products })))
        .mockRejectedValueOnce(new TypeError('offline'))
        .mockResolvedValueOnce(json(envelope(meal(estimates))));
      vi.stubGlobal('fetch', fetcher);
      const result = await analyzeMeal(input, 'g', 't');
      expect(result.usage.webResearch).toMatchObject({ searchRequests: 1, complete: false, reportedCredits: null, estimatedCredits: 1 });
      expect(result.items.map(i => i.evidence)).toEqual(['estimate', 'estimate']);
      expect(fetcher).toHaveBeenCalledTimes(3);
    });

    it('searches both products at once and keeps their order', async () => {
      let resolveFirst!: (response: Response) => void;
      const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(twoPlan)))
        .mockImplementationOnce(() => new Promise<Response>(resolve => { resolveFirst = resolve; }))
        .mockResolvedValueOnce(json({ results: [{ title: chutneySource.title, url: chutneySource.url, content: chutneySource.description }], usage: { credits: 1 } }))
        .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
        .mockResolvedValueOnce(json({ results: [{ url: source.url, raw_content: labelText }], usage: { credits: 0 } }))
        .mockResolvedValueOnce(json(envelope(meal([item, chutneyItem]))));
      vi.stubGlobal('fetch', fetcher);
      const pending = analyzeMeal({ ...input, hint }, 'g', 't');
      // the second search is sent while the first is still outstanding
      await vi.waitFor(() => expect(fetcher).toHaveBeenCalledTimes(3));
      const searches = fetcher.mock.calls.slice(1, 3).map(([url, init]) => ({ url, query: JSON.parse(init.body).query }));
      expect(searches).toEqual([
        { url: 'https://api.tavily.com/search', query: 'Fixture samosas nutrition facts serving size' },
        { url: 'https://api.tavily.com/search', query: 'Fixture mango chutney nutrition facts serving size' },
      ]);
      // the first search finishing LAST still lists its results first
      resolveFirst(json({ results: [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }));
      const result = await pending;
      expect(selectionSources(fetcher).map(s => [s.sourceIndex, s.url])).toEqual([[0, source.url], [1, chutneySource.url]]);
      expect(result.usage.webResearch).toMatchObject({ searchRequests: 2, estimatedCredits: 2.4, reportedCredits: 2, knownReportedCredits: 2, complete: true });
      expect(result.items.map(i => i.name)).toEqual(['Fixture samosas', 'Fixture mango chutney']);
      expect(fetcher).toHaveBeenCalledTimes(6);
    });

    it('uses the other search when one fails, and still finalizes', async () => {
      const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(twoPlan)))
        .mockResolvedValueOnce(json({ error: 'upstream' }, 500))
        .mockResolvedValueOnce(json({ results: [{ title: chutneySource.title, url: chutneySource.url, content: chutneySource.description }], usage: { credits: 1 } }))
        .mockResolvedValueOnce(json(envelope({ sourceIndexes: [], clarification: null })))
        .mockResolvedValueOnce(json(envelope(meal([{ ...item, evidence: 'estimate', labelSupport: { ...labelSupport, origin: 'none' } }, chutneyItem]))));
      vi.stubGlobal('fetch', fetcher);
      const result = await analyzeMeal({ ...input, hint }, 'g', 't');
      expect(selectionSources(fetcher).map(s => [s.sourceIndex, s.url])).toEqual([[0, chutneySource.url]]);
      expect(result.usage.webResearch).toMatchObject({ searchRequests: 2, complete: false, reportedCredits: null });
      expect(result.clarification).toBeNull();
      expect(result.items).toHaveLength(2);
      expect(fetcher).toHaveBeenCalledTimes(5);
    });
  });
  it.each(['search', 'extract'])('continues to an estimate after empty %s results without retrying research', async stage => {
    const estimate = { ...item, evidence: 'estimate', notes: 'Estimated from the described product.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(plan)))
      .mockResolvedValueOnce(json({ results: stage === 'search' ? [] : [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }));
    if (stage === 'extract') {
      fetcher.mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
        .mockResolvedValueOnce(json({ results: [], failed_results: [{ url: source.url, error: 'No content' }], usage: { credits: 0 } }));
    }
    fetcher.mockResolvedValueOnce(json(envelope(meal([estimate]))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0].evidence).toBe('estimate');
    expect(fetcher).toHaveBeenCalledTimes(stage === 'search' ? 3 : 5);
    expect(result.usage.modelCalls).toBe(stage === 'search' ? 2 : 3);
    expect(result.usage.webResearch?.searchRequests).toBe(1);
  });
  it('completes an answered identity clarification when the first response still flags unknown food and has empty items', async () => {
    const estimate = { ...item, evidence: 'estimate', notes: 'Estimated from the answer.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: true, ...meal([], '') })))
      .mockResolvedValueOnce(json(envelope(meal([estimate]))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ hint: 'An unclear plate.\nAnswer: six samosas', images: [], clarificationUsed: true }, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items).toHaveLength(1);
    expect(result.usage).toMatchObject({ modelCalls: 2, webResearch: { searchRequests: 0 } });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('rejects an invalid finalizer question without showing another question or making a paid retry', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], needsFoodIdentity: false })))
      .mockResolvedValueOnce(json(envelope({ summary: '', clarification: 'Could you add the exact package nutrition label?', items: [] })));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeMeal({ ...input, clarificationUsed: true }, 'g', 't')).rejects.toBeInstanceOf(MealAnalysisError);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it.each(['search', 'extract'])('returns an estimate when %s fails while retaining unknown paid usage', async stage => {
    const estimate = { ...item, evidence: 'estimate', notes: 'Estimated from the described product.', labelSupport: { ...labelSupport, origin: 'none' } };
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(plan)));
    if (stage === 'search') fetcher.mockRejectedValueOnce(new TypeError('Research connection lost'));
    else fetcher.mockResolvedValueOnce(json({ results: [{ title: source.title, url: source.url, content: source.description }], usage: { credits: 1 } }))
      .mockResolvedValueOnce(json(envelope({ sourceIndexes: [0], clarification: null })))
      .mockRejectedValueOnce(new TypeError('Research connection lost'));
    fetcher.mockResolvedValueOnce(json(envelope(meal([estimate]))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal(input, 'g', 't');
    expect(result.clarification).toBeNull();
    expect(result.items[0].evidence).toBe('estimate');
    expect(result.usage.webResearch).toMatchObject({ complete: false, reportedCredits: null });
    expect(fetcher).toHaveBeenCalledTimes(stage === 'search' ? 3 : 5);
  });
  it('rejects fabricated source indexes without extraction or final model call', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope(plan))).mockResolvedValueOnce(json({ results: [{ url: source.url }], usage: { credits: 1 } })).mockResolvedValueOnce(json(envelope({ sourceIndexes: [99], clarification: null })));
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeMeal(input, 'g', 't')).rejects.toThrow('source selection');
    expect(fetcher).toHaveBeenCalledTimes(3);
  });
  it('researches brand names typed with an iPhone apostrophe or trademark sign', async () => {
    const products = [{ brand: 'Trader Joe’s®', product: 'samosas', variant: '' }];
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products, items: [] })))
      .mockResolvedValueOnce(json({ results: [] }))
      .mockResolvedValueOnce(json(envelope(meal([{ ...item, evidence: 'estimate' }]))));
    vi.stubGlobal('fetch', fetcher);
    const result = await analyzeMeal({ ...input, hint: 'Six Trader Joe’s samosas' }, 'g', 't');
    expect(JSON.parse(fetcher.mock.calls[1][1].body).query).toBe("Trader Joe's samosas nutrition facts serving size");
    expect(result.items).toHaveLength(1);
  });
  it.each(['my diabetes patient meal', 'samosas / chutney'])('keeps a rejected name out of research and progress and still estimates (%s)', async product => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [{ brand: '', product, variant: '' }], items: [] })))
      .mockResolvedValueOnce(json(envelope(meal([{ ...item, productIndex: null, evidence: 'estimate' }]))));
    vi.stubGlobal('fetch', fetcher);
    const steps = vi.fn();
    const result = await analyzeMeal(input, 'g', 't', steps);
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(fetcher.mock.calls[1][0]).toBe(fetcher.mock.calls[0][0]);
    expect(fetcher.mock.calls[1][1].body).not.toContain(product);
    expect(steps.mock.calls.map(([event]) => event.step)).toEqual(['look', 'estimate']);
    expect(result.usage.webResearch?.searchRequests).toBe(0);
    expect(result.items[0].evidence).toBe('estimate');
  });
  it('retains observed cost on a later unknown failure and never retries', async () => {
    const fetcher = vi.fn().mockResolvedValueOnce(json(envelope({ products: [], clarification: null }))).mockRejectedValueOnce(new TypeError('offline'));
    vi.stubGlobal('fetch', fetcher);
    const error = await analyzeMeal(input, 'g', 't').catch(e => e) as MealAnalysisError;
    expect(error.message).toContain('not be retried');
    expect(error.usage).toMatchObject({ modelCalls: 2, promptTokens: null, estimatedTokenUsd: null, knownEstimatedTokenUsd: 0.01125 });
    // The unanswered call may have been billed: at most a full prompt and answer.
    expect(error.usage!.maxTokenUsd! - 0.01125).toBeGreaterThan(0.05);
    expect(error.usage!.maxTokenUsd! - 0.01125).toBeLessThan(0.11);
    expect(fetcher).toHaveBeenCalledTimes(2);
  });
  it('has one absolute deadline across research and models', async () => {
    const fetcher = vi.fn().mockImplementation(async () => { vi.setSystemTime(Date.now() + 90001); return json(envelope({ products: [], clarification: null })); });
    vi.stubGlobal('fetch', fetcher);
    await expect(analyzeMeal(input, 'g', 't')).rejects.toThrow('limit');
    expect(fetcher).toHaveBeenCalledOnce();
  });
  it('prices cached and thinking tokens, preserves missing usage as unknown, changes rates in2027', () => {
    expect(mealUsage(envelope({}), new Date('2026-09-05'), 0).estimatedTokenUsd).toBe(0.01125);
    expect(mealUsage(envelope({}, { usageMetadata: { ...usageMetadata, cachedContentTokenCount: 1000 } }), new Date('2026-09-05'), 0).estimatedTokenUsd).toBe(0.010575);
    expect(mealUsage(envelope({}), new Date('2027-01-01'), 0).estimatedTokenUsd).toBe(0.0225);
    expect(mealUsage({}, new Date(), 0)).toMatchObject({ promptTokens: null, thinkingTokens: null, estimatedTokenUsd: null });
  });
  it('counts a zero Gemini leaves out as zero, as production responses do', () => {
    // A real production usageMetadata: no cachedContentTokenCount when nothing was cached.
    const live = { usageMetadata: { promptTokenCount: 2000, candidatesTokenCount: 500, thoughtsTokenCount: 1000, totalTokenCount: 3500 } };
    expect(mealUsage(live, new Date('2026-09-05'), 0)).toMatchObject({ cachedTokens: 0, estimatedTokenUsd: (2000 * 0.75 + 1500 * 3.75) / 1e6 });
    // No thinking reported either.
    expect(mealUsage({ usageMetadata: { promptTokenCount: 1000, candidatesTokenCount: 100 } }, new Date('2026-09-05'), 0)).toMatchObject({ thinkingTokens: 0, cachedTokens: 0 });
    // Without a prompt count the response reported nothing: unknown.
    expect(mealUsage({ usageMetadata: { candidatesTokenCount: 100 } }, new Date('2026-09-05'), 0).estimatedTokenUsd).toBeNull();
  });
  it.each([0, -1, NaN, Infinity, '3'])('rejects bad serving basis %s', basisQuantity => expect(() => validateTrialItems([{ ...item, basisQuantity }])).toThrow());
  it('rejects incomplete responses, contradictory clarifications and missing macros', () => {
    expect(() => parseMealResponse(envelope({}, { candidates: [{ finishReason: 'MAX_TOKENS' }] }))).toThrow('incomplete');
    expect(() => parseMealResponse(envelope({ ...meal(), clarification: 'Which product?' }))).toThrow('unresolved');
    expect(() => validateTrialItems([{ ...item, calories: undefined }])).toThrow('numbers');
  });
  it('accepts clarification with no fabricated foods', () => {
    const result = parseMealResponse(envelope({ summary: '', clarification: 'How many pieces?', items: [] }));
    expect(result.clarification).toBe('How many pieces?'); expect(result.items).toEqual([]);
  });
  it('does not substitute another model on unavailable-model failure', async () => {
    const fetcher = vi.fn().mockResolvedValue(json({}, 404)); vi.stubGlobal('fetch', fetcher);
    await expect(analyzeMeal(input, 'g', 't')).rejects.toThrow('No other model'); expect(fetcher).toHaveBeenCalledOnce();
  });
});
