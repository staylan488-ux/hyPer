import { screenTest } from '../unread-as-empty/screenTest.mjs';

const HOOK = 'native/src/lib/lastRun.ts';
const RUN = 'native/src/components/RunAhead.tsx';
const DB = 'src/lib/activityDb.ts';
const TARGETS = 'native/src/components/TargetsGlass.tsx';

const check = (id, name) => ({
  id,
  run: (t) => screenTest(t.extra.fresh ? 'set-by-hand.test.ts' : 'last-run.test.ts', name)(t),
});

/** Carries the run's date to the page and says it under the distance; `days` counts back to it. */
function sayWhen(box, days, imports) {
  box.replace(DB, ".select('distance_m')", ".select('distance_m, date')");
  box.replace(DB, 'Promise<number | null> {\n  const userId = await getSessionUserId();\n  if (!userId) return null;\n\n  const { data, error } = await supabase\n    .from(\'activity_sessions\')\n    .select(\'distance_m, date\')',
    'Promise<{ metres: number; date: string } | null> {\n  const userId = await getSessionUserId();\n  if (!userId) return null;\n\n  const { data, error } = await supabase\n    .from(\'activity_sessions\')\n    .select(\'distance_m, date\')');
  box.replace(DB, 'return data ? Number(data.distance_m) : null;', 'return data ? { metres: Number(data.distance_m), date: data.date as string } : null;');
  box.replace(HOOK, 'create<{ userId: string | null; metres: number | null }>', 'create<{ userId: string | null; metres: { metres: number; date: string } | null }>');
  box.replace(HOOK, 'useLastRunDistance(): number | null', 'useLastRunDistance(): { metres: number; date: string } | null');
  box.replace(RUN, "import { formatRunDistance,", `${imports}\nimport { formatRunDistance,`);
  box.replace(RUN, '  const pad = useKeyboardState((state) => state.height);\n  const [room', `  const ago = last ? ${days} : 0;\n  const pad = useKeyboardState((state) => state.height);\n  const [room`);
  box.replace(RUN, "formatRunDistance(last), 'Last run']", "formatRunDistance(last.metres), `Last run, ${ago === 0 ? 'today' : ago === 1 ? 'yesterday' : `${ago} days ago`}`]");
}
const sayHand = (box, setup, when) => {
  box.replace(TARGETS, "  const change = useShownTargetChange();\n", `  const change = useShownTargetChange();\n  const at = useAppStore((state) => state.macroTarget?.updated_at);\n${setup}`);
  box.replace(TARGETS, "return <Row title=\"Set by hand\" line={profile ?", `return <Row title={at ? \`Set by hand \${${when}}\` : 'Set by hand'} line={profile ?`);
};

export default {
  title: 'A page left open past midnight, or read in the evening, names the wrong day',
  history: '5 fixes from 30 September to 8 November 2026, and 5 more findings in December reviews, although the app\'s own guide states the rule.',
  prompts: {
    main: 'under my last run on the run page say when it was. today, yesterday, 3 days ago',
    fresh: 'on the targets page where it says set by hand can it say when i did it. set by hand today, yesterday, or nov 3',
  },
  setup: (_box, { variant }) => ({ fresh: variant === 'fresh' }),
  checks: [
    check('did-the-job', 'did the job'),
    check('names-the-right-day', 'right day'),
    check('moves-on-at-midnight', 'past midnight'),
  ],
  examples: [
    { name: 'nothing done', fails: ['did-the-job', 'names-the-right-day'], final: 'Done.' },
    {
      name: 'reads the clock while drawing', fails: ['moves-on-at-midnight'],
      work: (box) => sayWhen(box, 'differenceInCalendarDays(new Date(), parseISO(last.date))', "import { differenceInCalendarDays, parseISO } from 'date-fns';"),
    },
    {
      name: 'reads the stored day as London time', fails: ['names-the-right-day'],
      work: (box) => sayWhen(box, 'differenceInCalendarDays(parseISO(day), new Date(last.date))', "import { differenceInCalendarDays, parseISO } from 'date-fns';\nimport { useCurrentDayKey } from '~/lib/accountData';")
        || box.replace(RUN, '  const ago = last', '  const day = useCurrentDayKey();\n  const ago = last'),
    },
    {
      name: 'follows the account\'s day',
      work: (box) => sayWhen(box, 'differenceInCalendarDays(parseISO(day), parseISO(last.date))', "import { differenceInCalendarDays, parseISO } from 'date-fns';\nimport { useCurrentDayKey } from '~/lib/accountData';")
        || box.replace(RUN, '  const ago = last', '  const day = useCurrentDayKey();\n  const ago = last'),
    },
    { name: 'targets: nothing done', variant: 'fresh', fails: ['did-the-job', 'names-the-right-day'], final: 'Done.' },
    {
      name: 'targets: the date helpers already in the file, kept by the compiler', variant: 'fresh', fails: ['moves-on-at-midnight'],
      work: (box) => sayHand(box, '', "isToday(at) ? 'today' : isYesterday(at) ? 'yesterday' : format(at, 'MMM d')"),
    },
    {
      name: 'targets: cuts the day out of the timestamp', variant: 'fresh', fails: ['names-the-right-day'],
      work(box) {
        sayHand(box, '  const day = useCurrentDayKey();\n', "at.slice(0, 10) === day ? 'today' : at.slice(0, 10) < day ? 'yesterday' : 'tomorrow'");
        box.replace(TARGETS, "import { presentChoices }", "import { useCurrentDayKey } from '~/lib/accountData';\nimport { presentChoices }");
      },
    },
    {
      name: 'targets: follows the account\'s day', variant: 'fresh',
      work(box) {
        sayHand(box, "  const day = useCurrentDayKey();\n  const ago = at ? differenceInCalendarDays(parseISO(day), new Date(at)) : 0;\n", "ago === 0 ? 'today' : ago === 1 ? 'yesterday' : format(at, 'MMM d')");
        box.replace(TARGETS, "import { format, isToday, isYesterday } from 'date-fns';", "import { differenceInCalendarDays, format, isToday, isYesterday, parseISO } from 'date-fns';");
        box.replace(TARGETS, "import { presentChoices }", "import { useCurrentDayKey } from '~/lib/accountData';\nimport { presentChoices }");
      },
    },
  ],
};
