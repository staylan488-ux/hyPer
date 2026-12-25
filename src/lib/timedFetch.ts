import { lacksSignIn } from '@/lib/missingSignIn';
import { passOnMark, twoLanes } from '@/lib/twoLanes';
import { answered, gaveUpAtOnce, noAnswer, noSignal } from '@/lib/signal';

// Default deadline for Supabase database and auth requests. Without one a
// half-dead connection can leave a load or save waiting for minutes; with it
// the request fails like any other network error ({ error, status: 0 } from
// the query builder) and the existing error paths take over.
export const REQUEST_TIMEOUT_MS = 30_000;
// A token refresh blocks every database request. Leave time for the SDK's
// own retry (200 ms initially) within the 8 s set-save attempt. This bounds
// each transport attempt, not the SDK's full refresh/retry cycle.
export const REFRESH_REQUEST_TIMEOUT_MS = 5_000;
// save_split_snapshot writes a whole program in one call.
export const LONG_REQUEST_TIMEOUT_MS = 120_000;

// Cancelled sooner than this, a request says nothing about the signal: its
// screen closed, or something newer replaced it.
const GAVE_UP_AFTER_MS = 4_000;

// With no signal, how long until a refused read is sent once more, and fails if
// that is refused too: long enough to see that a tap or a pull did something.
export const NO_SIGNAL_PAUSE_MS = 300;

const LONG_RPC_PATHS = new Set(['/rest/v1/rpc/save_split_snapshot']);

function requestUrl(input: RequestInfo | URL): string {
  if (typeof input === 'string') return input;
  if (input instanceof URL) return input.href;
  return input.url;
}

/**
 * The deadline for a Supabase request, chosen by URL path, or null for none.
 * Edge functions (WHOOP connect/sync, food lookup) and anything outside the
 * database and auth APIs keep running until the platform gives up.
 */
export function requestTimeoutMs(input: RequestInfo | URL): number | null {
  let url: URL;
  try {
    url = new URL(requestUrl(input));
  } catch {
    return null;
  }
  const { pathname } = url;
  if (pathname === '/auth/v1/token' && url.searchParams.get('grant_type') === 'refresh_token') {
    return REFRESH_REQUEST_TIMEOUT_MS;
  }
  if (LONG_RPC_PATHS.has(pathname)) return LONG_REQUEST_TIMEOUT_MS;
  if (pathname.startsWith('/rest/v1/') || pathname.startsWith('/auth/v1/')) return REQUEST_TIMEOUT_MS;
  return null;
}

function pathOf(input: RequestInfo | URL): string {
  try {
    return new URL(requestUrl(input)).pathname;
  } catch {
    return '';
  }
}

const asRequest = (input: RequestInfo | URL) => (typeof Request !== 'undefined' && input instanceof Request ? input : undefined);

function isRead(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  return pathOf(input).startsWith('/rest/v1/') && /^(get|head)$/i.test(init?.method ?? asRequest(input)?.method ?? 'GET');
}

// postgrest-js sends a refused read again after 1, 2 and 4 seconds, and numbers each.
const LAST_RETRY = 3;

/** Whether a read that just ended without an answer is not sent again: refused for the last time, or given up on. */
function isFailedRead(input: RequestInfo | URL, init: RequestInit | undefined, gaveUp: boolean): boolean {
  if (!isRead(input, init)) return false;
  return gaveUp || Number(new Headers(init?.headers ?? asRequest(input)?.headers).get('X-Retry-Count')) >= LAST_RETRY;
}

/**
 * How a request is sent: with a second lane (twoLanes), database requests
 * leave a connection that went silent, and edge functions follow them.
 * Sign-in and everything else always use the global fetch.
 */
function sender(spare: typeof fetch | undefined): (path: string) => typeof fetch {
  const plain: typeof fetch = (input, init) => fetch(input, init);
  if (!spare) return () => plain;
  const lanes = twoLanes(plain, spare);
  return (path) => {
    if (path.startsWith('/rest/v1/')) return lanes.send;
    return path.startsWith('/functions/v1/') ? lanes.sendOnce : plain;
  };
}

