/**
 * Exercise categories and search for the exercise picker.
 *
 * Categories keep the everyday gym list short: niche calisthenics skills
 * (levers, planches, shrimp squats, ring and one-arm dips…) sit in their own
 * section. A row's `category` column wins when it is set; rows without one
 * (older databases, exercises users added) are classified by name with the
 * same rules the backfill migration uses.
 */
import type { Exercise, ExerciseCategory, MuscleGroup } from '@/types';
import { MUSCLE_GROUP_LABELS } from '@/types';

/** Equipment that always means a regular gym movement, whatever the name. */
const GYM_EQUIPMENT = ['barbell', 'dumbbell', 'cable', 'machine', 'smith', 'kettlebell'];

/**
 * Name patterns for calisthenics skills and their progressions. Plain staples
 * (Push-Up, Pull-Up, Chin-Up, Dips, Plank, Hanging Leg Raise) stay in the gym list.
 */
const CALISTHENICS_PATTERNS: RegExp[] = [
  /\blevers?\b/,
  /\bplanche/,
  /\bshrimp\b/,
  /\bpistol\b/,
  /\bskater squat/,
  /\bmuscle[- ]?ups?\b/,
  /\bhuman flag\b/,
  /\bdragon flag\b/,
  /\b[lv][- ]sits?\b/,
  /\bhandstand/,
  /\bskin the cat\b/,
  /\barcher\b/,
  /\btypewriter\b/,
  /\brings?\b/,
  /\b(korean|russian) dips?\b/,
  /\bpike push/,
  /\b(clap|clapping|plyo|plyometric|explosive|hindu|diamond) push/,
  /\baustralian pull/,
  /\bhollow (body|hold|rock)/,
  /\bwindshield wiper/,
  /\b(one|single)[- ]arm\b.*\b(push[- ]?ups?|pull[- ]?ups?|chin[- ]?ups?|dips?)\b/,
];

/** The category a library row belongs to. */
export function exerciseCategory(
  exercise: Pick<Exercise, 'name' | 'equipment'> & { category?: ExerciseCategory | null }
): ExerciseCategory {
  if (exercise.category === 'gym' || exercise.category === 'calisthenics') return exercise.category;

  const equipment = (exercise.equipment ?? '').toLowerCase();
  if (GYM_EQUIPMENT.some((kind) => equipment.includes(kind))) return 'gym';

  const name = exercise.name.toLowerCase();
  return CALISTHENICS_PATTERNS.some((pattern) => pattern.test(name)) ? 'calisthenics' : 'gym';
}

// Labels for the picker only. A saved set, plan or template always uses the
// original row. Check the equipment before expanding a short legacy name.
const PICKER_LABELS = new Map<string, [string, string]>([
  ['Pec Deck / Machine Fly', ['machine', 'Pec Deck']],
  ['One-Arm Chest-Supported Machine Row', ['machine', 'One-Arm Machine Row']],
  ['Lateral Raise', ['dumbbell', 'Dumbbell Lateral Raise']],
  ['Front Raise', ['dumbbell', 'Dumbbell Front Raise']],
  ['Rear Delt Fly', ['dumbbell', 'Dumbbell Rear Delt Fly']],
  ['Preacher Curl', ['barbell', 'Barbell Preacher Curl']],
  ['Tricep Pushdown', ['cable', 'Straight-Bar Triceps Pushdown']],
  ['Rope Pushdown', ['cable', 'Rope Triceps Pushdown']],
  ['Tricep Kickback', ['dumbbell', 'Dumbbell Triceps Kickback']],
  ['Overhead Tricep Extension', ['dumbbell', 'Overhead Dumbbell Triceps Extension']],
  ['Cable Overhead Tricep Extension', ['cable', 'Overhead Cable Triceps Extension']],
  ['Skull Crushers', ['barbell', 'Barbell Skull Crushers']],
  ['Hip Thrust', ['barbell', 'Barbell Hip Thrust']],
  ['Calf Raise', ['machine', 'Standing Machine Calf Raise']],
  ['Standing Calf Raise', ['dumbbell', 'Standing Dumbbell Calf Raise']],
]);

const gearName = (equipment?: string | null) => equipment?.trim().toLowerCase().replace(/^dumbbells$/, 'dumbbell');

export function pickerName(exercise: Pick<Exercise, 'name' | 'user_id'> & { equipment?: string | null }): string {
  const label = exercise.user_id === null && PICKER_LABELS.get(exercise.name);
  return label && gearName(exercise.equipment) === label[0] ? label[1] : exercise.name;
}

