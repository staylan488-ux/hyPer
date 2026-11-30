import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

import { LIGHT_GLYPHS, P_GLYPH } from '../native/src/lib/brandGeometry';

// thehyper.app's landing page. It shows the app's own pieces (the intro, Today
// on an iPhone, the tally, a live set, the day's food, an agent's entries), so
// this file holds what it borrows to the app: its colours, its glyphs, its
// words, its measures and the server's tools. The published files are read as
// text, as the consent page's are in oauthConsentPage.test.ts.

const SITE = path.resolve(__dirname, '../site');
const ROOT = path.resolve(__dirname, '..');
const read = (file: string) => readFileSync(path.join(SITE, file), 'utf8');
const source = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

/** Source with its comments taken out, so a rule's own explanation cannot trip it. */
function code(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');
}

const page = read('index.html');
const css = read('assets/home.css');
const script = read('assets/home.js');
const glass = read('assets/glass.js');
const boot = read('assets/home-boot.js');

/** `ground: '#F2F1ED'` pairs of one palette in native/src/theme/blanc.ts. */
function appPalette(name: string): Record<string, string> {
  const theme = source('native/src/theme/blanc.ts');
  const palettes = theme.slice(theme.indexOf('export const palettes = {'), theme.indexOf('} as const;'));
  const block = palettes.match(new RegExp(`\\n  ${name}: \\{([\\s\\S]*?)\\n  \\},`));
  expect(block, name).not.toBeNull();
  return Object.fromEntries([...(block?.[1] ?? '').matchAll(/^\s+(\w+): '([^']+)',$/gm)].map((match) => [match[1], match[2]]));
}

describe('the landing page', () => {
  it('keeps its style and script in files, with no inline handler', () => {
    expect(page).not.toMatch(/<style[\s>]/);
    expect(page).not.toMatch(/\sstyle=/);
    expect(page).not.toMatch(/<script(?![^>]*\ssrc=)[^>]*>/);
    expect(page).not.toMatch(/\son[a-z]+\s*=/i);
    expect(page).not.toMatch(/javascript:/i);
  });

  it('names every file from the site’s root, and each one is there', () => {
    const local = [...page.matchAll(/\s(?:href|src)="([^"#][^"]*)"/g)].map((match) => match[1]).filter((target) => !/^https:\/\//.test(target));
    expect(local.length).toBeGreaterThanOrEqual(8);
    for (const target of local) {
      expect(target, target).toMatch(/^\//);
      const file = target.endsWith('/') ? `${target.slice(1)}index.html` : target.slice(1);
      expect(existsSync(path.join(SITE, file || 'index.html')), target).toBe(true);
    }
    // Nothing is loaded from anyone else: no font, no script, no stylesheet.
    expect(page).not.toMatch(/<(?:script|link)[^>]*\s(?:src|href)="https?:\/\/(?!thehyper\.app\/)/);
    expect(code(css)).not.toMatch(/@import|url\(\s*["']?https?:/);
    expect(code(script) + code(glass)).not.toMatch(/import\(|from\s+['"]https?:/);
  });

  it('links to the policy, the terms and support', () => {
    for (const target of ['/privacy/', '/terms/', '/support/']) expect(page, target).toContain(`<a href="${target}">`);
  });

  it('gives the app’s own server address, and copies exactly that', () => {
    const address = source('src/lib/agentGrants.ts').match(/export const MCP_SERVER_URL = '([^']+)';/)?.[1];
    expect(address).toBe('https://mcp.thehyper.app');
    expect(page).toContain(`<code class="address__url" id="mcp-url">${address}</code>`);
    for (const [, shown] of page.matchAll(/<code class="address__url"[^>]*>([^<]*)<\/code>/g)) expect(shown).toBe(address);
    // The script copies the address the page shows, whatever it is.
    expect(code(script)).toMatch(/const address = \(url\.textContent \|\| ''\)\.trim\(\);/);
    expect(code(script)).toMatch(/navigator\.clipboard\.writeText\(address\)/);
  });

  it('offers no way to buy, join or download what is not out yet', () => {
    expect(page).not.toMatch(/<form[\s>]|<input[\s>]|type="email"/);
    expect(page).not.toMatch(/apps\.apple\.com|itunes\.apple\.com|testflight\.apple\.com/);
    expect(page).toContain('Coming to the App Store');
  });

  // The MCP server is its own piece of work; where it is present, the two are held together.
  const toolsFile = path.join(ROOT, 'supabase/functions/mcp/tools.ts');

  it.skipIf(!existsSync(toolsFile))('lists the tools the MCP server offers, and no others', () => {
    const names = [...readFileSync(toolsFile, 'utf8').matchAll(/^\s{4}name: '([a-z_]+)',$/gm)].map((match) => match[1]).sort();
    const shown = [...page.matchAll(/<li data-tool="([a-z_]+)">([a-z_]+)<\/li>/g)];
    expect(shown.map((match) => match[1]).sort()).toEqual(names);
    for (const match of shown) expect(match[2]).toBe(match[1]);
    // Every tool the sample agent calls is one of them.
    const called = [...code(script).matchAll(/tool: '([a-z_]+)'/g)].map((match) => match[1]);
    expect(called.length).toBeGreaterThan(0);
    for (const tool of called) expect(names, tool).toContain(tool);
  });

  it('says of an agent what the consent page says it can do', () => {
    const consent = read('oauth/consent/index.html');
    expect(consent).toContain('Read your food diary, daily targets and recent weigh-ins');
    expect(page).toContain('Your food diary, daily targets and recent weigh-ins.');
    expect(consent).toContain('Search, save and edit your foods and meals');
    expect(consent).toContain('Log food and weigh-ins, and edit or delete food entries');
    expect(page).toContain('Food and weigh-ins. It can save or edit meals, and edit or delete food entries.');
    expect(consent).toContain('You can disconnect anytime from hyPer.');
    expect(page).toContain('disconnect it anytime from hyPer.');
  });
});

describe('the landing page’s scripts', () => {
  it('never build markup from text', () => {
    const markup = /innerHTML|outerHTML|insertAdjacentHTML|document\.write|createContextualFragment|DOMParser|srcdoc|\beval\s*\(|new Function|setAttribute\(\s*['"]on/;
    for (const [name, text] of [['home.js', script], ['glass.js', glass], ['home-boot.js', boot]] as const) {
      expect(code(text), name).not.toMatch(markup);
    }
  });

  it('send nothing anywhere', () => {
    for (const [name, text] of [['home.js', script], ['glass.js', glass], ['home-boot.js', boot]] as const) {
      expect(code(text), name).not.toMatch(/\bfetch\s*\(|XMLHttpRequest|sendBeacon|WebSocket|EventSource|document\.cookie/);
    }
  });

  it('use the app’s words for what a press earns', () => {
    const words = source('native/src/lib/setTargets.ts');
    expect(words).toContain("'Target hit'");
    expect(words).toContain('`Beat target · ${outcome.gain}`');
    expect(words).toContain("'Target, or more'");
    expect(script).toContain("'Target hit'");
    expect(script).toContain('`Beat target · +${heavier} lb`');
    expect(script).toContain("'Target, or more'");

    const changes = source('src/lib/targetChanges.ts');
    for (const line of ['Change undone', 'Your previous target stays until next Monday’s update.']) {
      expect(changes, line).toContain(line);
      expect(script, line).toContain(line);
    }
    // Monday's line on the page is one the app's own rule writes.
    expect(changes).toContain('Over the last few weeks your weight is ${measured > 0 ? \'up\' : \'down\'} ${shown} ${unit} a week');
    expect(page).toContain('Over the last few weeks your weight is up 0.2 lb a week and the goal is 0.5.');
    expect(page).toContain('Target up 100 kcal');
  });

  it('draw the intro from the app’s own glyphs', () => {
    // The intro's letters are Fraunces Mark's outlines in font units (2000 to the em), as the app's
    // record of them (brandGeometry) has them.
    const units = (value: number) => Math.round(value * 2000 * 100) / 100;
    const glyph = (name: string) => {
      const found = script.match(new RegExp(`\\b${name}: \\{ ([^}]+) \\}`));
      expect(found, name).not.toBeNull();
      return Object.fromEntries([...(found?.[1] ?? '').matchAll(/(\w+): (-?[\d.]+)/g)].map((match) => [match[1], Number(match[2])]));
    };
    const p = glyph('P');
    expect(p.advance).toBe(units(P_GLYPH.advance));
    expect(p.inkLeft).toBe(units(P_GLYPH.inkLeft));
    expect(p.inkRight).toBe(units(P_GLYPH.inkRight));
    for (const [name, app] of Object.entries(LIGHT_GLYPHS)) {
      const mine = glyph(name);
      expect(mine.advance, name).toBe(units(app.advance));
      expect(mine.xMin, name).toBe(units(app.inkLeft));
      expect(mine.xMax, name).toBe(units(app.inkRight));
      // Each letter is drawn in a box of its own ink.
      expect(page, name).toContain(`data-letter="${name}" viewBox="0 0 ${mine.width} ${mine.height}"`);
      expect(mine.width, name).toBe(mine.xMax - mine.xMin);
    }
    // Its sizes and lengths are the app's (brandGeometry.ts, BrandIntro.tsx).
    const geometry = source('native/src/lib/brandGeometry.ts');
    expect(geometry).toMatch(/WORD_SIZE = 72;/);
    expect(geometry).toMatch(/BLOOM = 1\.95;/);
    expect(script).toMatch(/word: 72,\s+p: 72 \* 1\.06,\s+bloom: 1\.95,/);
    const intro = source('native/src/components/BrandIntro.tsx');
    for (const [name, value] of [['bloom', 300], ['breath', 80], ['stagger', 35], ['hold', 250], ['fold', 210], ['takeOff', 100], ['handOver', 140], ['veil', 400], ['reveal', 520]] as const) {
      expect(intro, name).toMatch(new RegExp(`${name}: ${value},`));
      expect(script, name).toMatch(new RegExp(`\\b${name}: ${value}\\b`));
    }
  });

  it('leave the intro out under Reduce Motion, and never trap the page behind it', () => {
    expect(boot).toMatch(/prefers-reduced-motion: reduce/);
    expect(boot).toMatch(/if \(!window\.hyperHome\) root\.classList\.remove\('js', 'intro-on'\);/);
    expect(script).toMatch(/^window\.hyperHome = true;$/m);
    // Hidden only while the script is there to show it again.
    expect(code(css)).toMatch(/\.js \[data-reveal\] \{[^}]*opacity: 0;/);
    expect(code(css)).toMatch(/\.intro \{\s*display: none;\s*\}/);
  });
});

describe('the hero’s iPhone', () => {
  // What stands in the hero: the app on an iPhone, its Today drawn in the page's own markup.
  const hero = page.slice(page.indexOf('<section class="hero"'), page.indexOf('<!-- ── Train'));
  const phone = hero.slice(hero.indexOf('<div class="phone"'), hero.indexOf('<ul class="hero__facts"'));
  const styles = code(css);
  const js = code(script);
  /** The words an element with this id opens on. */
  const opensOn = (id: string) => page.match(new RegExp(`id="${id}"[^>]*>([^<]*)<`))?.[1];

  it('has taken the sculpture’s place, with nothing of it left behind', () => {
    expect(existsSync(path.join(SITE, 'assets/sculpture.js'))).toBe(false);
    for (const [name, text] of [['index.html', page], ['home.css', css], ['home.js', script], ['home-boot.js', boot]] as const) {
      expect(text, name).not.toMatch(/sculpt/i);
    }
    // One canvas on the page, the glass behind it, and one script that draws: glass.js, as it was tuned.
    expect([...page.matchAll(/<canvas\b/g)]).toHaveLength(1);
    expect(page).toMatch(/<canvas class="glass" id="glass" aria-hidden="true"><\/canvas>/);
    expect([...page.matchAll(/<link rel="modulepreload" href="([^"]+)">/g)].map((match) => match[1])).toEqual(['/assets/glass.js']);
    expect([...js.matchAll(/^import .* from '([^']+)';$/gm)].map((match) => match[1])).toEqual(['./glass.js']);
    expect(js).not.toMatch(/getContext|WebGL|createElement\('canvas'\)/);
    expect(glass).toMatch(/preserveDrawingBuffer: true/);
  });

  it('stands beside one title of three phrases, with the facts after it', () => {
    const title = hero.match(/<h1 class="hero__title" id="hero-title">([\s\S]*?)<\/h1>/)?.[1] ?? '';
    const phrases = [...title.matchAll(/<span class="hero__phrase">([^<]+)<\/span>/g)].map((match) => match[1]);
    expect(phrases).toEqual(['Your training', 'and food,', 'in one log.']);
    expect(phrases.join(' ')).toBe('Your training and food, in one log.');
    expect(title).toBe(phrases.map((phrase) => `<span class="hero__phrase">${phrase}</span>`).join(' '));
    // A line ends between two phrases, never inside one, and the title is sized by its own column.
    expect(styles).toMatch(/\.hero__phrase \{\s*display: inline-block;\s*\}/);
    expect(styles).toMatch(/\.hero__body \{\s*container-type: inline-size;/);
    // The words, the phone, the facts: on a phone they stack in that order.
    const order = ['class="hero__body"', 'class="hero__stage"', 'class="hero__facts"'].map((piece) => hero.indexOf(piece));
    expect(order.every((at) => at > 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
    const facts = hero.slice(hero.indexOf('<ul class="hero__facts"'));
    expect([...facts.matchAll(/<li[^>]*>(?:<a href="#train">.*?<\/svg>)?([^<]+)/g)].map((match) => match[1])).toEqual(['For iPhone', 'Train', 'Coming to the App Store']);
  });

  it('is real markup: Today as the app draws it, whole without the script', () => {
    expect(phone).toMatch(/^<div class="phone" id="phone" role="region" aria-label="[^"]+">/);
    // No picture and no frame, nothing fetched: its two Ps are the page's one outline.
    expect(phone).not.toMatch(/<img\b|<iframe\b|<canvas\b|<video\b|<object\b/);
    expect(phone).not.toMatch(/<path[^>]*\sd="M1320 438/);
    expect([...phone.matchAll(/<use href="#mark-p"\/>/g)]).toHaveLength(2);
    // The status bar and the island, Today's title and date, the session, Fuel, Progress, the tab bar and the home indicator.
    const pieces = ['class="statusbar"', 'class="island"', '>Today<', 'id="phone-date"', '>Upper A<', 'id="phone-tally"', '>Incline Dumbbell Press<', '>Resume<', '>Fuel<', 'Log food<', 'id="phone-kcal"', '>Protein<', '>Progress<', '>This week<', 'id="pbar"', 'class="homebar"'];
    let at = -1;
    for (const piece of pieces) {
      const next = phone.indexOf(piece, at + 1);
      expect(next, piece).toBeGreaterThan(at);
      at = next;
    }
    // Without JavaScript, only Today stands visible; the secondary tabs and tab bar stay hidden.
    for (const hiddenId of ['phone-view-train', 'phone-view-fuel', 'phone-view-you', 'pbar']) {
      expect(phone, hiddenId).toMatch(new RegExp(`id="${hiddenId}"[^>]*\\shidden>`));
    }
    // The tally is the page's own, counted in fives: nine sets logged, the tenth next, twelve in all.
    const tally = phone.match(/<div class="tally" id="phone-tally"[^>]*>([\s\S]*?)<\/div>/)?.[1] ?? '';
    expect([...tally.matchAll(/<i class="stroke[^"]*"><\/i>/g)]).toHaveLength(12);
    expect([...tally.matchAll(/<i class="stroke is-logged"><\/i>/g)]).toHaveLength(9);
    expect([...tally.matchAll(/<i class="stroke is-next"><\/i>/g)]).toHaveLength(1);
    expect([...tally.matchAll(/<span class="tally__group is-closed">/g)]).toHaveLength(1);
    // Nothing holds it back unless the script is there to bring it up.
    const held = [...styles.matchAll(/([^{}]+)\{[^{}]*opacity: 0;[^{}]*\}/g)].map((match) => match[1].trim()).filter((selector) => selector.includes('phone'));
    expect(held).toEqual(['.js .phone__rise']);
    expect(styles).toMatch(/\.js \.phone:not\(\.is-drawn\) \{\s*--phone-fill: 0;\s*\}/);
  });

  it('runs a mini interactive hyPer across Today, Train, Fuel and You, in step with the page', () => {
    expect(phone).toMatch(/<nav class="pbar" id="pbar" data-tab="today" role="tablist" aria-label="hyPer tabs" hidden>/);
    for (const tab of ['today', 'train', 'fuel', 'you']) {
      expect(phone, tab).toMatch(new RegExp(`role="tab"[^>]*aria-controls="phone-view-${tab}"[^>]*data-ptab="${tab}"`));
      expect(phone, tab).toMatch(new RegExp(`id="phone-view-${tab}" role="tabpanel" aria-labelledby="pbar-tab-${tab}"`));
    }
    // Interactive controls inside Today, Train, Fuel, You and the Dynamic Island.
    for (const id of ['island', 'phone-action', 'phone-add-food', 'phone-open-fuel', 'phone-open-you', 'pt-weight-minus', 'pt-weight-plus', 'pt-reps-minus', 'pt-reps-plus', 'pt-effort', 'pt-log', 'pt-finish', 'pt-done-btn', 'pt-rest-more', 'pt-rest-end', 'pf-methods', 'pf-change-undo', 'pf-rows', 'py-trend', 'py-asks', 'py-rows']) {
      expect(phone, id).toContain(`id="${id}"`);
    }
    // All five Fuel quick-log methods and both Claude write actions exist in the phone and stay synced.
    for (const method of ['barcode', 'photo', 'describe', 'search', 'manual']) {
      expect(phone, method).toContain(`data-method="${method}"`);
    }
    expect(phone).toContain('data-ask="lunch"');
    expect(phone).toContain('data-ask="weigh"');
    // TapBloom lights capsules and in-phone buttons alike; pointer lean levels flat while interacting inside the phone.
    expect(js).toMatch(/closest\('\.capsule, \.pbtn, \.today__capsule'\)/);
    expect(js).toMatch(/const overPhone = Boolean\(phone\.box && event\.target instanceof Element && phone\.box\.contains\(event\.target\)\);/);
    expect(js).toMatch(/function showPhoneTab\(name/);
    expect(js).toMatch(/function undoAction\(id\)/);
  });

  it('shows the page’s sample day, in the app’s words', () => {
    // The figures Fuel's own block opens on.
    expect(opensOn('phone-kcal')).toBe('540');
    expect(opensOn('phone-kcal')).toBe(opensOn('kcal-eaten'));
    expect(opensOn('phone-kcal-target')).toBe(opensOn('kcal-target'));
    expect(opensOn('phone-protein')).toBe(opensOn('protein-eaten'));
    // The set that is up, as Today's card writes it (SessionLabel), and what it says once every set is logged.
    const today = source('native/src/app/(tabs)/today/index.tsx');
    expect(today).toContain("`Set ${current.setNumber} of ${current.movement.sets.length} · ${target.why.kind === 'first_time' ? 'start' : 'target'} ${formatSet(target.weight, target.reps)}`");
    expect(opensOn('phone-line')).toBe('Set 2 of 4 · target 60 lb × 10');
    expect(script).toContain('`Set ${set.number} of ${set.of} · target ${set.target.weight} lb × ${set.target.reps}`');
    for (const words of ["'All sets logged'", "'Finish to save the session'", '"Resume"', '"Finish"']) {
      expect(today, words).toContain(words);
      expect(script, words).toContain(words.replace(/"/g, "'"));
    }
    // A saved session is the day's record (FinishedCard): "Done", and what is next.
    const card = source('native/src/components/PlanCard.tsx');
    expect(card).toContain("'Done'");
    expect(card).toContain('const line = nextName ? `Next: ${nextName}` : null;');
    expect(script).toContain("saved ? 'Done'");
    expect(script).toContain('`Next: ${NEXT_DAY}`');
    // The next day is the sample program's own, and the week is counted as You's row counts it.
    expect(source('src/preview/previewData.ts')).toMatch(/day_name: 'Upper A', day_order: 0[\s\S]*?day_name: 'Lower A', day_order: 1/);
    expect(script).toMatch(/const NEXT_DAY = 'Lower A';/);
    expect(today).toContain('`${done} of ${target} sessions`');
    expect(phone).toMatch(/<span id="phone-week">\d<\/span> of 4 sessions/);
  });

  it('keeps the app’s measures, in the phone’s own points', () => {
    const theme = source('native/src/theme/blanc.ts');
    const gutter = Number(theme.match(/gutter: (\d+),/)?.[1]);
    const group = Number(theme.match(/group: (\d+),/)?.[1]);
    expect([gutter, group]).toEqual([16, 40]);
    expect(styles).toMatch(new RegExp(`\\.today__groups \\{[^}]*row-gap: calc\\(${group} \\* var\\(--pt\\)\\);`));
    expect(styles).toMatch(new RegExp(`\\.today__sechead \\{[^}]*padding: 0 calc\\(${gutter} \\* var\\(--pt\\)\\);`));
    // Today's card (SessionCard): 16 above, 18 below, the title line a button's height.
    const card = source('native/src/components/PlanCard.tsx');
    expect(card).toContain('paddingTop: 16, paddingBottom: 18,');
    expect(styles).toMatch(/\.today__session \{\s*padding: calc\(16 \* var\(--pt\)\) calc\(16 \* var\(--pt\)\) calc\(18 \* var\(--pt\)\);/);
    // The tally and the progress lines are the page's own pieces, drawn in the phone's points.
    expect(styles).toMatch(/\.phone \{[^}]*--pt: calc\(var\(--pw\) \/ 430\);/);
    expect(styles).toMatch(/\.phone__screen \{[^}]*--u: var\(--pt\);/);
    // The island is always black, and its P the red that black takes: the app's dark brand.
    expect(styles).toMatch(new RegExp(`\\.island__mark \\{[^}]*fill: ${appPalette('dark').brand};`));
    expect(styles).toMatch(/\.island \{[^}]*background: rgb\(0, 0, 0\);/);
  });

  it('reads the page’s one log: the same day, the same session, the same clock', () => {
    // The day's figures go to Fuel's block and to the phone's Today and Fuel alike.
    expect(js).toMatch(/for \(const view of \[fuel, phone\.fuel, pf\]\) \{/);
    // A set logged below moves the phone's tally and its words; a workout saved turns it to the day's record.
    expect(js).toMatch(/function showSession\(\) \{[^}]*showToday\(\);\s*\}/);
    expect(js).toMatch(/showTally\(phone\.tally, session\.sets\.map\(/);
    expect(js).toMatch(/showLock\(\);\s*showToday\(\);\s*showRest\(\);\s*announce\(`Upper A\. Session complete\./);
    // The island holds the workout's Live Activity: the session's clock, the rest's countdown, and nothing once it is saved.
    expect(js).toMatch(/put\(phone\.islandClock, resting \? clock\(Math\.ceil\(\(rest\.ends - now\) \/ 1000\)\) : over \? '0:00' : sessionTime\);/);
    expect(js).toMatch(/phone\.island\.classList\.toggle\('is-resting', resting \|\| over\);/);
    expect(js).toMatch(/phone\.island\.classList\.toggle\('is-idle', Boolean\(session\.finished\)\);/);
    // Words go in as text, and only when they change.
    expect(js).toMatch(/function put\(element, text\) \{\s*if \(element && element\.textContent !== text\) element\.textContent = text;\s*\}/);
  });

  it('rides the page’s scroll: nothing moves it but its one rise and a pointer’s lean', () => {
    // The script names the phone's state and where the pointer is; it never sets a transform or an opacity on it.
    expect(js).not.toMatch(/phone[\w.]*\.style\.(?:transform|opacity|top|left|translate|rotate|scale)\b/);
    expect(js).not.toMatch(/setProperty\('(?:transform|opacity)'/);
    const named = [...js.matchAll(/phone\.tilt\.style\.setProperty\('(--[\w-]+)'/g)].map((match) => match[1]).sort();
    expect(named).toEqual(['--light-x', '--light-y', '--tilt-x', '--tilt-y']);
    // The page has one scroll listener, the tab bar's, and it does not know the phone.
    expect([...js.matchAll(/addEventListener\('scroll'/g)]).toHaveLength(1);
    const onScroll = js.slice(js.indexOf('function onScroll()'), js.indexOf('if (dock.box) {'));
    expect(onScroll).toMatch(/dockLayout\(\);/);
    expect(onScroll).not.toMatch(/phone|tilt|hero/i);
    // Nothing of the phone's own listens for a scroll or runs a frame loop.
    const own = js.slice(js.indexOf('const phone = {'), js.indexOf('const today = new Date();'));
    expect(own.length).toBeGreaterThan(1000);
    expect(own).not.toMatch(/requestAnimationFrame|setInterval|IntersectionObserver|'scroll'|'wheel'|'touchstart'|'touchmove'/);
    // The lean is a mouse's, where a pointer can hover, three degrees at most, and the browser's own to ease.
    expect(js).toMatch(/const finePointer = query\('\(hover: hover\) and \(pointer: fine\)'\);/);
    expect(js).toMatch(/if \(event\.pointerType !== 'mouse' \|\| !finePointer\.matches \|\| still\(\)\) return;/);
    expect(js).toMatch(/const LEAN = \{ x: 2\.2, y: 3 \};/);
    expect(styles).toMatch(/@media \(hover: hover\) and \(pointer: fine\) \{\s*\.phone__tilt \{\s*transform: perspective\(1500px\) rotateX\(var\(--tilt-x, 0deg\)\) rotateY\(var\(--tilt-y, 0deg\)\);\s*transition: transform 1000ms var\(--ease-out\);\s*will-change: transform;\s*\}/);
    // Outside that, no rule of the phone's keeps a layer waiting, blurs what is behind it, or pins it to the window.
    let rules = 0;
    for (const [, selector, body] of styles.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
      if (!/\.(?:phone|today|island|statusbar|homebar|pbar|pview|ptrain|pfuel|pyou|pbtn|pchip|pstep|prow)/.test(selector)) continue;
      rules += 1;
      expect(body, selector.trim()).not.toMatch(/backdrop-filter|(?:^|[\s;])filter:|mask|position:\s*(?:fixed|sticky)/);
      if (selector.trim() !== '.phone__tilt') expect(body, selector.trim()).not.toMatch(/will-change/);
    }
    expect(rules).toBeGreaterThan(100);
    // Its screen is rounded but never clipped, so what moves on it needs no layer of the screen's own.
    expect(styles).toMatch(/\.phone__screen \{[^}]*border-radius: calc\(63 \* var\(--pt\)\);/);
    expect(styles.match(/\.phone__screen \{([^}]*)\}/)?.[1]).not.toMatch(/overflow|clip|contain: [^;]*paint/);
    // Once up it is part of the page: its rise ends in no transform at all.
    expect(styles).toMatch(/\.js \.phone\.is-up \.phone__rise \{\s*opacity: 1;\s*transform: none;/);
  });

  it('stands still under Reduce Motion, and keeps its edge under Increase Contrast and forced colours', () => {
    const reduced = styles.slice(styles.indexOf('@media (prefers-reduced-motion: reduce)'), styles.indexOf('@media (prefers-reduced-motion: no-preference)'));
    expect(reduced).toMatch(/\.js \.phone__rise \{\s*opacity: 1;\s*transform: none;\s*transition: none;\s*\}/);
    expect(reduced).toMatch(/\.js \.phone:not\(\.is-drawn\) \{\s*--phone-fill: 1;\s*\}/);
    expect(reduced).toMatch(/\.phone__tilt \{\s*transform: none;\s*transition: none;\s*\}/);
    expect(js).toMatch(/if \(still\(\)\) \{\s*phone\.box\.classList\.add\('is-up', 'is-drawn'\);\s*return;\s*\}/);
    // It breathes only where motion is welcome, and only for a while: fourteen breaths, then it rests as the glass does.
    expect([...styles.matchAll(/animation: phone-breath/g)]).toHaveLength(1);
    expect(styles).toMatch(/@media \(prefers-reduced-motion: no-preference\) \{[\s\S]*?\.phone\.is-awake \.stroke\.is-next \{\s*animation: phone-breath 3\.2s var\(--ease-in-out\) 14;\s*\}/);
    expect(styles).not.toMatch(/phone[^{}]*\{[^{}]*infinite/);
    expect(js).toMatch(/const PHONE = \{ draw: 480, fill: 700, awake: 45000 \};/);
    expect(3.2 * 14 * 1000).toBeCloseTo(45000, -3);
    expect(js).toMatch(/function wakePhone\(\) \{\s*if \(!phone\.box \|\| !phoneUp \|\| still\(\)\) return;/);
    // Increase Contrast: one firm edge in ink, no studio light. Forced colours: the reader's own, each part with an edge.
    const contrast = styles.slice(styles.lastIndexOf('@media (prefers-contrast: more)'), styles.indexOf('@media (prefers-reduced-transparency: reduce)'));
    expect(contrast).toMatch(/\.phone__body \{\s*background-image: none;\s*box-shadow: 0 0 0 1\.5px var\(--ink\);\s*\}/);
    expect(contrast).toMatch(/\.today__capsule,\s*\.today__capsule--small \{\s*box-shadow: inset 0 0 0 1\.5px var\(--ink\);\s*\}/);
    const forced = styles.slice(styles.indexOf('@media (forced-colors: active)'), styles.indexOf('@media print'));
    expect(forced).toMatch(/\.phone__body \{[^}]*border: 2px solid CanvasText;/);
    expect(forced).toMatch(/\.island,\s*\.today__capsule \{\s*border: 1px solid CanvasText;/);
    expect(forced).toMatch(/\.today__mark,\s*\.island__mark \{\s*fill: CanvasText;/);
  });
});

describe('the intro’s landing', () => {
  const styles = code(css);
  const js = code(script);

  it('flies the P to the mark in the page’s corner, as the app’s does to Today’s', () => {
    // The corner's mark is there, shown, and the P's one drawing in the page.
    expect(page).toMatch(/<a class="brand" href="\/" aria-label="hyPer">\s*<!--[^>]*-->\s*<svg class="mark" id="mark" viewBox="0 0 1325 1400" aria-hidden="true" focusable="false">\s*<path id="mark-p" d="M1320 438/);
    expect([...page.matchAll(/<path[^>]*\sd="M1320 438/g)]).toHaveLength(1);
    expect(styles).not.toMatch(/\.js \.brand/);
    // The intro measures it and lands there.
    expect(js).toMatch(/const resting = \$\('mark'\);/);
    expect(js).toMatch(/const box = resting\.getBoundingClientRect\(\);/);
    expect(js).toMatch(/v\.gs\.to\(at \+ takeOff, to\.height \/ \(em\(1400\) \* PS\), glideScale\);/);
    // It waits unseen for the flying P, shows as the P arrives, and the flying P fades off it.
    expect(styles).toMatch(/\.intro-on \.brand \.mark \{\s*opacity: 0;\s*\}/);
    expect(js).toMatch(/\[resting, \{ opacity: s\.mark \}\],/);
    expect(js).toMatch(/v\.mark\.to\(arrive, 1, timed\(1, EASE\.line\)\);\s*v\.p\.to\(arrive, 0, timed\(ms\.handOver, EASE\.line\)\);/);
    // The flying P is the page's outline, drawn once at its bloom's size and only ever scaled down.
    expect(page).toMatch(/<svg class="intro__glyph intro__p" id="intro-p" viewBox="0 0 1325 1400" focusable="false"><use href="#mark-p"\/><\/svg>/);
    expect(page).not.toMatch(/intro__lift|intro-lift/);
    expect(js).not.toMatch(/setAttribute\('transform'/);
  });

  it('brings the phone up as the veil lifts, and never leaves the page behind it', () => {
    expect(js).toMatch(/runIntro\(begin, raisePhone\);/);
    expect(js).toMatch(/liftTimer = window\.setTimeout\(lifted, at \+ takeOff \/ 2\);/);
    // However the intro ends, the veil is gone and the phone is up.
    expect(js).toMatch(/root\.classList\.remove\('intro-on'\);\s*for \(const animation of running\) animation\.cancel\(\);\s*running = \[\];\s*page\.style\.transformOrigin = '';\s*lifted\(\);\s*done\(\);/);
    expect(js).toMatch(/root\.classList\.remove\('intro-on'\);\s*lifted\(\);\s*done\(\);\s*return;/);
    expect(js).toMatch(/function begin\(\) \{\s*startReveals\(\);\s*raisePhone\(\);\s*\}/);
  });

  it('keeps the tab bar’s smoothness on a phone', () => {
    // The parts fold away without overshoot, and a scroll must mean it before the bar changes size.
    expect(styles).toMatch(/\.dock__item \{[^}]*transition: color 200ms ease, max-width 260ms var\(--ease-out\), padding 260ms var\(--ease-out\), opacity 90ms ease;/);
    expect(js).toMatch(/if \(y >= 0 && y <= maxScroll\) \{\s*const moved = y - lastScroll;\s*if \(Math\.abs\(moved\) > 28\) \{/);
  });
});

describe('Blanc on the landing page', () => {
  /** The palette the page names for a chosen appearance, with or without Increase Contrast. */
  function chosenPalette(theme: 'light' | 'dark', contrast: boolean): Record<string, string> {
    const rule = new RegExp(`:root\\[data-theme="${theme}"\\] \\{([^}]*--ground[^}]*)\\}`, 'g');
    const blocks = [...css.matchAll(rule)];
    // The first is the plain palette; the one inside `prefers-contrast: more` follows it.
    expect(blocks.length, theme).toBe(2);
    const at = css.indexOf('@media (prefers-contrast: more)');
    const block = blocks.find((match) => (match.index ?? 0) > at === contrast);
    expect(block, `${theme} ${contrast}`).toBeDefined();
    return Object.fromEntries([...(block?.[1] ?? '').matchAll(/(--[\w-]+):\s*([^;]+);/g)].map((match) => [match[1], match[2].trim()]));
  }

  const kebab = (key: string) => `--${key.replace(/[A-Z]/g, (letter) => `-${letter.toLowerCase()}`)}`;

  it.each([
    ['light', 'light', false],
    ['dark', 'dark', false],
    ['lightContrast', 'light', true],
    ['darkContrast', 'dark', true],
  ] as const)('names the app’s %s palette for a chosen appearance, colour for colour', (name, theme, contrast) => {
    const app = appPalette(name);
    const mine = chosenPalette(theme, contrast);
    expect(Object.keys(app).length).toBeGreaterThanOrEqual(18);
    for (const [key, value] of Object.entries(app)) expect(mine[kebab(key)], `${name}.${key}`).toBe(value);
  });

  it('uses the system font alone, in sentence case, with one red', () => {
    const styles = code(css);
    expect(styles).not.toMatch(/text-transform/);
    // The P and the intro's letters are outlines, so the page names no serif face at all.
    expect(styles.replace(/sans-serif/g, '')).not.toMatch(/serif|Georgia|Times|Fraunces|Garamond|@font-face/i);
    // No font is loaded, linked or preloaded.
    expect(page).not.toMatch(/<link[^>]*(?:as="font"|\.(?:woff2?|ttf|otf)\b|fonts\.)[^>]*>/i);
    expect(page).not.toMatch(/\/assets\/fonts\//);
    // Red is the palette's: the P, and what is live.
    const reds = [...styles.matchAll(/var\(--(?:live|brand)\)/g)];
    expect(reds.length).toBeGreaterThan(0);
    const named = [...styles.matchAll(/#[0-9a-fA-F]{6}\b/g)].map((match) => match[0].toUpperCase());
    const palette = new Set(['light', 'dark', 'lightContrast', 'darkContrast'].flatMap((name) => Object.values(appPalette(name)).map((value) => value.toUpperCase())));
    for (const colour of named) expect(palette.has(colour), colour).toBe(true);
  });

  it('follows Reduce Motion, Increase Contrast and dark, with 44 px targets and the page’s focus ring', () => {
    expect(css).toMatch(/@media \(prefers-reduced-motion: reduce\)/);
    expect(css).toMatch(/@media \(prefers-contrast: more\)/);
    expect(css).toMatch(/@media \(prefers-color-scheme: dark\)/);
    expect(css).toMatch(/@media \(forced-colors: active\)/);
    expect(code(css)).not.toMatch(/outline:\s*(?:0|none)/);
    expect(css).toMatch(/\.capsule--small::after \{[^}]*inset: -4px 0;/);
    expect(css).toMatch(/\.chip::after \{[^}]*inset: -5px 0;/);
    expect(css).toMatch(/\.brand \{[^}]*min-width: 44px;[^}]*min-height: 44px;/);
    expect(css).toMatch(/\.foot__links a \{[^}]*min-height: 44px;/);
    // The glass holds still under Reduce Motion and is drawn fainter with Increase Contrast.
    expect(script).toMatch(/still: still\(\)/);
    expect(script).toMatch(/quiet: moreContrast\.matches/);
  });

  it('runs the glass as the app runs it', () => {
    const tuning = source('native/modules/hyper-glass-field/ios/GlassFluid.swift');
    const world = source('native/modules/hyper-glass-field/ios/GlassWorld.swift');
    const number = (text: string, name: string) => Number(text.match(new RegExp(`static let ${name}(?:: \\w+)? = ([\\d.]+)`))?.[1]);
    const mine = (name: string) => Number(glass.match(new RegExp(`\\b${name}: ([\\d.]+),`))?.[1]);
    for (const name of ['curl', 'velocityDissipation', 'dyeDissipation', 'pressureKeep', 'pressureIterations', 'warmSteps', 'warmSeed', 'warmDyeDark', 'warmDyeLight', 'warmForce', 'warmRadius', 'eddyForce', 'eddyRadius', 'fingerRadius', 'waveDye', 'waveForce', 'waveRadius', 'waveSteps', 'keepSeed', 'keepTargetDark', 'keepTargetLight', 'keepCooldown', 'meterEvery']) {
      expect(mine(name), name).toBe(number(tuning, name));
    }
    // It rests, fades and returns on the app's clock.
    for (const name of ['restAfter', 'fadeOut', 'fadeIn', 'waveGain']) expect(mine(name), name).toBe(number(world, name));
    // Its look is the app's "faint" look: quiet behind the page, as behind the app's tabs.
    const faint = world.match(/"faint": GlassLook\(([^)]+)\)/)?.[1] ?? '';
    for (const name of ['gain', 'gainLight', 'amount', 'drift', 'touch', 'calm']) {
      const app = Number(faint.match(new RegExp(`\\b${name}: ([\\d.]+)`))?.[1]);
      expect(mine(name), name).toBe(app);
    }
  });
});
