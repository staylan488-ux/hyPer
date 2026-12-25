// Notices when the server can be reached again.
//
// With no signal every load and save fails, and what failed used to stay so
// until the person tapped or pulled, however long the signal had been back.
// Nothing tells the app that it is: so once a request ends without an answer,
// this asks for something small until one comes: every couple of seconds while
// iOS refuses it on the phone itself, as it does with no signal, which costs
// next to nothing, and less often where the network takes it and never answers.
// The same checks tell a request that was just refused whether there is any
// point in sending it again (noSignal).
import { isAppVisible, onAppVisible } from '@/lib/appVisibility';

/** How long after a lost request, and after each check without an answer, the next check goes out. */
export const CHECK_AFTER_MS = 2_000;
/** A check refused within this long never left the phone. */
export const REFUSED_WITHIN_MS = 1_000;
/** A refused check speaks for this long: until the next, with checks as close together as they get. */
export const NO_SIGNAL_FOR_MS = CHECK_AFTER_MS + REFUSED_WITHIN_MS;
/**
 * A read given up on at once has the checks this close together again, for as
 * long as the client would have gone on sending it.
 */
export const LOOK_FOR_MS = 7_000;
/** The longest wait between checks that do leave it. */
export const CHECK_AFTER_UNANSWERED_MS = 15_000;
/**
 * Lost again `within` this long of coming back, what was asked again has
 * probably failed again: each time the next wait is twice as long, up to `most`.
 */
export const REFUSED_AGAIN = { within: 60_000, most: 60_000 };
/** The same where loading ran out of time: a link too slow for all that is loaded again each time. */
export const TIMED_OUT_AGAIN = { within: 120_000, most: 300_000 };

/** `reads`: something failed to load meanwhile, not only to save. */
type Back = (lost: { reads: boolean }) => void;

let check: (() => Promise<boolean>) | null = null;
let lostAt: number | null = null;
let lostReads = false;
let backAt = -Infinity;
let refusedAt = -Infinity;
let answeredAt = -Infinity;
let lookUntil = -Infinity;
let resumeAt = -Infinity;
let wait = CHECK_AFTER_MS;
let nextAt = -Infinity;
let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;
const listeners = new Set<Back>();

function back() {
  clearTimeout(timer);
  const reads = lostReads;
  lostAt = null;
  lostReads = false;
  backAt = Date.now();
  refusedAt = -Infinity;
  lookUntil = -Infinity;
  resumeAt = -Infinity;
  for (const listener of [...listeners]) listener({ reads });
}

async function ask() {
  if (lostAt === null || checking || !check) return;
  // Away from the app, the check waits for the return.
  if (!isAppVisible()) return;
  checking = true;
  const askedAt = Date.now();
  const outcome = await check().then(
    (ready) => (ready ? 'back' : 'unanswered'),
    () => (Date.now() - askedAt < REFUSED_WITHIN_MS ? 'refused' : 'unanswered'),
  );
  checking = false;
  if (lostAt === null) return;
  if (outcome === 'back') return back();
  refusedAt = outcome === 'refused' ? Date.now() : -Infinity;
  if (outcome === 'unanswered') {
    wait = Math.max(wait, Math.min(wait * 2, CHECK_AFTER_UNANSWERED_MS));
    lookUntil = -Infinity;
    resumeAt = -Infinity;
  }
  checkLater();
}

function checkLater() {
  clearTimeout(timer);
  const now = Date.now();
  // Looking changes nothing about when the checks further apart go out.
  const apart = resumeAt > now ? Math.max(resumeAt - now, CHECK_AFTER_MS) : wait;
  const pause = now < lookUntil ? CHECK_AFTER_MS : apart;
  nextAt = now + pause;
  timer = setTimeout(() => void ask(), pause);
}

/** Turns it on, with a small request that says whether requests work again. Returns what turns it off. */
export function watchSignal(answers: () => Promise<boolean>): () => void {
  check = answers;
  const stop = onAppVisible(() => void ask());
  return () => {
    stop();
    clearTimeout(timer);
    check = null;
    lostAt = null;
    lostReads = false;
    backAt = -Infinity;
    refusedAt = -Infinity;
    answeredAt = -Infinity;
    lookUntil = -Infinity;
    resumeAt = -Infinity;
    wait = CHECK_AFTER_MS;
  };
}

/** A request ended without an answer: refused, or out of time. `failedRead`: something did not load, and is not sent again. */
export function noAnswer({ failedRead = false, timedOut = false } = {}): void {
  if (!check) return;
  if (lostAt === null) {
    lostAt = Date.now();
    const { within, most } = failedRead && timedOut ? TIMED_OUT_AGAIN : REFUSED_AGAIN;
    wait = lostAt - backAt < within ? Math.min(wait * 2, most) : CHECK_AFTER_MS;
    checkLater();
  }
  lostReads ||= failedRead;
}

/**
 * A read was given up on at once, with no signal. Sent again it would have
 * loaded had the signal come back within seconds, so the checks look for that
 * instead, however far apart they had got.
 */
export function gaveUpAtOnce(): void {
  noAnswer({ failedRead: true });
  if (lostAt === null) return;
  const now = Date.now();
  if (resumeAt <= now) resumeAt = nextAt > now ? nextAt : now + wait;
  lookUntil = now + LOOK_FOR_MS;
  if (!checking && nextAt - now > CHECK_AFTER_MS) checkLater();
}

/** The server answered a request: no need to wait for the next check. */
export function answered(): void {
  answeredAt = Date.now();
  if (lostAt !== null && Date.now() - lostAt >= wait) void ask();
}

/**
 * Whether the phone has no signal: it refused a check itself, moments ago.
 * Not so for the first seconds, on a signal that comes and goes (the server
 * answered just as recently), or back in the app after a while: there, a
 * request refused once may well go through.
 */
export function noSignal(): boolean {
  const since = Date.now() - NO_SIGNAL_FOR_MS;
  return refusedAt > since && answeredAt <= since;
}

/** Runs each time the server can be reached again after a request got no answer. */
export function onSignalBack(listener: Back): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
