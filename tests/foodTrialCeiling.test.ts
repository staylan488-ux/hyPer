import { describe, expect, it, vi } from 'vitest';
import { budgetedGeminiFetch, GEMINI_API_BASE, MAX_PROMPT_TOKENS } from '../supabase/functions/analyze-food-trial/gemini';
import { FOOD_TRIAL_MODEL, geminiCallUsage } from '../supabase/functions/analyze-food-trial/model';
import { RESERVE_USD } from '../supabase/functions/analyze-food-trial/gateway';

const url = `${GEMINI_API_BASE}/${FOOD_TRIAL_MODEL}:generateContent`;
const body = {
  contents: [{ parts: [{ text: 'toast' }, { inlineData: { data: 'fixture' } }] }],
  systemInstruction: { parts: [{ text: 'Estimate' }] },
  generationConfig: { maxOutputTokens: 2048, responseFormat: { text: { schema: {} } } },
};
const send = (transport: typeof fetch, input = body) => transport(url, { method: 'POST', body: JSON.stringify(input) });

describe('paid call bounds', () => {
  it('checks the complete prompt with the same model, then permits one generation', async () => {
    const network = vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ totalTokens: MAX_PROMPT_TOKENS }))
      .mockResolvedValueOnce(Response.json({ candidates: [] }));
    const transport = budgetedGeminiFetch(FOOD_TRIAL_MODEL, 2048, 1, network);
    expect((await send(transport)).ok).toBe(true);
    expect(network.mock.calls[0][0]).toBe(url.replace('generateContent', 'countTokens'));
    expect(JSON.parse(String(network.mock.calls[0][1]?.body))).toEqual({
      generateContentRequest: { ...body, model: 'models/' + FOOD_TRIAL_MODEL },
    });
    expect(network.mock.calls[1][0]).toBe(url);
    expect((await send(transport)).ok).toBe(false);
    expect(network).toHaveBeenCalledTimes(2);
  });

  it.each([MAX_PROMPT_TOKENS + 1, 0, null, 'unknown', -1])('never generates on a count of %s', async totalTokens => {
    const network = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ totalTokens }));
    const result = await send(budgetedGeminiFetch(FOOD_TRIAL_MODEL, 2048, 1, network));
    expect(result.ok).toBe(false);
    expect(network).toHaveBeenCalledTimes(1);
  });

  it('refuses a larger output or an unavailable count before a paid call', async () => {
    const network = vi.fn<typeof fetch>().mockRejectedValue(new Error('offline'));
    expect((await send(budgetedGeminiFetch(FOOD_TRIAL_MODEL, 100, 1, network))).ok).toBe(false);
    expect(network).not.toHaveBeenCalled();
    expect((await send(budgetedGeminiFetch(FOOD_TRIAL_MODEL, 2048, 1, network))).ok).toBe(false);
    expect(network).toHaveBeenCalledOnce();
  });

  it('fits the most expensive permitted meal, including research, and both single-call actions', () => {
    const max = (output: number) => geminiCallUsage(null, output, new Date('2027-01-01'), 0).maxTokenUsd!;
    expect(max(8192) * 3 + 6 * 0.008).toBeLessThanOrEqual(RESERVE_USD['food-analysis']);
    expect(max(2048)).toBeLessThanOrEqual(RESERVE_USD['interpret-serving']);
    expect(max(4096)).toBeLessThanOrEqual(RESERVE_USD['suggest-targets']);
    expect(geminiCallUsage(null, 2048, new Date('2026-12-31T23:59:59Z'), 0).maxTokenUsd).toBeCloseTo(0.06036, 8);
  });

  it('uses the billing outcome before trusting counters on blocked and refused prompts', () => {
    const usageMetadata = { promptTokenCount: 1000, cachedContentTokenCount: 100, candidatesTokenCount: 200, thoughtsTokenCount: 100 };
    const cost = (payload: object, ok = true) =>
      geminiCallUsage({ ok, payload: { usageMetadata, ...payload } }, 2048, new Date('2027-01-01'), 0).estimatedTokenUsd;
    expect(cost({}, false)).toBe(0);
    expect(cost({ promptFeedback: { blockReason: 'SAFETY' } })).toBe(0);
    expect(cost({ candidates: [{ finishReason: 'RECITATION' }] })).toBe(0);
    expect(cost({ candidates: [{ finishReason: 'SAFETY' }] })).toBeCloseTo(0.001365, 8);
    expect(cost({ candidates: [{ finishReason: 'STOP' }] })).toBeCloseTo(0.003615, 8);
  });
});
