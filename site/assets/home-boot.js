/*
 * Runs before the landing page's first paint, so nothing flashes: the chosen
 * appearance is in place, and the page knows whether the intro plays.
 *
 * The intro is the app's cold-launch one, and keeps its rules: a fresh arrival
 * only (never on the way back from another page of the site, never on a link
 * to a section), and never under Reduce Motion.
 */
(function () {
  var root = document.documentElement;
  root.classList.add('js');

  var params = new URLSearchParams(window.location.search);

  // Light or dark when one was chosen here; otherwise the system's.
  var look = params.get('look');
  if (look !== 'light' && look !== 'dark') {
    try {
      look = window.localStorage.getItem('hyper-site-look');
    } catch (error) {
      look = null;
    }
  }
  if (look === 'light' || look === 'dark') root.setAttribute('data-theme', look);

  var reduced = window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  var entry = window.performance && performance.getEntriesByType ? performance.getEntriesByType('navigation')[0] : null;
  var kind = entry ? entry.type : 'navigate';
  var fromHere = kind === 'navigate' && document.referrer.indexOf(window.location.origin + '/') === 0;
  var plays = !reduced && kind !== 'back_forward' && !fromHere && window.location.hash.length < 2 && params.get('intro') !== '0';
  if (plays) root.classList.add('intro-on');

  // Should the page's own script never arrive, nothing it would have revealed stays hidden.
  window.setTimeout(function () {
    if (!window.hyperHome) root.classList.remove('js', 'intro-on');
  }, 4500);
})();
