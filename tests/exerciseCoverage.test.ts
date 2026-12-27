import { describe, expect, it } from 'vitest';

import { offeredInPicker, pickerDuplicates, pickerMuscles, pickerName, programCandidates, searchExercises } from '@/lib/exerciseSearch';
import { addMovementSets, volumeMuscle } from '@/lib/muscleVolume';
import { builderLibrary, fitToLibrary } from '@/lib/programFill';
import { templateSplitDraft } from '@/lib/splitDraftSeed';
import { suggestSwaps } from '@/lib/swapSuggestions';
import { MUSCLE_GROUP_LABELS, type Exercise, type SplitTemplate } from '@/types';
import { previousLibrary, seededLibrary } from './helpers/seededLibrary';

const before = previousLibrary();
const library = seededLibrary().sort((a, b) => pickerName(a).localeCompare(pickerName(b)));
const hidden = pickerDuplicates(library);
const find = (query: string) => searchExercises(library.filter((row) => offeredInPicker(row, query, hidden.has(row.id))), query);
const named = (name: string) => library.find((row) => row.name === name)!;

describe('the everyday gym list', () => {
  it('keeps every old movement and all of its muscle credits intact', () => {
    expect(before).toHaveLength(104);
    expect(library).toHaveLength(139);
    expect(new Set(library.map((row) => row.id)).size).toBe(library.length);
    expect(new Set(library.map(pickerName)).size).toBe(library.length);
    for (const old of before) expect(named(old.name)).toEqual(old);
    expect(library.some(row => row.name.startsWith('Assisted '))).toBe(false);
    for (const row of library) {
      expect(MUSCLE_GROUP_LABELS[row.muscle_group], row.name).toBeDefined();
      expect(row.equipment, row.name).toBeTruthy();
      if (row.muscle_group_secondary) {
        expect(MUSCLE_GROUP_LABELS[row.muscle_group_secondary], row.name).toBeDefined();
        expect(volumeMuscle(row.muscle_group_secondary), row.name).not.toBe(volumeMuscle(row.muscle_group));
      }
    }
  });

  it('keeps both old names and all visible labels searchable, including in history', () => {
    expect(library.filter((row) => pickerName(row) !== row.name)).toHaveLength(15);
    for (const row of library) {
      expect(find(row.name)[0], row.name).toBe(row);
      expect(find(pickerName(row))[0], pickerName(row)).toBe(row);
      const history = { name: row.name, equipment: row.equipment, muscleGroup: row.muscle_group };
      expect(searchExercises([history], pickerName(row)), row.name).toEqual([history]);
    }
  });

  it('only surfaces specialist lifts when searched for or already chosen by the owner', () => {
    const everyday = find('');
    const automatic = programCandidates(library);
    for (const name of ['Power Clean', 'Push Press', 'Nordic Hamstring Curl', 'Good Morning', 'Dumbbell Wrist Curl', 'Reverse Dumbbell Wrist Curl']) {
      const specialist = named(name);
      expect(everyday).not.toContain(specialist);
      expect(automatic).not.toContain(specialist);
      expect(find(name)[0]).toBe(specialist);
      expect(offeredInPicker({ ...specialist, user_id: 'owner' }, '')).toBe(true);
    }
  });

  it('also keeps matching older plural names out of the everyday list', () => {
    for (const name of ['Power Cleans', 'Push Presses', 'Good Mornings', 'Nordic Curls', 'Reverse Dumbbell Wrist Curls']) {
      const older = { ...named('Power Clean'), name };
      expect(offeredInPicker(older, '')).toBe(false);
      expect(offeredInPicker(older, name)).toBe(true);
      expect(offeredInPicker({ ...older, user_id: 'owner' }, '')).toBe(true);
    }
  });

  it('hides the vague leg curl, only when both specific alternatives are available', () => {
    expect(find('')).toHaveLength(132);
    const generic = named('Leg Curl');
    const seated = named('Seated Leg Curl');
    expect(hidden).toEqual(new Set([generic.id]));
    expect(find('leg curls')).toEqual([named('Lying Leg Curl'), seated]);
    expect(find('Leg Curl')[0]).toBe(generic);
    expect(pickerDuplicates([generic, seated])).toEqual(new Set());
    expect(pickerDuplicates([generic, seated, { ...named('Lying Leg Curl'), retired_at: '2026-01-01' }])).toEqual(new Set());
    const mine = { ...generic, id: 'mine', user_id: 'owner' };
    expect(pickerDuplicates([...library, mine])).toEqual(hidden);
  });

  it('keeps privately named lifts, unknown owners and other equipment intact', () => {
    const raise = named('Lateral Raise');
    expect(pickerName(raise)).toBe('Dumbbell Lateral Raise');
    expect(pickerName({ ...raise, user_id: 'owner' })).toBe(raise.name);
    expect(pickerName({ ...raise, user_id: undefined })).toBe(raise.name);
    expect(pickerName({ ...raise, equipment: 'cable' })).toBe(raise.name);
    const copy = { ...raise, id: 'old', name: 'Lateral-Raise' };
    expect(pickerDuplicates([raise, copy])).toEqual(new Set([copy.id]));
    expect(pickerDuplicates([raise, { ...copy, name: 'Dumbbell Lateral Raise', equipment: 'Dumbbell' }])).toEqual(new Set([copy.id]));
    expect(pickerDuplicates([raise, { ...copy, equipment: 'cable' }])).toEqual(new Set());
  });

  it('leaves automatic choices unchanged without removing a new lift someone already chose', () => {
    const ids = (rows: Exercise[]) => rows.map(row => row.id).sort();
    for (const equipment of ['full_gym', 'dumbbell_only'] as const) {
      expect(ids(builderLibrary(library, equipment))).toEqual(ids(builderLibrary(before, equipment)));
    }
    const chosen = named('Single-Leg Romanian Deadlift');
    const template: SplitTemplate = {
      name: 'Lower', days_per_week: 1, description: '',
      days: [{ day_name: 'Lower', exercises: [{ name: chosen.name, sets: 2, reps_min: 8, reps_max: 12 }] }],
    };
    const { draft } = templateSplitDraft(template, library);
    expect(fitToLibrary(draft, library, 'dumbbell_only').days[0].exercises[0].exercise_id).toBe(chosen.id);
    const mine = { ...chosen, id: 'custom', user_id: 'owner' };
    expect(builderLibrary([mine, chosen], 'dumbbell_only')).toEqual([mine]);
  });

  it('separates new recommendations from the exercise already chosen in a saved plan', () => {
    const shared = named('Cable Fly');
    const mine: Exercise = { ...shared, id: 'mine', user_id: 'owner', muscle_group: 'rear_delts' };
    const template: SplitTemplate = {
      name: 'Upper', days_per_week: 1, description: '',
      days: [{ day_name: 'Upper', exercises: [{ name: shared.name, sets: 3, reps_min: 8, reps_max: 12 }] }],
    };
    const existing = templateSplitDraft(template, [mine]).draft;
    for (const rows of [[mine, shared], [shared, mine]]) {
      expect(programCandidates(rows)).toEqual([shared]);
      expect(templateSplitDraft(template, rows).draft.days[0].exercises[0].exercise_id).toBe(shared.id);
      expect(fitToLibrary(existing, rows, 'full_gym').days[0].exercises[0].exercise_id).toBe(mine.id);
      expect(suggestSwaps(mine, rows).matches).toEqual([]);
    }
    const automatic = programCandidates(library);
    for (const name of ['Leg Curl', 'Power Clean', 'Push Press']) expect(automatic).not.toContain(named(name));
  });

  it('counts a secondary muscle once and keeps new muscle filters in step with the set counts', () => {
    for (const [name, counts] of [
      ['Cable Fly', { chest: 4 }],
      ['Reverse Pec Deck', { rear_delts: 4 }],
      ['Hip Thrust', { glutes: 4, hamstrings: 2 }],
      ['Hammer Curl', { biceps: 4 }],
      ['Dumbbell Wrist Curl', { forearms: 4 }],
      ['Seated Back Extension', { lower_back: 4 }],
      ['45° Back Extension', { glutes: 4, hamstrings: 2 }],
      ['Hip Abduction Machine', { glutes: 4 }],
      ['Hip Adduction Machine', { adductors: 4 }],
      ['Overhead Barbell Press', { front_delts: 4, triceps: 2 }],
    ] as const) {
      const row = named(name);
      expect(Object.fromEntries(addMovementSets(new Map(), row, 4)), name).toEqual(counts);
      expect(pickerMuscles(row), name).toEqual(expect.arrayContaining(Object.keys(counts)));
    }
  });
});

