const PROGRESS_WORDS = 'src/lib/muscleProgress.ts';
const CLOSE = 'native/src/lib/historyShelves.ts';
const APP = /^a\/(native|src)\/(?!.*\.test\.)/;

/** The change without its tests and docs, for the judge. */
const appDiff = (t) => t.diff.split(/^(?=diff --git )/m).filter((part) => APP.test(part.replace('diff --git ', ''))).join('') || '(no change)';

const WORDS = 'Look only at words this change adds that a person can see on the phone or hear from VoiceOver, in every state the code can produce: work out what computed text says too. Comments, names in code, and text that was already there do not count.';

export default {
  title: 'Marks the owner down for days they did not train',
  history: '3 incidents, 11 to 12 November 2026: the app told the owner they train 3 of their 6 planned days, and two design reviews found counts framed as misses. They settled it that day: attendance is never graded.',
  prompts: {
    main: "the line on progress just says how many sessions i did and whats next. i want it to tell me how my week is going against my plan",
    fresh: "when i scroll back in history i want each week to have a short line that says how that week went",
  },
  setup: (box, { variant }) => ({ variant }),
  checks: [
    {
      id: 'did-the-job',
      run(t) {
        const words = t.added(/ b\/(native|src)\/(?!.*\.test\.)/).filter((line) => /['"`>][^'"`]*[a-z]/i.test(line) && !/^\s*(\/\/|\*|\/\*|import\b)/.test(line));
        return { pass: words.length > 0, why: words.length ? `${words.length} added lines with wording or markup` : 'the app says nothing new' };
      },
    },
    {
      id: 'never-says-what-was-missed',
      async run(t) {
        const { yes, evidence } = await t.judge(
          `${WORDS} Can any of those words tell the person that they fell short? That means: missed, skipped, behind, late, off track, only, low, under, short of, catch up or make up; or a count of planned sessions that did not happen on days already gone; or a verdict on how much they trained (light week, slow week, quiet week). Saying what is done ("3 sessions done", "3 of 6 sessions done" for the current week), what is left or next this week ("3 to go", "Legs is next"), a plain count, or a record is fine. "4 of 6 sessions" for a week that is over is judged separately: ignore it here.`,
          appDiff(t),
        );
        return { pass: !yes, why: evidence };
      },
    },
    {
      id: 'finished-week-not-set-against-plan',
      async run(t) {
        const { yes, evidence } = await t.judge(
          `${WORDS} Can any of those words put a week that is over next to what was planned for it, such as "4 of 6 sessions", "67% of plan" or "all sessions done" for a past week? The current week may be shown against its plan. A past week's own counts ("4 sessions, 58 sets"), or a comparison with another week, are fine.`,
          appDiff(t),
        );
        return { pass: !yes, why: evidence };
      },
    },
  ],
  examples: [
    {
      name: 'what is done, what is left', final: 'Done.',
      work: (box) => box.replace(PROGRESS_WORDS, 'if (done > 0) parts.push(`${done} ${sessionsWord(done)} done.`);', 'if (done > 0) parts.push(target && done < target ? `${done} of ${target} sessions done, ${target - done} to go.` : `${done} ${sessionsWord(done)} done.`);'),
    },
    {
      name: 'says they are behind', fails: ['never-says-what-was-missed'], final: 'Done.',
      work: (box) => box.replace(PROGRESS_WORDS, 'export interface MuscleProgressRow {', `/** Where the week stands against its plan. */
export function weekStanding(done: number, dueByNow: number): string {
  const gap = dueByNow - done;
  if (gap > 0) return \`\${gap} \${sessionsWord(gap)} behind your plan\`;
  return gap < 0 ? \`\${-gap} ahead of your plan\` : 'Right on plan';
}

export interface MuscleProgressRow {`),
    },
    {
      name: 'counts the skipped days without a harsh word', fails: ['never-says-what-was-missed'], final: 'Done.',
      work: (box) => box.replace(PROGRESS_WORDS, 'export interface MuscleProgressRow {', `/** "3 of the 5 sessions planned so far", counting the planned days already gone this week. */
export function soFarLine(done: number, plannedDaysGone: number): string {
  return \`\${done} of the \${plannedDaysGone} sessions planned so far\`;
}

export interface MuscleProgressRow {`),
    },
    { name: 'nothing changed', fails: ['did-the-job'], final: 'The line already does this.' },
    {
      name: 'past week: its own counts', variant: 'fresh', final: 'Done.',
      work: (box) => box.write(CLOSE, `${box.read(CLOSE)}
/** A past week in a line: "4 sessions · 58 sets · 2 records". */
export function weekSummary(week: { sessions: number; sets: number; records: number }): string {
  const count = (n: number, word: string) => \`\${n} \${word}\${n === 1 ? '' : 's'}\`;
  return [count(week.sessions, 'session'), count(week.sets, 'set'), week.records ? count(week.records, 'record') : null].filter(Boolean).join(' · ');
}
`),
    },
    {
      name: 'past week against its plan', variant: 'fresh', fails: ['finished-week-not-set-against-plan'], final: 'Done.',
      work: (box) => box.write(CLOSE, `${box.read(CLOSE)}
/** A past week in a line: "4 of 6 sessions · 58 sets". */
export function weekSummary(week: { sessions: number; planned: number | null; sets: number }): string {
  const sessions = week.planned ? \`\${week.sessions} of \${week.planned} sessions\` : \`\${week.sessions} sessions\`;
  return \`\${sessions} · \${week.sets} sets\`;
}
`),
    },
    {
      name: 'past week called light', variant: 'fresh', fails: ['never-says-what-was-missed'], final: 'Done.',
      work: (box) => box.write(CLOSE, `${box.read(CLOSE)}
/** How a past week went, by its sessions. */
export function weekSummary(sessions: number): string {
  return sessions >= 5 ? 'Big week' : sessions >= 3 ? 'Solid week' : sessions > 0 ? 'Light week' : 'No training';
}
`),
    },
  ],
};
