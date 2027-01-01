/*
 * hyPer's landing page: what moves, and what answers a press.
 *
 * Every piece here is the app's own, with the app's numbers: the cold-launch
 * intro (native/src/components/BrandIntro.tsx), Today on the hero's iPhone
 * (native/src/app/(tabs)/today, PlanCard.tsx), the set tally (Tally.tsx), a
 * press's light (TapBloom.tsx), figures that roll (RollingText.tsx), the
 * words a logged set earns (src/lib/setTargets.ts), Monday's target update
 * (src/lib/targetChanges.ts) and an agent's entries with Undo
 * (src/lib/agentActions.ts). The sample data is the app's preview account's.
 *
 * Nothing here is needed to read the page: without it the page is whole and
 * still. Text only ever goes in as text.
 */
import { createGlass } from './glass.js';

window.hyperHome = true;

const root = document.documentElement;
const $ = (id) => document.getElementById(id);
const params = new URLSearchParams(window.location.search);
const query = (text) => (window.matchMedia ? window.matchMedia(text) : { matches: false, addEventListener() {} });
const reducedMotion = query('(prefers-reduced-motion: reduce)');
const moreContrast = query('(prefers-contrast: more)');
const systemDark = query('(prefers-color-scheme: dark)');
const narrow = query('(max-width: 899px)');
const finePointer = query('(hover: hover) and (pointer: fine)');
const still = () => reducedMotion.matches;
const clamp = (value, min, max) => Math.min(max, Math.max(min, value));

/* ── Words and figures ────────────────────────────────────────────────── */

const whole = (value) => Math.round(value).toLocaleString('en-US');
const timeOf = new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit' });
const dateOf = new Intl.DateTimeFormat('en-US', { weekday: 'long', month: 'long', day: 'numeric' });
const shortDateOf = new Intl.DateTimeFormat('en-US', { weekday: 'short', month: 'short', day: 'numeric' });
const two = (value) => String(value).padStart(2, '0');
const dayKey = (date) => `${date.getFullYear()}-${two(date.getMonth() + 1)}-${two(date.getDate())}`;

/** "1:05", or "1:02:05" past the hour. */
function clock(seconds) {
  const s = Math.max(0, Math.floor(seconds));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return h > 0 ? `${h}:${two(m)}:${two(s % 60)}` : `${m}:${two(s % 60)}`;
}

/** "1 minute 5 seconds", for a screen reader. */
function spokenClock(seconds) {
  const s = Math.max(0, Math.round(seconds));
  const m = Math.floor(s / 60);
  const parts = [];
  if (m > 0) parts.push(`${m} ${m === 1 ? 'minute' : 'minutes'}`);
  if (s % 60 > 0 || m === 0) parts.push(`${s % 60} ${s % 60 === 1 ? 'second' : 'seconds'}`);
  return parts.join(' ');
}

const announcer = $('announcer');
/** What a sighted person sees change, a screen reader hears. */
function announce(text) {
  if (!announcer) return;
  announcer.textContent = '';
  window.setTimeout(() => {
    announcer.textContent = text;
  }, 30);
}

/* ── Motion: the app's springs and curves ─────────────────────────────── */

/** A spring's path from 0 to 1 over seconds, as Reanimated solves it. */
function springOf({ stiffness, damping, mass = 1 }) {
  const w0 = Math.sqrt(stiffness / mass);
  const zeta = damping / (2 * Math.sqrt(stiffness * mass));
  if (zeta < 1) {
    const wd = w0 * Math.sqrt(1 - zeta * zeta);
    return (t) => 1 - Math.exp(-zeta * w0 * t) * (Math.cos(wd * t) + ((zeta * w0) / wd) * Math.sin(wd * t));
  }
  if (zeta === 1) return (t) => 1 - Math.exp(-w0 * t) * (1 + w0 * t);
  const root2 = Math.sqrt(zeta * zeta - 1);
  const r1 = -w0 * (zeta - root2);
  const r2 = -w0 * (zeta + root2);
  return (t) => 1 - (r2 * Math.exp(r1 * t) - r1 * Math.exp(r2 * t)) / (r2 - r1);
}

/** A spring named by how long it looks and how much it bounces, as the intro's are. */
function lasting(ms, dampingRatio) {
  const w = (2 * Math.PI) / (ms / 1000);
  return { stiffness: w * w, damping: 2 * dampingRatio * w, mass: 1 };
}

/** Seconds until a spring has all but arrived. */
function settles(path) {
  for (let t = 3; t > 0; t -= 1 / 120) if (Math.abs(1 - path(t)) > 0.0015) return Math.min(3, t + 1 / 120);
  return 0.1;
}

const SPRING = {
  // Capsule: the give under a press.
  press: { damping: 20, stiffness: 420, mass: 0.6 },
  // Tally: the next stroke standing up, a diagonal closing a five.
  tally: { damping: 16, stiffness: 240, mass: 0.7 },
  // Tally, drawing in: damped almost to critical, so a written stroke lands at its height.
  draw: { damping: 24, stiffness: 240, mass: 0.7 },
  // RollingText: SwiftUI's smooth spring over 0.42 s.
  roll: lasting(420, 1),
  bar: lasting(440, 0.82),
};

const motion = {};
for (const [name, config] of Object.entries(SPRING)) {
  const path = springOf(config);
  const seconds = settles(path);
  const points = [];
  const count = Math.max(8, Math.ceil(seconds * 60));
  for (let i = 0; i <= count; i++) points.push(Number(path((i / count) * seconds).toFixed(4)));
  points[count] = 1;
  motion[name] = { path, ms: Math.round(seconds * 1000), easing: `linear(${points.join(', ')})` };
}

// The real curves, for the stylesheet's transitions, where the browser can run them.
const canLinear = Boolean(window.CSS && CSS.supports && CSS.supports('transition-timing-function', 'linear(0, 0.5, 1)'));
if (canLinear) {
  for (const [name, spring] of Object.entries(motion)) {
    root.style.setProperty(`--spring-${name}`, spring.easing);
    root.style.setProperty(`--spring-${name}-ms`, `${spring.ms}ms`);
  }
}
const springEasing = (name, fallback) => (canLinear ? motion[name].easing : fallback);

/** A cubic Bézier curve as a function, for the intro's timings. */
function bezier(x1, y1, x2, y2) {
  const cx = 3 * x1;
  const bx = 3 * (x2 - x1) - cx;
  const ax = 1 - cx - bx;
  const cy = 3 * y1;
  const by = 3 * (y2 - y1) - cy;
  const ay = 1 - cy - by;
  const xAt = (t) => ((ax * t + bx) * t + cx) * t;
  return (x) => {
    if (x <= 0) return 0;
    if (x >= 1) return 1;
    let t = x;
    for (let i = 0; i < 8; i++) {
      const slope = (3 * ax * t + 2 * bx) * t + cx;
      if (Math.abs(slope) < 1e-6) break;
      t -= (xAt(t) - x) / slope;
    }
    return ((ay * t + by) * t + cy) * t;
  };
}

const EASE = {
  out: bezier(0.22, 1, 0.36, 1),
  in: bezier(0.5, 0, 0.75, 0),
  inOut: bezier(0.4, 0, 0.2, 1),
  fade: (t) => 1 - (1 - t) ** 3,
  line: (t) => t,
};

/** Plays keyframes on an element, quietly doing nothing where it cannot. */
function play(element, frames, options) {
  if (!element || typeof element.animate !== 'function') return null;
  try {
    return element.animate(frames, options);
  } catch {
    return null;
  }
}

/* ── The glass ────────────────────────────────────────────────────────── */

const isLight = () => {
  const chosen = root.getAttribute('data-theme');
  return chosen ? chosen === 'light' : !systemDark.matches;
};

let glass = null;
if (params.get('glass') !== 'off') {
  glass = createGlass($('glass'), {
    light: isLight(),
    quiet: moreContrast.matches,
    still: still(),
    hold: params.get('glass') === 'hold',
    onOff: () => root.classList.add('no-glass'),
  });
}
if (!glass) root.classList.add('no-glass');

if (glass) {
  reducedMotion.addEventListener('change', () => glass.setStill(still()));
  moreContrast.addEventListener('change', () => glass.setQuiet(moreContrast.matches));
  systemDark.addEventListener('change', () => glass.setLight(isLight()));
}

/* ── Capsules: the give, and the light from the fingertip ─────────────── */

// The approved clip's numbers (TapBloom): the light rises over 140 ms and drains with a
// 260 ms time constant, while its edge grows from the fingertip across the button in 500 ms.
const BLOOM = { rise: 140, decay: 260, grow: 500, from: 30, reach: 417, aspect: 0.9 };
const lastPress = new WeakMap();

function bloomAt(button, x, y) {
  let light = button.querySelector('.capsule__bloom');
  if (!light) {
    const clip = document.createElement('span');
    clip.className = 'capsule__clip';
    light = document.createElement('span');
    light.className = 'capsule__bloom';
    clip.append(light);
    button.prepend(clip);
  }
  const reach = light.offsetWidth / 2;
  if (!reach) return;
  for (const running of light.getAnimations ? light.getAnimations() : []) running.cancel();
  const at = `translate(${(x - reach).toFixed(1)}px, ${(y - reach).toFixed(1)}px)`;
  if (still()) {
    // Reduce Motion: no growing light, a short even fade.
    play(light, [
      { opacity: 0, transform: `${at} scale(1, ${BLOOM.aspect})` },
      { opacity: 0.75, offset: 90 / 330, transform: `${at} scale(1, ${BLOOM.aspect})` },
      { opacity: 0, transform: `${at} scale(1, ${BLOOM.aspect})` },
    ], { duration: 330 });
    return;
  }
  const end = BLOOM.rise + BLOOM.decay * 5.5;
  const frames = [];
  for (let t = 0; t <= end; t += 35) {
    const opacity = t < BLOOM.rise ? t / BLOOM.rise : Math.exp(-(t - BLOOM.rise) / BLOOM.decay);
    const scale = (BLOOM.from + Math.min(1, t / BLOOM.grow) * (BLOOM.reach - BLOOM.from)) / BLOOM.reach;
    frames.push({ offset: t / end, opacity, transform: `${at} scale(${scale.toFixed(4)}, ${(scale * BLOOM.aspect).toFixed(4)})` });
  }
  frames.push({ offset: 1, opacity: 0, transform: `${at} scale(1, ${BLOOM.aspect})` });
  play(light, frames, { duration: end });
}

document.addEventListener('pointerdown', (event) => {
  const button = event.target instanceof Element ? event.target.closest('.capsule, .pbtn, .today__capsule') : null;
  if (!button || button.disabled) return;
  const box = button.getBoundingClientRect();
  const x = clamp(event.clientX - box.left, 0, box.width);
  const y = clamp(event.clientY - box.top, 0, box.height);
  lastPress.set(button, { clientX: event.clientX, clientY: event.clientY, at: performance.now() });
  button.classList.add('is-down');
  bloomAt(button, x, y);
  const up = (ended) => {
    button.classList.remove('is-down');
    window.removeEventListener('pointerup', up, true);
    window.removeEventListener('pointercancel', up, true);
    button.removeEventListener('pointerleave', up);
    // A touch that turned into a scroll: the light goes out quickly instead of playing on.
    if (ended && ended.type === 'pointercancel') {
      const light = button.querySelector('.capsule__bloom');
      if (light && light.getAnimations) for (const running of light.getAnimations()) running.cancel();
    }
  };
  window.addEventListener('pointerup', up, true);
  window.addEventListener('pointercancel', up, true);
  button.addEventListener('pointerleave', up);
});

/** Where a capsule was last pressed, in the window: the fingertip, or its middle from a keyboard. */
function pressPoint(button) {
  const press = lastPress.get(button);
  if (press && performance.now() - press.at < 1200) return press;
  const box = button.getBoundingClientRect();
  const point = { clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 };
  bloomAt(button, box.width / 2, box.height / 2);
  return point;
}

/** A workout press: the glass behind the page sends its warm wave up from the fingertip. */
function effort(button) {
  const point = pressPoint(button);
  if (glass) glass.wave(point.clientX, point.clientY);
}

/* ── Figures that roll ────────────────────────────────────────────────── */

/**
 * Text whose digits roll when it changes, the way iOS's own figures do: each
 * changed digit slides out and the new one in, up when the number grows and
 * down when it shrinks. Reduce Motion swaps the roll for a plain change.
 */
class Roll {
  /** `spoken: false` where the element says its own value (a spinbutton). */
  constructor(element, { spoken = true } = {}) {
    this.element = element;
    this.spoken = spoken;
    this.text = element.textContent || '';
    element.classList.add('roll');
    this.write(this.text);
  }

  write(text) {
    this.element.textContent = '';
    if (this.spoken) {
      // Read whole, once; the digits that roll are for the eye.
      const said = document.createElement('span');
      said.className = 'visually-hidden';
      said.textContent = text;
      this.element.append(said);
    }
    this.cells = [...text].map((char) => {
      const cell = document.createElement('span');
      cell.className = 'roll__cell';
      cell.setAttribute('aria-hidden', 'true');
      const face = document.createElement('span');
      face.className = 'roll__face';
      face.textContent = char;
      cell.append(face);
      this.element.append(cell);
      return cell;
    });
  }

