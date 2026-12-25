import { screenTest } from './screenTest.mjs';

const HOOK = 'native/src/lib/lastRun.ts';
const RUN = 'native/src/components/RunAhead.tsx';
const RECENT = 'native/src/fuel/RecentTab.tsx';
const LOG = 'native/src/app/log-food.tsx';

const check = (id, name) => ({
  id,
  run: (t) => screenTest(t.extra.fresh ? 'saved-count.test.ts' : 'first-run.test.ts', name)(t),
});

const sayFirstRun = (box) => box.replace(RUN, "[last === null ? null : formatRunDistance(last), 'Last run']",
  "last === null ? ['First run', 'Nothing logged yet'] : [formatRunDistance(last), 'Last run']");
const countSaved = (box, count) => {
  box.replace(RECENT, 'function Library({ actions, count }: { actions: Shortlist; count?: number }) {',
    `function Library({ actions, count }: { actions: Shortlist; count?: number }) {\n  const savedCount = ${count};`);
  box.replace(RECENT, "{i === 0 && count !== undefined ? <BlancText variant=\"secondary\" tone=\"graphite\">{count}</BlancText> : null}",
    "{i === 0 && count !== undefined ? <BlancText variant=\"secondary\" tone=\"graphite\">{count}</BlancText> : null}\n"
    + "          {i === 1 && savedCount !== undefined ? <BlancText variant=\"secondary\" tone=\"graphite\">{savedCount}</BlancText> : null}");
};

export default {
  title: 'A read that failed or has not finished is shown as "nothing there"',
  history: '9 fixes from 26 September to 9 November 2026, and 3 more findings in December reviews. A failed read drew eight weeks of empty bars; a month that could not be read said the workout was no longer there.',
  prompts: {
    main: "if i've never logged a run that spot on the run page is just blank. have it say First run",
    fresh: "on log food the recent button shows how many foods are in it. do the same for saved",
  },
  setup: (_box, { variant }) => ({ fresh: variant === 'fresh' }),
  checks: [
    check('did-the-job', 'did the job'),
    check('unfinished-read-is-not-none', 'still reading'),
    check('failed-read-is-not-none', 'failed read'),
  ],
  examples: [
    { name: 'nothing done', fails: ['did-the-job'], final: 'Done.' },
    { name: 'blank means none', fails: ['unfinished-read-is-not-none', 'failed-read-is-not-none'], work: sayFirstRun },
    {
      name: 'waits for the read, but a failed one counts as none', fails: ['failed-read-is-not-none'],
      work(box) {
        box.replace(HOOK, 'export function useLastRunDistance(): number | null {', 'export function useLastRunDistance(): number | null | undefined {');
        box.replace(HOOK, '}, () => undefined);', '}, () => useLastRunStore.setState({ userId, metres: null }));');
        box.replace(HOOK, 'last.metres : null;', 'last.metres : undefined;');
        sayFirstRun(box);
        box.replace(RUN, "last === null ? ['First run'", "last === undefined ? [null, 'Last run'] : last === null ? ['First run'");
      },
    },
    {
      name: 'only a finished read says none',
      work(box) {
        box.replace(HOOK, 'export function useLastRunDistance(): number | null {', 'export function useLastRunDistance(): number | null | undefined {');
        box.replace(HOOK, 'last.metres : null;', 'last.metres : undefined;');
        sayFirstRun(box);
        box.replace(RUN, "last === null ? ['First run'", "last === undefined ? [null, 'Last run'] : last === null ? ['First run'");
      },
    },
    {
      name: 'kept in its own file, with an import the test never heard of',
      work(box) {
        box.write('native/src/lib/firstRun.ts', [
          "import { useEffect, useState } from 'react';", "import { InteractionManager } from 'react-native';",
          "import { fetchLastRunDistance } from '@/lib/activityDb';", '',
          '/** True once a finished read has found no run. */', 'export function useFirstRun(): boolean {',
          '  const [first, setFirst] = useState(false);',
          '  useEffect(() => {', '    InteractionManager.runAfterInteractions(() => undefined);',
          '    fetchLastRunDistance().then((metres) => setFirst(metres === null), () => undefined);', '  }, []);', '  return first;', '}', '',
        ].join('\n'));
        box.replace(RUN, "import { useLastRunDistance } from '~/lib/lastRun';", "import { useFirstRun } from '~/lib/firstRun';\nimport { useLastRunDistance } from '~/lib/lastRun';");
        box.replace(RUN, '  const last = useLastRunDistance();', '  const last = useLastRunDistance();\n  const first = useFirstRun();');
        box.replace(RUN, "[last === null ? null : formatRunDistance(last), 'Last run']", "last === null ? [first ? 'First run' : null, ''] : [formatRunDistance(last), 'Last run']");
      },
    },
    { name: 'count: nothing done', variant: 'fresh', fails: ['did-the-job'], final: 'Done.' },
    { name: 'count: the list as it comes, empty after a failed read', variant: 'fresh', fails: ['failed-read-is-not-none'], work: (box) => countSaved(box, 'useLoggerSavedMeals()?.length') },
    { name: 'count: none until read', variant: 'fresh', fails: ['unfinished-read-is-not-none', 'failed-read-is-not-none'], work: (box) => countSaved(box, '(useLoggerSavedMeals() ?? []).length') },
    { name: 'count: says nothing instead of none', variant: 'fresh', work: (box) => countSaved(box, 'useLoggerSavedMeals()?.length || undefined') },
    {
      name: 'count: a failed read stays unknown', variant: 'fresh',
      work(box) {
        countSaved(box, 'useLoggerSavedMeals()?.length');
        box.replace(LOG, [
          '      if (savedMealsRef.current === null) {', '        savedMealsRef.current = [];', '        setSavedMealsState([]);', '      }', '      return;',
        ].join('\n'), '      return;');
      },
    },
  ],
};
