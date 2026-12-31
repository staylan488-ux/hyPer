// Shared Gemini REST JSON transport and candidate extraction for
// analyze-food-trial (model.ts, coach.ts, serving.ts). Kept plain TypeScript
// with zero Deno-only imports because native/metro.config.js bundles files
// from this directory into the React Native app.

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export const MAX_PROMPT_TOKENS = 30_000;

// The hosted service creates one transport per paid request. Count the exact
// input (photos, schema, instructions and research) before each generation.
// Both requests share the original deadline. No count means no generation.
export function budgetedGeminiFetch(model: string, maxOutput: number, calls: number, send: typeof fetch = fetch): typeof fetch {
  const endpoint = `${GEMINI_API_BASE}/${model}`;
  return async (url, init) => {
    let body;
    try {
      if (String(url) !== endpoint + ':generateContent' || typeof init?.body !== 'string' || calls-- <= 0) {
        return new Response(null, { status: 400 });
      }
      body = JSON.parse(init.body);
      const limit = body.generationConfig?.maxOutputTokens;
      if (!Number.isSafeInteger(limit) || limit <= 0 || limit > maxOutput || (body.generationConfig?.candidateCount ?? 1) !== 1) {
        return new Response(null, { status: 400 });
      }
      const count = await send(endpoint + ':countTokens', {
        ...init, body: JSON.stringify({ generateContentRequest: { ...body, model: 'models/' + model } }),
      });
      const tokens = count.ok ? (await count.json()).totalTokens : null;
      if (!Number.isSafeInteger(tokens) || tokens <= 0 || tokens > MAX_PROMPT_TOKENS) {
        return new Response(null, { status: 413 });
      }
    } catch {
      // The preflight failed. No billable generation was sent.
      return new Response(null, { status: 503 });
    }
    return send(url, init);
  };
}

export type GeminiThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface GeminiJsonBodyOptions {
  systemInstruction: string;
  userParts: unknown[];
  schema: object;
  thinkingLevel: GeminiThinkingLevel;
  maxOutputTokens: number;
}

export interface GeminiJsonCallOptions {
  model: string;
  apiKey: string;
  body: object;
  timeoutMs: number;
  maxResponseBytes: number;
  fetcher?: typeof fetch;
  /** Parse the first STOP candidate's non-thought JSON text (default true). */
  parseCandidateJson?: boolean;
  /** Invoked with the parsed envelope (or null) and response.ok, before checking it. */
  onEnvelope?: (payload: unknown, ok: boolean) => void;
  /** Optional custom Error builder for non-2xx HTTP responses. */
  onHttpError?: (status: number, payload: unknown) => Error;
  /** Require JSON for successful responses unless the caller parses the response itself. */
  requireJsonEnvelope?: boolean;
}

export interface GeminiJsonCallResult {
  payload: unknown;
  data: unknown;
}

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export function buildGeminiJsonBody(options: GeminiJsonBodyOptions) {
  return {
    store: false,
    systemInstruction: { parts: [{ text: options.systemInstruction }] },
    contents: [{ role: 'user', parts: options.userParts }],
    generationConfig: {
      thinkingConfig: { thinkingLevel: options.thinkingLevel },
      maxOutputTokens: options.maxOutputTokens,
      responseFormat: { text: { mimeType: 'APPLICATION_JSON', schema: options.schema } },
    },
  };
}

/**
 * Extracts concatenated non-thought text parts from the first Gemini candidate,
 * requiring finishReason === 'STOP' and optional maximum length.
 */
export function extractCandidateText(
  payload: unknown,
  incompleteMessage: string,
  maxLength?: number,
  oversizedMessage?: string,
): string {
  const candidates = asRecord(payload).candidates;
  const candidate = asRecord(Array.isArray(candidates) ? candidates[0] : undefined);
  if (candidate.finishReason !== 'STOP') throw new Error(incompleteMessage);
  const parts = asRecord(candidate.content).parts;
  const text = (Array.isArray(parts) ? parts : [])
    .filter((part) => asRecord(part).thought !== true)
    .map((part) => asRecord(part).text)
    .filter((value): value is string => typeof value === 'string')
    .join('');
  if (maxLength !== undefined && (!text || text.length > maxLength)) {
    throw new Error(oversizedMessage ?? incompleteMessage);
  }
  return text;
}

/**
 * Sends one exact-model REST generateContent call with a hard timeout, bounded
 * response size, usage-envelope callback, sanitized HTTP error handling, and
 * optional candidate JSON extraction. Never retries or falls back to another model.
 */
export async function callGeminiJson(options: GeminiJsonCallOptions): Promise<GeminiJsonCallResult> {
  const send = options.fetcher ?? fetch;
  const networkError = 'Gemini did not complete. This attempt may have been billed and will not be retried automatically.';

  let response: Response;
  try {
    response = await send(`${GEMINI_API_BASE}/${options.model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': options.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(Math.max(1, options.timeoutMs)),
    });
  } catch {
    throw new Error(networkError);
  }

  let rawBody: string;
  try {
    rawBody = await response.text();
  } catch {
    throw new Error(networkError);
  }
  if (rawBody.length > options.maxResponseBytes) {
    throw new Error('Gemini response exceeded its limit.');
  }

  let payload: unknown = null;
  let parsedJson = false;
  try {
    payload = JSON.parse(rawBody);
    parsedJson = true;
  } catch {
    payload = null;
  }

  if (options.requireJsonEnvelope !== false && response.ok && !parsedJson) {
    throw new Error('Unusable Gemini response.');
  }

  options.onEnvelope?.(payload, response.ok);

  if (!response.ok) {
    if (options.onHttpError) {
      throw options.onHttpError(response.status, payload);
    }
    throw new Error(response.status === 429 ? 'Gemini usage limit reached.' : `Gemini request failed (${response.status}).`);
  }

  if (options.parseCandidateJson === false) {
    return { payload, data: undefined };
  }

  const candidateText = extractCandidateText(payload, 'Gemini response was incomplete or blocked.');
  let data: unknown;
  try {
    data = JSON.parse(candidateText);
  } catch {
    throw new Error('Unusable Gemini response.');
  }
  return { payload, data };
}