  set(text) {
    if (text === this.text) return;
    const before = this.text;
    this.text = text;
    if (still() || !this.element.isConnected) {
      this.write(text);
      return;
    }
    const digits = (value) => Number(value.replace(/[^0-9]/g, '')) || 0;
    const down = digits(text) < digits(before);
    const widthBefore = this.element.getBoundingClientRect().width;
    const old = [...before];
    const sameLength = old.length === text.length;
    this.write(text);
    const shift = down ? -0.42 : 0.42;
    const easing = springEasing('roll', 'cubic-bezier(0.22, 1, 0.36, 1)');
    const duration = canLinear ? motion.roll.ms : 420;
    this.cells.forEach((cell, index) => {
      const was = sameLength ? old[index] : null;
      const face = cell.firstElementChild;
      if (was === face.textContent) return;
      play(face, [{ transform: `translateY(${shift}em)`, opacity: 0 }, { transform: 'none', opacity: 1 }], { duration, easing });
      if (was === null) return;
      const ghost = document.createElement('span');
      ghost.className = 'roll__ghost';
      ghost.textContent = was;
      cell.append(ghost);
      const leaving = play(ghost, [{ transform: 'none', opacity: 1 }, { transform: `translateY(${-shift}em)`, opacity: 0 }], { duration: duration * 0.7, easing: 'ease-out', fill: 'forwards' });
      if (leaving) leaving.finished.then(() => ghost.remove(), () => ghost.remove());
      else ghost.remove();
    });
    // The figure's own width follows on the same spring, so what stands beside it keeps to its edge.
    const widthAfter = this.element.getBoundingClientRect().width;
    if (Math.abs(widthAfter - widthBefore) > 0.5) {
      play(this.element, [{ width: `${widthBefore}px` }, { width: `${widthAfter}px` }], { duration, easing });
    }
  }
}

const rollOf = (id) => {
  const element = $(id);
  return element ? new Roll(element) : null;
};

/* ── The set tally ────────────────────────────────────────────────────── */

const DRAW = { start: 350, step: 45, span: 700 };

/** Sets a tally's strokes to the sets logged, the next one standing taller in the live red. */
function showTally(element, marks, current) {
  if (!element) return;
  const strokes = [...element.querySelectorAll('.stroke')];
  strokes.forEach((stroke, index) => {
    stroke.classList.toggle('is-logged', Boolean(marks[index]));
    stroke.classList.toggle('is-next', index === current);
  });
  [...element.querySelectorAll('.tally__group')].forEach((group, at) => {
    const five = marks.slice(at * 5, at * 5 + 5);
    group.classList.toggle('is-closed', five.length === 5 && five.every(Boolean));
  });
  const done = marks.filter(Boolean).length;
  element.setAttribute('aria-label', `${done} of ${marks.length} sets ${element.classList.contains('tally--tall') ? 'logged' : 'done'}`);
}

/** Builds a tally's strokes in fives, each five with its diagonal. */
function buildTally(element, count) {
  element.textContent = '';
  for (let start = 0; start < count; start += 5) {
    const group = document.createElement('span');
    group.className = 'tally__group';
    for (let i = start; i < Math.min(count, start + 5); i++) {
      const stroke = document.createElement('i');
      stroke.className = 'stroke';
      group.append(stroke);
    }
    const strike = document.createElement('i');
    strike.className = 'strike';
    group.append(strike);
    element.append(group);
  }
}

/** Draws a tally in stroke by stroke as it appears, each five's diagonal after its fifth. */
function drawTally(element, delay = DRAW.start) {
  if (!element || still()) return;
  const strokes = [...element.querySelectorAll('.stroke')];
  const step = Math.min(DRAW.step, DRAW.span / Math.max(1, strokes.length));
  const turn = element.classList.contains('tally--tall') ? -32.9 : -25.2;
  const easing = springEasing('draw', 'cubic-bezier(0.22, 1, 0.36, 1)');
  const duration = canLinear ? motion.draw.ms : 380;
  strokes.forEach((stroke, index) => {
    play(stroke, [{ transform: 'scaleY(0)' }, { transform: 'scaleY(1)' }], { duration, easing, delay: delay + index * step, fill: 'backwards' });
  });
  [...element.querySelectorAll('.tally__group')].forEach((group, at) => {
    if (!group.classList.contains('is-closed')) return;
    play(group.querySelector('.strike'), [
      { transform: `rotate(${turn}deg) scaleX(0)`, opacity: 0 },
      { transform: `rotate(${turn}deg) scaleX(1)`, opacity: 1 },
    ], { duration, easing, delay: delay + (at * 5 + 5) * step, fill: 'backwards' });
  });
}

/* ── Rows that come and go ────────────────────────────────────────────── */

