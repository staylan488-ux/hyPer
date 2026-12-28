// The summary shown on the "session complete" label, captured just before
// the workout is completed (completing clears the live workout).
import { create } from 'zustand';

import { shownName } from '@/lib/exerciseNames';
import type { FirstTimeRead } from '@/lib/firstTimeTargets';
import { betterLoad, estimatedMax, findNewRecords, isLoadSet, type MovementRecords, type NewRecord } from '@/lib/movementHistory';
import type { PreviousWorkoutSetMap } from '@/lib/setAutofill';
import type { MovementHistoryMap } from '@/lib/setTargets';
import { getWorkoutDurationMs } from '@/lib/workoutSessions';
import type { WorkoutSet } from '@/types';

import { countBeats } from './beatLastTime';
import { formatSet, formatWhole } from './format';
import { pourOf } from './pourModel';
import type { SessionModel } from './sessionModel';
import { countTargets, sessionTargets } from './setTargets';

type Figures = { weight: number; reps: number };

export type BlockMovement = {
  exerciseId: string;
  name: string;
  /** Its layers in the block, from the floor up. */
  layers: number[];
  /** Its best set, or null when nothing was entered on any. */
  best: Figures | null;
  record: NewRecord | null;
  /** The layer of the set that broke it. */
  recordLayer?: number;
};

/** The workout's glass as it was finished: a layer for each logged set, in the order they were logged. */
export type FinishedBlock = {
  tones: number[];
  /** The layers the glass kept room for until Finish. The finished block is only what was logged. */
  planned: number;
  pouredAt: number | null;
  /** In the order they were first trained. */
  movements: BlockMovement[];
};

export type FinishedSummary = {
  workoutId: string;
  dayName: string;
  savedQuickStart?: boolean;
  startedAt: Date;
  /** Logged or not, per set in session order: the tally on the summary label. */
  marks: boolean[];
  sets: number;
  /** Logged sets that beat the same set last time. */
  beat: number;
  /** Logged sets that had a target, and how many reached it (hit or beat). */
  targets?: { hit: number; total: number };
  volume: number;
  minutes: number;
  best: { name: string; weight: number; reps: number } | null;
  /** Movements that set a record (one each), against their history before this workout. */
  records: NewRecord[];
  block: FinishedBlock;
};

function beats(a: Figures, b: Figures): boolean {
  if (isLoadSet(a)) return !isLoadSet(b) || betterLoad(a, b);
  if (isLoadSet(b)) return false;
  // Bodyweight reps come before misses. Among misses keep the heaviest attempt.
  return a.reps !== b.reps ? a.reps > b.reps : a.weight > b.weight;
}

function bestOf(sets: readonly WorkoutSet[]): Figures | null {
  return sets.reduce<Figures | null>((best, set) => {
    const figures = { weight: Number(set.weight ?? 0), reps: Number(set.reps ?? 0) };
    if (figures.weight === 0 && figures.reps === 0) return best;
    return !best || beats(figures, best) ? figures : best;
  }, null);
}

function blockOf(session: SessionModel, records: readonly NewRecord[], known?: readonly string[]): FinishedBlock {
  const pour = pourOf(session, known);
  const byId = new Map(session.sets.map((set) => [set.id, set]));
  const layers = pour.sets.map((id) => byId.get(id)!);
  const movements = [...new Set(layers.map((set) => set.exercise_id))].map((exerciseId): BlockMovement => {
    const own = layers.filter((set) => set.exercise_id === exerciseId);
    const record = records.find((entry) => entry.exerciseId === exerciseId) ?? null;
    const broke = own.find((set) => record && Number(set.weight ?? 0) === record.set.weight && Number(set.reps ?? 0) === record.set.reps);
    return {
      exerciseId,
      name: shownName(own.find((set) => set.exercise)?.exercise) ?? 'Movement',
      layers: own.map((set) => layers.indexOf(set)),
      best: bestOf(own),
      record,
      ...(broke ? { recordLayer: layers.indexOf(broke) } : {}),
    };
  });
  return { tones: pour.tones, planned: pour.total, pouredAt: pour.pouredAt, movements };
}

