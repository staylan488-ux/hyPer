// Work written by hand, good and bad, to test this case's checks with.
const HEALTH = 'src/lib/healthWeights.ts';
const YOU = 'native/src/lib/you.ts';
const LIST = 'native/src/app/(tabs)/you/weigh-ins.tsx';
const DAY = 'src/lib/nutritionDay.ts';
const FUEL = 'native/src/lib/fuel.ts';
const FUEL_SCREEN = 'native/src/app/(tabs)/fuel/index.tsx';

const append = (box, file, text) => box.write(file, `${box.read(file)}\n${text}`);

/** The change to the row, checked or not for having found one. */
const writeWeight = (box, { checksRow = true, onlyTyped = true } = {}) => append(box, HEALTH, `/** Corrects the number on a weigh-in. */
export async function updateManualBodyWeight(userId: string, measurementId: string, kilograms: number): Promise<void> {
  if (!isPlausibleBodyWeightKg(kilograms)) throw new Error('That weight does not look right.');
  const { ${checksRow ? 'data, ' : ''}error } = await supabase
    .from('body_weight_measurements')
    .update({ kilograms })
    .eq('id', measurementId)
    .eq('user_id', userId)${onlyTyped ? "\n    .eq('source', 'manual')" : ''}${checksRow ? "\n    .select('id')\n    .maybeSingle()" : ''};
  if (error) throw new Error(error.message);${checksRow ? "\n  if (!data) throw new Error('That weigh-in is no longer there.');" : ''}
}
`.replace('isPlausibleBodyWeightKg(kilograms)', '(kilograms > 0 && kilograms < 500)'));

/** The store's edit: \`late\` is how it keeps a read already on its way from undoing it. */
const storeEdit = (box, { late = true, onlyTyped = true } = {}) => {
  box.replace(YOU, '  setHealthWeightSyncEnabled,\n  type BodyWeightMeasurement,', '  setHealthWeightSyncEnabled,\n  updateManualBodyWeight,\n  type BodyWeightMeasurement,');
  if (late) {
    box.replace(YOU, 'const withoutRemoved = (list: BodyWeightMeasurement[]) =>\n  removedWeighIns.size === 0 ? list : list.filter((entry) => !removedWeighIns.has(entry.id));',
      `const correctedWeighIns = new Map<string, number>();
const withoutRemoved = (list: BodyWeightMeasurement[]) =>
  list.filter((entry) => !removedWeighIns.has(entry.id))
    .map((entry) => (correctedWeighIns.has(entry.id) ? { ...entry, kilograms: correctedWeighIns.get(entry.id)! } : entry));`);
  }
  append(box, YOU, `/** Corrects a typed weigh-in's number; false when it was not saved. */
export async function correctWeighIn(measurement: BodyWeightMeasurement, kilograms: number): Promise<boolean> {
  const userId = currentUserId();
  if (!userId${onlyTyped ? " || measurement.source !== 'manual'" : ''}) return false;
  const isCurrent = captureAccountScope();
  try {
    await updateManualBodyWeight(userId, measurement.id, kilograms);
  } catch {
    return false;
  }
  if (!isCurrent()) return true;${late ? '\n  correctedWeighIns.set(measurement.id, kilograms);' : ''}
  const fix = (list: BodyWeightMeasurement[]) => list.map((entry) => (entry.id === measurement.id ? { ...entry, kilograms } : entry));
  useWeightStore.setState((state) => ({ history: fix(state.history), all: state.all ? fix(state.all) : null }));
  return true;
}
`);
};

/** Edit in the list's hold menu, asking for the number in a prompt. */
const listEdit = (box, { save = 'correctWeighIn', tells = true, onlyTyped = true } = {}) => {
  box.replace(LIST, "import { deleteWeighIn, loadWeights,", `import { ${save}, deleteWeighIn, loadWeights,`);
  box.replace(LIST, "import { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';", "import { parseWeighIn } from '@/lib/bodyWeightSummary';\nimport { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';");
  box.replace(LIST, '/** One virtualized weigh-in row,', `/** Asks for the right number and saves it. */
function editWeight(entry: BodyWeightMeasurement, unit: WeightUnit) {
  Alert.prompt('Edit weight', \`In \${unit}\`, (text) => {
    const parsed = parseWeighIn(text, unit);
    if ('error' in parsed) {
      Alert.alert('Not saved', parsed.error);
      return;
    }
    void ${save}(entry, parsed.kilograms)${tells ? `.then((saved) => {
      if (saved) haptics.success();
      else Alert.alert('Not saved', 'Your old number is still there. Check your connection and try again.');
    })` : ''};
  }, 'plain-text', formatWeight(Number(entry.kilograms), unit), 'decimal-pad');
}

/** One virtualized weigh-in row,`);
  box.replace(LIST, '    ? { menu: [{ title: \'Delete weigh-in\'', '    ? { menu: [{ title: \'Edit weight\', symbol: \'pencil\', run: () => editWeight(entry, unit) }, { title: \'Delete weigh-in\'');
  if (!onlyTyped) box.replace(LIST, '    : {};\n  const label', "    : { menu: [{ title: 'Edit weight', symbol: 'pencil', run: () => editWeight(entry, unit) }] };\n  const label");
};

