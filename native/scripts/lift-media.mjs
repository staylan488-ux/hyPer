// Makes the pictures and movies of a lift from its live file, with the app's own
// renderer, on a Mac with ffmpeg and cwebp:
//
//   node native/scripts/lift-media.mjs <slug> [--stills]
//
// For the phone: its first moment, light and dark, to stand there until it is drawn.
// For the guide: one rep, light and dark, and each movie's own first frame.
// --stills makes only the phone's.
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const SHOTS = path.join(ROOT, 'native/scripts/lift-shots/run.sh');
const files = path.join(ROOT, 'native/modules/hyper-glass-field/ios/Resources');
const [slug, only] = process.argv.slice(2);
if (!slug || !/^[a-z-]+$/.test(slug)) throw new Error('usage: lift-media.mjs <slug> [--stills]');

const scratch = mkdtempSync(path.join(tmpdir(), 'lift-media-'));
const at = (name) => path.join(scratch, name);
const lift = [path.join(files, 'lifter.bin'), path.join(files, `${slug}.bin`)];
const run = (program, args) => execFileSync(program, args, { stdio: ['ignore', 'pipe', 'inherit'] });
const kb = (file) => statSync(file).size / 1000;

/** The sharpest webp that is no larger than this. */
function webp(from, to, most) {
  for (const quality of [96, 93, 90, 86, 82, 78, 72, 65]) {
    run('cwebp', ['-quiet', '-m', '6', '-sharp_yuv', '-q', String(quality), from, '-o', to]);
    if (kb(to) <= most) return;
  }
  throw new Error(`${to} stays over ${most} KB`);
}

/** Whether nothing touches the edge of the picture at any moment. On black, where the floor has no shade. */
function inside(movie) {
  const [width, height] = [72, 54];
  const pixels = execFileSync('ffmpeg', ['-v', 'error', '-i', movie, '-vf', `scale=${width}:${height}:flags=area,format=gray`, '-f', 'rawvideo', '-'], { maxBuffer: 1e8 });
  return pixels.every((light, at) => {
    const [x, y] = [at % width, Math.floor(at / width) % height];
    return light < 20 || (x > 0 && y > 0 && x < width - 1 && y < height - 1);
  });
}

// A lift fills 358 points of a phone this wide, at three pixels each.
writeFileSync(at('shots.json'), JSON.stringify(['light', 'dark'].map((look) => ({ name: look, time: 0, light: look === 'light', width: 1080, height: 810 }))));
run('bash', [SHOTS, ...lift, scratch, at('shots.json')]);
const phone = path.join(ROOT, 'native/assets/demos', slug);
mkdirSync(phone, { recursive: true });
for (const look of ['light', 'dark']) webp(at(`${look}.png`), path.join(phone, `${look}.webp`), 40);

if (only !== '--stills') {
  const site = path.join(ROOT, 'site/assets/demos', slug);
  mkdirSync(site, { recursive: true });
  for (const look of ['light', 'dark']) {
    const [raw, movie] = [at('raw.mkv'), path.join(site, `${look}.mp4`)];
    // Drawn at twice the size, so that every edge is fine. Once without loss, then as small as it has to be.
    const draw = spawn('bash', [SHOTS, ...lift, '--reel', look, '1440', '1080'], { stdio: ['ignore', 'pipe', 'inherit'] });
    const pack = spawn('ffmpeg', ['-v', 'error', '-y', '-f', 'rawvideo', '-pix_fmt', 'bgra', '-s', '1440x1080', '-r', '30', '-i', 'pipe:0', '-vf', 'scale=720:540:flags=area,format=gbrp', '-c:v', 'libx264rgb', '-qp', '0', '-preset', 'ultrafast', raw], { stdio: ['pipe', 'inherit', 'inherit'] });
    draw.stdout.pipe(pack.stdin);
    const ends = await Promise.all([once(draw, 'close'), once(pack, 'close')]);
    if (ends.some(([code]) => code !== 0)) throw new Error(`${slug}, ${look}: the movie was not drawn`);
    if (look === 'dark' && !inside(raw)) throw new Error(`${slug} leaves its picture during the rep: its camera has to stand farther back, or aim elsewhere`);
    for (let crf = 15; ; crf++) {
      run('ffmpeg', ['-v', 'error', '-y', '-i', raw, '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv420p', '-c:v', 'libx264', '-profile:v', 'high', '-preset', 'veryslow', '-crf', String(crf), '-x264-params', 'aq-mode=3:aq-strength=1.1:keyint=300',
        '-colorspace', 'bt709', '-color_primaries', 'bt709', '-color_trc', 'iec61966-2-1', '-color_range', 'tv', '-movflags', '+faststart', '-an', movie]);
      if (kb(movie) <= 230) break;
      if (crf > 30) throw new Error(`${movie} stays too large`);
    }
    run('ffmpeg', ['-v', 'error', '-y', '-i', movie, '-vf', 'scale=in_color_matrix=bt709:in_range=tv:flags=accurate_rnd+full_chroma_int+full_chroma_inp,format=rgb24', '-frames:v', '1', at('first.png')]);
    webp(at('first.png'), path.join(site, `${look}.webp`), 24);
  }
}
rmSync(scratch, { recursive: true });
for (const folder of only === '--stills' ? [phone] : [phone, path.join(ROOT, 'site/assets/demos', slug)]) {
  console.log(run('ls', ['-l', folder]).toString().trim().split('\n').slice(1).map((line) => `${path.relative(ROOT, folder)}/${line.split(/\s+/).at(-1)} ${line.split(/\s+/)[4]}`).join('\n'));
}
