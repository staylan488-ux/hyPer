import type { AnalysisProgress } from '../../supabase/functions/analyze-food-trial/progress';

// Completed steps and the current one, in the order the service reports them.
export type TrailStepId = 'send' | 'look' | 'search' | 'compare' | 'read' | 'estimate';

export interface TrailLine {
  id: TrailStepId;
  /** While it runs: "Searching the web". */
  now: string;
  /** Once done: "Searched the web". */
  done: string;
  /** Under the running line: what it is working on. */
  detail: string | null;
}

export interface AnalysisTrail {
  /** Oldest first; the last line is the one under way. */
  lines: TrailLine[];
}

export interface TrailMeal {
  photos: number;
  hint: string;
}

const plural = (count: number, word: string) => `${word}${count === 1 ? '' : 's'}`;

function lookLine(meal: TrailMeal): TrailLine {
  const words = meal.hint.trim().length > 0;
  const photos = meal.photos > 0 ? `your ${plural(meal.photos, 'photo')}` : null;
  if (photos && words) return { id: 'look', now: `Looking at ${photos} and description`, done: `Looked at ${photos} and description`, detail: null };
  if (photos) return { id: 'look', now: `Looking at ${photos}`, done: `Looked at ${photos}`, detail: null };
  return { id: 'look', now: 'Reading your description', done: 'Read your description', detail: null };
}

/**
 * The first line, shown as Analyze is tapped. Photos take a moment to send;
 * a description alone goes at once, so its first line is the reading.
 */
export function startTrail(meal: TrailMeal): AnalysisTrail {
  if (meal.photos === 0) return { lines: [lookLine(meal)] };
  const photos = `your ${plural(meal.photos, 'photo')}`;
  return { lines: [{ id: 'send', now: `Sending ${photos}`, done: `Sent ${photos}`, detail: null }] };
}

const joinNames = (names: string[]) => (names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)}` : names[0] ?? '');

function stepLine(event: AnalysisProgress, meal: TrailMeal): TrailLine {
  switch (event.step) {
    case 'look':
      return lookLine(meal);
    case 'search':
      return { id: 'search', now: 'Searching the web', done: 'Searched the web', detail: event.products.join(' · ') };
    case 'compare':
      return event.pages === 1
        ? { id: 'compare', now: 'Checking the page found', done: 'Checked the page found', detail: null }
        : { id: 'compare', now: `Comparing ${event.pages} pages`, done: `Compared ${event.pages} pages`, detail: null };
    case 'read': {
      const sites = joinNames(event.sites);
      return { id: 'read', now: `Reading ${sites}`, done: `Read ${sites}`, detail: null };
    }
    case 'estimate':
      return { id: 'estimate', now: 'Working out portions and macros', done: 'Worked out portions and macros', detail: null };
  }
}

/** The trail after one step from the server. A step already shown only updates. */
export function advanceTrail(trail: AnalysisTrail, event: AnalysisProgress, meal: TrailMeal): AnalysisTrail {
  const lines = trail.lines;
  const current = lines.at(-1);
  const next = stepLine(event, meal);
  if (current?.id === next.id) return { lines: [...lines.slice(0, -1), next] };
  // Each step appears once; a repeat (which the server does not send) is ignored.
  if (lines.some(line => line.id === next.id)) return trail;
  return { lines: [...lines, next] };
}

/** The running line, as VoiceOver says it. */
export function trailAnnouncement(trail: AnalysisTrail): string | null {
  const current = trail.lines.at(-1);
  if (!current) return null;
  return current.id === 'search' && current.detail ? `${current.now}: ${current.detail}` : current.now;
}
