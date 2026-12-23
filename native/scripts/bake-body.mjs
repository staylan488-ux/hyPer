// Bakes Progress's glass body from the shapes in src/lib/anatomy.ts, so the
// phone opens it at once: run `node native/scripts/bake-body.mjs` after changing
// a shape or the order of BODY_MUSCLES. tests/nativeBody.test.ts fails while the
// file is out of date.
//
// Only the right half of each view is kept; the shader mirrors it. For every
// point: the muscle, how far it is from the muscle's edge, from its parts' edges
// and from the body's, how thick the muscle is there, and which way the glass
// faces, bare and with its muscles.
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { deflateRawSync } from 'node:zlib';

import { BODY_MUSCLES, FIGURE, GLASS_FIGURE, HEAD, REGIONS, SILHOUETTE } from '../src/lib/anatomy.ts';

/** Samples to a figure unit. */
const DENSITY = 4;
const { margin: MARGIN, gap: GAP } = GLASS_FIGURE;
const MIDLINE = 50;
const SIDES = ['front', 'back'];
const OUT = new URL('../modules/hyper-glass-field/ios/Resources/body.bin', import.meta.url);

/** What the baked file was made from, so a test can tell when it is out of date. */
export function shapesDigest() {
  return createHash('sha256')
    .update(JSON.stringify({ v: 3, DENSITY, GLASS_FIGURE, BODY_MUSCLES, FIGURE, HEAD, SILHOUETTE, regions: SIDES.map((side) => REGIONS[side].map(({ muscle, cubics }) => [muscle, cubics])) }))
    .digest()
    .subarray(0, 16);
}

const at = ([a, b, c, d], t) => {
  const u = 1 - t;
  return [0, 1].map((k) => u * u * u * a[k] + 3 * u * u * t * b[k] + 3 * u * t * t * c[k] + t * t * t * d[k]);
};
const STEPS = 10;
const segmentsOf = (cubic) => Array.from({ length: STEPS }, (_, i) => [...at(cubic, i / STEPS), ...at(cubic, (i + 1) / STEPS)]);
/** A curve's name whichever way it runs: two parts of one muscle share it. */
const key = (cubic) => {
  const points = cubic.map((p) => p.map((v) => v.toFixed(4)).join());
  return [points.join(' '), [...points].reverse().join(' ')].sort()[0];
};

function inside(x, y, segments) {
  let odd = false;
  for (const [ax, ay, bx, by] of segments) if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd;
  return odd;
}