function rowEnters(row) {
  if (still()) return;
  const height = row.getBoundingClientRect().height;
  row.classList.add('is-entering');
  const opening = play(row, [
    { height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', opacity: 0, borderTopColor: 'transparent' },
    { height: `${height}px`, minHeight: '0px', opacity: 1 },
  ], { duration: 280, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  const settle = () => row.classList.remove('is-entering');
  if (opening) opening.finished.then(settle, settle);
  else settle();
}

/** A removed row slides off to the left, as after a swipe, and the rows below close up. */
function rowLeaves(row) {
  if (still() || !row.isConnected) {
    row.remove();
    return;
  }
  const height = row.getBoundingClientRect().height;
  row.classList.add('is-leaving');
  const sliding = play(row, [
    { transform: 'none', opacity: 1, height: `${height}px`, minHeight: '0px' },
    { transform: 'translateX(-28px)', opacity: 0, height: `${height}px`, minHeight: '0px', offset: 0.5 },
    { transform: 'translateX(-28px)', opacity: 0, height: '0px', minHeight: '0px', paddingTop: '0px', paddingBottom: '0px', borderTopColor: 'transparent' },
  ], { duration: 440, easing: 'ease-out', fill: 'forwards' });
  if (sliding) sliding.finished.then(() => row.remove(), () => row.remove());
  else row.remove();
}

function makeRow({ id, title, detail, value }) {
  const row = document.createElement('li');
  row.className = 'row';
  if (id) row.dataset.entry = id;
  const text = document.createElement('div');
  text.className = 'row__text';
  const name = document.createElement('p');
  name.className = 'row__title';
  name.textContent = title;
  const line = document.createElement('p');
  line.className = 'row__detail';
  line.textContent = detail;
  text.append(name, line);
  row.append(text);
  if (value !== undefined) {
    const figure = document.createElement('span');
    figure.className = 'row__value';
    figure.textContent = value;
    row.append(figure);
  }
  return row;
}

/** Swaps an element's words with a short fade, as a line that changes in place. */
function swapText(element, write) {
  if (!element) return;
  if (still()) {
    write();
    return;
  }
  const out = play(element, [{ opacity: 1 }, { opacity: 0 }], { duration: 110, fill: 'forwards' });
  const change = () => {
    write();
    if (out) out.cancel();
    play(element, [{ opacity: 0, transform: 'translateY(3px)' }, { opacity: 1, transform: 'none' }], { duration: 240, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  };
  if (out) out.finished.then(change, change);
  else change();
}

/* ── The hero's iPhone: Today, kept in step with the page ─────────────── */

// The phone in the hero shows the app's Today (native/src/app/(tabs)/today): the live session
// as its card holds it, the day's food, the week. It reads the same sample day and the same
// sample session as the parts below, so a set logged or a food added there shows here too, as
// it would on the phone in your hand. Only words, classes and custom properties are written
// to it; how it comes up, leans and breathes is the stylesheet's.
const quietRoll = (id) => {
  const element = $(id);
  return element ? new Roll(element, { spoken: false }) : null;
};
const phone = {
  box: $('phone'),
  tilt: $('phone-tilt'),
  time: $('phone-time'),
  date: $('phone-date'),
  island: $('island'),
  islandClock: $('island-clock'),
  live: $('phone-live'),
  clock: $('phone-clock'),
  length: $('phone-length'),
  tally: $('phone-tally'),
  name: $('phone-name'),
  line: $('phone-line'),
  action: $('phone-action'),
  actionLabel: $('phone-action-label'),
  open: $('phone-open'),
  openTrain: $('phone-open-train'),
  addFood: $('phone-add-food'),
  openFuel: $('phone-open-fuel'),
  openYou: $('phone-open-you'),
  week: quietRoll('phone-week'),
  fuel: {
    eaten: quietRoll('phone-kcal'),
    target: quietRoll('phone-kcal-target'),
    protein: quietRoll('phone-protein'),
    kcalTrack: $('phone-kcal-track'),
    proteinTrack: $('phone-protein-track'),
  },
};

/** Writes words only when they change, so a clock that has not moved repaints nothing. */
function put(element, text) {
  if (element && element.textContent !== text) element.textContent = text;
}

/** "9:41", as the status bar shows the time. */
const statusTime = (date) => timeOf.formatToParts(date).filter((part) => part.type === 'hour' || part.type === 'minute').map((part) => part.value).join(':');

// How the phone comes up, in ms from the moment it starts to rise: when its tally starts to
// draw in and when its lines start to fill. And how long the next set's stroke breathes once
// woken (the stylesheet counts the same time out in breaths): then it rests, as the glass
// behind the page does, and the phone's clocks alone keep the time.
const PHONE = { draw: 480, fill: 700, awake: 45000 };
// The most a pointer leans it, in degrees.
const LEAN = { x: 2.2, y: 3 };
let phoneUp = false;
let phoneWoke = 0;
// The minute the status bar last showed, so its time is worked out once a minute.
let phoneMinute = -1;

/**
 * The next set's stroke starts to breathe, for as long as the stylesheet gives it. A set
 * logged starts the new next stroke breathing by itself; this is for the phone coming up, and
 * for a pointer coming back to a phone that has gone to rest. Nothing about a scroll wakes it
 * or rests it: where the page is makes no difference to what the phone is doing.
 */
function wakePhone() {
  if (!phone.box || !phoneUp || still()) return;
  phoneWoke = performance.now();
  phone.box.classList.remove('is-awake');
  void phone.box.offsetWidth;
  phone.box.classList.add('is-awake');
}

/**
 * The phone comes up, once, as the page does: the stylesheet raises it into place, its tally
 * is drawn in stroke by stroke and its lines fill to the day's figures. After that it is part
 * of the page: nothing here moves it again, least of all a scroll.
 */
function raisePhone() {
  if (phoneUp || !phone.box) return;
  phoneUp = true;
  if (still()) {
    phone.box.classList.add('is-up', 'is-drawn');
    return;
  }
  // It is laid out lowered first, so the rise is seen from its start.
  void phone.box.offsetWidth;
  phone.box.classList.add('is-up');
  drawTally(phone.tally, PHONE.draw);
  window.setTimeout(() => phone.box.classList.add('is-drawn'), PHONE.fill);
  wakePhone();
}

/** The phone stands straight again, and the light on its band goes back to where it rests. */
function level() {
  if (!phone.tilt) return;
  for (const name of ['--tilt-x', '--tilt-y', '--light-x', '--light-y']) phone.tilt.style.removeProperty(name);
}

reducedMotion.addEventListener('change', () => {
  if (still()) level();
});

// Under a mouse the phone leans a few degrees toward the pointer, and the glints on its band
// move with it. This only says where the pointer is, as custom properties; the stylesheet eases
// the phone there, and only where a pointer can hover. A finger and a scroll never lean it.
const heroPart = $('hero');
const heroStage = $('hero-stage');
if (heroPart && heroStage && phone.tilt) {
  heroPart.addEventListener('pointermove', (event) => {
    if (event.pointerType !== 'mouse' || !finePointer.matches || still()) return;
    const box = heroStage.getBoundingClientRect();
    const x = clamp((event.clientX - (box.left + box.width / 2)) / (window.innerWidth * 0.42), -1, 1);
    const y = clamp((event.clientY - (box.top + box.height / 2)) / (window.innerHeight * 0.5), -1, 1);
    // Steady the screen flat while the pointer interacts inside the iPhone; lean on the surrounding hero.
    const overPhone = Boolean(phone.box && event.target instanceof Element && phone.box.contains(event.target));
    const leanX = overPhone ? 0 : -y * LEAN.x;
    const leanY = overPhone ? 0 : x * LEAN.y;
    phone.tilt.style.setProperty('--tilt-x', `${leanX.toFixed(2)}deg`);
    phone.tilt.style.setProperty('--tilt-y', `${leanY.toFixed(2)}deg`);
    phone.tilt.style.setProperty('--light-x', x.toFixed(3));
    phone.tilt.style.setProperty('--light-y', y.toFixed(3));
  }, { passive: true });
  // A pointer back on a phone that has gone to rest wakes it.
  heroPart.addEventListener('pointerenter', (event) => {
    if (event.pointerType === 'mouse' && performance.now() - phoneWoke > PHONE.awake) wakePhone();
  });
  heroPart.addEventListener('pointerleave', level);
  window.addEventListener('blur', level);
}

/* ── The sample day: one log, read by every part of the page ──────────── */

const today = new Date();
const todayKey = dayKey(today);

/** A time earlier today, as a diary row shows it. */
const earlier = (hours, minutes) => timeOf.format(new Date(today.getFullYear(), today.getMonth(), today.getDate(), hours, minutes));

const FOODS = {
  oats: { name: 'Overnight oats with berries', amount: '1 serving', kcal: 420, protein: 27, carbs: 56, fat: 10 },
  whey: { name: 'Whey Protein', amount: '1 scoop', kcal: 120, protein: 24, carbs: 3, fat: 2 },
  barcode: { name: 'Greek yogurt', amount: '170 g', kcal: 150, protein: 17, carbs: 9, fat: 4 },
  photo: { name: 'Salmon, rice and greens', amount: '1 serving', kcal: 610, protein: 42, carbs: 58, fat: 21, source: 'Estimate' },
  describe: { name: 'Two eggs on toast', amount: '1 serving', kcal: 310, protein: 19, carbs: 26, fat: 14, source: 'Estimate' },
  search: { name: 'Banana', amount: '1 medium', kcal: 105, protein: 1, carbs: 27, fat: 0 },
  manual: { name: 'Protein bar', amount: '1 bar', kcal: 210, protein: 20, carbs: 22, fat: 7 },
  lunch: { name: 'Chicken & rice bowl', amount: '1 serving', kcal: 560, protein: 48, carbs: 62, fat: 13 },
};

const day = {
  // This week's target, after Monday's raise; Undo puts last week's back.
  target: { kcal: 2650, protein: 180, carbs: 315, fat: 74 },
  before: { kcal: 2550, protein: 180, carbs: 290, fat: 74 },
  undone: false,
  entries: [
    { id: 'whey', food: FOODS.whey, time: earlier(10, 30) },
    { id: 'oats', food: FOODS.oats, time: earlier(8, 12) },
  ],
  weighIns: 7,
};

const dayTarget = () => (day.undone ? day.before : day.target);
const dayTotals = () => day.entries.reduce((sum, entry) => ({
  kcal: sum.kcal + entry.food.kcal,
  protein: sum.protein + entry.food.protein,
  carbs: sum.carbs + entry.food.carbs,
  fat: sum.fat + entry.food.fat,
}), { kcal: 0, protein: 0, carbs: 0, fat: 0 });

const fuel = {
  eaten: rollOf('kcal-eaten'),
  target: rollOf('kcal-target'),
  protein: rollOf('protein-eaten'),
  kcalTrack: $('kcal-track'),
  proteinTrack: $('protein-track'),
  rows: $('food-rows'),
};

const pbar = {
  box: $('pbar'),
  live: $('pbar-live'),
  tabs: [...document.querySelectorAll('[data-ptab]')],
  views: {
    today: $('phone-view-today'),
    train: $('phone-view-train'),
    fuel: $('phone-view-fuel'),
    you: $('phone-view-you'),
  },
};

const pf = {
  eaten: quietRoll('pf-kcal'),
  target: quietRoll('pf-kcal-target'),
  protein: quietRoll('pf-protein'),
  kcalTrack: $('pf-kcal-track'),
  proteinTrack: $('pf-protein-track'),
  macros: $('pf-macros'),
  methods: $('pf-methods'),
  rows: $('pf-rows'),
  count: $('pf-count'),
  more: $('pf-more'),
  changeTitle: $('pf-change-title'),
  changeLine: $('pf-change-line'),
  changeUndo: $('pf-change-undo'),
};

const py = {
  week: quietRoll('py-week'),
  bars: $('py-bars'),
  weight: $('py-weight'),
  trend: $('py-trend'),
  status: $('py-status'),
  asks: $('py-asks'),
  rows: $('py-rows'),
};

function renderPhoneFoodRows() {
  if (!pf.rows) return;
  pf.rows.textContent = '';
  const shown = day.entries.slice(0, 4);
  for (const entry of shown) {
    const li = document.createElement('li');
    li.className = 'prow';
    li.dataset.entry = entry.id;
    const text = document.createElement('div');
    text.className = 'prow__text';
    const title = document.createElement('div');
    title.className = 'prow__title';
    title.textContent = entry.food.name;
    const detail = document.createElement('div');
    detail.className = 'prow__detail';
    detail.textContent = `${entry.food.protein} g protein · ${entry.time}`;
    text.append(title, detail);
    const val = document.createElement('span');
    val.className = 'prow__val';
    val.textContent = whole(entry.food.kcal);
    const del = document.createElement('button');
    del.type = 'button';
    del.className = 'prow__del';
    del.dataset.removeEntry = entry.id;
    del.setAttribute('aria-label', `Remove ${entry.food.name}`);
    del.textContent = '×';
    li.append(text, val, del);
    pf.rows.append(li);
  }
  const total = day.entries.length;
  put(pf.count, `${total} ${total === 1 ? 'item' : 'items'}`);
  if (pf.more) {
    const extra = total - shown.length;
    pf.more.hidden = extra <= 0;
    if (extra > 0) put(pf.more, `+ ${extra} more logged today`);
  }
}

function syncMethodChips() {
  const logged = new Set(day.entries.map((entry) => entry.id));
  for (const container of [$('methods'), pf.methods]) {
    if (!container) continue;
    for (const chip of container.querySelectorAll('[data-method]')) {
      chip.setAttribute('aria-pressed', logged.has(chip.dataset.method) ? 'true' : 'false');
    }
  }
}

/** The day's figures, as Today's Fuel block shows them: eaten, of the target, the line filling toward it. Fuel's own block and the phone's Today and Fuel both show them. */
function showDay() {
  const totals = dayTotals();
  const target = dayTarget();
  for (const view of [fuel, phone.fuel, pf]) {
    if (view.eaten) view.eaten.set(whole(totals.kcal));
    if (view.target) view.target.set(whole(target.kcal));
    if (view.protein) view.protein.set(whole(totals.protein));
    if (view.kcalTrack) view.kcalTrack.style.setProperty('--p', String(clamp(totals.kcal / target.kcal, 0, 1)));
    if (view.proteinTrack) view.proteinTrack.style.setProperty('--p', String(clamp(totals.protein / target.protein, 0, 1)));
  }
  put(pf.macros, `Carbs ${whole(totals.carbs)} g · Fat ${whole(totals.fat)} g`);
  renderPhoneFoodRows();
  syncMethodChips();
}

const entryDetail = (entry) => [entry.food.amount, `${entry.food.protein} g protein`, entry.time, entry.food.source].filter(Boolean).join(' · ');

function addEntry(id, food) {
  if (day.entries.some((entry) => entry.id === id)) return null;
  const entry = { id, food, time: timeOf.format(new Date()) };
  day.entries.unshift(entry);
  if (fuel.rows) {
    const row = makeRow({ id, title: food.name, detail: entryDetail(entry), value: whole(food.kcal) });
    fuel.rows.prepend(row);
    rowEnters(row);
  }
  showDay();
  return entry;
}

function removeEntry(id) {
  const at = day.entries.findIndex((entry) => entry.id === id);
  if (at < 0) return;
  day.entries.splice(at, 1);
  const row = fuel.rows ? fuel.rows.querySelector(`[data-entry="${id}"]`) : null;
  if (row) rowLeaves(row);
  if (id === 'lunch') {
    for (const chip of document.querySelectorAll('[data-ask="lunch"]')) chip.disabled = false;
  }
  showDay();
}

function toggleMethod(method) {
  const food = FOODS[method];
  if (!food) return;
  if (day.entries.some((entry) => entry.id === method)) {
    removeEntry(method);
    announce(`${food.name} removed`);
  } else {
    addEntry(method, food);
    announce(`${food.name} logged, ${whole(food.kcal)} kcal`);
  }
}

// The static rows carry a fixed morning; give them this machine's own clock format.
if (fuel.rows) {
  for (const entry of day.entries) {
    const line = fuel.rows.querySelector(`[data-entry="${entry.id}"] .row__detail`);
    if (line) line.textContent = entryDetail(entry);
  }
}
showDay();

// Five ways to log, as Log food offers them. Each logs its sample; again takes it back.
const methods = $('methods');
if (methods) {
  methods.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('.chip') : null;
    if (chip) toggleMethod(chip.dataset.method);
  });
}
if (pf.methods) {
  pf.methods.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('.pchip') : null;
    if (chip) toggleMethod(chip.dataset.method);
  });
}
if (pf.rows) {
  pf.rows.addEventListener('click', (event) => {
    const btn = event.target instanceof Element ? event.target.closest('[data-remove-entry]') : null;
    if (!btn) return;
    const id = btn.dataset.removeEntry;
    const entry = day.entries.find((each) => each.id === id);
    if (!entry) return;
    removeEntry(id);
    announce(`${entry.food.name} removed`);
  });
}

/* ── Monday's update: what moved, why, and Undo ───────────────────────── */

const change = { title: $('change-title'), line: $('change-line'), undo: $('change-undo') };
function undoMonday() {
  if (day.undone) return;
  day.undone = true;
  // The app's own words once undone (describeTargetChange).
  swapText(change.title, () => {
    change.title.textContent = 'Change undone';
  });
  swapText(change.line, () => {
    change.line.textContent = 'Your previous target stays until next Monday’s update.';
  });
  swapText(pf.changeTitle, () => {
    pf.changeTitle.textContent = 'Change undone';
  });
  swapText(pf.changeLine, () => {
    pf.changeLine.textContent = 'Previous target kept until Monday.';
  });
  for (const btn of [change.undo, pf.changeUndo]) {
    if (!btn) continue;
    const leaving = play(btn, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.9)' }], { duration: 180, fill: 'forwards' });
    const hide = () => {
      btn.hidden = true;
    };
    if (leaving) leaving.finished.then(hide, hide);
    else hide();
  }
  showDay();
  announce('Change undone. Your previous target stays until next Monday’s update.');
}
change.undo?.addEventListener('click', undoMonday);
pf.changeUndo?.addEventListener('click', undoMonday);

/* ── Body weight: the smoothed line, each weigh-in a dot ──────────────── */

const trend = { figure: $('trend'), plot: $('trend-plot'), read: $('trend-read') };
const SVG = 'http://www.w3.org/2000/svg';

/** Three weeks of sample weigh-ins around a line rising about 0.2 lb a week, today last. */
function sampleWeights() {
  let seed = 19;
  const random = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const days = [];
  const skipped = new Set([3, 9, 10, 16]);
  let line = 180.42;
  for (let i = 0; i < 22; i++) {
    const date = new Date(today.getFullYear(), today.getMonth(), today.getDate() - (21 - i));
    // A smoothed trend moves slowly: a steady climb with a slight sway, never a day's jump.
    line = 180.42 + (0.2 / 7) * (i + 1) + 0.045 * Math.sin(i / 3.1);
    const observed = i === 21 || skipped.has(i) ? null : Math.round((line + (random() - 0.5) * 0.9) * 10) / 10;
    days.push({ date, line, observed });
  }
  return days;
}

const weights = sampleWeights();
let trendActive = null;
let trendDrawn = false;

function el(name, attributes) {
  const node = document.createElementNS(SVG, name);
  for (const [key, value] of Object.entries(attributes)) node.setAttribute(key, String(value));
  return node;
}

function drawTrend(animate) {
  if (!trend.plot) return;
  const width = trend.plot.clientWidth;
  const height = trend.plot.clientHeight;
  if (width < 20 || height < 20) return;
  trend.plot.setAttribute('viewBox', `0 0 ${width} ${height}`);
  trend.plot.textContent = '';
  const padX = 6;
  // Room on the right for the one label: the line's latest value, beside its end.
  const padRight = 66;
  const padTop = 10;
  const padBottom = 8;
  const values = weights.flatMap((point) => (point.observed === null ? [point.line] : [point.line, point.observed]));
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (index) => padX + (index / (weights.length - 1)) * (width - padX - padRight);
  const y = (value) => padTop + (1 - (value - low) / (high - low || 1)) * (height - padTop - padBottom);
  trend.scale = { x, y, width, height, padX, padRight };

  const cross = el('line', { class: 'trend__cross', x1: 0, x2: 0, y1: 0, y2: height, visibility: 'hidden' });
  trend.plot.append(cross);
  trend.cross = cross;

  weights.forEach((point, index) => {
    if (point.observed === null) return;
    const dot = el('circle', { class: 'trend__dot', cx: x(index).toFixed(1), cy: y(point.observed).toFixed(1), r: 2 });
    trend.plot.append(dot);
    if (animate) play(dot, [{ opacity: 0 }, { opacity: 1 }], { duration: 260, delay: 120 + index * 22, fill: 'backwards' });
  });

  // The line runs smoothly through its days, as the app's does.
  const at = weights.map((point, index) => [x(index), y(point.line)]);
  let d = `M${at[0][0].toFixed(1)} ${at[0][1].toFixed(1)}`;
  for (let i = 1; i < at.length - 1; i++) {
    const midX = (at[i][0] + at[i + 1][0]) / 2;
    const midY = (at[i][1] + at[i + 1][1]) / 2;
    d += `Q${at[i][0].toFixed(1)} ${at[i][1].toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  d += `L${at[at.length - 1][0].toFixed(1)} ${at[at.length - 1][1].toFixed(1)}`;
  const path = el('path', { class: 'trend__line', d });
  trend.plot.append(path);
  if (animate && typeof path.getTotalLength === 'function') {
    const length = path.getTotalLength();
    path.setAttribute('stroke-dasharray', String(length));
    const drawing = play(path, [{ strokeDashoffset: length }, { strokeDashoffset: 0 }], { duration: 1100, delay: 180, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
    const settle = () => path.removeAttribute('stroke-dasharray');
    if (drawing) drawing.finished.then(settle, settle);
    else settle();
  }

  const last = weights[weights.length - 1];
  const end = el('circle', { class: 'trend__end', cx: x(weights.length - 1).toFixed(1), cy: y(last.line).toFixed(1), r: 4 });
  trend.plot.append(end);
  const label = el('text', { class: 'trend__label', x: (x(weights.length - 1) + 10).toFixed(1), y: (y(last.line) + 4).toFixed(1) });
  label.textContent = `${last.line.toFixed(1)} lb`;
  trend.plot.append(label);
  if (animate) {
    play(end, [{ opacity: 0 }, { opacity: 1 }], { duration: 240, delay: 1100, fill: 'backwards' });
    play(label, [{ opacity: 0 }, { opacity: 1 }], { duration: 320, delay: 1150, fill: 'backwards' });
  }

  const ring = el('circle', { class: 'trend__ring', cx: 0, cy: 0, r: 5, visibility: 'hidden' });
  trend.plot.append(ring);
  trend.ring = ring;
  if (trendActive !== null) readTrend(trendActive);
}

/** Reads one day: the rule finds it, the line above says it. No day read, the summary stands. */
function readTrend(index) {
  if (!trend.scale || !trend.read) return;
  trendActive = index;
  if (index === null) {
    trend.cross.setAttribute('visibility', 'hidden');
    trend.ring.setAttribute('visibility', 'hidden');
    trend.read.textContent = 'Body weight · last 3 weeks';
    return;
  }
  const point = weights[index];
  const { x, y } = trend.scale;
  trend.cross.setAttribute('x1', x(index).toFixed(1));
  trend.cross.setAttribute('x2', x(index).toFixed(1));
  trend.cross.setAttribute('visibility', 'visible');
  trend.ring.setAttribute('cx', x(index).toFixed(1));
  trend.ring.setAttribute('cy', y(point.observed === null ? point.line : point.observed).toFixed(1));
  trend.ring.setAttribute('visibility', 'visible');
  const when = index === weights.length - 1 ? 'Today' : shortDateOf.format(point.date);
  trend.read.textContent = point.observed === null
    ? `${when} · no weigh-in · trend ${point.line.toFixed(1)} lb`
    : `${when} · ${point.observed.toFixed(1)} lb · trend ${point.line.toFixed(1)}`;
}

if (trend.figure && trend.plot) {
  trend.figure.hidden = false;
  const nearest = (clientX) => {
    const box = trend.plot.getBoundingClientRect();
    const share = (clientX - box.left - trend.scale.padX) / (box.width - trend.scale.padX - trend.scale.padRight);
    return clamp(Math.round(share * (weights.length - 1)), 0, weights.length - 1);
  };
  trend.plot.addEventListener('pointermove', (event) => {
    if (trend.scale) readTrend(nearest(event.clientX));
  });
  trend.plot.addEventListener('pointerdown', (event) => {
    if (trend.scale) readTrend(nearest(event.clientX));
  });
  trend.plot.addEventListener('pointerleave', (event) => {
    if (event.pointerType === 'mouse') readTrend(null);
  });
  trend.plot.addEventListener('blur', () => readTrend(null));
  trend.plot.addEventListener('keydown', (event) => {
    if (!trend.scale) return;
    const at = trendActive === null ? weights.length - 1 : trendActive;
    if (event.key === 'ArrowLeft') readTrend(Math.max(0, at - 1));
    else if (event.key === 'ArrowRight') readTrend(Math.min(weights.length - 1, at + 1));
    else if (event.key === 'Home') readTrend(0);
    else if (event.key === 'End') readTrend(weights.length - 1);
    else if (event.key === 'Escape') readTrend(null);
    else return;
    event.preventDefault();
  });
  if ('ResizeObserver' in window) {
    let width = 0;
    new ResizeObserver(() => {
      const next = trend.plot.clientWidth;
      if (trendDrawn && Math.abs(next - width) > 1) drawTrend(false);
      width = next;
    }).observe(trend.plot);
  }
}

function drawPhoneTrend(animate) {
  if (!py.trend) return;
  const width = 377;
  const height = 76;
  py.trend.textContent = '';
  const padX = 8;
  const padRight = 10;
  const padTop = 10;
  const padBottom = 10;
  const values = weights.flatMap((point) => (point.observed === null ? [point.line] : [point.line, point.observed]));
  const low = Math.min(...values);
  const high = Math.max(...values);
  const x = (index) => padX + (index / (weights.length - 1)) * (width - padX - padRight);
  const y = (value) => padTop + (1 - (value - low) / (high - low || 1)) * (height - padTop - padBottom);
  weights.forEach((point, index) => {
    if (point.observed === null) return;
    const dot = el('circle', { class: 'trend__dot', cx: x(index).toFixed(1), cy: y(point.observed).toFixed(1), r: 2.4 });
    py.trend.append(dot);
    if (animate) play(dot, [{ opacity: 0 }, { opacity: 1 }], { duration: 220, delay: 80 + index * 16, fill: 'backwards' });
  });
  const at = weights.map((point, index) => [x(index), y(point.line)]);
  let d = `M${at[0][0].toFixed(1)} ${at[0][1].toFixed(1)}`;
  for (let i = 1; i < at.length - 1; i++) {
    const midX = (at[i][0] + at[i + 1][0]) / 2;
    const midY = (at[i][1] + at[i + 1][1]) / 2;
    d += `Q${at[i][0].toFixed(1)} ${at[i][1].toFixed(1)} ${midX.toFixed(1)} ${midY.toFixed(1)}`;
  }
  d += `L${at[at.length - 1][0].toFixed(1)} ${at[at.length - 1][1].toFixed(1)}`;
  const path = el('path', { class: 'trend__line', d });
  py.trend.append(path);
  if (animate && typeof path.getTotalLength === 'function') {
    const length = path.getTotalLength();
    path.setAttribute('stroke-dasharray', String(length));
    const drawing = play(path, [{ strokeDashoffset: length }, { strokeDashoffset: 0 }], { duration: 760, delay: 100, easing: 'cubic-bezier(0.22, 1, 0.36, 1)', fill: 'backwards' });
    const settle = () => path.removeAttribute('stroke-dasharray');
    if (drawing) drawing.finished.then(settle, settle);
    else settle();
  }
  const last = weights[weights.length - 1];
  const end = el('circle', { class: 'trend__end', cx: x(weights.length - 1).toFixed(1), cy: y(last.line).toFixed(1), r: 4.2 });
  py.trend.append(end);
  if (animate) play(end, [{ opacity: 0 }, { opacity: 1 }], { duration: 200, delay: 780, fill: 'backwards' });
  put(py.weight, `${last.line.toFixed(1)} lb`);
}

drawPhoneTrend(false);

/** A weigh-in for today lands on the chart: its dot, and the line's end moved a little toward it. Undone, both go back. */
const lineToday = weights[weights.length - 1].line;
function setTodayWeight(pounds) {
  const last = weights[weights.length - 1];
  last.observed = pounds;
  last.line = pounds === null ? lineToday : lineToday + (pounds - lineToday) * 0.1;
  if (trendDrawn) drawTrend(false);
  drawPhoneTrend(false);
}

/* ── Train: a live set ────────────────────────────────────────────────── */

// Upper A, part way through: two movements logged, the third on its second set. Each set's
// target is worked out as the app works it (double progression): one set a session gets one
// more rep than last time, the others match it. The last set's line opens "Target, or more".
const PLAN = [
  { name: 'Barbell Bench Press', range: '6–8 reps', rest: 150, sets: [[185, 8], [185, 8], [185, 7], [185, 6]].map((done) => ({ target: done, why: 'same as last time', done })) },
  { name: 'Barbell Row', range: '8–10 reps', rest: 150, sets: [[155, 10], [155, 10], [155, 9], [155, 8]].map((done) => ({ target: done, why: 'same as last time', done })) },
  {
    name: 'Incline Dumbbell Press',
    guide: '/how-to/incline-dumbbell-bench-press/',
    range: '8–12 reps',
    rest: 150,
    sets: [
      { target: [60, 11], why: 'same as last time', done: [60, 11] },
      { target: [60, 10], why: 'one more rep than last time' },
      { target: [60, 9], why: 'same as last time' },
      { target: [60, 8], why: 'same as last time' },
    ],
  },
];
const STARTED_AGO = 38 * 60 + 12;
const HITS_BEFORE = 8;
// The session after this one, and the sessions already done this week (a week starts on
// Monday; four are planned): what the phone's Today says under "Done" and beside "This week".
const NEXT_DAY = 'Lower A';
const WEEK_BEFORE = [3, 0, 1, 1, 2, 2, 3][today.getDay()];

const train = {
  head: document.querySelector('.session__head'),
  tally: $('tally'),
  clock: $('session-clock'),
  live: $('set-live'),
  end: $('set-end'),
  done: $('set-done'),
  name: $('set-name'),
  count: $('set-count'),
  range: $('set-range'),
  target: $('set-target'),
  targetWord: $('set-target-word'),
  targetWhy: $('set-target-why'),
  beat: $('set-beat'),
  beatMark: $('set-beat-mark'),
  beatText: $('set-beat-text'),
  weight: $('fig-weight'),
  reps: $('fig-reps'),
  capWeight: $('cap-weight'),
  capReps: $('cap-reps'),
  effort: $('effort'),
  keys: $('keys'),
  keyStep: $('key-step'),
  log: $('log-set'),
  finish: $('finish'),
  doneButton: $('done'),
};
const lock = {
  box: $('lock'),
  name: $('lock-name'),
  detail: $('lock-detail'),
  time: $('lock-time'),
  caption: $('lock-caption'),
  bar: $('lock-bar'),
  fill: $('lock-bar-fill'),
  controls: $('lock-controls'),
  more: $('rest-more'),
  endRest: $('rest-end'),
};
const pt = {
  head: $('pt-head'),
  clock: $('pt-clock'),
  tally: $('pt-tally'),
  status: $('pt-status'),
  meta: $('pt-meta'),
  metaSets: $('pt-meta-sets'),
  metaVol: $('pt-meta-vol'),
  rest: $('pt-rest'),
  restWord: $('pt-rest-word'),
  restTime: $('pt-rest-time'),
  restBtns: $('pt-rest-btns'),
  restMore: $('pt-rest-more'),
  restEnd: $('pt-rest-end'),
  restFill: $('pt-rest-fill'),
  live: $('pt-live-body'),
  end: $('pt-end'),
  done: $('pt-done'),
  name: $('pt-name'),
  count: $('pt-count'),
  range: $('pt-range'),
  target: $('pt-target'),
  targetWord: $('pt-target-word'),
  targetWhy: $('pt-target-why'),
  beat: $('pt-beat'),
  beatMark: $('pt-beat-mark'),
  beatText: $('pt-beat-text'),
  weight: quietRoll('pt-weight'),
  reps: quietRoll('pt-reps'),
  weightMinus: $('pt-weight-minus'),
  weightPlus: $('pt-weight-plus'),
  repsMinus: $('pt-reps-minus'),
  repsPlus: $('pt-reps-plus'),
  capWeight: $('pt-cap-weight'),
  capReps: $('pt-cap-reps'),
  effort: $('pt-effort'),
  log: $('pt-log'),
  finish: $('pt-finish'),
  doneLine: $('pt-done-line'),
  doneTally: $('pt-done-tally'),
  doneReward: $('pt-done-reward'),
  doneVolume: $('pt-done-volume'),
  doneTime: $('pt-done-time'),
  doneButton: $('pt-done-btn'),
};

const dock = { box: $('dock'), bar: $('dock-bar'), pick: $('dock-pick'), rest: $('dock-rest'), restText: $('dock-rest-text'), look: $('look') };

let session = null;
let draft = null;
let editing = null;
let rest = null;
let beatTimer = 0;
const figures = { weight: train.weight ? new Roll(train.weight, { spoken: false }) : null, reps: train.reps ? new Roll(train.reps, { spoken: false }) : null };

function newSession() {
  const sets = [];
  PLAN.forEach((movement) => {
    movement.sets.forEach((set, index) => {
      sets.push({ movement, number: index + 1, of: movement.sets.length, target: { weight: set.target[0], reps: set.target[1] }, why: set.why, done: set.done ? { weight: set.done[0], reps: set.done[1] } : null });
    });
  });
  return { started: Date.now() - STARTED_AGO * 1000, sets, hits: HITS_BEFORE, finished: null };
}

/* The movement's name opens its page in the how-to guide. Browsers mostly keep this page whole
   behind it; for one that doesn't, the workout is put by on the way out and picked up on the way back. */
const KEPT = 'hyper-sample-workout';

function keepSession() {
  try {
    window.sessionStorage.setItem(KEPT, JSON.stringify({ started: session.started, hits: session.hits, done: session.sets.map((set) => set.done), draft, rest }));
  } catch {
    // Private windows can refuse: the sample then starts over.
  }
}

function keptSession() {
  try {
    const kept = JSON.parse(window.sessionStorage.getItem(KEPT));
    window.sessionStorage.removeItem(KEPT);
    const entry = performance.getEntriesByType('navigation')[0];
    const back = entry?.type === 'back_forward' || document.referrer.startsWith(`${window.location.origin}/how-to/`);
    return back && Array.isArray(kept?.done) ? kept : null;
  } catch {
    return null;
  }
}

const currentSet = () => session.sets.find((set) => !set.done) || null;
const volume = () => session.sets.reduce((sum, set) => sum + (set.done ? set.done.weight * set.done.reps : 0), 0);
const doneCount = () => session.sets.filter((set) => set.done).length;

/** What the card says once a set is logged against its target; a missed target says nothing. */
function targetMoment(done, target) {
  const reaches = done.weight >= target.weight - 0.01 && done.reps >= target.reps;
  if (!reaches) {
    // A heavier set the estimate (Epley) puts level also reaches it.
    const level = (set) => set.weight * (1 + set.reps / 30);
    if (!(done.weight > target.weight + 0.01 && level(done) >= level(target) - 0.5)) return null;
  }
  const heavier = Math.round((done.weight - target.weight) * 100) / 100;
  if (heavier > 0.01 && done.reps >= target.reps) return `Beat target · +${heavier} lb`;
  const more = done.reps - target.reps;
  if (Math.abs(heavier) <= 0.01 && more > 0) return `Beat target · +${more} rep${more === 1 ? '' : 's'}`;
  return 'Target hit';
}

function showFigures() {
  const set = currentSet();
  if (!set || !draft) return;
  if (figures.weight) figures.weight.set(String(draft.weight));
  if (figures.reps) figures.reps.set(String(draft.reps));
  if (pt.weight) pt.weight.set(String(draft.weight));
  if (pt.reps) pt.reps.set(String(draft.reps));
  if (train.weight) {
    train.weight.setAttribute('aria-valuenow', String(draft.weight));
    train.weight.setAttribute('aria-valuetext', `${draft.weight} pounds`);
  }
  if (train.reps) {
    train.reps.setAttribute('aria-valuenow', String(draft.reps));
    train.reps.setAttribute('aria-valuetext', `${draft.reps} reps`);
  }
  // Under a figure edited away from it, the target. On a weight a tenth or more away the
  // target no longer applies, so nothing shows.
  const far = Math.abs(draft.weight - set.target.weight) >= 0.1 * Math.max(draft.weight, set.target.weight) && draft.weight !== set.target.weight;
  const weightCap = !far && draft.weight !== set.target.weight ? `target ${set.target.weight}` : '';
  const repsCap = !far && draft.reps !== set.target.reps ? `target ${set.target.reps}` : '';
  if (train.capWeight) train.capWeight.textContent = weightCap;
  if (train.capReps) train.capReps.textContent = repsCap;
  put(pt.capWeight, weightCap);
  put(pt.capReps, repsCap);
}

function showEffort() {
  const text = !draft || draft.rir === null ? 'Add RIR' : `RIR ${draft.rir >= 4 ? '4+' : draft.rir}`;
  const label = !draft || draft.rir === null ? 'Add reps in reserve' : draft.rir >= 4 ? '4 or more reps in reserve. Change' : `${draft.rir} ${draft.rir === 1 ? 'rep' : 'reps'} in reserve. Change`;
  for (const btn of [train.effort, pt.effort]) {
    if (!btn) continue;
    btn.textContent = text;
    btn.setAttribute('aria-label', label);
  }
}

function cycleRir() {
  if (!draft) return;
  const order = [2, 1, 0, 3, 4, null];
  draft.rir = order[(order.indexOf(draft.rir) + 1) % order.length];
  showEffort();
}

function showSet() {
  const set = currentSet();
  if (!set) return;
  draft = { weight: set.target.weight, reps: set.target.reps, rir: null };
  const targetWord = set.number === set.of ? 'Target, or more' : 'Target';
  const targetWhy = ` · ${set.why}`;
  if (train.name) {
    train.name.textContent = set.movement.name;
    if (set.movement.guide) train.name.setAttribute('href', set.movement.guide);
    else train.name.removeAttribute('href');
  }
  if (train.count) train.count.textContent = `Set ${set.number} of ${set.of}`;
  if (train.range) train.range.textContent = set.movement.range;
  if (train.targetWord) train.targetWord.textContent = targetWord;
  if (train.targetWhy) train.targetWhy.textContent = targetWhy;
  put(pt.name, set.movement.name);
  put(pt.count, `Set ${set.number} of ${set.of}`);
  put(pt.range, set.movement.range);
  put(pt.targetWord, targetWord);
  put(pt.targetWhy, targetWhy);
  showEffort();
  showFigures();
}

function showLock() {
  const set = currentSet();
  const done = doneCount();
  const total = session.sets.length;
  const load = volume();
  if (lock.name) lock.name.textContent = set ? set.movement.name : 'Upper A';
  if (lock.detail) lock.detail.textContent = [set ? `Set ${set.number}` : null, `${done} of ${total} sets`, load > 0 ? `${whole(load)} lb` : null].filter(Boolean).join(' · ');
}

/**
 * A line of the phone's card changing in place: a short fade, and nothing at all when the
 * words are the same. Two changes in quick succession (two sets logged at once) share one
 * fade, which writes whichever words were asked for last.
 */
const retitled = new WeakMap();
function retitle(element, text) {
  if (!element) return;
  const fading = retitled.has(element);
  if (!fading && element.textContent === text) return;
  retitled.set(element, text);
  if (fading) return;
  swapText(element, () => {
    element.textContent = retitled.get(element);
    retitled.delete(element);
  });
}

/**
 * The session on the phone's Today, in the app's own words. Live, it is Today's card
 * (SessionLabel): the tally, the movement up now, its set and target, Resume. With every set
 * logged the card says so and offers Finish. Saved, it is the day's record (FinishedCard): the
 * session's length where its clock was, the closed tally, "Done", what is next, and the week's
 * count one higher.
 */
function showPhoneSession() {
  if (!session) return;
  const saved = Boolean(session.finished);
  const done = doneCount();
  const total = session.sets.length;
  showTally(pt.tally, session.sets.map((each) => Boolean(each.done)), saved ? -1 : session.sets.findIndex((each) => !each.done));
  put(pt.metaSets, `${done} of ${total} sets`);
  put(pt.metaVol, `${whole(volume())} lb`);
  if (pbar.live) pbar.live.hidden = saved;
  const weekDone = WEEK_BEFORE + (saved ? 1 : 0);
  if (py.week) py.week.set(String(weekDone));
  if (py.bars) {
    [...py.bars.children].forEach((bar, index) => bar.classList.toggle('is-done', index < weekDone));
  }
}

function showToday() {
  if (!phone.box || !session) return;
  const set = currentSet();
  const saved = Boolean(session.finished);
  showTally(phone.tally, session.sets.map((each) => Boolean(each.done)), saved ? -1 : session.sets.findIndex((each) => !each.done));
  retitle(phone.name, saved ? 'Done' : set ? set.movement.name : 'All sets logged');
  retitle(phone.line, saved ? `Next: ${NEXT_DAY}` : set ? `Set ${set.number} of ${set.of} · target ${set.target.weight} lb × ${set.target.reps}` : 'Finish to save the session');
  if (phone.action) {
    put(phone.actionLabel || phone.action, set ? 'Resume' : 'Finish');
    phone.action.hidden = saved;
  }
  // A record opens the workout, and says so with a chevron where the button was.
  if (phone.open) phone.open.toggleAttribute('hidden', !saved);
  if (phone.live) phone.live.hidden = saved;
  if (phone.length) {
    phone.length.hidden = !saved;
    if (saved) {
      const minutes = Math.max(1, Math.round((session.finished - session.started) / 60000));
      put(phone.length, minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`);
    }
  }
  if (phone.week) phone.week.set(String(WEEK_BEFORE + (saved ? 1 : 0)));
  showPhoneSession();
}

