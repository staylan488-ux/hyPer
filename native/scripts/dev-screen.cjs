// Opens a screen in a running Debug app, over Metro. While Metro runs:
//
//   curl 'localhost:8081/hyper/go?route=/train/history'
//
// answers once the screen is up and still, so a screenshot can follow at once.
// Without a route it answers once the app is up, in place of a sleep after a
// launch. With two apps on one Metro, name one: &device=iPhone%20Air.
//
// The app asks GET /hyper/next for its next screen, and the question stays open
// until there is one (native/src/platform/devScreen.ts). Only `expo start` loads
// this; no build contains it.

const fs = require('fs');
const path = require('path');

/** Below iOS's 60 s limit on a request that hears nothing. */
const HOLD_MS = 25_000;
/** A cold start with an empty Metro cache takes most of this. */
const GO_MS = 60_000;

/** Every screen under src/app as its path, for example /train/history or /program-edit/[day]. */
function screens(app) {
  return fs
    .readdirSync(app, { recursive: true })
    .map(String)
    .filter((file) => file.endsWith('.tsx') && !/^[_+]/.test(path.basename(file)))
    .map((file) => `/${file.slice(0, -4).split(path.sep).filter((part) => part !== 'index' && !/^\(.*\)$/.test(part)).join('/')}`)
    .filter((route, at, all) => route !== '/' && all.indexOf(route) === at)
    .sort();
}

/** Whether a route opens one of them. An unknown one replaces the whole app with Expo's error page, and only a launch brings it back. */
function opens(route, known) {
  const parts = route.split(/[?#]/)[0].split('/');
  return known.some((one) => {
    const want = one.split('/');
    return want.length === parts.length && want.every((part, at) => part === parts[at] || (/^\[.*\]$/.test(part) && parts[at]));
  });
}

function createDevScreen({ holdMs = HOLD_MS, goMs = GO_MS, app = path.join(__dirname, '../src/app') } = {}) {
  /** The open question of each app, by device name. */
  const asking = new Map();
  /** What /hyper/go is waiting for, oldest first. */
  const wanted = [];
  let lastId = 0;

  const send = (res, status, body) => {
    res.statusCode = status;
    res.setHeader('Content-Type', 'application/json');
    res.end(`${JSON.stringify(body)}\n`);
  };
  const drop = (go) => {
    clearTimeout(go.timer);
    const at = wanted.indexOf(go);
    if (at >= 0) wanted.splice(at, 1);
  };
  const answer = (device, body) => {
    const app = asking.get(device);
    asking.delete(device);
    clearTimeout(app.timer);
    send(app.res, 200, body);
  };

  /** Hands the oldest unsent screen to the app it is for, once that app asks. */
  const match = () => {
    for (const go of wanted.filter((one) => !one.device)) {
      const names = [...asking.keys()];
      if (go.named) {
        if (!asking.has(go.named)) continue;
        go.device = go.named;
      } else if (names.length > 1) {
        drop(go);
        send(go.res, 409, { error: `More than one app is open: ${names.join(', ')}. Add &device=<name>.` });
        continue;
      } else if (names.length === 1) {
        go.device = names[0];
      } else continue;
      answer(go.device, { id: go.id, route: go.route });
    }
  };

  const next = (query, req, res) => {
    const device = query.get('device') || 'app';
    const done = wanted.find((go) => go.device === device && String(go.id) === query.get('done'));
    if (done) {
      drop(done);
      send(done.res, 200, { device, screen: query.get('screen'), ms: Date.now() - done.at });
    }
    // An app that was reloaded asks again without closing its old question.
    if (asking.has(device)) answer(device, {});
    // The screen it was sent to is lost with it: send it again.
    for (const go of wanted) if (go.device === device) go.device = undefined;
    asking.set(device, { res, timer: setTimeout(() => answer(device, {}), holdMs) });
    res.on('close', () => {
      if (asking.get(device)?.res !== res) return;
      clearTimeout(asking.get(device).timer);
      asking.delete(device);
    });
    match();
  };

  const go = (query, req, res) => {
    const route = query.get('route') || undefined;
    // Read each time: a screen added while Metro runs counts.
    const known = route ? screens(app) : [];
    if (route && !opens(route, known)) return send(res, 404, { error: `No screen at ${route}.`, screens: known });
    const one = { id: ++lastId, route, named: query.get('device') || undefined, device: undefined, res, at: Date.now(), timer: undefined };
    one.timer = setTimeout(() => {
      drop(one);
      const why = one.device ? `${one.device} did not finish opening ${route ?? 'its screen'}` : `No Debug app${one.named ? ` on ${one.named}` : ''} is connected to this Metro`;
      send(res, 504, { error: `${why} after ${Math.round(goMs / 1000)} s.` });
    }, goMs);
    res.on('close', () => drop(one));
    wanted.push(one);
    match();
  };

  return (req, res, following) => {
    const url = new URL(req.url, 'http://metro');
    if (url.pathname === '/hyper/next') return next(url.searchParams, req, res);
    if (url.pathname === '/hyper/go') return go(url.searchParams, req, res);
    return following(req, res);
  };
}

module.exports = { createDevScreen };