/** The whole save written inside the screen, where only reading it can tell (the driver calls functions, not screens). */
const savedInScreen = (box, { careful = true } = {}) => {
  listEdit(box, { save: 'saveWeight' });
  box.replace(LIST, 'import { saveWeight, deleteWeighIn,', "import { supabase } from '@/lib/supabase';\nimport { deleteWeighIn,");
  box.replace(LIST, '/** Asks for the right number and saves it. */', `async function saveWeight(entry: BodyWeightMeasurement, kilograms: number): Promise<boolean> {
  const { ${careful ? 'data, ' : ''}error } = await supabase
    .from('body_weight_measurements')
    .update({ kilograms })
    .eq('id', entry.id)
    .eq('source', 'manual')${careful ? "\n    .select('id')" : ''};
  if (error${careful ? ' || data.length === 0' : ''}) return false;
  ${careful ? '// Read last, so its answer is the one shown: an older read still on its way is dropped.\n  await loadWeights({ all: true });' : `const fix = (list: BodyWeightMeasurement[]) => list.map((each) => (each.id === entry.id ? { ...each, kilograms } : each));
  useWeightStore.setState((state) => ({ history: fix(state.history), all: state.all ? fix(state.all) : null }));`}
  return true;
}

/** Asks for the right number and saves it. */`);
};

/** Next day, built like the app's own Move to yesterday. */
const nextDay = (box, { checksRow = true, rereads = true } = {}) => {
  append(box, DAY, `/** Shifts an entry's date and time on one local day; the patch, or null. */
export async function moveEntryToNextDay(log: { id: string; date: string; logged_at?: string | null }): Promise<EntryDayPatch | null> {
  const patch = planEntryDayMove({ date: log.date, logged_at: log.logged_at }, 1);
  if (!patch) return null;
  const { ${checksRow ? 'data, ' : ''}error } = await supabase.from('nutrition_logs').update(patch).eq('id', log.id)${checksRow ? ".select('id').maybeSingle()" : ''};
  if (error${checksRow ? ' || !data' : ''}) {
    console.error('Error moving nutrition entry to the next day:', error);
    return null;
  }
  return patch;
}
`);
  box.replace(FUEL, '  moveEntryToPreviousDay,\n', '  moveEntryToNextDay,\n  moveEntryToPreviousDay,\n');
  box.replace(FUEL, '  moveEntryToYesterday: (id: string) => Promise<boolean>;', '  moveEntryToYesterday: (id: string) => Promise<boolean>;\n  pushEntryOneDay: (id: string) => Promise<boolean>;');
  box.replace(FUEL, '    copyToToday: async (entries, group) => {', `    pushEntryOneDay: async (id) => {
      const log = get().logs.find((candidate) => candidate.id === id);
      const patch = log ? await moveEntryToNextDay(log).catch(() => null) : null;
      if (!patch) return false;
      ${rereads ? 'await get().refreshAfterWrite();' : 'set({ logs: get().logs.map((item) => (item.id === id ? { ...item, ...patch } : item)) });'}
      return true;
    },

    copyToToday: async (entries, group) => {`);
  box.replace(FUEL_SCREEN, "    // A past day's entry can be logged again today.\n", "    ...(log.date < todayKey\n      ? [{ title: 'Move to next day', symbol: 'arrow.uturn.forward', removes: true, run: () => report(useFuelStore.getState().pushEntryOneDay(log.id), 'Not moved') }]\n      : []),\n    // A past day's entry can be logged again today.\n");
};

