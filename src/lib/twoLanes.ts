// Two ways to the server, each with its own connections.
//
// A connection can die without a word: the signal drops, a router forgets it,
// iOS suspends the app. iOS keeps sending new requests into it until one has
// waited about 39 s, which never happens here: the app gives up on a request
// after 8 or 30 s. So trying again went into the same dead connection, each
// time. The other lane opens a connection of its own, which works at once.

/** A lane with nothing heard for this long is taken for dead. */
export const SILENT_AFTER_MS = 4_000;

type Send = typeof fetch;

/** Signals of saves that may reach the server twice, the same row with the same values, and whether that is still wanted. */
const repeatable = new WeakMap<AbortSignal, () => boolean>();

/**
 * Marks a save as safe to send twice at once, by the signal it is sent with.
 * `alreadySaved` is asked before the second send: a row that was seen saved
 * may have been changed or deleted since, which the copy would undo.
 */
export function markRepeatable(signal: AbortSignal, alreadySaved?: () => boolean): void {
  repeatable.set(signal, () => !alreadySaved?.());
}

/** Gives a signal made for the same request the mark of the caller's. */
export function passOnMark(from: AbortSignal | null | undefined, to: AbortSignal): void {
  const wanted = from && repeatable.get(from);
  if (wanted) repeatable.set(to, wanted);
}

function maySendTwice(input: RequestInfo | URL, init: RequestInit | undefined): boolean {
  const request = typeof Request !== 'undefined' && input instanceof Request ? input : null;
  const method = (init?.method ?? request?.method ?? 'GET').toUpperCase();
  return method === 'GET' || method === 'HEAD' || !!(init?.signal && repeatable.get(init.signal)?.());
}

// React Native's AbortSignal may carry no reason.
const reasonOf = (signal: AbortSignal): unknown => signal.reason ?? new DOMException('Request aborted', 'AbortError');

interface Attempt { controller: AbortController; timer?: ReturnType<typeof setTimeout>; failed?: boolean }

export interface TwoLanes {
  /**
   * Sends on the lane last known to work. When that lane stays silent, later
   * requests take the other one. A read, or a save marked repeatable, then
   * goes out there too: the first answer wins and the other request is
   * cancelled. Any other save is only ever sent once.
   */
  send: Send;
  /** Sends once on the lane last known to work, for answers that may rightly take long. */
  sendOnce: Send;
}

export function twoLanes(main: Send, spare: Send): TwoLanes {
  const lanes = [{ send: main, heardAt: 0 }, { send: spare, heardAt: 0 }];
  let current = 0;

  const send: Send = (input, init) => new Promise<Response>((resolve, reject) => {
    const caller = init?.signal;
    if (caller?.aborted) {
      reject(reasonOf(caller));
      return;
    }
    /** This request on each lane it was sent on. */
    const sent = new Map<number, Attempt>();
    let settled = false;

    const settle = (winner?: number) => {
      settled = true;
      for (const [index, attempt] of sent) {
        clearTimeout(attempt.timer);
        if (index !== winner) attempt.controller.abort();
      }
    };
    // Kept after an answer, too: its body may still be on the way.
    caller?.addEventListener('abort', () => {
      for (const { controller } of sent.values()) controller.abort(caller.reason);
      if (settled) return;
      settle();
      reject(reasonOf(caller));
    });

    const start = (index: number) => {
      const lane = lanes[index];
      const other = 1 - index;
      const attempt: Attempt = { controller: new AbortController() };
      sent.set(index, attempt);

      const listenFrom = (since: number) => {
        attempt.timer = setTimeout(() => {
          // Another answer came back meanwhile: the lane works, this one is just slow.
          if (lane.heardAt > since) {
            listenFrom(lane.heardAt);
            return;
          }
          if (current === index) current = other;
          if (!sent.has(other) && maySendTwice(input, init)) start(other);
        }, Math.max(0, since + SILENT_AFTER_MS - Date.now()));
      };
      listenFrom(Date.now());

      lane.send(input, { ...init, signal: attempt.controller.signal }).then(
        (response) => {
          lane.heardAt = Date.now();
          if (settled) return;
          // Slow, not dead: what comes next belongs here again.
          current = index;
          settle(index);
          resolve(response);
        },
        (error: unknown) => {
          if (settled) return;
          clearTimeout(attempt.timer);
          attempt.failed = true;
          // The other lane may still answer.
          if ([...sent.values()].some(({ failed }) => !failed)) return;
          settle();
          reject(error);
        },
      );
    };
    start(current);
  });

  return { send, sendOnce: (input, init) => lanes[current].send(input, init) };
}
