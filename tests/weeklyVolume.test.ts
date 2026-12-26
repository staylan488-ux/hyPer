import { describe, expect, it } from 'vitest';

import { trainingWeekRange } from '@/lib/dates';
import { computeWeeklyVolume, volumeSets, type WeeklyVolumeWorkoutRow } from '@/lib/weeklyVolume';
import type { MuscleGroup } from '@/types';

function sets(
  count: number,
  muscle_group: MuscleGroup,
  muscle_group_secondary: MuscleGroup | null = null,
  completed = true
): WeeklyVolumeWorkoutRow['sets'] {
  return Array.from({ length: count }, () => ({ completed, exercise: { muscle_group, muscle_group_secondary } }));
}

describe('computeWeeklyVolume', () => {
  it('counts a half set for the secondary muscle and skips incomplete sets', () => {
    const workouts: WeeklyVolumeWorkoutRow[] = [
      { sets: [...sets(3, 'chest', 'triceps'), ...sets(2, 'chest', 'triceps', false)] },
      { sets: [{ completed: true, exercise: null }, ...sets(1, 'triceps')] },
    ];
    expect(computeWeeklyVolume(workouts)).toEqual([
      { muscle_group: 'chest', weekly_sets: 3 },
      { muscle_group: 'triceps', weekly_sets: 2.5 },
    ]);
  });

  it('counts shoulders as front delts, and names the live library’s other values as the app does', () => {
    const workouts: WeeklyVolumeWorkoutRow[] = [
      { sets: [...sets(3, 'shoulders', 'triceps'), ...sets(2, 'front_delts'), ...sets(2, 'abs' as MuscleGroup), ...sets(1, 'forearms' as MuscleGroup)] },
    ];
    expect(computeWeeklyVolume(workouts)).toEqual([
      { muscle_group: 'front_delts', weekly_sets: 5 },
      { muscle_group: 'triceps', weekly_sets: 1.5 },
      { muscle_group: 'core', weekly_sets: 2 },
      { muscle_group: 'forearms', weekly_sets: 1 },
    ]);
  });

  it('keeps muscles in first-seen order', () => {
    const workouts: WeeklyVolumeWorkoutRow[] = [
      { sets: [...sets(1, 'back', 'biceps'), ...sets(1, 'chest')] },
      { sets: sets(4, 'biceps') },
    ];
    expect(computeWeeklyVolume(workouts).map((entry) => entry.muscle_group)).toEqual(['back', 'biceps', 'chest']);
  });

  it('says when a muscle was last trained, and by what, most sets first', () => {
    const set = (name: string, completed_at: string, muscle_group: MuscleGroup, muscle_group_secondary: MuscleGroup | null = null) =>
      ({ completed: true, completed_at, exercise: { name, muscle_group, muscle_group_secondary } });
    const evening = new Date(2026, 11, 21, 23, 50).toISOString();
    const pastMidnight = new Date(2026, 11, 22, 0, 10).toISOString();
    const lateCutoff = new Date(2026, 11, 22, 3, 59).toISOString();
    const backfilledAfternoon = new Date(2026, 11, 22, 15, 0).toISOString();
    const backfilledAtFour = new Date(2026, 11, 22, 4, 0).toISOString();
    expect(computeWeeklyVolume([
      { date: '2026-12-21', sets: [set('Row', pastMidnight, 'back', 'biceps'), set('Pull-Up', evening, 'back', 'biceps'), set('Pull-Up', evening, 'back')] },
      // Still before 04:00 local: counts as late-night live training.
      { date: '2026-12-21', sets: [set('Curl', lateCutoff, 'biceps')] },
      // Backfilled yesterday's workout today at 04:00 or 3 PM: sets count, but never warm as trained today.
      { date: '2026-12-21', sets: [set('Bench', backfilledAfternoon, 'chest'), set('Fly', backfilledAtFour, 'chest')] },
      // Filled in days later: it counts, but nothing was trained when it was saved.
      { date: '2026-12-15', sets: [set('Squat', evening, 'quads')] },
    ])).toEqual([
      { muscle_group: 'back', weekly_sets: 3, last_set_at: pastMidnight, movements: ['Pull-Up', 'Row'] },
      { muscle_group: 'biceps', weekly_sets: 2, last_set_at: lateCutoff, movements: ['Curl', 'Row', 'Pull-Up'] },
      { muscle_group: 'chest', weekly_sets: 2, movements: ['Bench', 'Fly'] },
      { muscle_group: 'quads', weekly_sets: 1, movements: ['Squat'] },
    ]);
  });

  it('reads back as counts per muscle', () => {
    expect([...volumeSets([{ muscle_group: 'chest', weekly_sets: 3 }, { muscle_group: 'back', weekly_sets: 2.5 }])]).toEqual([['chest', 3], ['back', 2.5]]);
  });
});

describe('trainingWeekRange', () => {
  it('runs Monday to Sunday, keeping Sunday in the week that ends that day', () => {
    // Local-time dates so the machine's time zone cannot shift the day.
    expect(trainingWeekRange(new Date(2026, 8, 27, 23, 59))).toEqual({ start: '2026-09-21', end: '2026-09-27' });
    expect(trainingWeekRange(new Date(2026, 8, 28, 0, 0))).toEqual({ start: '2026-09-28', end: '2026-10-04' });
    expect(trainingWeekRange(new Date(2026, 9, 3, 12))).toEqual({ start: '2026-09-28', end: '2026-10-04' });
  });
});
