// Pure: the workout as a block of glass (WorkoutGlass). Every logged set is a
// layer, in the order they were logged, and the last one cools as its rest
// runs down.
import type { RestTimerSession } from '@/lib/restTimer';

import type { WorkoutSet } from '@/types';

import type { SessionModel } from './sessionModel';

/** A flexible workout grows as it goes, so its block keeps room until it is this tall. */
const OPEN_LAYERS = 10;
/** With no rest after it (the workout's last set), a layer sets in this many seconds. */
export const SETTLE_SECONDS = 9;

export type Pour = {
  /** The logged sets, from the floor of the block up. */
  sets: string[];
  /** Which movement each of them belongs to, by when it was first trained. */
  tones: number[];
  /** The layers of the whole block. Skipped sets are out of it, so it still ends full. */
  total: number;
  /** How many of them were already in the block. */
  from: number;
  /** When the last layer was logged, in seconds since 1970. */
  pouredAt: number | null;
};

type Layer = Pick<WorkoutSet, 'id' | 'exercise_id' | 'completed' | 'completed_at'>;

/**
 * The block for a workout. `known`: the sets already in it, in their order.
 * They stay where they are (correcting a set gives it a new time, and must not
 * lift its layer to the top); the others go on by when they were logged.
 */
export function pourOf(session: { sets: readonly Layer[]; flexible: boolean }, known: readonly string[] = []): Pour {
  const place = new Map(known.map((id, index) => [id, index]));
  const time = (at: string | null | undefined) => Date.parse(at ?? '') || 0;
  // Sorting is stable: sets with no time keep the order of the workout.
  const logged = session.sets.filter((set) => set.completed).sort((a, b) =>
    (place.get(a.id) ?? known.length) - (place.get(b.id) ?? known.length) || time(a.completed_at) - time(b.completed_at));
  const movements = [...new Set(logged.map((set) => set.exercise_id))];
  return {
    sets: logged.map((set) => set.id),
    tones: logged.map((set) => movements.indexOf(set.exercise_id)),
    total: Math.max(session.sets.length, session.flexible ? OPEN_LAYERS : 1),
    from: logged.filter((set) => place.has(set.id)).length,
    pouredAt: time(logged.at(-1)?.completed_at) / 1000 || null,
  };
}

/**
 * The sets still to do, as layers over the ones logged: which movement's tone
 * each will take. Superset partners take turns, as they will be trained.
 */
export function aheadOf(session: Pick<SessionModel, 'sets' | 'flexible' | 'movements'>, known: readonly string[] = []): number[] {
  const byId = new Map(session.sets.map((set) => [set.id, set]));
  const order = pourOf(session, known).sets.map((id) => byId.get(id)!.exercise_id);
  const left = session.movements.map(({ exerciseId, superset, sets }) => ({
    exerciseId, group: superset?.groupId ?? exerciseId, sets: sets.filter((set) => !set.completed && byId.has(set.id)).length,
  }));
  const next = [...new Set(left.map(({ group }) => group))].flatMap((group) => {
    const turns = left.filter((movement) => movement.group === group);
    return Array.from({ length: Math.max(...turns.map(({ sets }) => sets)) }, (_, round) =>
      turns.filter(({ sets }) => sets > round).map(({ exerciseId }) => exerciseId)).flat();
  });
  const movements = [...new Set([...order, ...next])];
  return next.map((exerciseId) => movements.indexOf(exerciseId));
}

/** How the last layer cools: with the rest, or by itself when no rest follows it. */
export function coolingOf(rest: RestTimerSession | null, pouredAt: number | null): { endsAt: number | null; held: number; duration: number } {
  if (!rest) return pouredAt === null ? { endsAt: null, held: 0, duration: 0 } : { endsAt: pouredAt + SETTLE_SECONDS, held: 0, duration: SETTLE_SECONDS };
  return {
    endsAt: rest.status === 'running' ? Date.parse(rest.endsAt) / 1000 : null,
    held: rest.remainingSeconds,
    duration: rest.durationSeconds,
  };
}

/** The glass on the pages of a live workout. The finished block grows from it. */
export const GLASS_HEIGHT = 224;
export const glassWidth = (height: number) => Math.round(height * 0.66);
/** The finished block keeps one width, and stands taller the more sets it holds. */
export const BLOCK_WIDTH = 168;
const BLOCK_HEIGHT = 292;
const LAYER_HEIGHT = 32;

/** How tall the finished block stands, within `room`. */
export const blockHeight = (layers: number, room: number) => Math.round(Math.max(GLASS_HEIGHT, Math.min(room, Math.max(BLOCK_HEIGHT, layers * LAYER_HEIGHT))));

/** A finished block standing small among the week's. */
export const pieceHeight = (layers: number) => Math.round(Math.min(48, 24 + layers * 1.4));

/** How far down the block the middle of a layer is, as the shader draws it: its glass stops just short of its edges. */
export function layerCenter(layer: number, layers: number, height: number): number {
  const inset = BLOCK_WIDTH * 0.0225;
  return height - inset - ((layer + 0.5) / layers) * (height - inset * 2);
}

/** The layer a movement's words point at: the one that broke its record, else its middle one. */
export const layerFor = (layers: readonly number[], record?: number) => record ?? layers[Math.floor((layers.length - 1) / 2)];

/** Where each one's words go, from the top down: where they are wanted, moved only as far as it takes to clear the others. */
export function spread(wanted: readonly number[], heights: readonly number[], room: number, gap: number): number[] {
  const tops: number[] = [];
  wanted.forEach((top, index) => {
    tops.push(Math.max(index === 0 ? 0 : tops[index - 1] + heights[index - 1] + gap, top));
  });
  let limit = room;
  for (let index = tops.length - 1; index >= 0; index -= 1) {
    tops[index] = Math.min(tops[index], limit - heights[index]);
    limit = tops[index] - gap;
  }
  return tops;
}
