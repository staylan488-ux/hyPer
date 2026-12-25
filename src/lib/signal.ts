// Notices when the server can be reached again.
//
// With no signal every load and save fails, and what failed used to stay so
// until the person tapped or pulled, however long the signal had been back.
// Nothing tells the app that it is: so once a request ends without an answer,
// this asks for something small every couple of seconds until one comes. iOS
// refuses a request on the phone itself while there is no signal, so asking
// costs next to nothing.
import { isAppVisible, onAppVisible } from '@/lib/appVisibility';

/** How long after a lost request, and after each check without an answer, the next check goes out. */
export const CHECK_AFTER_MS = 2_000;
/** The longest wait between checks, for a signal that keeps going again as soon as it is back. */
export const CHECK_AFTER_MOST_MS = 60_000;
/** Lost again within this long of coming back, what was asked again has probably failed again. */
export const UNSTEADY_MS = 60_000;

/** A refused read is sent again for 7 s (postgrest-js waits 1, 2 and 4 s). In an outage this long, reads have failed for good. */
const READS_FAIL_AFTER_MS = 5_000;

/** `reads`: something failed to load meanwhile, not only to save. */
type Back = (lost: { reads: boolean }) => void;

let check: (() => Promise<boolean>) | null = null;
let lostAt: number | null = null;
let lostReads = false;
let backAt = -Infinity;
let wait = CHECK_AFTER_MS;
let timer: ReturnType<typeof setTimeout> | undefined;
let checking = false;
const listeners = new Set<Back>();

function back() {
  clearTimeout(timer);
  const reads = lostReads;
  lostAt = null;
  lostReads = false;
  backAt = Date.now();
  for (const listener of [...listeners]) listener({ reads });
}

async function ask() {
  if (lostAt === null || checking || !check) return;
  // Away from the app, the check waits for the return.
  if (!isAppVisible()) return;
  checking = true;
  const answered = await check().catch(() => false);
  checking = false;
  if (lostAt === null) return;
  if (answered) back();
  else checkLater();
}

function checkLater() {
  clearTimeout(timer);
  timer = setTimeout(() => void ask(), wait);
}

/** Turns it on, with a small request that says whether the server answered. Returns what turns it off. */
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
    wait = CHECK_AFTER_MS;
  };
}

/** A request ended without an answer: it was refused, or `gaveUp` waiting, which is never sent again. */
export function noAnswer(read: boolean, gaveUp: boolean): void {
  if (!check) return;
  const now = Date.now();
  if (lostAt === null) {
    lostAt = now;
    wait = now - backAt < UNSTEADY_MS ? Math.min(wait * 2, CHECK_AFTER_MOST_MS) : CHECK_AFTER_MS;
    checkLater();
  }
  lostReads ||= read && (gaveUp || now - lostAt >= READS_FAIL_AFTER_MS);
}

/** The server answered a request: no need to wait for the next check. */
export function answered(): void {
  if (lostAt !== null && Date.now() - lostAt >= wait) back();
}

/** Runs each time the server can be reached again after a request got no answer. */
export function onSignalBack(listener: Back): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
