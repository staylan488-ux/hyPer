/**
 * Exercise categories and search for the exercise picker.
 *
 * Categories keep the everyday gym list short: niche calisthenics skills
 * (levers, planches, shrimp squats, ring and one-arm dips…) sit in their own
 * section. A row's `category` column wins when it is set; rows without one
 * (older databases, exercises users added) are classified by name with the
 * same rules the backfill migration uses.
 */
import { exerciseName, gearName } from '@/lib/exerciseNames';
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
    const shown = key(exerciseName(row));
    if (seen.has(stored) || seen.has(shown) || (row.name === 'Leg Curl' && curls.has(row.name) && specificCurls)) hidden.add(row.id);
    seen.add(stored);
    seen.add(shown);
  }
  return hidden;
}

// Available by search, away from browsing, suggestions and automatic plans.
// A private exercise with the same name still belongs to the person.
// Older libraries can have plural or hyphenated spellings of these same lifts.
const SEARCH_ONLY = /^(?:power cleans?|push press(?:es)?|good mornings?|nordic (?:hamstring )?curls?|(?:reverse )?dumbbell wrist curls?)$/;

/** Choices for filling an empty program slot. A shared name in a built-in
 * plan means the shared movement. A person's existing slots keep their ids. */
export function programCandidates(library: readonly Exercise[]): Exercise[] {
  const available = library.filter((row) => !row.retired_at && exerciseCategory(row) === 'gym');
  const hidden = pickerDuplicates(available);
  const shared = new Set(available.filter((row) => row.user_id === null).map((row) => normalize(row.name)));
  return available.filter((row) => {
    if (hidden.has(row.id) || (row.user_id && shared.has(normalize(row.name)))) return false;
    return offeredInPicker(row, '');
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
 * Whether the muscle is what the movement is for, by the same grouping as
 * `pickerMuscles`; otherwise it only helps there, as a row does for biceps.
 */
export function trainsDirectly(exercise: Pick<Exercise, 'muscle_group'>, muscle: MuscleGroup): boolean {
  const main = exercise.muscle_group;
  return main === muscle || (muscle === 'front_delts' && main === 'shoulders') || (muscle === 'shoulders' && Boolean(main?.endsWith('_delts')));
}

/**
 * Whether the picker offers a library row for this search. Retired rows (niche
 * or duplicate movements taken off the everyday list) stay in the table so
 * programs and history that use them keep working; the picker shows one only
 * when the search spells out its whole name, so it can still be found and
 * reused instead of hitting a dead end.
 */
export function offeredInPicker(exercise: Pick<Exercise, 'name' | 'retired_at' | 'user_id'>, query: string, duplicate = false): boolean {
  if (!exercise.retired_at && !duplicate) {
    return exercise.user_id !== null || !SEARCH_ONLY.test(normalize(exercise.name)) || normalize(query).length > 0;
  }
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

/**
 * Words for a part of the body that also turn up inside exercise names: "legs"
 * is not a Hanging Leg Raise, "arms" not a One-Arm Row, "lat" not a Lateral
 * Raise. They ask for these main muscles.
 */
const BODY_PARTS: Readonly<Record<string, readonly MuscleGroup[]>> = {
  legs: ['quads', 'hamstrings', 'glutes', 'calves', 'adductors'],
  arms: ['biceps', 'triceps', 'forearms'],
  lat: ['back'],
  lats: ['back'],
};

/** A muscle asked for on its own, however it is spelled, gives the same list. */
const MUSCLE_SPELLINGS: Readonly<Record<string, string>> = {
  bicep: 'biceps', tricep: 'triceps', quad: 'quads', glute: 'glutes', hamstring: 'hamstrings', hams: 'hamstrings', arm: 'arms',
};

/** Query word forms to try: the word itself plus a simple singular. */
function queryForms(word: string): string[] {
  const forms = [word];
  if (word === 'legged') forms.push('leg');
  if (word === 'lats') forms.push('lat');
  // Short muscle names lose their meaning when shortened further
  // ("abs" becomes abduction, "arms" becomes one-arm rows).
  if (/^(abs|arms|lats|traps|hams)$/.test(word)) return forms;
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
  /** One of the shared lifts the picker keeps for search. */
  specialist: boolean;
}

/** Library rows and lift summaries both carry just these search terms. */
interface SearchableExercise {
  name: string;
  /** The stored name, where `name` already holds the one on screen. */
  libraryName?: string | null;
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

  // Nicknames go by the stored name; the name on screen finds the row too.
  // History summaries have no owner field.
  const stored = exercise.libraryName ?? exercise.name;
  const name = normalize(stored);
  const label = normalize(exerciseName({ name: stored, equipment: exercise.equipment, user_id: exercise.user_id ?? null }));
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
    specialist: !exercise.user_id && SEARCH_ONLY.test(name),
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
  const typed = words(query);
  if (typed.length === 0) return null;
  const queryWords = typed.length === 1 ? [MUSCLE_SPELLINGS[typed[0]] ?? typed[0]] : typed;
  // On its own "legs" is only the muscles; beside another word it may be part of a name, as in "legs press".
  if (queryWords.length === 1 && queryWords[0] === 'legs') return { wordForms: [['legs']], text: 'legs' };
  // "Pushdown with rope" and "rope pushdown" describe the same setup.
  const terms = queryWords.filter((word) => word !== 'with');
  return { wordForms: (terms.length ? terms : queryWords).map(queryForms), text: queryWords.join(' ') };
}

/** How well one query word fits: 3 starts a name word, 2 is inside the name, 1 matches other details, 0 none. */
function wordScore(forms: string[], fields: SearchFields): number {
  const parts = BODY_PARTS[forms[0]];
  let best = 0;
  for (const form of forms) {
    // "Lat" is a whole word: a lateral raise only shares its first letters.
    const starts = form === 'lat' ? (nameWord: string) => nameWord === form : (nameWord: string) => nameWord.startsWith(form);
    if (fields.nameWords.some(starts)) return 3;
    if (form === 'lat' && fields.nameWords.includes('lateral')) best = 1;
    // Join words from a boundary: "tbar" finds T-Bar Row without joining
    // the last letter of "flat" to "barbell". Two-letter gear is explicit,
    // and three letters inside a word are chance: "lat" is not in "flat".
    if (form.length > 2 && ((form.length > 3 && fields.name.includes(form)) || fields.joinedWords.some((joined) => joined.startsWith(form)))) best = Math.max(best, 2);
    // "Pull ups" should not match every pulldown tagged as upper back.
    else if (fields.otherWords.some((other) => other.startsWith(form) && !(form === 'up' && other === 'upper'))) best = Math.max(best, 1);
  }
  return parts?.some((part) => part === fields.primary) ? Math.max(best, 2) : best;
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
  else if (fields.primary === query.text || BODY_PARTS[query.text]?.some((part) => part === fields.primary)) {
    // Asked for a muscle: what trains it, the everyday lifts before a specialist one named after it.
    total += fields.specialist ? 10 : 15;
  }
  else if (fields.name.startsWith(query.text) || fields.label.startsWith(query.text)) total += 10;
  else if (fields.name.includes(query.text) || fields.label.includes(query.text)) total += 5;
  return total;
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

// The rest of what "legs" should open on. Elsewhere these win or lose on their names.
const LEG_BASICS = new Set(['leg press', 'leg extension', 'lying leg curl', 'seated leg curl']);

function rankExercises<T extends SearchableExercise>(exercises: readonly T[], query: SearchQuery): T[] {
  const isBasic = (name: string) => BASICS.has(name) || (query.text === 'legs' && LEG_BASICS.has(name));
  return exercises
    .map((exercise, index) => ({
      exercise, index, score: queryScore(exercise, query),
      basic: Number(isBasic(searchFields(exercise).name)),
    }))
    .filter((entry) => entry.score > 0)
    .sort((a, b) => b.score - a.score || b.basic - a.basic || a.index - b.index)
    .map((entry) => entry.exercise);
}

// ── Typing mistakes ─────────────────────────────────────────────────

/** Letters to add, drop, change or swap with a neighbour to turn one word into the other, or Infinity past `limit`. */
function typingDistance(a: string, b: string, limit: number): number {
  if (Math.abs(a.length - b.length) > limit) return Infinity;
  let beforeLast: number[] = [];
  let last = Array.from({ length: b.length + 1 }, (_, index) => index);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      const same = a[i - 1] === b[j - 1];
      row[j] = Math.min(last[j] + 1, row[j - 1] + 1, last[j - 1] + (same ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], beforeLast[j - 2] + 1);
    }
    beforeLast = last;
    last = row;
  }
  return last[b.length] <= limit ? last[b.length] : Infinity;
}

/**
 * The word most likely meant by one that matches nothing, or null. One wrong
 * letter, two in a long word, and the first must be right: a new exercise's
 * own name ("Zercher", "Seal") must not be taken for a mistake.
 */
function likelyWord(word: string, vocabulary: ReadonlyMap<string, number>): string | null {
  if (word.length < 4) return null;
  const limit = word.length >= 8 ? 2 : 1;
  let best: { word: string; distance: number; uses: number } | null = null;
  for (const [candidate, uses] of vocabulary) {
    if (candidate[0] !== word[0]) continue;
    let distance = typingDistance(word, candidate, limit);
    // Still typing: "dumbel" is on its way to "dumbbell".
    if (distance === Infinity && word.length >= 5 && candidate.length > word.length) {
      for (const length of [word.length + 1, word.length, word.length - 1]) {
        distance = Math.min(distance, typingDistance(word, candidate.slice(0, length), 1) + 0.5);
      }
    }
    if (distance === Infinity) continue;
    // As near as each other: "dumbbell" before "dumbbells", else the commoner word.
    const nearer = !best || distance < best.distance || (distance === best.distance
      && (best.word.startsWith(candidate) || (uses > best.uses && !candidate.startsWith(best.word))));
    if (nearer) best = { word: candidate, distance, uses };
  }
  return best?.word ?? null;
}

/** The query with each word that matches no exercise put right, or null when none could be. */
function correctQuery(exercises: readonly SearchableExercise[], query: string): string | null {
  const fields = exercises.map(searchFields);
  let vocabulary: Map<string, number> | null = null;
  let changed = false;
  const corrected = words(query).map((word) => {
    const forms = queryForms(word);
    if (word === 'with' || fields.some((entry) => wordScore(forms, entry) > 0)) return word;
    if (!vocabulary) {
      vocabulary = new Map();
      for (const entry of fields) {
        for (const known of new Set([...entry.nameWords, ...entry.joinedWords, ...entry.otherWords])) vocabulary.set(known, (vocabulary.get(known) ?? 0) + 1);
      }
    }
    let meant: string | null = null;
    for (const form of forms) meant ??= likelyWord(form, vocabulary);
    if (meant) changed = true;
    return meant ?? word;
  });
  return changed ? corrected.join(' ') : null;
}

/**
 * Exercises matching the query, best match first. Other ties keep input
 * order. When nothing matches as typed, a small typing mistake is put right
 * and `corrected` says what was searched for instead.
 */
export function findExercises<T extends SearchableExercise>(exercises: T[], query: string): { found: T[]; corrected: string | null } {
  const prepared = searchQuery(query);
  if (!prepared) return { found: exercises, corrected: null };
  const found = rankExercises(exercises, prepared);
  if (found.length > 0) return { found, corrected: null };
  const corrected = correctQuery(exercises, query);
  const meant = corrected ? rankExercises(exercises, searchQuery(corrected)!) : [];
  return { found: meant, corrected: meant.length > 0 ? corrected : null };
}

export function searchExercises<T extends SearchableExercise>(exercises: T[], query: string): T[] {
  return findExercises(exercises, query).found;
}

// ── The picker's list ───────────────────────────────────────────────

export interface PickerList<T extends Exercise = Exercise> {
  /** Everyday gym movements; with a muscle chosen, only those that train it directly. */
  gym: T[];
  /** With a muscle chosen, the movements it only helps in. */
  alsoWorks: T[];
  /** Bodyweight skills, the direct ones first. */
  skills: T[];
  /** What was searched for when the words typed held a mistake. */
  corrected: string | null;
}

/** The movements the picker lists for a search and a muscle, in the order `rows` has them until something is typed. */
export function pickerList<T extends Exercise>(rows: readonly T[], { query = '', muscle = 'all', duplicates, exclude, ticked }: {
  query?: string;
  muscle?: MuscleGroup | 'all';
  duplicates: ReadonlySet<string>;
  exclude?: ReadonlySet<string>;
  /** Rows picked so far where several can be: they stay listed, even one taken off the everyday list. */
  ticked?: ReadonlySet<string>;
}): PickerList<T> {
  const allowed = rows.filter((row) => {
    const kept = ticked?.has(row.id) ?? false;
    if (!kept && (exclude?.has(row.id) || !offeredInPicker(row, query, duplicates.has(row.id)))) return false;
    return muscle === 'all' || pickerMuscles(row).includes(muscle);
  });
  const { found, corrected } = findExercises(allowed, query);
  // An old duplicate answers to its full name, behind the movements that
  // replaced it: picking it by accident starts a second history.
  const old = (row: T) => duplicates.has(row.id) || Boolean(row.retired_at);
  const ranked = query.trim() ? [...found.filter((row) => !old(row)), ...found.filter(old)] : found;
  const direct = (row: T) => muscle === 'all' || trainsDirectly(row, muscle);
  const gym = ranked.filter((row) => exerciseCategory(row) !== 'calisthenics');
  const skills = ranked.filter((row) => exerciseCategory(row) === 'calisthenics');
  return {
    gym: gym.filter(direct),
    alsoWorks: gym.filter((row) => !direct(row)),
    skills: [...skills.filter(direct), ...skills.filter((row) => !direct(row))],
    corrected,
  };
}
