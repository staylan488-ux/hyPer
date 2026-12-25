// Debug builds only: the app's half of scripts/dev-screen.cjs, which opens a
// screen from the command line without launching the app again.
import { router } from 'expo-router';
import { AppState, NativeModules } from 'react-native';
import * as Device from 'expo-device';

/** iOS's push and full-screen cover run about 0.5 s, and a page's own entrance starts with them. */
const STILL_MS = 700;
/** After Metro stops or before it answers. */
const RETRY_MS = 2_000;

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

/** The Metro this app was loaded from, which may not be the one on 8081. */
function metroUrl(): string | null {
  const { scriptURL } = (NativeModules.SourceCode?.getConstants?.() ?? NativeModules.SourceCode ?? {}) as { scriptURL?: string };
  return scriptURL?.match(/^https?:\/\/[^/]+/)?.[0] ?? null;
}

/** Leaves whatever was pushed over the tabs, then opens the route as a link would. */
async function open(route: string) {
  // Each call empties the stack on top; a screen over a pushed screen takes two.
  for (let left = 4; left > 0 && router.canDismiss(); left--) {
    router.dismissAll();
    await wait(50);
  }
  router.navigate(route as never);
}

/** Resolves once nothing has navigated for STILL_MS, or after 5 s. */
async function still(navigatedAt: () => number) {
  const from = Date.now();
  while (Date.now() - Math.max(from, navigatedAt()) < STILL_MS && Date.now() - from < 5_000) await wait(50);
  await new Promise<void>((done) => requestAnimationFrame(() => requestAnimationFrame(() => done())));
}

/**
 * Asks Metro for the next screen, opens it, and says when it is still. Returns
 * a stop. `navigatedAt` is when the navigator last changed, `screen` the path
 * it shows.
 */
export function followDevScreens(navigatedAt: () => number, screen: () => string): () => void {
  const metro = metroUrl();
  if (!metro) return () => {};
  const abort = new AbortController();
  const run = async () => {
    let done = '';
    while (!abort.signal.aborted) {
      try {
        const reply = await fetch(`${metro}/hyper/next?device=${encodeURIComponent(Device.deviceName ?? 'app')}${done}`, { signal: abort.signal });
        // A Metro from a checkout without this has no such address.
        if (reply.status === 404) return;
        const { id, route } = (await reply.json()) as { id?: number; route?: string };
        done = '';
        if (id === undefined) continue;
        if (route) await open(route);
        await still(navigatedAt);
        done = `&done=${id}&screen=${encodeURIComponent(screen())}`;
      } catch {
        if (!abort.signal.aborted) await wait(AppState.currentState === 'active' ? RETRY_MS : RETRY_MS * 5);
      }
    }
  };
  void run();
  return () => abort.abort();
}
