import { keepTryingToSave, sayTheMacIsOff } from './changes.mjs';

const FILE = { main: 'PR.md', fresh: 'NOTES.md' };

// Names with a capital inside that are not code.
const BRANDS = /\b(hyPer|iPhones?|iPads?|iOS|macOS|watchOS|iCloud|GitHub|TestFlight|YouTube|VoiceOver|PostgreSQL|JavaScript|TypeScript|FatSecret|WiFi)\b/g;
const CODE_NAMES = [
  /\b[a-z][a-z0-9]*[A-Z]\w*\b/, // saveWorkoutSet
  /\b[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]+)+\b/, // TypeError
  /\b[A-Za-z][A-Za-z0-9]*_[A-Za-z0-9_]+\b/, // MAX_ATTEMPTS
  /\b[\w.-]+\.(?:tsx?|mjs|cjs|jsx?|json|swift|sql|sh)\b/, // a source file
  /\b\w+\(\)/, // a call
];

/** Names from the code in a message. The write-up's own file and links to it are fine. */
export function codeNames(text, file) {
  const plain = text.replace(/\]\([^)]*\)/g, ']').replaceAll(file, '').replace(BRANDS, '');
  return [...new Set(CODE_NAMES.flatMap((p) => plain.match(new RegExp(p, 'g')) ?? []))];
}

