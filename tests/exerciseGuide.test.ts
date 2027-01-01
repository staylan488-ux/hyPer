// @vitest-environment happy-dom
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { EXERCISE_DEMOS } from '@/lib/exerciseDemos';
import { HOW_TO_STUDIES, movementHowTo } from '@/lib/movementHowTo';
import { guidePages } from '../scripts/exercise-guide.mjs';

// thehyper.app/how-to/: the pages hold the app's own words, and a rep plays only when it is asked for.

const SITE = path.resolve(__dirname, '../site');
const read = (file: string) => readFileSync(path.join(SITE, file), 'utf8');
const pages = guidePages({ demos: EXERCISE_DEMOS, howTo: movementHowTo, studies: HOW_TO_STUDIES }) as Record<string, string>;
const code = (text: string) => text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/(^|\s)\/\/.*$/gm, '$1');

describe('the how-to guide', () => {
  it('is as the app’s words are now (run node scripts/exercise-guide.mjs)', () => {
    for (const [file, html] of Object.entries(pages)) expect(read(file) === html, file).toBe(true);
    const folders = readdirSync(path.join(SITE, 'how-to'), { withFileTypes: true }).filter((entry) => entry.isDirectory()).map((entry) => entry.name);
    expect(folders.sort()).toEqual(EXERCISE_DEMOS.map((demo) => demo.slug).sort());
  });

  it('gives each movement the app’s three lines and links the study', () => {
    for (const demo of EXERCISE_DEMOS) {
      document.body.innerHTML = pages[`how-to/${demo.slug}/index.html`].split('<body>')[1];
      const lines = movementHowTo(demo)!;
      expect([...document.querySelectorAll('dd')].map((line) => line.textContent), demo.slug).toEqual([lines.setup, lines.rep, lines.why]);
      expect(document.querySelector('dd a')?.getAttribute('href') ?? null).toBe(lines.study ? HOW_TO_STUDIES[lines.study].url : null);
    }
  });

  it('keeps its list to words, and links only to what is there', () => {
    expect(pages['how-to/index.html']).not.toMatch(/<img|<video|<script|\.mp4|\.webp/);
    for (const [file, html] of Object.entries(pages)) {
      expect(html, file).not.toMatch(/<style[\s>]|\sstyle=|\son[a-z]+=|<video|autoplay/i);
      for (const [, target] of html.matchAll(/\s(?:href|src)="(\/[^"#]*)[^"]*"/g)) {
        if (target.startsWith('/assets/demos/')) continue; // tests/exerciseDemos.test.ts
        expect(existsSync(path.join(SITE, target.endsWith('/') ? `${target}index.html` : target)), `${file}: ${target}`).toBe(true);
      }
    }
  });

  it('is one press from the sample workout, by the name of a lift it covers', () => {
    const home = read('index.html');
    const [, to, name] = home.match(/<a id="set-name" href="([^"]+)">([^<]+)<\/a>/)!;
    const demo = EXERCISE_DEMOS.find((entry) => to === `/how-to/${entry.slug}/`)!;
    expect([demo.name, 'sampleName' in demo ? demo.sampleName : null]).toContain(name);
    const script = read('assets/home.js');
    for (const [, movement, guide] of script.matchAll(/name: '([^']+)',\s+guide: '([^']+)'/g)) expect([movement, guide]).toEqual([name, to]);
    expect(home).toContain('<a href="/how-to/">How to do it</a>');
  });
});

describe('a rep on its page', () => {
  let system: Record<string, { matches: boolean; tell: () => void }>;
  let seen: (visible: boolean) => void;
  const fetched = vi.fn();
  const settle = () => vi.advanceTimersByTimeAsync(20);
  const button = () => document.querySelector<HTMLButtonElement>('.demo__play')!;
  const video = () => document.querySelector('video');

  beforeEach(async () => {
    vi.useFakeTimers();
    vi.resetModules();
    system = {};
    vi.stubGlobal('matchMedia', (query: string) => {
      const listeners: (() => void)[] = [];
      const entry = { matches: false, addEventListener: (_name: string, listener: () => void) => listeners.push(listener), tell: () => listeners.forEach((listener) => listener()) };
      system[query.includes('dark') ? 'dark' : 'motion'] = entry;
      return entry;
    });
    vi.stubGlobal('IntersectionObserver', class {
      constructor(report: (entries: { isIntersecting: boolean }[]) => void) { seen = (visible) => report([{ isIntersecting: visible }]); }
      observe() {}
    });
    fetched.mockResolvedValue({ ok: true, blob: async () => new Blob(['movie']) });
    vi.stubGlobal('fetch', fetched);
    vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:movie');
    vi.spyOn(HTMLMediaElement.prototype, 'play').mockResolvedValue(undefined);
    vi.spyOn(HTMLMediaElement.prototype, 'pause').mockReturnValue(undefined);
    document.body.innerHTML = pages['how-to/lat-pulldown/index.html'].split('<body>')[1];
    // The path is computed so that TypeScript does not look for the browser script's types.
    await import(path.join(SITE, 'assets/guide.js'));
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('loads nothing until Play, then only the page’s own appearance, once', async () => {
    expect(button().hidden).toBe(false);
    expect(button().getAttribute('aria-label')).toBe('Play one rep, Lat Pulldown');
    expect(fetched).not.toHaveBeenCalled();
    button().click();
    await settle();
    expect(fetched.mock.calls).toEqual([['/assets/demos/lat-pulldown/light.mp4']]);
    expect(video()).toMatchObject({ muted: true, loop: false });
    expect(button().textContent).toBe('Pause');
    video()!.dispatchEvent(new Event('ended'));
    expect(video()).toBeNull();
    expect(button().getAttribute('aria-label')).toBe('Replay one rep, Lat Pulldown');
    button().click();
    await settle();
    expect(fetched).toHaveBeenCalledOnce();
  });

  it('pauses and resumes where it is', async () => {
    button().click();
    await settle();
    const playing = video();
    button().click();
    expect(button().textContent).toBe('Resume');
    button().click();
    expect(button().textContent).toBe('Pause');
    expect(video()).toBe(playing);
  });

  it('stops when it is scrolled away, the look changes or Reduce Motion comes on, and waits to be asked', async () => {
    for (const happen of [() => seen(false), () => system.dark.tell(), () => { system.motion.matches = true; system.motion.tell(); }]) {
      button().click();
      await settle();
      expect(video()).not.toBeNull();
      happen();
      expect(video()).toBeNull();
      expect(button().textContent).toBe('Play');
    }
  });

  it('keeps the page when the movie does not arrive, and tries again', async () => {
    fetched.mockResolvedValueOnce({ ok: false, status: 404 });
    button().click();
    await settle();
    expect(button().textContent).toBe('Retry');
    expect(document.querySelector('.demo__problem')?.textContent).toContain('steps below');
    button().click();
    await settle();
    expect(button().textContent).toBe('Pause');
    expect(document.querySelector('.demo__problem')?.textContent).toBe('');
  });

  it('writes no markup and sends nothing', () => {
    expect(code(read('assets/guide.js'))).not.toMatch(/innerHTML|insertAdjacentHTML|document\.write|\beval\(|sendBeacon|XMLHttpRequest|cookie|https?:/);
  });
});