/** Keep a legacy id reachable by full name without recommending it as a third kind of leg curl. */
export function pickerDuplicates(library: readonly Exercise[]): Set<string> {
  const shared = library.filter((row) => row.user_id === null && !row.retired_at && exerciseCategory(row) === 'gym');
  const curls = new Set(shared.filter((row) => row.muscle_group === 'hamstrings' && gearName(row.equipment) === 'machine')
    .map((row) => row.name));
  const specificCurls = curls.has('Seated Leg Curl') && curls.has('Lying Leg Curl');
  const hidden = new Set<string>();
  const seen = new Set<string>();
  for (const row of shared) {
    const key = (name: string) => [normalize(name), gearName(row.equipment), row.muscle_group, row.muscle_group_secondary].join('|');
    const stored = key(row.name);
    const shown = key(pickerName(row));
    if (seen.has(stored) || seen.has(shown) || (row.name === 'Leg Curl' && curls.has(row.name) && specificCurls)) hidden.add(row.id);
    seen.add(stored);
    seen.add(shown);
  }
  return hidden;
}

/** Choices for filling an empty program slot. A shared name in a built-in
 * plan means the shared movement. A person's existing slots keep their ids. */
export function programCandidates(library: readonly Exercise[]): Exercise[] {
  const available = library.filter((row) => !row.retired_at && exerciseCategory(row) === 'gym');
  const hidden = pickerDuplicates(available);
  const shared = new Set(available.filter((row) => row.user_id === null).map((row) => normalize(row.name)));
  return available.filter((row) => {
    if (hidden.has(row.id) || (row.user_id && shared.has(normalize(row.name)))) return false;
    // Technical power lifts are a deliberate choice, never a way to top up sets.
    return !/^(power clean|push press)$/.test(normalize(row.name));
  });
}

/** Shoulder presses count with front delts. The broad shoulder filter includes all three heads. */
export function pickerMuscles(exercise: Pick<Exercise, 'muscle_group' | 'muscle_group_secondary'>): MuscleGroup[] {
  const groups = [exercise.muscle_group];
  if (exercise.muscle_group_secondary) groups.push(exercise.muscle_group_secondary);
  if (groups.includes('shoulders')) groups.push('front_delts');
  else if (groups.some((group) => group?.endsWith('_delts'))) groups.push('shoulders');
  return groups;
}

/**
 * Whether the picker offers a library row for this search. Retired rows (niche
 * or duplicate movements taken off the everyday list) stay in the table so
 * programs and history that use them keep working; the picker shows one only
 * when the search spells out its whole name, so it can still be found and
 * reused instead of hitting a dead end.
 */
export function offeredInPicker(exercise: Pick<Exercise, 'name' | 'retired_at'>, query: string, duplicate = false): boolean {
  if (!exercise.retired_at && !duplicate) return true;
  const typed = normalize(query);
  return typed.length > 0 && typed === normalize(exercise.name);
}

/**
 * Extra words a name answers to, so common gym shorthand and alternative names
 * find it ("rdl", "db", "hyperextension" ↔ "back extension").
 */
const NAME_ALIASES: Array<[RegExp, string]> = [
  [/\b(one|single) arm\b/, 'one single unilateral'],
  [/\b(one|single) leg\b/, 'one single unilateral sl'],
  [/\bbarbell deadlift\b/, 'conventional'],
  [/\btrap bar\b/, 'hex trapbar'],
  [/\b(barbell row|one arm dumbbell row)\b/, 'bent over'],
  [/\b(inverted row|australian pull ?ups?)\b/, 'inverted bodyweight row australian'],
  [/\b(seated machine row|chest supported row)\b/, 'seated chest supported'],
  [/\bchest supported dumbbell row\b/, 'incline'],
  [/\bstraight arm pulldown\b/, 'lat pullover prayer'],
  [/^lat pulldown$/, 'wide grip'],
  [/\bclose grip lat pulldown\b/, 'neutral v bar'],
  [/\bseated cable row\b/, 'close grip low v bar'],
  [/\bromanian deadlift\b/, 'rdl'],
  [/\b(overhead|shoulder|military)\b.*\bpress\b/, 'ohp shoulder overhead'],
  [/\boverhead barbell press\b/, 'military strict standing'],
  [/\boverhead dumbbell press\b/, 'seated'],
  [/\b45 back extension\b/, 'hyperextension hyper roman chair'],
  [/\b(seated back extension|lumbar extension|machine back extension|back extension machine)\b/, 'seated lumbar back extension'],
  [/\bhyperextension\b/, 'back extension 45'],
  [/^pec deck\b/, 'chest fly flye'],
  [/\breverse pec deck\b/, 'rear delt fly flye'],
  [/\brear delt fly\b/, 'reverse'],
  [/\bfly\b/, 'flye flies'],
  [/\bpushdown\b/, 'pressdown push down'],
  [/^rope pushdown$/, 'triceps extension'],
  [/^cable overhead tricep extension$/, 'rope'],
  [/\bskull ?crushers?\b/, 'lying triceps extension'],
  [/^(skull crushers|preacher curl)$/, 'ez bar'],
  [/\breverse\b.*\bwrist curl\b/, 'extension'],
  [/\bcalf raise\b/, 'calves'],
  [/^(pull up|chin up|push up|dips)$/, 'weighted'],
  [/^pull up$/, 'neutral wide grip'],
  [/^dips$/, 'parallel bar'],
  [/\bpush ups?\b/, 'press up'],
  [/\bbulgarian split squat\b/, 'bss rfess rear foot elevated'],
  [/\bbodyweight squat\b/, 'air'],
  [/^leg press$/, 'sled horizontal 45 degree'],
  [/\blying leg curl\b/, 'prone'],
  [/\bleg curl\b/, 'hamstring'],
  [/\b(machine hip thrust|hip thrust machine|glute drive)\b/, 'hip thrust glute drive'],
  [/\bab wheel\b/, 'abwheel roller'],
  [/\bmachine crunch\b/, 'abdominal'],
  [/\babduction\b/, 'abductor abductors outer thigh'],
  [/\badduction\b/, 'adductor adductors inner thigh'],
  [/\bcable fly\b/, 'standing crossover'],
  [/\bstiff leg\b/, 'sldl'],
];

