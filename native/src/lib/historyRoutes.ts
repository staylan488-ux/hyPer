// History opens from Train and from You, and stays in the tab it was opened
// from: a lift, a past workout and an activity all go back the way they came.
import { useSegments } from 'expo-router';

export type HistoryBase = '/train' | '/you';

/** Which tab's own pages to open, from the route on screen (`(tabs)`, `you`, `history`). */
export function historyBase(segments: readonly string[]): HistoryBase {
  return segments[1] === 'you' ? '/you' : '/train';
}

/** The tab this page was opened in. */
export function useHistoryBase(): HistoryBase {
  return historyBase(useSegments());
}
