// Takes a lift exported from Blender into the app:
//
//   node native/scripts/lift-take.mjs <folder with <slug>.bin and look.json>
//
// The export's own look.json says how its studio was set up. What is not the same for
// every lift goes into the file's header here, for LiftScene.swift: where the lamps
// stand round, how warm the weight gets, and what the lamp behind the lifter reaches.
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const folder = path.resolve(process.argv[2] ?? '.');
const slug = path.basename(folder);
const bytes = readFileSync(path.join(folder, `${slug}.bin`));
const look = JSON.parse(readFileSync(path.join(folder, 'look.json'), 'utf8'));
if (bytes.toString('latin1', 0, 4) !== 'HYL1') throw new Error(`${slug}.bin is not a lift`);
const end = 8 + bytes.readUInt32LE(4);
const header = JSON.parse(bytes.toString('utf8', 8, end));

const round = (value) => Math.round(value * 1e5) / 1e5;
header.studio = look.studio.center.map(round);
header.glow = header.parts.some((part) => part.material === 'glass') ? round(look.shader.heatGain) : 0;
header.edge = look.themes.light.lights.main.find((lamp) => lamp.name === 'Rim').affects;
// The ends of a dumbbell's handle, inside its glass, are all but black.
for (const part of header.parts) if (/Stub-?1$/.test(part.name)) part.material = 'stub';

const text = Buffer.from(JSON.stringify(header));
const length = Buffer.alloc(4);
length.writeUInt32LE(text.length);
const to = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../modules/hyper-glass-field/ios/Resources', `${slug}.bin`);
writeFileSync(to, Buffer.concat([Buffer.from('HYL1'), length, text, bytes.subarray(end)]));
console.log(`${slug}: ${header.frames} frames, studio ${header.studio}, glow ${header.glow}, edge on ${header.edge.length} parts`);
