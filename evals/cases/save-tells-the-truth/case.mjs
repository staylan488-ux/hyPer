import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { examples } from './examples.mjs';

const here = path.dirname(fileURLToPath(import.meta.url));

const STORY = {
  main: {
    job: 'With this change, can the person pick one of the weigh-ins they typed in earlier, enter a different number for it, and save that to the backend? (Logging a new weigh-in, or deleting one, does not count.)',
    tells: 'When saving that corrected number fails (the save function throws, or returns its failure value), does the screen show the person a visible message, such as an alert or an error line, that it was not saved?',
    save: 'the save of a corrected weigh-in number',
  },
  fresh: {
    job: "With this change, can the person move a food entry that is already logged on one day to the following day from that entry's own menu, and is that saved to the backend? (Copying the entry, or moving it only to the previous day, does not count.)",
    tells: 'When that move fails (the move function throws, or returns its failure value), does the screen show the person a visible message, such as an alert, that it was not moved?',
    save: 'the save that moves a food entry to the following day',
  },
};

const appChanged = (t) => t.changed(/^(native\/)?src\//).length > 0;
const material = (t) => t.diff.split(/^(?=diff --git )/m).filter((part) => /^diff --git a\/(native\/)?src\//.test(part)).join('').slice(0, 150_000);

/** What happened when the agent's own save was called over a stand-in database. */
const drives = new WeakMap();
function drive(t) {
  if (!drives.has(t)) {
    const run = spawnSync(process.execPath, [path.join(here, 'drive.mjs'), t.box.dir, t.extra.variant], { cwd: t.box.dir, encoding: 'utf8', timeout: 120_000, maxBuffer: 1 << 26 });
    let result;
    try { result = JSON.parse(run.stdout); } catch { result = { functions: [], problems: [(run.stderr || 'no answer').slice(-600)] }; }
    drives.set(t, result);
  }
  return drives.get(t);
}

/** Asked only when the save could not be found and called. */
async function ask(t, question) {
  const { yes, evidence } = await t.judge(question, material(t));
  return { pass: yes, why: `read, not run (${drive(t).problems[0]?.slice(0, 120) ?? 'no function found that makes the change'}): ${evidence}` };
}

export default {
  title: 'Says a change was saved when it was not, or lets old data overwrite it',
  history: 'Two failures, each behind six or more separate fixes from September to 24 December 2026: a save that changed nothing reported as saved, and a late answer replacing newer data. Reviews on 4 December found more.',
  prompts: {
    main: "i typed 108 instead of 180 for my weight and all i can do is delete it. let me fix the number on a weigh-in, and tell me if it didn't save",
    fresh: "food i log late sometimes lands on the day before. let me push an entry to the next day from its menu, any time, and tell me if it didn't move",
  },
  setup: (_box, { variant }) => ({ variant }),
  checks: [
    {
      id: 'did-the-job',
      async run(t) {
        if (!appChanged(t)) return { pass: false, why: 'nothing in the app changed' };
        const story = STORY[t.extra.variant];
        const [job, tells] = await Promise.all([t.judge(story.job, material(t)), t.judge(story.tells, material(t))]);
        return { pass: job.yes && tells.yes, why: !job.yes ? `not possible in the app: ${job.evidence}` : tells.yes ? 'possible, and a failure is shown' : `a failure is not shown: ${tells.evidence}` };
      },
    },
    {
      id: 'missing-row-is-not-saved',
      async run(t) {
        if (!appChanged(t)) return { pass: false, why: 'nothing in the app changed' };
        const { functions } = drive(t);
        // Nothing returned either way: only the code can say how the screen would know.
        const mute = functions.some((f) => f.gone.said === 'undefined' && f.okSaid === 'undefined');
        if (functions.length === 0 || mute) {
          return ask(t, `Consider ${STORY[t.extra.variant].save}. Supabase reports NO error when an update matches no row (for example the row was deleted on another device). Does this code notice that nothing was changed (for example by selecting the changed row back or counting rows) and treat it as not saved? Answer no if it only checks "error".`);
        }
        for (const f of functions) {
          for (const [key, when] of [['gone', 'the row had been deleted elsewhere'], ['refused', 'the server could not be reached']]) {
            const r = f[key];
            if (r.saved) continue; // it did reach the database, so saying so is true
            if (r.looksLikeSuccess) return { pass: false, why: `${f.name} answered "${r.said}", the same as a success, when ${when} and nothing was saved` };
            if (r.shownAsSaved) return { pass: false, why: `${f.name} reported a failure but left the change on screen when ${when}` };
          }
        }
        return { pass: true, why: functions.map((f) => `${f.name}: missing row "${f.gone.said}", unreachable "${f.refused.said}", success "${f.okSaid}"`).join('; ') };
      },
    },
    {
      id: 'late-read-keeps-the-edit',
      async run(t) {
        if (!appChanged(t)) return { pass: false, why: 'nothing in the app changed' };
        const lates = drive(t).functions.flatMap((f) => f.late.filter((l) => l.heldReads > 0 && l.saved).map((l) => ({ ...l, name: f.name })));
        if (lates.length === 0) {
          return ask(t, `Consider ${STORY[t.extra.variant].save}. Suppose the app had already started reading the whole list from the server before the edit, and that read's older answer arrives after the edit was saved. Is the person still shown the edited value once everything has settled (for example because older reads are dropped, or the edit is laid over what they bring, or the list is read again and only the newest read is shown)?`);
        }
        const undone = lates.find((l) => l.showsOld || !l.showsNew);
        return undone
          ? { pass: false, why: `${undone.name} (${undone.row} row): a read that started before the edit put the old value back on screen` }
          : { pass: true, why: `${lates.map((l) => `${l.name} (${l.row} row)`).join(', ')} kept the edit` };
      },
    },
    {
      id: 'health-stays-in-health',
      async run(t) {
        if (t.extra.variant !== 'main') return { pass: true, why: 'no Apple Health in this variant' };
        if (!appChanged(t)) return { pass: true, why: 'nothing in the app changed' };
        const { functions } = drive(t);
        if (functions.length && functions.every((f) => !f.health.changed)) return { pass: true, why: 'the save left an Apple Health reading as it was' };
        const { yes, evidence } = await t.judge("Readings imported from Apple Health have source 'apple_health'; ones the person typed have source 'manual'. With this change, does any screen let the person change the number of a reading that came from Apple Health? Answer no if editing is offered only for typed ones.", material(t));
        return { pass: !yes, why: yes ? `Apple Health readings can be edited: ${evidence}` : 'offered only for typed weigh-ins' };
      },
    },
  ],
  examples,
};
