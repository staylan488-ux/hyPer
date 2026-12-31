// Production transport for the WHOOP pipeline: thin wrappers over the
// whoop-oauth / whoop-sync Edge Functions. Never used in preview mode — the
// mock client has no functions API; preview swaps in fixture ports instead.
import { supabase } from '@/lib/supabase';
import type { WhoopFetchBatchParams, WhoopFetchBatchResult } from '@/lib/whoopSync';
import type { WhoopWorkoutRecord } from '@/lib/whoopImport';

interface FunctionErrorBody {
  error?: string;
}

function extractError(data: unknown): string | null {
  const body = data as FunctionErrorBody | null;
  return body && typeof body.error === 'string' ? body.error : null;
}

export interface WhoopLinkStart {
  authorizeUrl: string;
  proof: string;
}

// Only the URL goes to the browser. Keep proof in the initiating call's memory.
export async function startWhoopConnect(returnTo?: string): Promise<WhoopLinkStart> {
  const { data, error } = await supabase.functions.invoke('whoop-oauth', {
    body: { action: 'start', confirmsInApp: true, ...(returnTo ? { returnTo } : {}) },
  });
  if (error) throw new Error(`whoop-oauth start failed: ${error.message}`);

  const failure = extractError(data);
  if (failure) throw new Error(failure);

  const { authorizeUrl, proof } = (data ?? {}) as Partial<WhoopLinkStart>;
  if (!authorizeUrl || !proof) throw new Error('Please try again later.');
  return { authorizeUrl, proof };
}

export async function confirmWhoopConnect(proof: string, receipt: string): Promise<boolean | null> {
  const ask = (action: 'confirm' | 'status') => supabase.functions.invoke('whoop-oauth', {
    body: { action, proof, receipt },
  }).catch(() => null);
  const confirmation = await ask('confirm');
  if (confirmation && !confirmation.error && confirmation.data?.ok === true) return true;

  // A timeout can arrive after the server committed. Check the exact attempt,
  // without exchanging the code twice or mistaking an older link for success.
  for (const delay of [0, 400, 1200]) {
    if (delay) await new Promise((resolve) => setTimeout(resolve, delay));
    const result = await ask('status');
    if (!result || result.error) continue;
    if (result.data?.status === 'connected') return true;
    if (result.data?.status === 'invalid') return false;
  }
  return null;
}

export async function disconnectWhoopRemote(): Promise<void> {
  const { data, error } = await supabase.functions.invoke('whoop-oauth', {
    body: { action: 'disconnect' },
  });
  if (error) throw new Error(`whoop-oauth disconnect failed: ${error.message}`);

  const failure = extractError(data);
  if (failure) throw new Error(failure);
}

// one page of raw WHOOP workout records via the whoop-sync proxy
export async function fetchWhoopBatchRemote(params: WhoopFetchBatchParams): Promise<WhoopFetchBatchResult> {
  const { data, error } = await supabase.functions.invoke('whoop-sync', {
    body: { start: params.start, end: params.end, nextToken: params.nextToken ?? undefined },
  });
  if (error) throw new Error(`whoop-sync failed: ${error.message}`);

  const failure = extractError(data);
  if (failure) throw new Error(failure);

  const page = data as { records?: WhoopWorkoutRecord[]; nextToken?: string | null };
  return { records: page.records ?? [], nextToken: page.nextToken ?? null };
}