function bake(side) {
  const left = MIDLINE;
  const top = FIGURE.top - MARGIN;
  const w = Math.round((FIGURE.right + MARGIN - left) * DENSITY);
  const h = Math.round((FIGURE.bottom + MARGIN - top) * DENSITY);
  const px = (i) => left + (i + 0.5) / DENSITY;
  const py = (j) => top + (j + 0.5) / DENSITY;

  const parts = REGIONS[side]
    .filter(({ points }) => points.reduce((sum, [x]) => sum + x, 0) / points.length > MIDLINE)
    .map(({ muscle, cubics }) => ({ muscle: BODY_MUSCLES.indexOf(muscle), cubics, segments: cubics.flatMap(segmentsOf) }));
  // A muscle's own edge: its parts' curves less those two of them share.
  const edges = new Map();
  for (const { muscle, cubics } of parts) {
    const own = edges.get(muscle) ?? new Map();
    for (const cubic of cubics) if (!own.delete(key(cubic))) own.set(key(cubic), cubic);
    edges.set(muscle, own);
  }
  const muscleEdges = new Map([...edges].map(([muscle, own]) => [muscle, [...own.values()].flatMap(segmentsOf)]));

  const headSegments = Array.from({ length: 96 }, (_, i) => [i, i + 1].flatMap((n) => {
    const turn = (n / 96) * Math.PI * 2;
    return [HEAD.cx + HEAD.rx * Math.cos(turn), HEAD.cy + HEAD.ry * Math.sin(turn)];
  }));
  const bodySegments = SILHOUETTE.flatMap(segmentsOf);
  const middle = ([ax, ay, bx, by]) => [(ax + bx) / 2, (ay + by) / 2];
  const inHead = (x, y) => ((x - HEAD.cx) / HEAD.rx) ** 2 + ((y - HEAD.cy) / HEAD.ry) ** 2 < 1;
  const outline = [
    ...headSegments.filter((segment) => !inside(...middle(segment), bodySegments)),
    ...bodySegments.filter((segment) => !inHead(...middle(segment))),
  ].filter(([ax, , bx]) => Math.max(ax, bx) > MIDLINE - 4);

  const body = new Uint8Array(w * h);
  const part = new Int16Array(w * h).fill(-1);
  const muscle = new Int16Array(w * h).fill(-1);
  for (let j = 0; j < h; j += 1) {
    for (let i = 0; i < w; i += 1) {
      const x = px(i);
      const y = py(j);
      const cell = j * w + i;
      if (!inHead(x, y) && !inside(x, y, bodySegments)) continue;
      body[cell] = 1;
      const found = parts.findIndex(({ segments }) => inside(x, y, segments));
      if (found >= 0) {
        part[cell] = found;
        muscle[cell] = parts[found].muscle;
      }
    }
  }

  // Exact distances, so an edge stays smooth between samples.
  const reach = 4;
  const nearest = (lists, choose) => {
    const out = new Float32Array(w * h).fill(reach);
    for (const [name, segments] of lists) {
      for (const [ax, ay, bx, by] of segments) {
        const dx = bx - ax;
        const dy = by - ay;
        const length = dx * dx + dy * dy || 1;
        const i0 = Math.max(0, Math.floor((Math.min(ax, bx) - reach - left) * DENSITY));
        const i1 = Math.min(w - 1, Math.ceil((Math.max(ax, bx) + reach - left) * DENSITY));
        const j0 = Math.max(0, Math.floor((Math.min(ay, by) - reach - top) * DENSITY));
        const j1 = Math.min(h - 1, Math.ceil((Math.max(ay, by) + reach - top) * DENSITY));
        for (let j = j0; j <= j1; j += 1) {
          for (let i = i0; i <= i1; i += 1) {
            const cell = j * w + i;
            if (!choose(cell, name)) continue;
            const x = px(i) - ax;
            const y = py(j) - ay;
            const t = Math.max(0, Math.min(1, (x * dx + y * dy) / length));
            const d = Math.hypot(x - t * dx, y - t * dy);
            if (d < out[cell]) out[cell] = d;
          }
        }
      }
    }
    return out;
  };
  const bodyEdge = nearest([[0, outline]], () => true);
  for (let cell = 0; cell < w * h; cell += 1) if (!body[cell]) bodyEdge[cell] *= -1;
  const muscleEdge = nearest(muscleEdges, (cell, name) => muscle[cell] === name);
  const partEdge = nearest(parts.map(({ segments }, n) => [n, segments]), (cell, name) => part[cell] === name);
  // Clear glass counts as at the edge, so a muscle's own distances fall to nothing there.
  for (let cell = 0; cell < w * h; cell += 1) if (muscle[cell] < 0) muscleEdge[cell] = partEdge[cell] = 0;

  // Blown up like glass: a membrane under even pressure, held at the edge.
  const inflate = (id, mirrored, rounds) => {
    const u = new Float64Array(w * h);
    const push = 1 / DENSITY ** 2;
    for (let round = 0; round < rounds; round += 1) {
      for (let colour = 0; colour < 2; colour += 1) {
        for (let j = 1; j < h - 1; j += 1) {
          for (let i = (j + colour) % 2; i < w - 1; i += 2) {
            const cell = j * w + i;
            const own = id[cell];
            if (own < 0) continue;
            const near = i === 0 ? (mirrored ? u[cell] : 0) : id[cell - 1] === own ? u[cell - 1] : 0;
            const sum = near + (id[cell + 1] === own ? u[cell + 1] : 0) + (id[cell - w] === own ? u[cell - w] : 0) + (id[cell + w] === own ? u[cell + w] : 0);
            u[cell] += 1.95 * ((sum + push) / 4 - u[cell]);
          }
        }
      }
    }
    return Float32Array.from(u, (v) => Math.sqrt(Math.max(0, v)));
  };
  const bodyHeight = inflate(Int16Array.from(body, (v) => (v ? 0 : -1)), true, 800);
  const muscleHeight = inflate(muscle, false, 500);
  const partHeight = inflate(part, false, 260);

  // Which way each surface faces, measured only within itself so nothing leaks across an edge.
  const slope = (height, id, cell, step, mirroredAt0) => {
    const own = id[cell];
    const same = (other) => other >= 0 && other < w * h && id[other] === own;
    const i = cell % w;
    const before = step === 1 && i === 0 ? (mirroredAt0 ? cell : -1) : cell - step;
    const after = step === 1 && i === w - 1 ? -1 : cell + step;
    const a = same(before) ? height[before] : null;
    const b = same(after) ? height[after] : null;
    if (a !== null && b !== null) return ((b - a) * DENSITY) / 2;
    if (b !== null) return (b - height[cell]) * DENSITY;
    if (a !== null) return (height[cell] - a) * DENSITY;
    return 0;
  };
  const face = (gx, gy) => {
    const length = Math.hypot(gx, gy, 1);
    return [-gx / length, gy / length];
  };
  const bodyId = Int16Array.from(body, (v) => (v ? 0 : -1));
  const normals = new Float32Array(w * h * 4);
  for (let cell = 0; cell < w * h; cell += 1) {
    if (!body[cell]) continue;
    const bx = slope(bodyHeight, bodyId, cell, 1, true);
    const by = slope(bodyHeight, bodyId, cell, w, true);
    normals.set(face(bx * 1.15, by * 1.15), cell * 4);
    if (muscle[cell] < 0) {
      normals.set(face(bx * 1.15, by * 1.15), cell * 4 + 2);
      continue;
    }
    const mx = slope(muscleHeight, muscle, cell, 1, false);
    const my = slope(muscleHeight, muscle, cell, w, false);
    const qx = slope(partHeight, part, cell, 1, false);
    const qy = slope(partHeight, part, cell, w, false);
    normals.set(face(bx * 0.7 + mx * 0.8 + qx * 0.3, by * 0.7 + my * 0.8 + qy * 0.3), cell * 4 + 2);
  }
  // Its parts meet in a soft crease, not in steps from one sample to the next.
  for (let round = 0; round < 2; round += 1) {
    const from = Float32Array.from(normals);
    for (let cell = w; cell < w * (h - 1); cell += 1) {
      if (muscle[cell] < 0) continue;
      const i = cell % w;
      const near = [cell, cell - w, cell + w, ...(i ? [cell - 1] : []), ...(i < w - 1 ? [cell + 1] : [])].filter((other) => muscle[other] === muscle[cell]);
      for (const k of [2, 3]) normals[cell * 4 + k] = near.reduce((sum, other) => sum + from[other * 4 + k], 0) / near.length;
    }
  }
  // Bodies and muscles carry on past their edge for the sampler, which blends neighbours.
  const spread = (channel, filled) => {
    let known = Uint8Array.from(filled);
    for (let round = 0; round < 3; round += 1) {
      const next = Uint8Array.from(known);
      for (let j = 1; j < h - 1; j += 1) {
        for (let i = 0; i < w - 1; i += 1) {
          const cell = j * w + i;
          if (known[cell]) continue;
          const near = [cell + 1, cell - w, cell + w, ...(i ? [cell - 1] : [])].filter((other) => known[other]);
          if (!near.length) continue;
          for (const k of [channel, channel + 1]) normals[cell * 4 + k] = near.reduce((sum, other) => sum + normals[other * 4 + k], 0) / near.length;
          next[cell] = 1;
        }
      }
      known = next;
    }
  };
  spread(0, body);
  spread(2, body);

  // Stored as differences along each row, low and high bytes apart: smooth glass packs small.
  const bytes = [];
  bytes.push(Uint8Array.from(muscle, (v) => (v < 0 ? 255 : v)));
  const plane = (values, scale, offset = 0) => bytes.push(Uint8Array.from(values, (v) => Math.max(0, Math.min(255, Math.round((v + offset) * scale)))));
  // Distances to 4 units less one, the body's from one unit outside it.
  plane(bodyEdge, 255 / 4, 1);
  plane(muscleEdge, 255 / 4);
  plane(partEdge, 255 / 4);
  plane(muscleHeight, 255 / 3);
  for (let k = 0; k < 4; k += 1) {
    const low = new Uint8Array(w * h);
    const high = new Uint8Array(w * h);
    for (let j = 0; j < h; j += 1) {
      let last = 0;
      for (let i = 0; i < w; i += 1) {
        const value = Math.round(normals[(j * w + i) * 4 + k] * 4095);
        const change = (value - last) & 0xffff;
        low[j * w + i] = change & 255;
        high[j * w + i] = change >> 8;
        last = value;
      }
    }
    bytes.push(low, high);
  }
  return { w, h, data: Buffer.concat(bytes) };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const views = SIDES.map(bake);
  const packed = deflateRawSync(Buffer.concat(views.map(({ data }) => data)), { level: 9 });
  const header = Buffer.alloc(32);
  shapesDigest().copy(header, 0);
  header.writeUInt16LE(views[0].w, 16);
  header.writeUInt16LE(views[0].h, 18);
  header.writeFloatLE(DENSITY, 20);
  header.writeFloatLE(FIGURE.top - MARGIN, 24);
  header.writeFloatLE(GAP, 28);
  writeFileSync(OUT, Buffer.concat([header, packed]));
  console.log(`body.bin: ${views[0].w} × ${views[0].h} each, ${Math.round((header.length + packed.length) / 1024)} KB`);
}
