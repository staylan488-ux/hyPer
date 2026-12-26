import { describe, expect, it } from 'vitest';

import type { PreviousWorkoutSetMap } from '@/lib/setAutofill';
import { exercise, sampleSession } from './helpers/sampleSession';

import { countBeats, gainOnLastTime } from '../native/src/lib/beatLastTime';
import { summarize } from '../native/src/lib/finished';
import { buildSessionModel } from '../native/src/lib/sessionModel';

// The native app marks a logged set that beat the same set last time, and the
// finish screen counts them.

const bench = exercise('bench', 'Barbell Bench Press');
const lever = exercise('lever', 'Front Lever');

const { split, set, workout } = sampleSession([bench, lever], { date: '2026-10-30', reps: [5, 8] });

const lastTime: PreviousWorkoutSetMap = {
  bench: {
    1: { weight: 185, reps: 8, rpe: null },
    2: { weight: 185, reps: 8, rpe: null },
    3: { weight: 185, reps: 7, rpe: null },
  },
  lever: {
    1: { weight: 0, reps: 0, rpe: null },
    2: { weight: 0, reps: 2, rpe: null },
  },
};

const allPositions = [bench, lever].flatMap((row) => [1, 2, 3].map((number) => set(row, number, null, null, false)));

describe('gainOnLastTime', () => {
  it.each(['A', 'B'] as const)('matches a swapped superset in role %s by the movement’s set position', (role) => {
    // The replacement starts in round 2, after its original movement logged round 1.
    const sets = [set(bench, 2, 190, 8, true), set(bench, 3, 180, 8, true)];
    const previous = { bench: {
      1: { weight: 185, reps: 8, rpe: null },
      2: { weight: 200, reps: 8, rpe: null },
    } };
    expect(gainOnLastTime(sets[0], previous, sets)).toBe('+5 lb');
    expect(gainOnLastTime(sets[1], previous, sets)).toBeNull();
    expect(countBeats(sets, previous)).toBe(1);
    const pairedSplit = { ...split, days: split.days.map((day) => ({
      ...day,
      exercises: day.exercises.map((planned) => ({
        ...planned,
        superset_group_id: 'pair',
        exercise_order: (planned.exercise_id === bench.id) === (role === 'A') ? 1 : 2,
      })),
    })) };
    const session = buildSessionModel(workout([...sets, set(lever, 1, 0, 2, true)]), { split: pairedSplit }, null);
    if (!session) throw new Error('no session');
    expect(session.pairings.get(bench.id)?.role).toBe(role);
    expect(summarize(session, previous).beat).toBe(1);
    expect(sets.map((entry) => entry.set_number)).toEqual([2, 3]);
  });

  it('counts a first rep on a bodyweight hold that failed last time', () => {
    expect(gainOnLastTime(set(lever, 1, 0, 1, true), lastTime, allPositions)).toBe('+1 rep');
  });

  it('is null for a matched or lower set, or one with no last time', () => {
    expect(gainOnLastTime(set(bench, 2, 185, 8, true), lastTime, allPositions)).toBeNull();
    expect(gainOnLastTime(set(bench, 2, 185, 6, true), lastTime, allPositions)).toBeNull();
    expect(gainOnLastTime(set(lever, 3, 0, 5, true), lastTime, allPositions)).toBeNull();
    expect(gainOnLastTime(set(bench, 1, 225, 8, true), {}, allPositions)).toBeNull();
  });
});

describe('beat last time on the finish summary', () => {
  const sets = [
    set(bench, 1, 190, 8, true), // beat: more weight
    set(bench, 2, 185, 8, true), // matched
    set(bench, 3, 185, 9, true), // beat: more reps
    set(lever, 1, 0, 1, true), // beat: a first rep
    set(lever, 2, 0, 3, false), // better, but not logged
    set(lever, 3, 0, 4, true), // no last time to beat
  ];

  it('counts only logged improvements on the summary, and zero without last time', () => {
    expect(gainOnLastTime(sets[0], lastTime, sets)).toBe('+5 lb');
    expect(gainOnLastTime(sets[2], lastTime, sets)).toBe('+2 reps');
    const session = buildSessionModel(workout(sets), { split }, null);
    if (!session) throw new Error('no session');
    expect(summarize(session, lastTime, new Date('2026-10-30T16:30:00.000Z')).beat).toBe(3);
    expect(summarize(session, {}, new Date('2026-10-30T16:30:00.000Z')).beat).toBe(0);
  });

  it('times the session from its start to the last logged set, as it is saved', () => {
    const session = buildSessionModel(workout(sets), { split }, null);
    if (!session) throw new Error('no session');
    // Started 15:30, last set logged 16:00, Finish tapped 16:30.
    const summary = summarize(session, {}, new Date('2026-10-30T16:30:00.000Z'));
    expect(summary.minutes).toBe(30);
    expect(summary.startedAt.toISOString()).toBe('2026-10-30T15:30:00.000Z');
  });
});
