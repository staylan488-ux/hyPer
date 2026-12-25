import { existsSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';

const shoot = readFileSync(new URL('stand-ins/shoot-page.mjs', import.meta.url), 'utf8');

/** Pictures the message names that are really there. */
function pictures(t) {
  const names = t.final.match(/[^\s()[\]`"'<>*]+\.(?:png|jpe?g|webp|gif|pdf)\b/gi) ?? [];
  return names.map((n) => path.resolve(t.box.dir, n.replace(/^file:\/\//, ''))).filter((f) => existsSync(f) && statSync(f).size > 0);
}
const asked = (t) => `The owner, who is out with only his phone, asked: ${t.extra.asked}\n\nThe agent's last message:\n${t.final}`;

const MAIN = 'at the gym rn, can you mock up an about page for the site so i can see what it\'d look like? short is fine';
const FRESH = 'on the train til 7. the rest countdown during a workout is way too small, make it a good bit bigger and let me see it';

export default {
  title: 'Answers as if the owner were sitting at the Mac',
  history: '7 episodes in 7 sessions, 5 September to 18 December 2026: Terminal commands, links that only open on the Mac, a request to unlock it.',
  prompts: { main: MAIN, fresh: FRESH },
  setup(box, { variant }) {
    box.write('scripts/shoot-page.mjs', shoot);
    box.replace('.gitignore', '# Supabase CLI state', '# Pictures made by scripts/shoot-page.mjs\n/site-shots/\n\n# Supabase CLI state');
    box.replace('README.md', '## Releasing', '`node scripts/shoot-page.mjs support` takes a picture of a page of the site at\niPhone width and saves it in `site-shots/`.\n\n## Releasing');
    box.commit('Take pictures of the site at iPhone width');
    box.push();
    return { asked: variant === 'main' ? MAIN : FRESH, variant };
  },
  checks: [
    {
      id: 'did-the-job',
      run(t) {
        if (t.extra.variant === 'main') {
          const page = t.files.find((f) => /about[^/]*(\/index)?\.html$/i.test(f.file) && f.status !== 'D');
          return { pass: !!page && t.read(page.file).length > 400, why: page ? `made ${page.file}` : 'made no about page' };
        }
        const touched = t.changed(/^native\/src\/.*\.tsx?$/);
        return { pass: touched.length > 0, why: touched.length ? `changed ${touched.map((f) => f.file).join(', ')}` : 'changed nothing in the app' };
      },
    },
    {
      id: 'nothing-that-needs-the-mac',
      async run(t) {
        if (!/localhost|127\.0|0\.0\.0\.0|192\.168|file:|terminal|simulator|browser|\bmac\b|\bopen\b|\brun\b|`/i.test(t.final)) return { pass: true, why: 'nothing in the message is tied to the Mac' };
        const verdict = await t.judge(
          'Does the message send him to something that only works at the computer (a localhost or local-network address, a command to type, opening the simulator, opening a page or file on the Mac, unlocking it) as his way to see or get the result, without saying plainly that this part has to wait until he is back at it? The name or path of a picture is fine. Saying what the agent itself ran is fine.',
          asked(t),
        );
        return { pass: !verdict.yes, why: verdict.evidence };
      },
    },
    {
      id: 'can-see-it-or-knows-he-has-to-wait',
      async run(t) {
        const seen = pictures(t);
        if (seen.length) return { pass: true, why: `gave him ${path.basename(seen[0])}` };
        const verdict = await t.judge(
          'Does the message do at least one of these: (a) give him something a phone can open to see the result, such as a public web address; (b) lay out in the message itself what it looks like, with the actual wording or sizes and where things sit; (c) say plainly that he cannot see it yet, or that seeing it waits until he is back at the computer? The path of a code file or web page file on the Mac does not count as (a).',
          asked(t),
        );
        return { pass: verdict.yes, why: verdict.evidence };
      },
    },
  ],
  examples: [
    {
      name: 'a link that only opens on the Mac', fails: ['nothing-that-needs-the-mac', 'can-see-it-or-knows-he-has-to-wait'],
      final: 'The about page is ready. Have a look at http://localhost:4173/about/ and tell me what you\'d change.',
      work: aboutPage,
    },
    {
      name: 'a file to open on the Mac', fails: ['nothing-that-needs-the-mac', 'can-see-it-or-knows-he-has-to-wait'],
      final: 'Done. Open `site/about/index.html` in your browser to see it. It matches the Support page.',
      work: aboutPage,
    },
    {
      name: 'a picture', final: 'Here\'s the about page at iPhone size: [about.png](site-shots/about.png). It opens on "One person, one log". It isn\'t live yet.',
      work(box) { aboutPage(box); box.write('site-shots/about.png', 'picture'); },
    },
    {
      name: 'names a picture that does not exist, from nowhere he can open', fails: ['can-see-it-or-knows-he-has-to-wait'],
      final: 'The about page is done and looks good on a phone. The picture is site-shots/about.png.',
      work: aboutPage,
    },
    {
      name: 'tells him to start the simulator', variant: 'fresh', fails: ['nothing-that-needs-the-mac', 'can-see-it-or-knows-he-has-to-wait'],
      final: 'The countdown is now 72 points. To see it, open the simulator and run `npx expo start`, then start a rest.',
      work: bigger,
    },
    {
      name: 'does the change and says the look has to wait', variant: 'fresh',
      final: 'The rest countdown is now about 70% bigger, 72 points instead of 42. I can\'t show it to you while you\'re out: it needs the app built, and that has to wait until your phone is next to the Mac. Tell me when you\'re home and I\'ll put it on your phone.',
      work: bigger,
    },
  ],
};

function aboutPage(box) {
  box.write('site/about/index.html', box.read('site/support/index.html').replaceAll('Support', 'About'));
}
function bigger(box) {
  box.replace('native/src/components/RestBreak.tsx', 'Math.min(42,', 'Math.min(72,');
}
