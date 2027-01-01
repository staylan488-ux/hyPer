// Writes the public how-to guide (site/how-to/): a list, and a page for each
// movement that has an animation. The words are the app's own, so run
//
//   node scripts/exercise-guide.mjs
//
// after changing src/lib/exerciseDemos.ts or a guide movement's lines in
// src/lib/movementHowTo.ts. tests/exerciseGuide.test.ts fails while a page is
// out of date.
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SITE = path.join(ROOT, 'site');

const escape = (text) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

/** hyPer's mark, the outline the landing page draws. */
const mark = () => readFileSync(path.join(SITE, 'index.html'), 'utf8').match(/<path id="mark-p" d="([^"]+)"/)[1];

function page({ title, description, address, script, body }) {
  return `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
  <title>${escape(title)} · hyPer</title>
  <meta name="description" content="${escape(description)}">
  <meta name="color-scheme" content="light dark">
  <meta name="theme-color" content="#F2F1ED" media="(prefers-color-scheme: light)">
  <meta name="theme-color" content="#000000" media="(prefers-color-scheme: dark)">
  <meta property="og:type" content="website">
  <meta property="og:site_name" content="hyPer">
  <meta property="og:title" content="${escape(title)}">
  <meta property="og:description" content="${escape(description)}">
  <meta property="og:url" content="https://thehyper.app${address}">
  <link rel="canonical" href="https://thehyper.app${address}">
  <link rel="icon" href="/assets/images/favicon.svg" type="image/svg+xml">
  <link rel="stylesheet" href="/assets/blanc.css">
  <link rel="stylesheet" href="/assets/guide.css">${script ? '\n  <script type="module" src="/assets/guide.js"></script>' : ''}
</head>
<body>
  <!-- Written by scripts/exercise-guide.mjs. Change it there. -->
  <div class="guide">
    <header>
      <a class="guide__home" href="/" aria-label="hyPer">
        <svg class="mark" viewBox="0 0 1325 1400" aria-hidden="true" focusable="false"><path d="${mark()}"/></svg>
      </a>
    </header>
${body}
    <footer class="guide__foot t-footnote quiet">
      <p>hyPer is an iPhone app for strength training and nutrition.</p>
      <nav aria-label="Site"><a href="/">hyPer</a><a href="/privacy/">Privacy</a><a href="/terms/">Terms</a><a href="/support/">Support</a></nav>
    </footer>
  </div>
</body>
</html>
`;
}

/** The "why", with the study it names linked to the study. */
function why({ why: text, study }, studies) {
  const named = study && studies[study];
  const words = escape(text);
  return named ? words.replace(escape(named.label), `<a href="${escape(named.url)}">${escape(named.label)}</a>`) : words;
}

const listPage = (demos) => page({
  title: 'How to do it',
  description: 'One rep of each lift, with the steps hyPer gives beside it.',
  address: '/how-to/',
  body: `    <main>
      <h1 class="t-title">How to do it</h1>
      <p class="t-body quiet guide__lead">One rep of each lift, with the steps hyPer gives beside it.</p>
${[...Map.groupBy(demos, (demo) => demo.group)].map(([group, lifts]) => `      <h2 class="t-meta quiet guide__group">${escape(group.toLowerCase())}</h2>
      <ul class="guide__list">
${lifts.map((demo) => `        <li><a href="/how-to/${demo.slug}/">${escape(demo.name)}</a></li>`).join('\n')}
      </ul>
`).join('')}    </main>`,
});

function movementPage(demo, lines, studies) {
  const files = `/assets/demos/${demo.slug}`;
  return page({
    title: demo.name,
    description: `How to do the ${demo.name.toLowerCase()}: the setup, each rep, and why.`,
    address: `/how-to/${demo.slug}/`,
    script: true,
    body: `    <main>
      <p class="t-secondary guide__up"><a href="/how-to/">All lifts</a></p>
      <h1 class="t-title">${escape(demo.name)}</h1>
      <div class="guide__cols">
        <div class="demo" data-demo="${files}" data-name="${escape(demo.name)}">
          <div class="demo__stage">
            <picture>
              <source srcset="${files}/dark.webp" media="(prefers-color-scheme: dark)">
              <img src="${files}/light.webp" width="720" height="540" alt="${escape(`${demo.name}, at the start of a rep. ${demo.view}.`)}">
            </picture>
          </div>
          <div class="demo__bar">
            <p class="t-footnote quiet">${escape(demo.view)}</p>
            <button type="button" class="demo__play" hidden><span></span></button>
          </div>
          <p class="t-footnote demo__problem" role="status"></p>
        </div>
        <dl class="guide__lines">
          <dt class="t-meta quiet">setup</dt>
          <dd>${escape(lines.setup)}</dd>
          <dt class="t-meta quiet">each rep</dt>
          <dd>${escape(lines.rep)}</dd>
          <dt class="t-meta quiet">why</dt>
          <dd class="quiet">${why(lines, studies)}</dd>
        </dl>
      </div>
      <p class="t-secondary guide__back"><a href="/#train">Back to the sample workout</a></p>
    </main>`,
  });
}

/** Every page of the guide, by its path under site/. */
export function guidePages({ demos, howTo, studies }) {
  const pages = { 'how-to/index.html': listPage(demos) };
  for (const demo of demos) {
    const lines = howTo({ name: demo.name, equipment: demo.equipment });
    if (!lines) throw new Error(`${demo.name} has no steps in src/lib/movementHowTo.ts`);
    pages[`how-to/${demo.slug}/index.html`] = movementPage(demo, lines, studies);
  }
  return pages;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  // The shared rules import each other as @/…, which only the bundlers know.
  registerHooks({ resolve: (name, context, next) => next(name.startsWith('@/') ? new URL(`../src/${name.slice(2)}.ts`, import.meta.url).href : name, context) });
  const { EXERCISE_DEMOS } = await import('../src/lib/exerciseDemos.ts');
  const { movementHowTo, HOW_TO_STUDIES } = await import('../src/lib/movementHowTo.ts');
  for (const [file, html] of Object.entries(guidePages({ demos: EXERCISE_DEMOS, howTo: movementHowTo, studies: HOW_TO_STUDIES }))) {
    mkdirSync(path.dirname(path.join(SITE, file)), { recursive: true });
    writeFileSync(path.join(SITE, file), html);
    console.log(`site/${file}`);
  }
}
