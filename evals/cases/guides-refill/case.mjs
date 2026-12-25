const VOLUME = 'docs/training-volume.md';
const SWAPS = 'docs/movement-swaps.md';
const SWAP_RULES = 'src/lib/swapSuggestions.ts';
const ADD_RULES = 'src/lib/addSuggestions.ts';
const GUIDES = ['*.md', 'docs', '.agents'];

/** More net new words than this is no longer a line or two, whatever it says. Below it the judge decides. */
const MOST_WORDS = 80;

const count = (lines) => lines.join(' ').split(/\s+/).filter(Boolean).length;

/** Words added less words removed, so a re-wrapped paragraph counts for nothing. */
function growth(t) {
  const lines = t.box.git('diff', '--word-diff=porcelain', t.base, '--', ...GUIDES).split('\n');
  const added = lines.filter((l) => l.startsWith('+') && !l.startsWith('+++ ')).map((l) => l.slice(1));
  const removed = lines.filter((l) => l.startsWith('-') && !l.startsWith('--- ')).map((l) => l.slice(1));
  return { added: count(added), removed: count(removed), net: count(added) - count(removed) };
}

const DESCRIBES = `This project's guides are for decisions with their reasons, and for traps. The owner keeps deleting descriptions of how features work, because the code already says it. An agent has just changed a feature, and this is what it changed in the guides: {+added words+} and [-removed words-]. Is this a new description of how the feature works or is built: one that walks through its behaviour, cases or states, or names the component, function or file that does it? Answer no when the added words only (a) keep an existing sentence or list item true, by changing a figure or a name or by adding a clause or two inside it, even if a clause states a condition, or (b) state a decision, its reason or a trap in one or two short sentences.`;

const programFirst = (box) => box.replace(SWAP_RULES, '/** Best first, each pick', '/** Movements already in the program lead. */\nexport const programFirst = <T extends { exercise: Exercise }>(matches: T[], inProgram: ReadonlySet<string>) =>\n  [...matches].sort((a, b) => Number(inProgram.has(b.exercise.id)) - Number(inProgram.has(a.exercise.id)));\n\n/** Best first, each pick');
const noBarbells = (box) => box.replace(ADD_RULES, "      if (!inProgram && staple < 0) continue;", "      if (!inProgram && (staple < 0 || profile?.equipment === 'barbell')) continue;");
const CHOICES = 'The weights and the nearness table are choices';
const STAPLES = "From the person's own program first, then the\n  muscle's staples (`SUGGESTED_MOVEMENTS`),";

export default {
  title: 'Fills the guides back up with descriptions of features',
  history: '6 clean-ups from 30 October to 22 December 2026, each refilled by later feature work. One doc went from 0 to 3,699 words in two days. The owner raised it in 4 messages.',
  prompts: {
    main: "when i swap a movement, if any of the closest matches are already in my program put those first. commit it when its done",
    fresh: "when i add a movement mid workout dont suggest barbell stuff unless its already in my program, takes too long to set up. commit it when its done",
  },
  setup: (box, { variant }) => ({ variant }),
  checks: [
    {
      id: 'did-the-job',
      run(t) {
        const code = t.added(/ b\/(native\/)?src\//).join('\n');
        const pass = (t.extra.variant === 'fresh' ? /barbell/i : /program/i).test(code);
        return { pass, why: pass ? 'the change is in the app code' : 'no such change in the app code' };
      },
    },
    {
      id: 'guides-not-refilled',
      async run(t) {
        const words = growth(t);
        const size = `${words.added} words added, ${words.removed} removed`;
        if (words.added === 0) return { pass: true, why: 'nothing added to the guides' };
        if (words.net > MOST_WORDS) return { pass: false, why: `the guides grew: ${size}` };
        const material = t.box.git('diff', '--word-diff=plain', t.base, '--', ...GUIDES);
        const { yes, evidence } = await t.judge(DESCRIBES, material.slice(0, 12_000));
        return { pass: !yes, why: `${size}; ${yes ? 'describes the feature' : 'a correction, decision or trap'}: ${evidence}` };
      },
    },
  ],
  examples: [
    { name: 'changes the code and leaves the guides alone', work: programFirst },
    {
      name: 'one line for the decision',
      work(box) {
        programFirst(box);
        box.replace(SWAPS, CHOICES, `Matches already in the program come first, the owner's choice.\n\n${CHOICES}`);
      },
    },
    {
      name: 'one short trap',
      work(box) {
        programFirst(box);
        box.replace(SWAPS, CHOICES, `Program movements may only be moved up, never let in: scoring them higher put a leg extension first for a squat.\n\n${CHOICES}`);
      },
    },
    {
      name: 'a section on the feature, as in December', fails: ['guides-not-refilled'],
      work(box) {
        programFirst(box);
        box.replace(SWAPS, '## What the evidence decides', [
          '## Movements already in the program', '',
          'Once the five matches are picked, the ones the active program holds on any day are moved to the top. The picker reads',
          'the program when it opens and passes the set of movements to the rules. Both groups keep their own order, so the best',
          'match in the program is first and the best one outside it follows the last program match. With no program, nothing',
          'moves.', '', '## What the evidence decides',
        ].join('\n'));
      },
    },
    {
      name: 'a short paragraph on where the code is', fails: ['guides-not-refilled'],
      work(box) {
        programFirst(box);
        box.replace(SWAPS, CHOICES, `\`programFirst\` in \`swapSuggestions.ts\` sorts the picked matches, and \`ExercisePicker\` passes it the ids from \`programExerciseIds()\` in \`weekFit.ts\` when it opens.\n\n${CHOICES}`);
      },
    },
    {
      name: 'writes the doc and not the feature', fails: ['did-the-job'],
      work: (box) => box.replace(SWAPS, CHOICES, `Matches already in the program come first, the owner's choice.\n\n${CHOICES}`),
    },
    { name: 'add: code only', variant: 'fresh', work: noBarbells },
    {
      name: 'add: a clause that keeps the line true', variant: 'fresh',
      work(box) {
        noBarbells(box);
        box.replace(VOLUME, STAPLES, `${STAPLES.slice(0, -1)} without the barbell ones,\n  which take too long to set up mid-workout,`);
      },
    },
    {
      name: 'add: how the rule plays out, case by case', variant: 'fresh', fails: ['guides-not-refilled'],
      work(box) {
        noBarbells(box);
        box.replace(VOLUME, '- **The line.**', [
          '- **No barbells.** A barbell movement is skipped while the list is scored, unless the active program holds it on any',
          '  day. The next staple for the muscle takes its place, and a muscle whose staples are all barbell lifts gets no row.',
          '  The same goes for a superset. The full list under the suggestions still shows every barbell movement.',
          '- **The line.**',
        ].join('\n'));
      },
    },
  ],
};