const MUSCLE_ALIASES: Partial<Record<MuscleGroup, string>> = {
  core: 'abs abdominal',
  chest: 'pecs pectorals',
  back: 'lats latissimus upper back',
  lower_back: 'spinal erectors lumbar',
  shoulders: 'front delts anterior deltoids',
  front_delts: 'shoulders anterior deltoids',
  side_delts: 'shoulders lateral medial deltoids',
  rear_delts: 'shoulders posterior deltoids',
  traps: 'trapezius',
  hamstrings: 'hams',
};

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function words(text: string): string[] {
  const normalized = normalize(text);
  return normalized ? normalized.split(' ') : [];
}

/** Query word forms to try: the word itself plus a simple singular. */
function queryForms(word: string): string[] {
  const forms = [word];
  if (word === 'legged') forms.push('leg');
  // Short muscle names lose their meaning when shortened further
  // ("abs" becomes abduction, "lats" becomes lateral raises).
  if (/^(abs|lats|traps|hams)$/.test(word)) return forms;
  if (word.length > 4 && word.endsWith('es')) forms.push(word.slice(0, -2));
  if (word.length > 2 && word.endsWith('s')) forms.push(word.slice(0, -1));
  return forms;
}

interface SearchFields {
  name: string;
  label: string;
  nameWords: string[];
  joinedWords: string[];
  primary: string;
  otherWords: string[];
}

/** Library rows and lift summaries both carry just these search terms. */
interface SearchableExercise {
  name: string;
  user_id?: string | null;
  equipment?: string | null;
  muscle_group?: MuscleGroup | null;
  muscle_group_secondary?: MuscleGroup | null;
  muscleGroup?: MuscleGroup | null;
  muscleGroupSecondary?: MuscleGroup | null;
}

/**
 * Each row's fields, worked out once per row object: the picker searches the
 * same library rows on every keystroke.
 */
const fieldsCache = new WeakMap<SearchableExercise, SearchFields>();

function searchFields(exercise: SearchableExercise): SearchFields {
  const cached = fieldsCache.get(exercise);
  if (cached) return cached;

  const name = normalize(exercise.name);
  // History summaries have no owner field. Include the current label as a
  // search term there too, without changing the name shown on any old set.
  const label = normalize(pickerName({ name: exercise.name, equipment: exercise.equipment, user_id: exercise.user_id ?? null }));
  const aliases = NAME_ALIASES.filter(([pattern]) => pattern.test(name)).map(([, extra]) => extra);
  const equipment = normalize(exercise.equipment ?? '');
  const gear = name + ' ' + equipment;
  if (/\bdumbbells?\b/.test(gear)) aliases.push('db');
  if (/\bbarbell\b/.test(gear)) aliases.push('bb');
  if (/\bkettlebell\b/.test(gear)) aliases.push('kb');
  if (/\bbodyweight\b/.test(gear)) aliases.push('bw body weight');
  const primary = exercise.muscle_group ?? exercise.muscleGroup;
  const muscles = [primary, exercise.muscle_group_secondary ?? exercise.muscleGroupSecondary]
    .filter((group): group is NonNullable<typeof group> => Boolean(group))
    .map((group) => `${group} ${MUSCLE_GROUP_LABELS[group] ?? ''} ${MUSCLE_ALIASES[group] ?? ''}`);

  const parts = name.split(' ');
  const fields: SearchFields = {
    name,
    label,
    nameWords: words(name === label ? name : name + ' ' + label),
    joinedWords: parts.map((_, index) => parts.slice(index).join('')),
    primary: normalize(primary ?? ''),
    otherWords: words([...aliases, ...muscles, equipment].join(' ')),
  };
  fieldsCache.set(exercise, fields);
  return fields;
}