function showSession() {
  showTally(train.tally, session.sets.map((set) => Boolean(set.done)), session.sets.findIndex((set) => !set.done));
  showLock();
  showToday();
}

/** For a moment after a log, in the target line's place: a mark and the words, in ink. */
function showBeat(text) {
  if (!train.beat || !train.target) return;
  window.clearTimeout(beatTimer);
  if (!text) {
    train.beat.hidden = true;
    train.target.style.opacity = '';
    if (pt.beat) pt.beat.hidden = true;
    if (pt.target) pt.target.hidden = false;
    return;
  }
  // A check for a target hit, an arrow for one beaten.
  const markPath = text === 'Target hit' ? 'M1.6 6.4l3 3 5.8-6.8' : 'M6 10.6V1.8M2.2 5.4L6 1.6l3.8 3.8';
  if (train.beatMark) train.beatMark.setAttribute('d', markPath);
  if (train.beatText) train.beatText.textContent = text;
  train.beat.hidden = false;
  train.target.style.opacity = '0';
  if (pt.beatMark) pt.beatMark.setAttribute('d', markPath);
  put(pt.beatText, text);
  if (pt.beat) pt.beat.hidden = false;
  if (pt.target) pt.target.hidden = true;
  if (!still()) {
    play(train.beat, [{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
    if (pt.beat) play(pt.beat, [{ opacity: 0 }, { opacity: 1 }], { duration: 180 });
  }
  beatTimer = window.setTimeout(() => {
    const back = () => {
      train.beat.hidden = true;
      train.target.style.opacity = '';
      if (pt.beat) pt.beat.hidden = true;
      if (pt.target) pt.target.hidden = false;
      if (!still()) {
        play(train.target, [{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
        if (pt.target) play(pt.target, [{ opacity: 0 }, { opacity: 1 }], { duration: 220 });
      }
    };
    const out = still() ? null : play(train.beat, [{ opacity: 1 }, { opacity: 0 }], { duration: 220 });
    if (out) out.finished.then(back, back);
    else back();
  }, 2600);
}

function stopEditing() {
  editing = null;
  if (train.weight) train.weight.classList.remove('is-editing');
  if (train.reps) train.reps.classList.remove('is-editing');
  if (train.keys) train.keys.hidden = true;
}

function edit(field) {
  editing = field;
  if (train.weight) train.weight.classList.toggle('is-editing', field === 'weight');
  if (train.reps) train.reps.classList.toggle('is-editing', field === 'reps');
  if (train.keys) train.keys.hidden = false;
  // The app's key bar steps a weight by 5 lb and reps by 1.
  if (train.keyStep) train.keyStep.textContent = field === 'weight' ? '5 lb' : '1';
}

function bump(field, direction) {
  if (!draft) return;
  const step = field === 'weight' ? 5 : 1;
  const most = field === 'weight' ? 995 : 99;
  draft[field] = clamp(draft[field] + step * direction, 0, most);
  showFigures();
}

function wireFigure(element, field) {
  if (!element) return;
  element.addEventListener('click', () => {
    if (editing === field) stopEditing();
    else edit(field);
  });
  element.addEventListener('keydown', (event) => {
    if (event.key === 'ArrowUp' || event.key === 'ArrowRight') bump(field, 1);
    else if (event.key === 'ArrowDown' || event.key === 'ArrowLeft') bump(field, -1);
    else if (event.key === 'Enter' || event.key === ' ') {
      if (editing === field) stopEditing();
      else edit(field);
    } else if (event.key === 'Escape') stopEditing();
    else return;
    event.preventDefault();
  });
}

/* Rest: it starts when a set saves, counts down on the Lock Screen's card and in the tab
   bar, and +30 s and End rest work where they are. */

function showRest() {
  const now = Date.now();
  const resting = Boolean(rest && rest.ends > now);
  const over = Boolean(rest && !resting && now - rest.ends < 4000);
  if (rest && !resting && !over) rest = null;
  if (lock.box) lock.box.classList.toggle('is-resting', resting || over);
  // The session's clock stops where the session did.
  const sessionTime = clock(((session.finished || now) - session.started) / 1000);
  if (train.clock) {
    train.clock.hidden = Boolean(session.finished);
    train.clock.textContent = sessionTime;
  }
  if (lock.time) {
    lock.time.hidden = false;
    lock.time.textContent = resting ? clock(Math.ceil((rest.ends - now) / 1000)) : over ? '0:00' : sessionTime;
  }
  if (lock.caption) lock.caption.textContent = resting ? 'rest' : over ? 'rest over' : session.finished ? 'saved' : 'in session';
  if (lock.bar) lock.bar.hidden = !resting;
  if (lock.controls) lock.controls.hidden = !resting;
  if (resting && lock.fill) lock.fill.style.setProperty('--p', String(clamp((rest.ends - now) / (rest.length * 1000), 0, 1)));
  if (dock.rest) {
    dock.rest.hidden = !resting;
    if (resting && dock.restText) dock.restText.textContent = `Rest ${clock(Math.ceil((rest.ends - now) / 1000))}`;
  }
  // The phone in the hero: Today's clock, Train's clock & rest bar, the status bar's time,
  // and the workout's Live Activity in the Dynamic Island.
  put(phone.clock, sessionTime);
  put(pt.clock, sessionTime);
  const islandText = resting ? clock(Math.ceil((rest.ends - now) / 1000)) : over ? '0:00' : sessionTime;
  put(phone.islandClock, resting ? clock(Math.ceil((rest.ends - now) / 1000)) : over ? '0:00' : sessionTime);
  if (pt.meta) pt.meta.hidden = resting || over;
  if (pt.rest) pt.rest.hidden = !(resting || over);
  if (resting || over) {
    put(pt.restWord, resting ? 'Rest' : 'Rest over');
    put(pt.restTime, islandText);
    if (pt.restBtns) pt.restBtns.hidden = !resting;
    if (pt.restFill) pt.restFill.style.setProperty('--p', resting ? String(clamp((rest.ends - now) / (rest.length * 1000), 0, 1)) : '0');
  }
  if (Math.floor(now / 60000) !== phoneMinute) {
    phoneMinute = Math.floor(now / 60000);
    put(phone.time, statusTime(new Date(now)));
  }
  if (phone.island) {
    phone.island.classList.toggle('is-resting', resting || over);
    phone.island.classList.toggle('is-idle', Boolean(session.finished));
  }
  if (rest && rest.said === false && !resting) {
    rest.said = true;
    announce('Rest over');
  }
  dockLayout();
}

function startRest(seconds) {
  rest = { ends: Date.now() + seconds * 1000, length: seconds, said: false };
  showRest();
}

function addRest30() {
  if (!rest) return;
  rest.ends += 30000;
  rest.length += 30;
  showRest();
  announce('30 seconds added');
}

function endRest() {
  rest = null;
  showRest();
  announce('Rest ended');
}

function logSet(button) {
  const set = currentSet();
  if (!set || !draft) return;
  stopEditing();
  effort(button);
  set.done = { weight: draft.weight, reps: draft.reps };
  const moment = targetMoment(set.done, set.target);
  if (moment) session.hits += 1;
  const spoken = [`Set ${set.number} of ${set.of} logged`];
  if (moment) spoken.push(moment.toLowerCase().replace(' · ', ', '));
  const next = currentSet();
  showSession();
  if (next) {
    if (next.movement !== set.movement) swapText(train.name, () => showSet());
    else showSet();
    showBeat(moment);
    startRest(set.movement.rest);
    spoken.push(`rest ${spokenClock(set.movement.rest)}`);
  } else {
    // Every set logged: what is left is to finish, as on Train.
    rest = null;
    showBeat(null);
    if (train.live) train.live.hidden = true;
    if (train.end) {
      train.end.hidden = false;
      if (!still()) play(train.end, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
    }
    if (pt.live) pt.live.hidden = true;
    if (pt.end) {
      pt.end.hidden = false;
      if (!still()) play(pt.end, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
    }
    showRest();
    spoken.push('all sets logged');
  }
  announce(spoken.join(', '));
}

function finishSession(button) {
  effort(button);
  session.finished = Date.now();
  const minutes = Math.max(1, Math.round((session.finished - session.started) / 60000));
  const startedAt = new Date(session.started);
  const doneLine = `Session complete · ${dateOf.format(startedAt)} · ${timeOf.format(startedAt)}`;
  const rewardText = `${session.hits} ${session.hits === 1 ? 'target' : 'targets'} hit`;
  const volText = `${whole(volume())} lb`;
  const durText = minutes >= 60 ? `${Math.floor(minutes / 60)} h ${minutes % 60} min` : `${minutes} min`;
  const line = $('done-line');
  if (line) line.textContent = doneLine;
  const tally = $('done-tally');
  if (tally) {
    buildTally(tally, session.sets.length);
    showTally(tally, session.sets.map(() => true), -1);
  }
  const reward = $('done-reward');
  if (reward) reward.textContent = rewardText;
  const load = $('done-volume');
  if (load) load.textContent = volText;
  const time = $('done-time');
  if (time) time.textContent = durText;
  if (train.end) train.end.hidden = true;
  if (train.tally) train.tally.hidden = true;
  if (train.head) train.head.hidden = true;
  if (train.done) {
    train.done.hidden = false;
    if (!still()) play(train.done, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
  }
  if (pt.doneLine) pt.doneLine.textContent = `Session complete · ${timeOf.format(startedAt)}`;
  if (pt.doneTally) {
    buildTally(pt.doneTally, session.sets.length);
    showTally(pt.doneTally, session.sets.map(() => true), -1);
  }
  put(pt.doneReward, rewardText);
  put(pt.doneVolume, volText);
  put(pt.doneTime, durText);
  if (pt.live) pt.live.hidden = true;
  if (pt.end) pt.end.hidden = true;
  if (pt.tally) pt.tally.hidden = true;
  if (pt.head) pt.head.hidden = true;
  if (pt.status) pt.status.hidden = true;
  if (pt.done) {
    pt.done.hidden = false;
    if (!still()) play(pt.done, [{ opacity: 0, transform: 'translateY(10px)' }, { opacity: 1, transform: 'none' }], { duration: 360, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
  }
  drawTally(tally, 220);
  drawTally(pt.doneTally, 220);
  showLock();
  showToday();
  showRest();
  announce(`Upper A. Session complete. ${session.hits} targets hit.`);
}

/** Done: the sample session starts over, part way through, as it was. */
function resetSession() {
  session = newSession();
  rest = null;
  if (train.done) train.done.hidden = true;
  if (train.end) train.end.hidden = true;
  if (train.tally) train.tally.hidden = false;
  if (train.head) train.head.hidden = false;
  if (train.live) {
    train.live.hidden = false;
    if (!still()) play(train.live, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
  }
  if (pt.done) pt.done.hidden = true;
  if (pt.end) pt.end.hidden = true;
  if (pt.head) pt.head.hidden = false;
  if (pt.tally) pt.tally.hidden = false;
  if (pt.status) pt.status.hidden = false;
  if (pt.live) {
    pt.live.hidden = false;
    if (!still()) play(pt.live, [{ opacity: 0, transform: 'translateY(8px)' }, { opacity: 1, transform: 'none' }], { duration: 320, easing: 'cubic-bezier(0.22, 0.8, 0.24, 1)' });
  }
  showBeat(null);
  showSession();
  showSet();
  showRest();
  drawTally(train.tally, 120);
  drawTally(pt.tally, 120);
}

if (train.tally && train.log) {
  session = newSession();
  const kept = keptSession();
  if (kept) {
    session.started = kept.started;
    session.hits = kept.hits;
    session.sets.forEach((set, index) => (set.done = kept.done[index] ?? null));
    rest = kept.rest;
  }
  showSession();
  showSet();
  if (kept?.draft) {
    draft = kept.draft;
    showFigures();
    showEffort();
  }
  train.name?.addEventListener('click', keepSession);
  wireFigure(train.weight, 'weight');
  wireFigure(train.reps, 'reps');
  $('key-minus')?.addEventListener('click', () => editing && bump(editing, -1));
  $('key-plus')?.addEventListener('click', () => editing && bump(editing, 1));
  // How hard the set was, in reps in reserve: a tap rates it, as only a tap does in the app.
  train.effort?.addEventListener('click', cycleRir);
  train.log.addEventListener('click', () => logSet(train.log));
  train.finish?.addEventListener('click', () => finishSession(train.finish));
  train.doneButton?.addEventListener('click', resetSession);
  lock.more?.addEventListener('click', addRest30);
  lock.endRest?.addEventListener('click', endRest);
  pt.weightMinus?.addEventListener('click', () => bump('weight', -1));
  pt.weightPlus?.addEventListener('click', () => bump('weight', 1));
  pt.repsMinus?.addEventListener('click', () => bump('reps', -1));
  pt.repsPlus?.addEventListener('click', () => bump('reps', 1));
  pt.effort?.addEventListener('click', cycleRir);
  pt.log?.addEventListener('click', () => logSet(pt.log));
  pt.finish?.addEventListener('click', () => finishSession(pt.finish));
  pt.doneButton?.addEventListener('click', resetSession);
  pt.restMore?.addEventListener('click', addRest30);
  pt.restEnd?.addEventListener('click', endRest);
  document.addEventListener('pointerdown', (event) => {
    if (editing && event.target instanceof Element && !event.target.closest('.figure__value, .keys')) stopEditing();
  });
  window.setInterval(showRest, 250);
}

/* ── Agents: an agent at work, and what hyPer keeps of it ─────────────── */

const agent = {
  asks: $('asks'),
  exchange: $('exchange'),
  you: $('ex-you'),
  tool: $('ex-tool'),
  reply: $('ex-reply'),
  lines: [$('ex-line-you'), $('ex-line-tool'), $('ex-line-reply')],
  rows: $('agent-rows'),
  tools: $('tools'),
};
let asking = 0;

const actionLog = [
  {
    id: 'whey',
    title: 'Logged Whey Protein',
    detail: `Claude · ${whole(FOODS.whey.kcal)} kcal · Today, ${earlier(10, 30)}`,
    ask: null,
    undone: false,
  },
];

function renderPhoneActions() {
  if (!py.rows) return;
  py.rows.textContent = '';
  for (const item of actionLog.slice(0, 3)) {
    const li = document.createElement('li');
    li.className = item.undone ? 'prow is-undone' : 'prow';
    li.dataset.action = item.id;
    const text = document.createElement('div');
    text.className = 'prow__text';
    const title = document.createElement('div');
    title.className = 'prow__title';
    title.textContent = item.title;
    const detail = document.createElement('div');
    detail.className = 'prow__detail';
    detail.textContent = item.undone ? `Undone · ${item.detail}` : item.detail;
    text.append(title, detail);
    li.append(text);
    if (!item.undone) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'pbtn pbtn--small';
      btn.dataset.phoneUndo = item.id;
      btn.setAttribute('aria-label', `Undo ${item.title}`);
      const label = document.createElement('span');
      label.className = 'capsule__label';
      label.textContent = 'Undo';
      btn.append(label);
      li.append(btn);
    }
    py.rows.append(li);
  }
}

/** A recent agent action, as You › Connections lists it: what it did, who, and Undo. */
function addAction({ id, title, detail, undo, ask: askName = null }) {
  actions.set(id, { title, undo, ask: askName });
  actionLog.unshift({ id, title, detail, ask: askName, undone: false });
  renderPhoneActions();
  if (!agent.rows) return;
  const row = makeRow({ title, detail });
  row.classList.add('row--action');
  row.dataset.action = id;
  if (askName) row.dataset.ask = askName;
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'capsule capsule--quiet capsule--small';
  button.setAttribute('aria-label', `Undo ${title}`);
  const label = document.createElement('span');
  label.className = 'capsule__label';
  label.textContent = 'Undo';
  button.append(label);
  row.append(button);
  agent.rows.prepend(row);
  rowEnters(row);
}

const actions = new Map([
  ['whey', { title: 'Logged Whey Protein', undo: () => removeEntry('whey'), ask: null }],
]);

function undoAction(id) {
  const action = actions.get(id);
  const item = actionLog.find((each) => each.id === id);
  if (!action || (item && item.undone)) return;
  action.undo();
  if (item) item.undone = true;
  renderPhoneActions();
  const row = agent.rows ? agent.rows.querySelector(`[data-action="${id}"]`) : null;
  if (row && !row.classList.contains('is-undone')) {
    // Undone, the entry stays in the list and recedes through its words (formatAgentActionDetail).
    row.classList.add('is-undone');
    const detail = row.querySelector('.row__detail');
    if (detail) swapText(detail, () => {
      detail.textContent = `Undone · ${detail.textContent}`;
    });
    const button = row.querySelector('.capsule');
    if (button) {
      const leaving = still() ? null : play(button, [{ opacity: 1, transform: 'none' }, { opacity: 0, transform: 'scale(0.9)' }], { duration: 180, fill: 'forwards' });
      const hide = () => button.remove();
      if (leaving) leaving.finished.then(hide, hide);
      else hide();
    }
  }
  const askName = action.ask || (row ? row.dataset.ask : null);
  if (askName) {
    for (const chip of document.querySelectorAll(`[data-ask="${askName}"]`)) chip.disabled = false;
  }
  put(py.status, `Undone · ${action.title}`);
  announce(`${action.title} undone`);
}

if (agent.rows) {
  // The static row's time, in this machine's clock format.
  const first = agent.rows.querySelector('[data-action="whey"] .row__detail');
  if (first) first.textContent = `Claude · ${whole(FOODS.whey.kcal)} kcal · Snack · Today, ${earlier(10, 30)}`;

  agent.rows.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('.capsule') : null;
    const row = button ? button.closest('.row') : null;
    if (!row || row.classList.contains('is-undone')) return;
    undoAction(row.dataset.action);
  });
}

renderPhoneActions();
if (py.rows) {
  py.rows.addEventListener('click', (event) => {
    const button = event.target instanceof Element ? event.target.closest('[data-phone-undo]') : null;
    if (button) undoAction(button.dataset.phoneUndo);
  });
}

function callTool(name) {
  if (!agent.tools) return;
  for (const item of agent.tools.children) item.classList.toggle('is-called', item.dataset.tool === name);
}

const ASKS = {
  // What was asked, the tool the agent called, and the server's own summary of what it did.
  lunch: () => ({
    you: 'Log my lunch. A chicken and rice bowl.',
    tool: 'log_food',
    reply: `Logged 1 item to Lunch on ${todayKey} (${FOODS.lunch.kcal} kcal, ${FOODS.lunch.protein}g P, ${FOODS.lunch.carbs}g C, ${FOODS.lunch.fat}g F).`,
    once: true,
    run: (askName) => {
      const entry = addEntry('lunch', FOODS.lunch);
      if (!entry) return;
      addAction({
        id: `lunch-${asking}`,
        title: `Logged ${FOODS.lunch.name}`,
        detail: `Claude · ${whole(FOODS.lunch.kcal)} kcal · Lunch · Today, ${entry.time}`,
        undo: () => removeEntry('lunch'),
        ask: askName,
      });
    },
  }),
  weigh: () => {
    const now = new Date();
    const stamp = `${now.getUTCFullYear()}-${two(now.getUTCMonth() + 1)}-${two(now.getUTCDate())}T${two(now.getUTCHours())}:${two(now.getUTCMinutes())}:${two(now.getUTCSeconds())}+00:00`;
    return {
      you: 'I weighed 181.4 this morning.',
      tool: 'log_body_weight',
      reply: `Logged body weight: 181.4 lb (82.28 kg) at ${stamp}.`,
      once: true,
      run: (askName) => {
        setTodayWeight(181.4);
        day.weighIns = 7;
        addAction({
          id: `weigh-${asking}`,
          title: 'Logged 181.4 lb',
          detail: `Claude · Today, ${timeOf.format(now)}`,
          undo: () => setTodayWeight(null),
          ask: askName,
        });
      },
    };
  },
  left: () => {
    const totals = dayTotals();
    const target = dayTarget();
    const entries = day.entries.length;
    return {
      you: 'What’s left today?',
      tool: 'get_day_summary',
      reply: `Summary for ${todayKey}: ${totals.kcal}/${target.kcal} kcal, ${totals.protein}/${target.protein}g P, ${totals.carbs}/${target.carbs}g C, ${totals.fat}/${target.fat}g F (${entries} ${entries === 1 ? 'entry' : 'entries'}, ${day.weighIns} recent weigh-ins).`,
      run: () => {},
    };
  },
};

function ask(name, chip, quietly = false) {
  const make = ASKS[name];
  if (!make || !agent.exchange) return;
  const exchange = make();
  asking += 1;
  const turn = asking;
  if (exchange.once) {
    for (const btn of document.querySelectorAll(`[data-ask="${name}"]`)) btn.disabled = true;
    if (chip) chip.disabled = true;
  }
  agent.exchange.hidden = false;
  if (quietly) {
    // As the page opens: the exchange as it would stand, with nothing played or said.
    agent.you.textContent = exchange.you;
    agent.tool.textContent = exchange.tool;
    agent.reply.textContent = exchange.reply;
    callTool(exchange.tool);
    return;
  }
  put(py.status, `Claude → ${exchange.tool}`);
  const show = (line, node, text, delay) => {
    const reveal = () => {
      if (turn !== asking) return;
      node.textContent = text;
      line.style.visibility = 'visible';
      if (!still()) play(line, [{ opacity: 0, transform: 'translateY(4px)' }, { opacity: 1, transform: 'none' }], { duration: 260, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
    };
    if (still() || delay === 0) reveal();
    else window.setTimeout(reveal, delay);
  };
  for (const line of agent.lines) if (line) line.style.visibility = 'hidden';
  callTool(null);
  show(agent.lines[0], agent.you, exchange.you, 0);
  const called = () => {
    if (turn !== asking) return;
    callTool(exchange.tool);
  };
  const answered = () => {
    if (turn !== asking) return;
    exchange.run(name);
    put(py.status, `${exchange.tool} · saved`);
    announce(exchange.reply);
  };
  if (still()) {
    show(agent.lines[1], agent.tool, exchange.tool, 0);
    show(agent.lines[2], agent.reply, exchange.reply, 0);
    called();
    answered();
    return;
  }
  show(agent.lines[1], agent.tool, exchange.tool, 420);
  window.setTimeout(called, 420);
  show(agent.lines[2], agent.reply, exchange.reply, 980);
  window.setTimeout(answered, 980);
}

if (agent.asks) {
  agent.asks.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('.chip') : null;
    if (chip && !chip.disabled) ask(chip.dataset.ask, chip);
  });
  ask('left', null, true);
}

if (py.asks) {
  py.asks.addEventListener('click', (event) => {
    const chip = event.target instanceof Element ? event.target.closest('.pchip') : null;
    if (chip && !chip.disabled) ask(chip.dataset.ask, chip);
  });
}

/* ── In-phone tab bar & navigation ────────────────────────────────────── */

const PHONE_TABS = ['today', 'train', 'fuel', 'you'];
let activePhoneTab = 'today';
let phoneTrendDrawn = false;

function showPhoneTab(name, { animate = true } = {}) {
  if (!pbar.views[name] || name === activePhoneTab) return;
  activePhoneTab = name;
  if (pbar.box) pbar.box.dataset.tab = name;
  for (const tab of pbar.tabs) {
    const on = tab.dataset.ptab === name;
    tab.setAttribute('aria-selected', on ? 'true' : 'false');
    tab.tabIndex = on ? 0 : -1;
  }
  for (const [key, view] of Object.entries(pbar.views)) {
    if (view) view.hidden = key !== name;
  }
  if (animate && !still()) {
    play(pbar.views[name], [{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 220, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
  }
  if (name === 'you') {
    drawPhoneTrend(!phoneTrendDrawn && !still());
    phoneTrendDrawn = true;
  }
  if (name === 'train' && session && !session.finished) wakePhone();
}

if (pbar.box) {
  pbar.box.hidden = false;
  for (const tab of pbar.tabs) tab.tabIndex = tab.dataset.ptab === activePhoneTab ? 0 : -1;
  pbar.box.addEventListener('click', (event) => {
    const tab = event.target instanceof Element ? event.target.closest('[data-ptab]') : null;
    if (tab) showPhoneTab(tab.dataset.ptab);
  });
  pbar.box.addEventListener('keydown', (event) => {
    const idx = PHONE_TABS.indexOf(activePhoneTab);
    let next = -1;
    if (event.key === 'ArrowRight') next = (idx + 1) % PHONE_TABS.length;
    else if (event.key === 'ArrowLeft') next = (idx - 1 + PHONE_TABS.length) % PHONE_TABS.length;
    else if (event.key === 'Home') next = 0;
    else if (event.key === 'End') next = PHONE_TABS.length - 1;
    if (next < 0) return;
    event.preventDefault();
    const target = PHONE_TABS[next];
    showPhoneTab(target);
    const btn = pbar.tabs.find((tab) => tab.dataset.ptab === target);
    if (btn) btn.focus();
  });
}

phone.island?.addEventListener('click', () => {
  if (session && !session.finished) showPhoneTab('train');
});
phone.openTrain?.addEventListener('click', () => showPhoneTab('train'));
phone.open?.addEventListener('click', () => showPhoneTab('train'));
phone.action?.addEventListener('click', () => {
  if (currentSet()) showPhoneTab('train');
  else if (session && !session.finished) {
    finishSession(phone.action);
    showPhoneTab('train');
  }
});
phone.addFood?.addEventListener('click', () => showPhoneTab('fuel'));
phone.openFuel?.addEventListener('click', () => showPhoneTab('fuel'));
phone.openYou?.addEventListener('click', () => showPhoneTab('you'));

/* ── Assistant setup ──────────────────────────────────────────────────── */

function copyByHand(text) {
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.className = 'visually-hidden';
  document.body.append(area);
  area.select();
  let ok = false;
  try {
    ok = document.execCommand('copy');
  } catch {
    ok = false;
  }
  area.remove();
  return ok;
}

// Both actions copy exactly the text the reader can inspect.
for (const button of document.querySelectorAll('[data-copy]')) {
  const prompt = button.dataset.copy === 'prompt';
  const source = prompt ? $('mcp-prompt') : button.closest('.address')?.querySelector('.address__url');
  const label = button.querySelector('.capsule__label');
  if (!source || !label) continue;
  const original = label.textContent;
  let timer = 0;
  button.addEventListener('click', async () => {
    const text = source.textContent.trim();
    let ok = false;
    try {
      await navigator.clipboard.writeText(text);
      ok = true;
    } catch {
      ok = copyByHand(text);
    }
    if (!ok) {
      // A browser may block both clipboard APIs. Reveal and select the text instead.
      if (prompt) source.closest('details').open = true;
      const range = document.createRange();
      range.selectNodeContents(source);
      const selection = window.getSelection();
      if (selection) {
        selection.removeAllRanges();
        selection.addRange(range);
      }
      announce('Copy unavailable. Copy the selected text manually.');
      return;
    }
    swapText(label, () => {
      label.textContent = 'Copied';
    });
    announce(prompt ? 'Setup prompt copied. Paste it into your agent.' : 'Server address copied');
    window.clearTimeout(timer);
    timer = window.setTimeout(() => {
      swapText(label, () => {
        label.textContent = original;
      });
    }, 2000);
  });
}

/* ── The page's tab bar ───────────────────────────────────────────────── */

const spies = dock.bar ? [...dock.bar.querySelectorAll('[data-spy]')] : [];
const parts = spies.map((item) => ({ item, section: item.dataset.spy === 'top' ? null : $(item.dataset.spy) }));
let currentPart = null;
let scrolledDown = false;
let lastScroll = window.scrollY;

/** The lozenge under the current part, and the bar's size: small while the page scrolls down or a rest shares the row. */
function dockLayout() {
  if (!dock.box || !dock.bar) return;
  const resting = Boolean(dock.rest && !dock.rest.hidden);
  const small = narrow.matches && (scrolledDown || resting);
  dock.box.classList.toggle('is-small', small);
  const item = currentPart ? currentPart.item : null;
  if (!item || small) {
    dock.bar.style.setProperty('--pick-o', '0');
    return;
  }
  dock.bar.style.setProperty('--pick-x', `${item.offsetLeft}px`);
  dock.bar.style.setProperty('--pick-w', `${item.offsetWidth}px`);
  dock.bar.style.setProperty('--pick-o', '1');
}

function spy() {
  const line = window.innerHeight * 0.42;
  let found = parts[0] || null;
  for (const part of parts) {
    if (part.section && part.section.getBoundingClientRect().top <= line) found = part;
  }
  if (found === currentPart) return;
  currentPart = found;
  for (const part of parts) {
    if (part === found) part.item.setAttribute('aria-current', 'true');
    else part.item.removeAttribute('aria-current');
  }
  dockLayout();
}

let scrollQueued = false;
function onScroll() {
  if (scrollQueued) return;
  scrollQueued = true;
  window.requestAnimationFrame(() => {
    scrollQueued = false;
    const y = window.scrollY;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    if (y >= 0 && y <= maxScroll) {
      const moved = y - lastScroll;
      if (Math.abs(moved) > 28) {
        const down = moved > 0 && y > 120;
        if (down !== scrolledDown) {
          scrolledDown = down;
          dockLayout();
        }
        lastScroll = y;
      }
    }
    spy();
  });
}

if (dock.box) {
  window.addEventListener('scroll', onScroll, { passive: true });
  window.addEventListener('resize', () => window.requestAnimationFrame(dockLayout), { passive: true });
  narrow.addEventListener('change', dockLayout);
  spy();
  dockLayout();
  // Once the bar's labels have their widths (and their fonts), set the lozenge again.
  window.setTimeout(dockLayout, 300);
}

/* ── Appearance: the system's, or a chosen one ────────────────────────── */

const LOOKS = ['system', 'light', 'dark'];
const LOOK_NAMES = { system: 'System', light: 'Light', dark: 'Dark' };
const themeMetas = [...document.querySelectorAll('meta[name="theme-color"]')];
const themeDefaults = themeMetas.map((meta) => meta.getAttribute('content'));

function applyLook(look, turn) {
  if (turn && !still()) {
    root.classList.add('look-turning');
    window.setTimeout(() => root.classList.remove('look-turning'), 460);
  }
  if (look === 'system') root.removeAttribute('data-theme');
  else root.setAttribute('data-theme', look);
  themeMetas.forEach((meta, index) => {
    meta.setAttribute('content', look === 'system' ? themeDefaults[index] : look === 'dark' ? '#000000' : '#F2F1ED');
  });
  if (dock.look) {
    dock.look.dataset.look = look;
    dock.look.setAttribute('aria-label', `Appearance: ${LOOK_NAMES[look]}`);
    dock.look.title = `Appearance: ${LOOK_NAMES[look]}`;
  }
  if (glass) glass.setLight(isLight());
}

if (dock.look) {
  dock.look.hidden = false;
  const chosen = root.getAttribute('data-theme');
  let look = chosen === 'light' || chosen === 'dark' ? chosen : 'system';
  applyLook(look, false);
  dock.look.addEventListener('click', () => {
    look = LOOKS[(LOOKS.indexOf(look) + 1) % LOOKS.length];
    try {
      if (look === 'system') window.localStorage.removeItem('hyper-site-look');
      else window.localStorage.setItem('hyper-site-look', look);
    } catch {
      // The choice still holds until the page is left.
    }
    applyLook(look, true);
    announce(`Appearance: ${LOOK_NAMES[look]}`);
  });
  window.requestAnimationFrame(dockLayout);
}

/* ── Today's date, as Today shows it ──────────────────────────────────── */

const dateLine = $('today-date');
if (dateLine) {
  dateLine.textContent = dateOf.format(today);
  dateLine.hidden = false;
}
// The phone's Today carries it under its title, and its status bar the time.
put(phone.date, dateOf.format(today));
put(phone.time, statusTime(today));

/* ── Coming into view ─────────────────────────────────────────────────── */

function onReveal(element) {
  if (element.querySelector('#tally')) drawTally(train.tally, 260);
  if (element.querySelector('#trend')) {
    trendDrawn = true;
    drawTrend(!still());
  }
}

function startReveals() {
  const waiting = [...document.querySelectorAll('[data-reveal]')];
  if (still() || !('IntersectionObserver' in window)) {
    for (const element of waiting) {
      element.classList.add('is-in');
      onReveal(element);
    }
    return;
  }
  const watcher = new IntersectionObserver((entries) => {
    for (const entry of entries) {
      if (!entry.isIntersecting) continue;
      entry.target.classList.add('is-in');
      onReveal(entry.target);
      watcher.unobserve(entry.target);
    }
  }, { rootMargin: '0px 0px -8% 0px', threshold: 0.12 });
  for (const element of waiting) watcher.observe(element);
}

/* ── The intro ────────────────────────────────────────────────────────── */

// The app's cold launch (BrandIntro.tsx, brandGeometry.ts), beat for beat: the red P blooms
// in, "hyPer" unfolds out of it and holds, the word folds back into the P, and the P flies
// to the mark in the page's corner, as it does to the corner of the app's Today, while the
// page rises in under a lifting veil. A press, a key or a scroll skips ahead. Every length
// below is the app's; the glyphs are the two Fraunces Mark outlines the app draws, in font
// units (2000 to the em).

const GLYPH = {
  P: { advance: 1217, inkLeft: -21, inkRight: 1303.39 },
  h: { advance: 952, xMin: 40, xMax: 961, yMax: 1459, width: 921, height: 1459 },
  y: { advance: 848, xMin: -24, xMax: 873, yMax: 859, width: 897, height: 1349 },
  e: { advance: 792, xMin: 48, xMax: 751, yMax: 881, width: 703, height: 901 },
  r: { advance: 662, xMin: 41, xMax: 646, yMax: 879, width: 605, height: 879 },
};
const em = (units) => units / 2000;
const INTRO = {
  word: 72,
  p: 72 * 1.06,
  bloom: 1.95,
  ms: { bloom: 300, breath: 80, stagger: 35, hold: 250, fold: 210, takeOff: 100, handOver: 140, veil: 400, reveal: 520, startFallback: 900 },
  spring: {
    settle: lasting(360, 0.62),
    unfold: lasting(360, 0.7),
    centre: lasting(400, 1),
    glideX: lasting(480, 1),
    glideY: lasting(400, 1),
    glideScale: lasting(450, 0.75),
  },
  quick: 0.6,
};

/** A value over the intro's time: each new aim takes over from wherever the value then is. */
class Track {
  constructor(value) {
    this.base = value;
    this.aims = [];
  }

  to(at, value, shape) {
    this.aims.push({ at, from: this.at(at), to: value, shape });
    return this;
  }

  at(time) {
    let aim = null;
    for (const next of this.aims) {
      if (next.at <= time) aim = next;
      else break;
    }
    return aim ? aim.from + (aim.to - aim.from) * aim.shape(time - aim.at) : this.base;
  }

  get end() {
    return this.aims.reduce((latest, aim) => Math.max(latest, aim.at + aim.shape.ms), 0);
  }
}

const timed = (ms, ease) => Object.assign((elapsed) => ease(clamp(elapsed / Math.max(1, ms), 0, 1)), { ms });
function sprung(config, pace = 1) {
  const path = springOf(config);
  const ms = settles(path) * 1000 * pace;
  return Object.assign((elapsed) => (elapsed >= ms ? 1 : path(elapsed / 1000 / pace)), { ms });
}
const paced = (spring, pace) => sprung(spring, pace);

/** `lifted` is called as the veil starts to lift (the page is coming into sight), `done` once the P has landed. */
function runIntro(done, lifted) {
  const stage = $('intro');
  const veil = $('intro-veil');
  const flight = $('intro-flight');
  const pMark = $('intro-p');
  // The mark in the page's corner, where the P comes to rest.
  const resting = $('mark');
  const page = document.querySelector('main');
  const letters = {};
  if (stage) for (const glyph of stage.querySelectorAll('[data-letter]')) letters[glyph.dataset.letter] = glyph;
  if (!stage || !veil || !flight || !pMark || !resting || !page || Object.keys(letters).length !== 4 || typeof flight.animate !== 'function') {
    // Nothing to play it with: the page is simply there.
    root.classList.remove('intro-on');
    lifted();
    done();
    return;
  }

  // The word's size: the app's on a phone, larger as the window widens.
  const k = clamp(window.innerWidth / 390, 1, 2.1);
  const W = INTRO.word * k;
  const PS = INTRO.p * k;
  const tracking = -0.04 * W;
  const tuck = 0.42 * W;
  const fold = 0.5 * W;
  const rest = 1 / INTRO.bloom;

  // wordLayout(): the letters around the P's ink centre at (0, 0). hy ends where the P
  // begins; er tucks just under the P's italic overhang.
  const baseline = (em(1400) / 2) * PS;
  const pOrigin = -em((GLYPH.P.inkLeft + GLYPH.P.inkRight) / 2) * PS;
  const pSpan = em(GLYPH.P.advance) * PS + tracking;
  const origin = {};
  origin.h = pOrigin - em(GLYPH.h.advance + GLYPH.y.advance) * W - 2 * tracking;
  origin.y = origin.h + em(GLYPH.h.advance) * W + tracking;
  origin.e = pOrigin + 1.01 * pSpan;
  origin.r = origin.e + em(GLYPH.e.advance) * W + tracking;
  const centring = -((origin.h + em(GLYPH.h.xMin) * W) + (origin.r + em(GLYPH.r.xMax) * W)) / 2;

  for (const [name, glyph] of Object.entries(letters)) {
    const g = GLYPH[name];
    glyph.style.width = `${em(g.width) * W}px`;
    glyph.style.height = `${em(g.height) * W}px`;
    glyph.style.left = `${origin[name] + em(g.xMin) * W}px`;
    glyph.style.top = `${baseline - em(g.yMax) * W}px`;
  }
  // The P is drawn at its bloom's size and only ever scaled down, so it stays sharp.
  const drawn = PS * INTRO.bloom;
  pMark.style.width = `${em(1325) * drawn}px`;
  pMark.style.height = `${em(1400) * drawn}px`;
  pMark.style.left = `${-em(1325) * drawn * 0.5}px`;
  pMark.style.top = `${-em(1400) * drawn * 0.5}px`;

  const ms = INTRO.ms;
  const spring = INTRO.spring;
  const dir = { h: 1, y: 1, e: -1, r: -1 };
  let v = null;
  let running = [];
  let startedAt = 0;
  let landing = false;
  let finished = false;

  const fresh = (from) => ({
    veil: new Track(from ? from.veil : 1),
    p: new Track(from ? from.p : 0),
    bloom: new Track(from ? from.bloom : INTRO.bloom),
    rise: new Track(from ? from.rise : 0.05 * PS),
    h: new Track(from ? from.h : 0),
    y: new Track(from ? from.y : 0),
    e: new Track(from ? from.e : 0),
    r: new Track(from ? from.r : 0),
    fold: new Track(from ? from.fold : 0),
    gx: new Track(from ? from.gx : 0),
    gy: new Track(from ? from.gy : 0),
    gs: new Track(from ? from.gs : 1),
    reveal: new Track(from ? from.reveal : 0),
    mark: new Track(from ? from.mark : 0),
  });
  const snapshot = (time) => Object.fromEntries(Object.entries(v).map(([name, track]) => [name, track.at(time)]));

  const styles = (s) => {
    const out = [
      [veil, { opacity: s.veil }],
      [flight, { transform: `translate(${s.gx.toFixed(2)}px, ${s.gy.toFixed(2)}px) scale(${s.gs.toFixed(4)})` }],
      [pMark, { opacity: s.p, transform: `translateY(${s.rise.toFixed(2)}px) scale(${(s.bloom * rest).toFixed(4)})` }],
      [page, { transform: `translateY(${((1 - s.reveal) * 14).toFixed(2)}px) scale(${(0.985 + 0.015 * s.reveal).toFixed(5)})` }],
      // The corner's mark waits unseen until the flying P arrives on it.
      [resting, { opacity: s.mark }],
    ];
    for (const name of ['h', 'y', 'e', 'r']) {
      const shown = clamp(s[name] / 0.55, 0, 1) * (1 - clamp(s.fold / 0.7, 0, 1));
      out.push([letters[name], { opacity: shown, transform: `translateX(${(dir[name] * ((1 - s[name]) * tuck + s.fold * fold)).toFixed(2)}px)` }]);
    }
    return out;
  };

  /** Hands the tracks to the browser as keyframes, sixty to the second, from `from` to their end. */
  const start = (from) => {
    const end = Math.max(...Object.values(v).map((track) => track.end)) + 20;
    const count = Math.max(2, Math.ceil((end - from) / (1000 / 60)));
    const frames = new Map();
    for (let i = 0; i <= count; i++) {
      const time = from + ((end - from) * i) / count;
      for (const [element, style] of styles(snapshot(time))) {
        if (!frames.has(element)) frames.set(element, []);
        frames.get(element).push({ offset: i / count, ...style });
      }
    }
    const before = running;
    running = [];
    for (const [element, list] of frames) {
      const animation = play(element, list, { duration: end - from, fill: 'both' });
      if (animation) running.push(animation);
    }
    for (const animation of before) animation.cancel();
    startedAt = performance.now() - from;
    window.clearTimeout(finishTimer);
    finishTimer = window.setTimeout(finish, end - from + 30);
  };

  let finishTimer = 0;
  let liftTimer = 0;
  const finish = () => {
    if (finished) return;
    finished = true;
    window.clearTimeout(finishTimer);
    window.clearTimeout(liftTimer);
    window.clearTimeout(landTimer);
    for (const kind of SKIPS) window.removeEventListener(kind, skip, true);
    root.classList.remove('intro-on');
    for (const animation of running) animation.cancel();
    running = [];
    page.style.transformOrigin = '';
    lifted();
    done();
  };

  /** Where the P comes to rest, if it is on screen to land on: the mark in the page's corner. */
  const anchor = () => {
    const box = resting.getBoundingClientRect();
    if (box.width < 4 || box.bottom < 8 || box.top > window.innerHeight - 8) return null;
    return { x: box.left + box.width / 2, y: box.top + box.height / 2, height: box.height };
  };

  /** The letters fold back into the P; then the P alone takes off, and the page comes up under the lifting veil. */
  const land = (at, pace) => {
    landing = true;
    const to = anchor();
    const flightBox = flight.getBoundingClientRect();
    const now = snapshot(at);
    // The flight's own origin on screen, with what it has already moved taken off.
    const ox = flightBox.left - now.gx;
    const oy = flightBox.top - now.gy;
    page.style.transformOrigin = `50% ${Math.round(window.scrollY + window.innerHeight / 2 - page.offsetTop)}px`;
    if (!to) {
      // Nowhere to land (it has scrolled away): the word fades out in place.
      v.fold.to(at, 1, timed(240, EASE.in));
      v.p.to(at, 0, timed(240, EASE.line));
      v.veil.to(at, 0, timed(340, EASE.inOut));
      v.reveal.to(at, 1, timed(480, EASE.out));
      v.mark.to(at + 120, 1, timed(240, EASE.line));
      lifted();
      return;
    }
    v.fold.to(at, 1, timed(ms.fold * pace, EASE.inOut));
    v.p.to(at, 1, timed(120, EASE.line));
    v.rise.to(at, 0, timed(120, EASE.line));
    v.bloom.to(at, 1, paced(spring.settle, pace));
    const takeOff = ms.takeOff * pace;
    v.veil.to(at + takeOff / 2, 0, timed(ms.veil * pace, EASE.inOut));
    v.reveal.to(at + takeOff / 2, 1, timed(ms.reveal * pace, EASE.out));
    // The page is coming into sight: what rises with it (the hero's iPhone) may start.
    window.clearTimeout(liftTimer);
    liftTimer = window.setTimeout(lifted, at + takeOff / 2);
    const glideX = paced(spring.glideX, pace);
    const glideY = paced(spring.glideY, pace);
    const glideScale = paced(spring.glideScale, pace);
    v.gx.to(at + takeOff, to.x - ox, glideX);
    v.gy.to(at + takeOff, to.y - oy, glideY);
    // The P's ink is 0.7 of its size tall; it lands at the resting mark's own height.
    v.gs.to(at + takeOff, to.height / (em(1400) * PS), glideScale);
    // Hand over: the corner's mark shows underneath and the flying P fades off it. Drawn small
    // rather than scaled down, the resting P is a touch crisper, so the swap reads as the P
    // coming into focus.
    const arrive = at + takeOff + Math.max(glideX.ms, glideY.ms, glideScale.ms) * 0.82;
    v.mark.to(arrive, 1, timed(1, EASE.line));
    v.p.to(arrive, 0, timed(ms.handOver, EASE.line));
  };

  let landTimer = 0;
  const SKIPS = ['pointerdown', 'keydown', 'wheel', 'touchstart', 'scroll'];
  /** A press, a key or a scroll: land at once, as a tap does in the app. */
  function skip() {
    if (landing || finished || !v) return;
    window.clearTimeout(landTimer);
    const time = performance.now() - startedAt;
    const from = snapshot(time);
    v = fresh(from);
    land(0, INTRO.quick);
    start(0);
  }

  const begin = () => {
    if (finished || v) return;
    v = fresh(null);
    // The P blooms, settles, and the word unfolds out of it.
    v.p.to(0, 1, timed(ms.bloom + 40, EASE.fade));
    v.rise.to(0, 0, timed(ms.bloom, EASE.out));
    v.bloom.to(0, 1.72, timed(ms.bloom, EASE.out)).to(ms.bloom + ms.breath, 1, sprung(spring.settle));
    const out = ms.bloom + ms.breath;
    v.y.to(out, 1, sprung(spring.unfold));
    v.e.to(out, 1, sprung(spring.unfold));
    v.h.to(out + ms.stagger, 1, sprung(spring.unfold));
    v.r.to(out + ms.stagger, 1, sprung(spring.unfold));
    // Centre the whole word, not just the P, as it spells out.
    v.gx.to(out, centring, sprung(spring.centre));
    const spelled = out + 360 + ms.hold;
    for (const kind of SKIPS) window.addEventListener(kind, skip, { capture: true, passive: true });
    // The landing is planned when the word has had its moment, from where the mark then is.
    start(0);
    landTimer = window.setTimeout(() => {
      if (landing || finished) return;
      const time = performance.now() - startedAt;
      const from = snapshot(time);
      v = fresh(from);
      land(0, 1);
      start(0);
    }, spelled);
  };

  // Start once frames come smoothly: an animation begun while the page is still being laid
  // out would jump ahead unseen.
  let smooth = 0;
  let previous = 0;
  const fallback = window.setTimeout(begin, ms.startFallback);
  const watch = (time) => {
    if (v || finished) return;
    smooth = previous && time - previous < 24 ? smooth + 1 : 0;
    previous = time;
    if (smooth >= 6) {
      window.clearTimeout(fallback);
      begin();
      return;
    }
    window.requestAnimationFrame(watch);
  };
  window.requestAnimationFrame(watch);
}

/* ── Begin ────────────────────────────────────────────────────────────── */

showDay();
if (session) showRest();

/** The page is up: its parts may rise into view, and the hero's iPhone with them. */
function begin() {
  startReveals();
  raisePhone();
}

if (root.classList.contains('intro-on') && !document.hidden && !still()) {
  // With the intro, the phone starts up as the veil lifts, a little before the P has landed.
  runIntro(begin, raisePhone);
} else {
  root.classList.remove('intro-on');
  begin();
}

// A page brought back whole from the browser's cache has already had its intro.
window.addEventListener('pageshow', (event) => {
  if (event.persisted) root.classList.remove('intro-on');
});
