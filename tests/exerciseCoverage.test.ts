import { describe, expect, it } from 'vitest';

import { findExercises, offeredInPicker, pickerDuplicates, pickerList, pickerMuscles, programCandidates, searchExercises, trainsDirectly } from '@/lib/exerciseSearch';
import { exerciseName } from '@/lib/exerciseNames';
import { addMovementSets, creditChange, volumeMuscle } from '@/lib/muscleVolume';
import { builderLibrary, fitToLibrary } from '@/lib/programFill';
import { templateSplitDraft } from '@/lib/splitDraftSeed';
import { suggestSwaps } from '@/lib/swapSuggestions';
import { MUSCLE_GROUP_LABELS, type Exercise, type MuscleGroup, type SplitTemplate } from '@/types';
import { previousLibrary, seededLibrary } from './helpers/seededLibrary';

const before = previousLibrary();
const library = seededLibrary().sort((a, b) => exerciseName(a).localeCompare(exerciseName(b)));
const hidden = pickerDuplicates(library);
const find = (query: string) => searchExercises(library.filter((row) => offeredInPicker(row, query, hidden.has(row.id))), query);
const named = (name: string) => library.find((row) => row.name === name)!;
/** What the picker lists, by the names on screen. */
const listed = (options: { query?: string; muscle?: MuscleGroup } = {}) => {
  const { gym, alsoWorks, skills, corrected } = pickerList(library, { ...options, duplicates: hidden });
  return { gym: gym.map(exerciseName), alsoWorks: alsoWorks.map(exerciseName), skills: skills.map(exerciseName), corrected };
};

