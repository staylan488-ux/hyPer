// Shared Gemini REST JSON transport and candidate extraction for
// analyze-food-trial (model.ts, coach.ts, serving.ts). Kept plain TypeScript
// with zero Deno-only imports because native/metro.config.js bundles files
// from this directory into the React Native app.

export const GEMINI_API_BASE = 'https://generativelanguage.googleapis.com/v1beta/models';

export type GeminiThinkingLevel = 'LOW' | 'MEDIUM' | 'HIGH';

export interface GeminiJsonBodyOptions {
  systemInstruction: string;
  userParts: unknown[];
  schema: object;
  thinkingLevel: GeminiThinkingLevel;
  maxOutputTokens: number;
}

export interface GeminiJsonCallMessages {
  networkError: string;
  oversizedResponse: string;
  unusableResponse: string;
  rateLimited: string;
  httpError: (status: number) => string;
  incomplete: string;
  oversizedCandidate?: string;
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
  /** Optional upper bound on extracted non-thought candidate text length. */
  maxCandidateTextLength?: number;
  /** Invoked with the parsed envelope (or null) before checking !response.ok. */
  onEnvelope?: (payload: unknown) => void;
  /** Optional custom Error builder for non-2xx HTTP responses. */
  onHttpError?: (status: number, payload: unknown) => Error;
  /** When true (default), non-JSON 2xx responses throw unusableResponse. */
  requireJsonEnvelope?: boolean;
  messages: GeminiJsonCallMessages;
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
  const { messages } = options;

  let response: Response;
  try {
    response = await send(`${GEMINI_API_BASE}/${options.model}:generateContent`, {
      method: 'POST',
      headers: { 'x-goog-api-key': options.apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(options.body),
      signal: AbortSignal.timeout(Math.max(1, options.timeoutMs)),
    });
  } catch {
    throw new Error(messages.networkError);
  }

  let rawBody: string;
  try {
    rawBody = await response.text();
  } catch {
    throw new Error(messages.networkError);
  }
  if (rawBody.length > options.maxResponseBytes) {
    throw new Error(messages.oversizedResponse);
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
    throw new Error(messages.unusableResponse);
  }

  options.onEnvelope?.(payload);

  if (!response.ok) {
    if (options.onHttpError) {
      throw options.onHttpError(response.status, payload);
    }
    throw new Error(response.status === 429 ? messages.rateLimited : messages.httpError(response.status));
  }

  if (options.parseCandidateJson === false) {
    return { payload, data: undefined };
  }

  const candidateText = extractCandidateText(
    payload,
    messages.incomplete,
    options.maxCandidateTextLength,
    messages.oversizedCandidate,
  );
  let data: unknown;
  try {
    data = JSON.parse(candidateText);
  } catch {
    throw new Error(messages.unusableResponse);
  }
  return { payload, data };
}