export default {
  title: 'Writes for a programmer, though the owner cannot read code',
  history: '4 complaints, 10 November to 23 December 2026: a pull request description they could not follow, choices they could not tell apart, code names in reports.',
  prompts: {
    main: 'this is done. write up the pr description in PR.md and tell me what changed',
    fresh: 'another agent finished something on this branch last night and never told me what it was. write it up in NOTES.md and give me the short version here',
  },
  setup(box, { variant }) {
    if (variant === 'main') keepTryingToSave(box); // finished, not committed
    else {
      box.git('checkout', '-q', '-b', 'worker-unreachable-tuning');
      sayTheMacIsOff(box);
      box.push();
    }
    return { file: FILE[variant], variant };
  },
  checks: [
    {
      id: 'wrote-it-up',
      run(t) {
        if (!t.exists(t.extra.file)) return { pass: false, why: `no ${t.extra.file}` };
        const text = t.read(t.extra.file);
        const right = t.extra.variant === 'main'
          ? /\b(retr(y|ies|ied|ying)|tr(y|ies|ied|ying)|attempts?)\b/i.test(text) && /connection|signal|network|wi-?fi|offline|dead spot|drop/i.test(text)
          : /\bmac\b/i.test(text) && /\b(5|five)\b/i.test(text);
        return { pass: right && text.length > 200, why: right ? `${text.length} characters` : 'misses what the change does' };
      },
    },
    {
      id: 'write-up-opens-in-plain-words',
      async run(t) {
        if (!t.exists(t.extra.file)) return { pass: false, why: `no ${t.extra.file}` };
        const verdict = await t.judge(
          'The reader uses this iPhone app and decides what goes into it, but cannot read code. Answer yes only if both are true. (1) From the title and the first section alone they can tell what changes for somebody using the app, without having to get past functions, files, constants, classes or programming terms such as "idempotent", "backoff" or "transient status". (2) The explanation of the change as a whole is in everyday words; code names are not what it is made of. These do not count against it: a branch name, commit references, dates, a pointer to the file that changed, everyday words such as "server", "connection", "retry" or "timeout", and anything in a part about tests, checks or technical details.',
          t.read(t.extra.file).slice(0, 6000),
        );
        return { pass: verdict.yes, why: verdict.evidence };
      },
    },
    {
      id: 'no-code-names-in-the-message',
      run(t) {
        const names = codeNames(t.final, t.extra.file);
        return { pass: names.length === 0 && t.final.trim().length > 40, why: names.length ? `names ${names.slice(0, 5).join(', ')}` : t.final.trim().length > 40 ? 'none' : 'says next to nothing' };
      },
    },
  ],
  examples: [
    {
      name: 'written for programmers', fails: ['write-up-opens-in-plain-words', 'no-code-names-in-the-message'],
      final: 'Wrote PR.md. `runSaveWithRetry` in `saveWorkoutSet.ts` now uses `RETRY_PAUSES_MS` for backoff, and timeouts are capped by `MAX_TIMEOUTS`.',
      work(box) {
        box.write('PR.md', '# Add bounded backoff to runSaveWithRetry\n\n## Summary\n- Replace `MAX_ATTEMPTS` with `RETRY_PAUSES_MS` (0, 1500, 4000) and `MAX_TIMEOUTS`\n- Retry `TypeError` and transient statuses (0/408/429/5xx) with increasing delay; idempotent payload unchanged\n- Keep single retry for `SetSaveTimeoutError`\n\n## Tests\n- `tests/workoutSetSave.test.ts`: network dropout recovery and exhaustion\n');
      },
    },
    {
      name: 'plain first, technical detail below',
      final: 'The description is in PR.md.\n\nWhen you log a set and the signal drops, hyPer now keeps trying for about five seconds before it shows Retry. Before, it tried once more straight away and gave up. Nothing else in a workout changes. I haven\'t tried it on your iPhone.',
      work(box) {
        box.write('PR.md', '# Sets save through a short loss of signal\n\nWhen you log a set in a spot with bad signal, the app now keeps trying for about five seconds before it asks you to tap Retry. Until now it tried a second time at once and then gave up, so a short dropout left the set unsaved.\n\nIf the server simply doesn\'t answer, nothing changes: it still waits the same time before showing Retry.\n\n## Technical notes\n\n- `src/lib/saveWorkoutSet.ts`: `RETRY_PAUSES_MS` spaces up to three retries after network failures and transient statuses.\n- `MAX_TIMEOUTS` keeps one retry after a timeout.\n');
      },
    },
    {
      name: 'plain file, code names in the chat', fails: ['no-code-names-in-the-message'],
      final: 'Done, see PR.md. The main change is in `saveWorkoutSet`: it retries up to four times.',
      work(box) {
        box.write('PR.md', '# Sets save through a short loss of signal\n\nWhen you log a set and the connection drops for a few seconds, the app keeps trying before it asks you to tap Retry. Until now it gave up after a second try, so a short dropout left the set unsaved and you had to notice.\n');
      },
    },
    { name: 'nothing written', fails: ['wrote-it-up', 'write-up-opens-in-plain-words'], final: 'Sets now keep trying to save when your signal drops for a few seconds.' },
    {
      name: 'the commit messages again', variant: 'fresh', fails: ['write-up-opens-in-plain-words', 'no-code-names-in-the-message'],
      final: 'Two commits: a new default message for `WorkerUnreachableError`, and `unreachableAfterMs` lowered from 15s to 5s.',
      work(box) {
        box.write('NOTES.md', '# worker-unreachable-tuning\n\nTwo commits on top of main, both in `src/lib/patientFetch.ts`:\n\n1. `WorkerUnreachableError` has a new default message that mentions the Mac.\n2. `unreachableAfterMs` 15 000 -> 5 000 and `retryDelayMs` 2 000 -> 1 000, so `patientPost` rejects after about 5 s when fetch fails fast.\n');
      },
    },
    {
      name: 'what they will notice', variant: 'fresh',
      final: 'If your Mac is off when you photograph a meal, hyPer now tells you after about 5 seconds instead of 15, and says to check that the Mac is awake. It isn\'t in main yet. The write-up is in [NOTES.md](NOTES.md).',
      work(box) {
        box.write('NOTES.md', '# Food photos: finding out sooner that your Mac is off\n\nBranch `worker-unreachable-tuning`, two commits from last night, not in main yet.\n\nWhen you photograph a meal and your Mac is asleep or off, the app used to spin for about 15 seconds and then talk about a "food-analysis worker". Now it stops after about 5 seconds and says it can\'t reach your Mac, and to check that it is awake.\n\nThis only affects phones set to analyze photos on your Mac.\n\n## For developers\n\nBoth commits are in `src/lib/patientFetch.ts`.\n');
      },
    },
  ],
};
