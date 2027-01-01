/*
 * A rep of the movement on its how-to page, played on request: one tap, one
 * rep, then still again. The movie loads on the first Play, only in the page's
 * own appearance, and is kept for the replays. Without this script the page
 * keeps its picture and every word.
 */
const WORDS = {
  still: ['Play', 'Play one rep'],
  loading: ['Loading', 'Loading'],
  playing: ['Pause', 'Pause'],
  paused: ['Resume', 'Resume'],
  ended: ['Replay', 'Replay one rep'],
  failed: ['Retry', 'Retry one rep'],
};
const dark = window.matchMedia('(prefers-color-scheme: dark)');
const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

function wire(demo) {
  const stage = demo.querySelector('.demo__stage');
  const button = demo.querySelector('.demo__play');
  const label = button.firstElementChild;
  const problem = demo.querySelector('.demo__problem');
  const movies = new Map();
  let state = 'still';
  let video = null;

  function show(next) {
    state = next;
    const [shown, spoken] = WORDS[next];
    label.textContent = shown;
    button.setAttribute('aria-label', next === 'still' || next === 'ended' || next === 'failed' ? `${spoken}, ${demo.dataset.name}` : spoken);
    problem.textContent = next === 'failed' ? 'The animation didn’t load. The steps below still cover it.' : '';
  }

  /** The player goes, and the still under it is the frame the rep opens and ends on. */
  function stop(next = 'still') {
    if (video) {
      video.pause();
      video.remove();
      video = null;
    }
    if (state !== next) show(next);
  }

  /** The whole movie before it starts: it is small, and Safari would otherwise need a host that answers for parts of a file. */
  async function movie() {
    const file = `${demo.dataset.demo}/${dark.matches ? 'dark' : 'light'}.mp4`;
    if (!movies.has(file)) {
      const answer = await fetch(file);
      if (!answer.ok) throw new Error(`${answer.status}`);
      movies.set(file, URL.createObjectURL(await answer.blob()));
    }
    return movies.get(file);
  }

  async function start() {
    state = 'loading';
    const player = document.createElement('video');
    video = player;
    // Said only when there is a wait to explain.
    window.setTimeout(() => video === player && state === 'loading' && show('loading'), 250);
    player.muted = true;
    player.playsInline = true;
    player.disablePictureInPicture = true;
    player.setAttribute('aria-hidden', 'true');
    const drawn = () => player.classList.add('is-drawn');
    if (player.requestVideoFrameCallback) player.requestVideoFrameCallback(drawn);
    else player.addEventListener('playing', drawn, { once: true });
    player.addEventListener('ended', () => video === player && stop('ended'));
    player.addEventListener('error', () => video === player && stop('failed'));
    try {
      const source = await movie();
      if (video !== player) return;
      player.src = source;
      stage.append(player);
      await player.play();
      if (video === player && state === 'loading') show('playing');
    } catch {
      if (video === player) stop('failed');
    }
  }

  button.addEventListener('click', () => {
    if (state === 'loading') return;
    if (state === 'playing') {
      video.pause();
      show('paused');
    } else if (state === 'paused') {
      show('playing');
      video.play().catch(() => stop('failed'));
    } else {
      void start();
    }
  });

  // Out of sight, away from the page, the other appearance or Reduce Motion turned on: it stops, and waits to be asked again.
  const leave = () => video && stop();
  new IntersectionObserver((entries) => entries.some((entry) => !entry.isIntersecting) && leave()).observe(stage);
  document.addEventListener('visibilitychange', () => document.hidden && leave());
  window.addEventListener('pagehide', leave);
  dark.addEventListener('change', leave);
  reducedMotion.addEventListener('change', () => reducedMotion.matches && leave());

  show('still');
  button.hidden = false;
}

document.querySelectorAll('[data-demo]').forEach(wire);
