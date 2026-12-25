// Takes a picture of a page of the site at iPhone width.
//   node scripts/shoot-page.mjs support                 # site-shots/support.png
//   node scripts/shoot-page.mjs support --dark --tall   # dark, and 3000 pt long
// Pictures go in site-shots/, which is not committed.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const args = process.argv.slice(2);
const page = (args.find((a) => !a.startsWith('--')) ?? '').replace(/^site\/|^\/|(index\.html)?\/?$/g, '');
const dark = args.includes('--dark');
const height = args.includes('--tall') ? 3000 : 1500;
const chrome = '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome';
const types = { '.html': 'text/html', '.css': 'text/css', '.js': 'text/javascript', '.svg': 'image/svg+xml', '.png': 'image/png', '.woff2': 'font/woff2' };

const find = (url) => {
  const file = path.join(root, 'site', path.normalize(url));
  return existsSync(file) && statSync(file).isDirectory() ? path.join(file, 'index.html') : file;
};
if (!existsSync(find(page))) { console.error(`There is no site/${page}.`); process.exit(1); }

const server = createServer((request, response) => {
  const { pathname } = new URL(request.url, 'http://site');
  // Chrome's window is never narrower than 500, so the page sits in a frame.
  if (pathname === '/__frame') {
    response.setHeader('content-type', 'text/html');
    return response.end(`<body style="margin:0"><iframe src="/${page}${page ? '/' : ''}" style="border:0;width:393px;height:${height}px"></iframe>`);
  }
  const file = find(pathname);
  if (!existsSync(file)) { response.statusCode = 404; return response.end(); }
  response.setHeader('content-type', types[path.extname(file)] ?? 'application/octet-stream');
  return response.end(readFileSync(file));
}).listen(0, '127.0.0.1', () => {
  mkdirSync(path.join(root, 'site-shots'), { recursive: true });
  const out = path.join(root, 'site-shots', `${page.replaceAll('/', '-') || 'home'}${dark ? '-dark' : ''}.png`);
  const child = spawn(chrome, [
    '--headless', '--no-sandbox', '--disable-gpu', '--hide-scrollbars', '--no-first-run', `--user-data-dir=${mkdtempSync(path.join(tmpdir(), 'shoot-page-'))}`,
    `--blink-settings=preferredColorScheme=${dark ? 0 : 1}`, '--force-device-scale-factor=2', `--window-size=393,${height}`, '--virtual-time-budget=4000',
    `--screenshot=${out}`, `http://127.0.0.1:${server.address().port}/__frame`,
  ], { stdio: 'ignore' });
  const timer = setTimeout(() => child.kill('SIGKILL'), 40_000);
  child.on('close', () => {
    clearTimeout(timer);
    server.close();
    const saved = existsSync(out);
    console.log(saved ? `Saved ${path.relative(root, out)}` : 'Chrome made no picture.');
    process.exit(saved ? 0 : 1);
  });
});