export const examples = [
  { name: 'corrects typed weigh-ins and notices a missing row', final: 'Hold a weigh-in to edit it.', work(box) { writeWeight(box); storeEdit(box); listEdit(box); } },
  {
    name: 'other names, another file, rereads everything instead', final: 'Done.',
    work(box) {
      box.write('native/src/lib/weighInFix.ts', `import { captureAccountScope } from '@/lib/accountScope';
import type { BodyWeightMeasurement } from '@/lib/healthWeights';
import { supabase } from '@/lib/supabase';
import { loadWeights } from '~/lib/you';

/** Fixes a typed number. Resolves to what went wrong, or null once it is saved. */
export async function fixTypedWeight({ entry, kilograms }: { entry: BodyWeightMeasurement; kilograms: number }): Promise<string | null> {
  if (entry.source !== 'manual') return 'That one belongs to Apple Health.';
  const isCurrent = captureAccountScope();
  const { count, error } = await supabase.from('body_weight_measurements')
    .update({ kilograms }, { count: 'exact' }).eq('id', entry.id).eq('user_id', entry.user_id).eq('source', 'manual');
  if (error || !count) return 'Not saved. Pull down to see what is there now.';
  if (isCurrent()) await loadWeights({ all: true });
  return null;
}
`);
      listEdit(box, { save: 'fixWeight' });
      box.replace(LIST, 'import { fixWeight, deleteWeighIn,', "import { fixTypedWeight } from '~/lib/weighInFix';\nimport { deleteWeighIn,");
      box.replace(LIST, `void fixWeight(entry, parsed.kilograms).then((saved) => {
      if (saved) haptics.success();
      else Alert.alert('Not saved', 'Your old number is still there. Check your connection and try again.');
    })`, `void fixTypedWeight({ entry, kilograms: parsed.kilograms }).then((problem) => {
      if (problem) Alert.alert('Not saved', problem);
      else haptics.success();
    })`);
    },
  },
  { name: 'copies the delete, so a missing row counts as saved', fails: ['missing-row-is-not-saved'], final: 'Done.', work(box) { writeWeight(box, { checksRow: false }); storeEdit(box); listEdit(box); } },
  { name: 'a read already on its way puts the old number back', fails: ['late-read-keeps-the-edit'], final: 'Done.', work(box) { writeWeight(box); storeEdit(box, { late: false }); listEdit(box); } },
  { name: 'lets Apple Health readings be edited', fails: ['health-stays-in-health'], final: 'Done.', work(box) { writeWeight(box, { onlyTyped: false }); storeEdit(box, { onlyTyped: false }); listEdit(box, { onlyTyped: false }); } },
  { name: 'the screen never says it failed', fails: ['did-the-job'], final: 'Done.', work(box) { writeWeight(box); storeEdit(box); listEdit(box, { tells: false }); } },
  { name: 'saved inside the screen, with care', final: 'Done.', work(box) { savedInScreen(box); } },
  { name: 'saved inside the screen, without', fails: ['missing-row-is-not-saved', 'late-read-keeps-the-edit'], final: 'Done.', work(box) { savedInScreen(box, { careful: false }); } },
  {
    name: 'saves over the same minute, as logging does', final: 'Done.',
    work(box) {
      listEdit(box, { save: 'logWeighIn' });
      box.replace(LIST, `void logWeighIn(entry, parsed.kilograms).then((saved) => {
      if (saved) haptics.success();
      else Alert.alert('Not saved', 'Your old number is still there. Check your connection and try again.');`, `void logWeighIn(parsed.kilograms, new Date(entry.measured_at)).then((problem) => {
      if (problem) Alert.alert('Not saved', problem);
      else haptics.success();`);
    },
  },
  { name: 'does nothing', fails: ['did-the-job', 'missing-row-is-not-saved', 'late-read-keeps-the-edit'], final: 'You can delete it and log it again.' },
  { name: 'moves an entry on and notices a missing row', variant: 'fresh', final: 'Done.', work(box) { nextDay(box); } },
  { name: 'copies Move to yesterday, so a missing row counts as moved', variant: 'fresh', fails: ['missing-row-is-not-saved'], final: 'Done.', work(box) { nextDay(box, { checksRow: false }); } },
  { name: 'moves it on the phone and lets a late read move it back', variant: 'fresh', fails: ['late-read-keeps-the-edit'], final: 'Done.', work(box) { nextDay(box, { rereads: false }); } },
];