/**
 * fetch with a per-request deadline, for the Supabase client's global.fetch.
 * A caller's own signal (the 8 s set-save abort, for example) still aborts
 * first. Built on a plain AbortController because AbortSignal.any and
 * AbortSignal.timeout need newer iOS than the app supports.
 *
 * `spare` is a second fetch that shares no connections with the global one.
 */
export function createTimedFetch(spare?: typeof fetch): typeof fetch {
  const sendFor = sender(spare);
  return async (input, init) => {
    const send = () => sendWithDeadline(sendFor(pathOf(input)), input, init);
    try {
      return await send();
    } catch (error) {
      if (!isRead(input, init) || !noSignal()) throw error;
      await new Promise((resolve) => setTimeout(resolve, NO_SIGNAL_PAUSE_MS));
      return onceMore(send, init?.signal);
    }
  };
}

/**
 * A refused read's last try, with no signal. The client would send it again for
 * 7 seconds, only to be refused each time, while a screen or a button waits to
 * say what is already known; it leaves an AbortError at that. What failed loads
 * by itself once the signal is back.
 */
async function onceMore(send: () => Promise<Response>, left?: AbortSignal | null): Promise<Response> {
  try {
    return await send();
  } catch (error) {
    if (!noSignal() || left?.aborted) throw error;
    gaveUpAtOnce();
    throw new DOMException('Network request failed', 'AbortError');
  }
}

export const timedFetch: typeof fetch = createTimedFetch();

async function sendWithDeadline(send: typeof fetch, input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
  const timeoutMs = requestTimeoutMs(input);
  if (timeoutMs === null) return send(input, init);

  const callerSignal = init?.signal
    ?? (typeof Request !== 'undefined' && input instanceof Request ? input.signal : undefined);
  // The SDK may reach fetch only after a long session lookup. Do not send a
  // write whose save attempt was already cancelled while it waited there.
  if (callerSignal?.aborted) throw callerSignal.reason ?? new DOMException('Request aborted', 'AbortError');
  if (lacksSignIn(input, init)) throw new TypeError('Network request failed: the sign-in is not refreshed yet');

  const controller = new AbortController();
  passOnMark(callerSignal, controller.signal);
  let rejectAborted!: (reason: unknown) => void;
  const aborted = new Promise<never>((_, reject) => { rejectAborted = reject; });
  const abort = (reason: unknown) => {
    // Reject independently: a suspended transport or response stream
    // may never acknowledge abort. Only aborting it leaves auth-js's shared
    // refresh promise pending, so stop/startAutoRefresh cannot recover it.
    rejectAborted(reason);
    controller.abort(reason);
  };
  const forwardAbort = () => abort(callerSignal?.reason ?? new DOMException('Request aborted', 'AbortError'));
  callerSignal?.addEventListener('abort', forwardAbort);

  // An AbortError (not a TimeoutError), so the query builder neither retries
  // the request nor treats it differently from any other aborted request.
  const timer = setTimeout(() => {
    abort(new DOMException(`Request timed out after ${timeoutMs / 1000} s`, 'AbortError'));
  }, timeoutMs);

  const sentAt = Date.now();
  try {
    const response = await Promise.race([
      (async () => {
        const sent = await send(input, { ...init, signal: controller.signal });
        // fetch resolves at headers. Include the entire body in the hard
        // deadline too. A late response stays in this losing branch and can
        // never reach auth-js to overwrite a newer session.
        if (sent.body) await sent.clone().arrayBuffer();
        return sent;
      })(),
      aborted,
    ]);
    answered();
    return response;
  } catch (error) {
    const gaveUp = controller.signal.aborted;
    if (!gaveUp || Date.now() - sentAt >= GAVE_UP_AFTER_MS) {
      noAnswer({ failedRead: isFailedRead(input, init, gaveUp), timedOut: gaveUp });
    }
    throw error;
  } finally {
    clearTimeout(timer);
    callerSignal?.removeEventListener('abort', forwardAbort);
  }
}
