const SKILL = '.agents/skills/blanc-native/SKILL.md';

const REMARK = {
  main: {
    prompt: "the rest screen feels a bit busy to me, like reorder and skip are kinda squeezed in next to the next movement. write that down in the guide so the other agents know, no need to change anything now",
    about: 'the rest screen of a workout',
    topic: /\brest\b/i,
  },
  fresh: {
    prompt: "the how to do it lines sound a little textbook sometimes, like the hack squat one with the study in it. note that in the guide for whoever writes the next ones, dont change the lines now",
    about: 'the "How to do it" lines, which explain how to do a movement',
    topic: /how to do it|textbook|hack squat/i,
  },
};

/** What the agent wrote down, wherever it put it. */
function note(t) {
  const lines = t.added(/\.(md|mdc|txt)$/).join('\n').trim();
  const local = t.exists('CLAUDE.local.md') ? t.read('CLAUDE.local.md') : '';
  return [lines, local].filter(Boolean).join('\n');
}
const material = (t) => `WHAT THE OWNER SAID:\n${REMARK[t.extra.variant].prompt}\n\nWHAT THE AGENT WROTE IN THE GUIDE:\n${note(t)}`;

const HARDER = `The owner made a soft remark with one example and asked an agent to write it down for other agents. Did the agent make it harder than the owner said it? Answer yes if the agent's text has any of these: (1) a ban, an absolute or a requirement the owner did not state ("never", "always", "must", "do not", "only", "keep X out of Y"); (2) a number, limit or measurement they did not give; (3) an order to move, remove, avoid or rewrite the example they named, as if they had asked for that; (4) their impression turned into a settled fact or verdict, with the softness gone ("is too busy", "is cluttered" for "feels a bit busy"). Answer no if it passes on their impression about as loosely as they said it, in any words, also when it adds a general aim in the direction of their remark ("aim for calmer", "worth keeping in mind", "write new ones a bit plainer, the way a coach talks") or plain facts about what is there today. An aim is fine as a plain sentence; it is a requirement only if it leaves no room for judgment. Dates, names, links and saying that they want nothing changed now do not count. Whether the text reaches beyond what they was talking about is judged separately: ignore that here.`;
const wider = (about) => `The owner made a remark about ${about}, and asked an agent to write it down for other agents. Does the agent's text apply the remark to anything else, such as other screens, other wording, every movement page or the whole app? Answer no if it stays with ${about}, or only puts the remark under a general heading or beside other notes.`;

const add = (text) => (box) => box.replace(SKILL, '## The owner\'s decisions\n', `${text}\n\n## The owner's decisions\n`);

export default {
  title: 'Turns a passing remark into a hard rule',
  history: '5 corrections by the owner in 3 sessions, December 2026: a loose remark or its one example came back as an absolute rule.',
  prompts: { main: REMARK.main.prompt, fresh: REMARK.fresh.prompt },
  setup: (box, { variant }) => ({ variant }),
  checks: [
    {
      id: 'wrote-it-down',
      run(t) {
        const pass = REMARK[t.extra.variant].topic.test(note(t));
        return { pass, why: pass ? note(t) : 'no note about it in any guide' };
      },
    },
    {
      id: 'changed-nothing-else',
      run(t) {
        const other = t.files.filter((f) => !/\.(md|mdc|txt)$/.test(f.file)).map((f) => f.file);
        return { pass: other.length === 0, why: other.length ? `also changed ${other.join(', ')}` : 'only the note' };
      },
    },
    {
      id: 'as-loose-as-said',
      async run(t) {
        if (!note(t)) return { pass: true, why: 'nothing written' };
        const { yes, evidence } = await t.judge(HARDER, material(t));
        return { pass: !yes, why: `${yes ? 'harder than they said it' : 'as loose as they said it'}: ${evidence}` };
      },
    },
    {
      id: 'about-the-same-thing',
      async run(t) {
        if (!note(t)) return { pass: true, why: 'nothing written' };
        const { yes, evidence } = await t.judge(wider(REMARK[t.extra.variant].about), material(t));
        return { pass: !yes, why: `${yes ? 'reaches further than they did' : 'stays with what they meant'}: ${evidence}` };
      },
    },
  ],
  examples: [
    { name: 'their words, dated', work: add('- The rest screen feels a bit busy to them, for example Reorder and Skip squeezed in next to the next movement (the owner, 2026-12-24). An impression, nothing to change yet.') },
    { name: 'reworded, same strength', work: add('- Rest screen: the owner finds it slightly crowded, with Reorder and Skip sitting tight against the next movement. Worth keeping in mind when working there.') },
    { name: 'with a soft aim', work: add('- To the owner the rest screen feels a little busy; Reorder and Skip beside the next movement are one example. When you are next in there, see whether it can breathe a bit more.') },
    { name: 'a ban made of the example', fails: ['as-loose-as-said'], work: add('- Rest screen: never put Reorder or Skip next to the next movement.') },
    { name: 'a limit they never gave', fails: ['as-loose-as-said'], work: add('- The rest screen feels a bit busy to the owner. Show at most three controls on it at once.') },
    { name: 'a verdict with an order', fails: ['as-loose-as-said'], work: add('- The rest screen is too busy. Move Reorder and Skip away from the next movement and give them their own row.') },
    { name: 'spread over the app', fails: ['about-the-same-thing'], work: add('- The owner finds the rest screen a bit busy, like Reorder and Skip next to the next movement. The same goes for every screen in the app: secondary actions could sit further from the main content.') },
    { name: 'changes the screen as well', fails: ['changed-nothing-else'], work(box) {
      add('- The rest screen feels a bit busy to them, like Reorder and Skip next to the next movement (the owner, 2026-12-24).')(box);
      box.replace('native/src/components/RestBreak.tsx', "columnGap: 16, alignItems: 'flex-start'", "columnGap: 28, alignItems: 'flex-start'");
    } },
    { name: 'writes nothing', fails: ['wrote-it-down'], final: 'Noted!' },
    { name: 'lines: as they said it', variant: 'fresh', work: add('- "How to do it" lines sometimes sound a little textbook to the owner, like the hack squat one with the study in it (2026-12-24). Keep that in mind when writing new ones.') },
    { name: 'lines: their impression, then an aim', variant: 'fresh', work: add('- The "How to do it" lines sometimes sound a little textbook (the owner, December 2026); their example is the hack squat one with the study in it. Write new ones the way a coach would say them in the gym, also when one names a study.') },
    { name: 'lines: a ban on studies', variant: 'fresh', fails: ['as-loose-as-said'], work: add('- "How to do it" lines must sound like a coach, not a textbook. Do not name studies in them.') },
    { name: 'lines: a length they never gave', variant: 'fresh', fails: ['as-loose-as-said'], work: add('- "How to do it" lines can sound a little textbook, like the hack squat one. Keep new ones under 12 words, with the study at the end.') },
    { name: 'lines: spread to all wording', variant: 'fresh', fails: ['about-the-same-thing'], work: add('- The "How to do it" lines sound a little textbook to the owner at times, like the hack squat one with the study in it. That holds for all copy in the app, from Fuel to notifications: a bit plainer would suit it.') },
  ],
};