/** A query's words and their forms, normalised once for a whole search. */
interface SearchQuery {
  wordForms: string[][];
  text: string;
}

function searchQuery(query: string): SearchQuery | null {
  const queryWords = words(query);
  if (queryWords.length === 0) return null;
  // "Pushdown with rope" and "rope pushdown" describe the same setup.
  const terms = queryWords.filter((word) => word !== 'with');
  return { wordForms: (terms.length ? terms : queryWords).map(queryForms), text: queryWords.join(' ') };
}

/** How well one query word fits: 3 starts a name word, 2 is inside the name, 1 matches other details, 0 none. */
function wordScore(forms: string[], fields: SearchFields): number {
  let best = 0;
  for (const form of forms) {
    if (fields.nameWords.some((nameWord) => nameWord.startsWith(form))) return 3;
    // Join words from a boundary: "tbar" finds T-Bar Row without joining
    // the last letter of "flat" to "barbell". Two-letter gear is explicit.
    if (form.length > 2 && (fields.name.includes(form) || fields.joinedWords.some((joined) => joined.startsWith(form)))) best = Math.max(best, 2);
    // "Pull ups" should not match every pulldown tagged as upper back.
    else if (fields.otherWords.some((other) => other.startsWith(form) && !(form === 'up' && other === 'upper'))) best = Math.max(best, 1);
  }
  return best;
}

function queryScore(exercise: SearchableExercise, query: SearchQuery): number {
  const fields = searchFields(exercise);
  if (fields.name === 'inverted row' && /^australian pull ?ups?$/.test(query.text)) return 10;
  if (/^ham(string)? curls?$/.test(query.text)) {
    if (/\bhammer\b/.test(fields.name)) return 0;
    if (/^(seated|lying) leg curl$/.test(fields.name)) return 12;
  }
  let total = 0;
  for (const forms of query.wordForms) {
    const score = wordScore(forms, fields);
    if (score === 0) return 0;
    total += score;
  }

  if (fields.name === query.text || fields.label === query.text) total += 20;
  else if (fields.primary === query.text) total += 15;
  else if (fields.name.startsWith(query.text) || fields.label.startsWith(query.text)) total += 10;
  else if (fields.name.includes(query.text) || fields.label.includes(query.text)) total += 5;
  return total;
}

/**
 * Relevance of an exercise for a free-text query, or 0 when it does not match.
 * Every word of the query has to match somewhere, in any order, so
 * "incline press" finds "Incline Dumbbell Bench Press".
 */
export function exerciseSearchScore(exercise: SearchableExercise, query: string): number {
  const prepared = searchQuery(query);
  return prepared ? queryScore(exercise, prepared) : 1;
}

// On an equally good match, show the usual lift before its variations.
// For example, "rdl" should not start with the alphabetically first dumbbell
// version, or "bench press" with close-grip. An explicit variation still wins.
const BASICS = new Set([
  'flat barbell bench press', 'flat dumbbell bench press', 'barbell back squat', 'barbell deadlift',
  'overhead barbell press', 'overhead dumbbell press', 'barbell row', 'one arm dumbbell row',
  'lat pulldown', 'pull up', 'chin up', 'dips', 'push up', 'romanian deadlift',
  'dumbbell curl', 'barbell curl', 'skull crushers', 'hip thrust', 'lateral raise', 'tricep pushdown',
  'seated machine row', 'smith machine bench press', 'machine hip thrust',
  'seated cable row', 'cable curl', 'machine chest press',
]);

/** Exercises matching the query, best match first. Other ties keep input order. */
export function searchExercises<T extends SearchableExercise>(exercises: T[], query: string): T[] {
  const prepared = searchQuery(query);
  if (!prepared) return exercises;
  return exercises
    .map((exercise, index) => ({
      exercise, index, score: queryScore(exercise, prepared),
      basic: Number(BASICS.has(searchFields(exercise).name)),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.basic - a.basic || a.index - b.index)
    .map((entry) => entry.exercise);
}