describe('the everyday gym list', () => {
  it('keeps every old movement and all of its muscle credits intact', () => {
    expect(before).toHaveLength(104);
    expect(library).toHaveLength(139);
    expect(new Set(library.map((row) => row.id)).size).toBe(library.length);
    expect(new Set(library.map(exerciseName)).size).toBe(library.length);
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
    expect(library.filter((row) => exerciseName(row) !== row.name)).toHaveLength(15);
    for (const row of library) {
      expect(find(row.name)[0], row.name).toBe(row);
      expect(find(exerciseName(row))[0], exerciseName(row)).toBe(row);
      const history = { name: row.name, equipment: row.equipment, muscleGroup: row.muscle_group };
      expect(searchExercises([history], exerciseName(row)), row.name).toEqual([history]);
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
    // Its full name still finds it, behind the two that replaced it.
    expect(listed({ query: 'Leg Curl' }).gym).toEqual(['Lying Leg Curl', 'Seated Leg Curl', 'Leg Curl']);
    expect(find('Leg Curl')).toContain(generic);
    expect(pickerDuplicates([generic, seated])).toEqual(new Set());
    expect(pickerDuplicates([generic, seated, { ...named('Lying Leg Curl'), retired_at: '2026-01-01' }])).toEqual(new Set());
    const mine = { ...generic, id: 'mine', user_id: 'owner' };
    expect(pickerDuplicates([...library, mine])).toEqual(hidden);
  });

  it('keeps privately named lifts, unknown owners and other equipment intact', () => {
    const raise = named('Lateral Raise');
    expect(exerciseName(raise)).toBe('Dumbbell Lateral Raise');
    expect(exerciseName({ ...raise, user_id: 'owner' })).toBe(raise.name);
    expect(exerciseName({ ...raise, user_id: undefined })).toBe(raise.name);
    expect(exerciseName({ ...raise, equipment: 'cable' })).toBe(raise.name);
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

describe('a muscle’s own movements, then what only helps it', () => {
  it('opens triceps on its eleven movements, with the presses apart', () => {
    const { gym, alsoWorks } = listed({ muscle: 'triceps' });
    expect(gym).toEqual([
      'Barbell Skull Crushers', 'Close-Grip Bench Press', 'Dips', 'Dumbbell Skull Crushers', 'Dumbbell Triceps Kickback', 'Machine Dip',
      'Overhead Cable Triceps Extension', 'Overhead Dumbbell Triceps Extension', 'Rope Triceps Pushdown', 'Single-Arm Triceps Pushdown', 'Straight-Bar Triceps Pushdown',
    ]);
    expect(alsoWorks).toHaveLength(16);
    expect(alsoWorks[0]).toBe('Arnold Press');
  });

  it('opens biceps on curls, with the rows and pulldowns apart', () => {
    const { gym, alsoWorks } = listed({ muscle: 'biceps' });
    expect(gym).toHaveLength(14);
    expect(gym.every((name) => name.includes('Curl'))).toBe(true);
    expect(alsoWorks).toHaveLength(16);
    expect(alsoWorks).toEqual(expect.arrayContaining(['Barbell Row', 'Chin-Up', 'Lat Pulldown']));
  });

  it('files every delt under Shoulders, and shoulder presses under Front delts', () => {
    const shoulders = listed({ muscle: 'shoulders' });
    expect(shoulders.gym).toEqual(expect.arrayContaining(['Overhead Barbell Press', 'Dumbbell Lateral Raise', 'Face Pull', 'Dumbbell Front Raise']));
    expect(shoulders.alsoWorks).toEqual(['Low-to-High Cable Fly']);
    expect(listed({ muscle: 'front_delts' }).gym).toContain('Arnold Press');
    expect(listed({ muscle: 'side_delts' }).gym).not.toContain('Overhead Barbell Press');
  });

  it('puts each movement of a muscle in one part, by the muscle its sets count toward in full', () => {
    const everyday = library.filter((row) => offeredInPicker(row, '', hidden.has(row.id)));
    for (const muscle of Object.keys(MUSCLE_GROUP_LABELS) as MuscleGroup[]) {
      const { gym, alsoWorks } = pickerList(library, { muscle, duplicates: hidden });
      expect(new Set([...gym, ...alsoWorks]), muscle).toEqual(new Set(everyday.filter((row) => pickerMuscles(row).includes(muscle))));
      expect(gym.length + alsoWorks.length, muscle).toBe(new Set([...gym, ...alsoWorks]).size);
      if (muscle === 'shoulders') continue;
      for (const row of gym) expect(volumeMuscle(row.muscle_group), `${row.name} under ${muscle}`).toBe(volumeMuscle(muscle));
      for (const row of alsoWorks) expect(volumeMuscle(row.muscle_group), `${row.name} beside ${muscle}`).not.toBe(volumeMuscle(muscle));
    }
  });

  it('keeps both parts, in order, for a search within a muscle', () => {
    const { gym, alsoWorks } = listed({ muscle: 'triceps', query: 'press' });
    expect(gym).toEqual(['Close-Grip Bench Press', 'Straight-Bar Triceps Pushdown', 'Rope Triceps Pushdown', 'Single-Arm Triceps Pushdown']);
    expect(alsoWorks).toContain('Arnold Press');
    expect(gym).not.toContain('Arnold Press');
  });

  it('is one list with no muscle chosen, and skills lead with the direct ones', () => {
    expect(listed().alsoWorks).toEqual([]);
    const skill = (name: string, main: MuscleGroup, second: MuscleGroup | null): Exercise => ({
      id: name, name, muscle_group: main, muscle_group_secondary: second, equipment: 'bodyweight', is_compound: true, category: 'calisthenics', user_id: null,
    });
    const rows = [skill('Archer Pull-Up', 'back', 'biceps'), skill('Ring Curl', 'biceps', null)];
    expect(pickerList(rows, { muscle: 'biceps', duplicates: new Set() }).skills.map((row) => row.name)).toEqual(['Ring Curl', 'Archer Pull-Up']);
    expect(trainsDirectly(rows[0], 'biceps')).toBe(false);
  });

  it('leaves out what the day holds, but not a row ticked in this picker', () => {
    const curl = named('Leg Curl');
    const base = { muscle: 'hamstrings' as const, duplicates: hidden, exclude: new Set([curl.id, named('Lying Leg Curl').id]) };
    expect(pickerList(library, base).gym).not.toContain(curl);
    expect(pickerList(library, { ...base, ticked: new Set([curl.id]) }).gym).toContain(curl);
    expect(pickerList(library, base).gym).not.toContain(named('Lying Leg Curl'));
  });
});

describe('search traps', () => {
  const lead = (query: string, count: number) => listed({ query }).gym.slice(0, count);

  it('opens "lat" and "lats" on pulldowns and the back, not on every flat bench', () => {
    expect(lead('lat', 4)).toEqual(['Lat Pulldown', 'Close-Grip Lat Pulldown', 'Machine Lat Pulldown', 'One-Arm Lat Pulldown']);
    const lat = listed({ query: 'lat' }).gym;
    expect(lat.some((name) => name.startsWith('Flat'))).toBe(false);
    // Someone on the way to typing "lateral" still sees those, after the back.
    expect(lat.indexOf('Dumbbell Lateral Raise')).toBeGreaterThan(lat.indexOf('T-Bar Row'));
    expect(lead('lats', 4)).toEqual(lead('lat', 4));
    expect(lead('lateral', 3)).toEqual(['Dumbbell Lateral Raise', 'Cable Lateral Raise', 'Machine Lateral Raise']);
    expect(lead('flat', 2)).toEqual(['Flat Barbell Bench Press', 'Flat Dumbbell Bench Press']);
  });

  it('answers "legs" with leg movements, the everyday ones first, and never a hanging leg raise', () => {
    const legs = pickerList(library, { query: 'legs', duplicates: hidden }).gym;
    expect(legs.slice(0, 9).map(exerciseName)).toEqual([
      'Barbell Back Squat', 'Barbell Deadlift', 'Barbell Hip Thrust', 'Leg Extension', 'Leg Press', 'Lying Leg Curl', 'Machine Hip Thrust', 'Romanian Deadlift', 'Seated Leg Curl',
    ]);
    for (const row of legs) expect(['quads', 'hamstrings', 'glutes', 'calves', 'adductors'], row.name).toContain(row.muscle_group);
    // One leg is still part of a name.
    expect(listed({ query: 'leg press' }).gym[0]).toBe('Leg Press');
    expect(listed({ query: 'leg raise' }).gym).toEqual(expect.arrayContaining(['Hanging Leg Raise', 'Lying Leg Raise']));
  });

  it('answers "arms" with curls and extensions, not one-arm rows', () => {
    for (const query of ['arms', 'arm']) {
      const arms = pickerList(library, { query, duplicates: hidden }).gym;
      expect(arms.length, query).toBeGreaterThan(20);
      expect(arms.slice(0, 20).every((row) => ['biceps', 'triceps', 'forearms'].includes(row.muscle_group)), query).toBe(true);
    }
    expect(listed({ query: 'one arm row' }).gym).toContain('One-Arm Dumbbell Row');
  });

  it('gives one muscle the same list however it is spelled', () => {
    for (const [one, many] of [['bicep', 'biceps'], ['tricep', 'triceps'], ['quad', 'quads'], ['glute', 'glutes'], ['hamstring', 'hamstrings'], ['hams', 'hamstrings']]) {
      expect(listed({ query: one }).gym, one).toEqual(listed({ query: many }).gym);
    }
    expect(lead('bicep', 3)).toEqual(['Barbell Curl', 'Cable Curl', 'Dumbbell Curl']);
    expect(listed({ query: 'hamstrings' }).gym[0]).toBe('Romanian Deadlift');
  });
});

describe('typing mistakes', () => {
  it.each([
    ['dumbell', 'dumbbell', 'Dumbbell Curl'], ['dumbel curl', 'dumbbell curl', 'Dumbbell Curl'], ['dumbells', 'dumbbells', 'Dumbbell Curl'],
    ['barbel row', null, 'Barbell Row'], ['bench prss', 'bench press', 'Flat Barbell Bench Press'], ['romainan deadlift', 'romanian deadlift', 'Romanian Deadlift'],
    ['latral raise', 'lateral raise', 'Dumbbell Lateral Raise'], ['pulldwon', 'pulldown', 'Lat Pulldown'], ['tricpes', 'triceps', 'Straight-Bar Triceps Pushdown'],
    ['skullcrushr', 'skullcrushers', 'Barbell Skull Crushers'], ['sqaut', 'squat', 'Barbell Back Squat'], ['hamstirng', 'hamstring', 'Romanian Deadlift'],
  ])('finds "%s" as if it were spelled right', (typed, meant, first) => {
    const { gym, corrected } = listed({ query: typed });
    expect(corrected).toBe(meant);
    expect(gym[0]).toBe(first);
  });

  it('finds every dumbbell movement for "dumbell"', () => {
    expect(listed({ query: 'dumbell' }).gym).toEqual(listed({ query: 'dumbbell' }).gym);
  });

  it('leaves the name of a movement the library lacks alone, so it can be created', () => {
    for (const typed of ['Zottman Curl', 'Seal Row', 'Zercher Squat', 'Landmine Press', 'Meadows Row', 'Larsen Press', 'Jefferson Curl', 'Sled Push', 'Farmer’s Walk', 'Hyrox', 'xyz']) {
      expect(findExercises(library, typed), typed).toEqual({ found: [], corrected: null });
    }
  });

  it('never second-guesses a search that finds something as typed', () => {
    for (const query of ['rdl', 'ohp', 'tbar', 'bss', 'sldl', 'db row', 'bb', 'kb', 'pull ups', 'leg curl', 'ham curl', 'press', 'curl', 'row', 'cal', 'dumb', 'incl']) {
      const { gym, corrected } = listed({ query });
      expect(corrected, query).toBeNull();
      expect(gym.length, query).toBeGreaterThan(0);
    }
  });
});

describe('the muscle a swap moves its sets to', () => {
  it('is said when the main muscle changes, and only then', () => {
    expect(creditChange(named('Trap Bar Deadlift'), named('Barbell Deadlift'))).toBe('Counts toward glutes instead of quadriceps');
    expect(creditChange(named('Barbell Deadlift'), named('Romanian Deadlift'))).toBe('Counts toward hamstrings instead of glutes');
    expect(creditChange(named('Barbell Back Squat'), named('Leg Press'))).toBeNull();
    // Shoulder presses count as front delts.
    expect(creditChange(named('Overhead Barbell Press'), named('Front Raise'))).toBeNull();
    expect(creditChange(named('Overhead Barbell Press'), named('Lateral Raise'))).toBe('Counts toward side delts instead of front delts');
    expect(creditChange({ muscle_group: '' }, named('Leg Press'))).toBeNull();
  });

  it('changes nothing about which swaps are suggested or their order', () => {
    expect(suggestSwaps(named('Trap Bar Deadlift'), library).matches.map((match) => match.exercise.name)).toEqual([
      'Barbell Deadlift', 'Sumo Deadlift', 'Smith Machine Romanian Deadlift', 'Cable Pull-Through', 'Dumbbell Romanian Deadlift',
    ]);
  });
});