/** "New est. max · 222 lb", "Heaviest yet · 105 lb × 6", "Most reps yet · 14 reps". */
export function recordWords({ kind, set }: NewRecord): string {
  const max = kind === 'max' ? estimatedMax(set) : null;
  if (max !== null) return `New est. max · ${formatWhole(max)} lb`;
  return `${kind === 'reps' ? 'Most reps yet' : 'Heaviest yet'} · ${formatSet(set.weight, set.reps)}`;
}

/** What the finished block says beside a movement: the record it broke, if any, then what was done. */
export function blockWords({ layers, best, record }: BlockMovement): { record: string | null; detail: string } {
  const sets = `${layers.length} ${layers.length === 1 ? 'set' : 'sets'}`;
  const bestSet = best ? formatSet(best.weight, best.reps) : null;
  const detail = !bestSet ? sets : layers.length === 1 ? bestSet : `${sets}, best ${bestSet}`;
  if (!record) return { record: null, detail };
  const set = formatSet(record.set.weight, record.set.reps);
  const words = recordWords(record);
  // An estimated max does not name the set it came from; the other records do.
  return { record: words, detail: !words.endsWith(set) ? `From ${set}` : set === bestSet ? sets : detail };
}

/**
 * `previous` is last time's numbers for the session, `history` each
 * movement's recent sessions and `starts` where its first-time movements
 * began (see usePreviousTargetsStore); `prior` each movement's records before
 * it (see usePriorRecordsStore). `layers` is the order the glass was built in
 * (see lib/workoutGlass).
 */
export function summarize(
  session: SessionModel,
  previous: PreviousWorkoutSetMap = {},
  finishedAt = new Date(),
  prior: Readonly<Record<string, MovementRecords | undefined>> = {},
  history: MovementHistoryMap = {},
  starts: FirstTimeRead['starts'] = {},
  layers?: readonly string[],
): FinishedSummary {
  const done = session.sets.filter((set) => set.completed);
  // Start to the last logged set, as the workout is saved, so the receipt agrees with the record and History.
  const lastLogged = Math.max(...done.map((set) => (set.completed_at ? Date.parse(set.completed_at) : NaN)).filter(Number.isFinite));
  const end = Number.isFinite(lastLogged) ? new Date(lastLogged) : finishedAt;
  // A start that cannot be read never stops the finish: the receipt then shows the finish time.
  const startedAt = Number.isNaN(session.startedAt.getTime()) ? null : session.startedAt;
  const duration = startedAt ? getWorkoutDurationMs({ created_at: startedAt.toISOString(), completed_at: end.toISOString() }) : null;
  let best: FinishedSummary['best'] = null;
  let volume = 0;
  for (const set of done) {
    const weight = Number(set.weight ?? 0);
    const reps = Number(set.reps ?? 0);
    volume += weight * reps;
    if (weight === 0 && reps === 0) continue;
    if (!best || beats({ weight, reps }, best)) {
      best = { name: shownName(set.exercise) ?? 'Set', weight, reps };
    }
  }
  const records = findNewRecords(done, prior);
  return {
    workoutId: session.workoutId,
    dayName: session.dayName,
    startedAt: startedAt ?? finishedAt,
    marks: session.sets.map((set) => set.completed),
    sets: done.length,
    beat: countBeats(session.sets, previous),
    targets: countTargets(session, sessionTargets(session, history, starts)),
    volume,
    minutes: Math.max(1, Math.round((duration ?? 0) / 60_000)),
    best,
    records,
    block: blockOf(session, records, layers),
  };
}

/**
 * The label's last line: "session 2 of 4 this week", or "session 5 this week"
 * once the week's plan is passed. `weekCount` is null until it loads.
 */
export function savedLine(weekCount: number | null, planned: number | null, savedQuickStart = false): string {
  const saved = savedQuickStart ? 'Saved to History and Quick starts' : 'Saved to History';
  if (weekCount === null || Math.max(planned ?? 0, weekCount) <= 0) return saved;
  const of = planned && weekCount <= planned ? ` of ${planned}` : '';
  return `${saved} · session ${weekCount}${of} this week`;
}

export const useFinishedStore = create<{ summary: FinishedSummary | null; set: (summary: FinishedSummary) => void }>((set) => ({
  summary: null,
  set: (summary) => set({ summary }),
}));