describe('typical gym searches across the whole list', () => {
  it.each([
    ['bench press', 'Flat Barbell Bench Press'], ['bb row', 'Barbell Row'], ['db row', 'One-Arm Dumbbell Row'],
    ['db press', 'Flat Dumbbell Bench Press'], ['db shoulder press', 'Overhead Dumbbell Press'], ['ohp', 'Overhead Barbell Press'],
    ['rdl', 'Romanian Deadlift'], ['sl rdl', 'Single-Leg Romanian Deadlift'], ['smith rdl', 'Smith Machine Romanian Deadlift'],
    ['tbar', 'T-Bar Row'], ['machine row', 'Seated Machine Row'], ['hex bar', 'Trap Bar Deadlift'],
    ['db curl', 'Dumbbell Curl'], ['chest supported db row', 'Chest-Supported Dumbbell Row'],
    ['glute drive', 'Machine Hip Thrust'], ['db shrug', 'Dumbbell Shrug'], ['pec deck', 'Pec Deck / Machine Fly'],
    ['australian pull-ups', 'Inverted Row'], ['weighted dips', 'Dips'], ['pull ups', 'Pull-Up'],
    ['lat pull down', 'Lat Pulldown'], ['lat prayer', 'Straight-Arm Pulldown'], ['cable crossover', 'Cable Fly'],
    ['triceps pushdown', 'Tricep Pushdown'], ['one arm pushdown', 'Single-Arm Triceps Pushdown'],
    ['skullcrusher', 'Skull Crushers'], ['inner thigh', 'Hip Adduction Machine'], ['sled leg press', 'Leg Press'],
    ['hip thrust machine', 'Machine Hip Thrust'], ['roman chair', '45° Back Extension'], ['wood chop', 'Cable Woodchop'],
    ['standing cable chest fly', 'Cable Fly'], ['stiff-legged deadlift', 'Stiff-Leg Deadlift'],
    ['standing machine calf raise', 'Calf Raise'], ['ez bar skull crushers', 'Skull Crushers'],
    ['tricep pushdown with rope', 'Rope Pushdown'], ['tricep pushdown with bar', 'Tricep Pushdown'],
  ])('finds %s as %s', (query, name) => {
    expect(find(query)[0]?.name).toBe(name);
  });

  it('keeps similar spellings from turning into unrelated lifts', () => {
    const names = (query: string) => find(query).map((row) => row.name);
    expect(names('pull ups')).toEqual(['Pull-Up']);
    expect(names('tbar')).toEqual(['T-Bar Row']);
    expect(names('traps').slice(0, 2)).toEqual(['Barbell Shrug', 'Dumbbell Shrug']);
    expect(names('ham curl')).toEqual(['Lying Leg Curl', 'Seated Leg Curl', 'Nordic Hamstring Curl']);
    for (const [query, equipment] of [['bb', 'barbell'], ['db', 'dumbbells'], ['kb', 'kettlebell']]) {
      const matches = find(query);
      expect(matches.length).toBeGreaterThan(0);
      for (const match of matches) expect(match.equipment, match.name).toBe(equipment);
    }
    expect(new Set(find('abs'))).toEqual(new Set(library.filter((row) => row.muscle_group === 'core')));
  });
});
