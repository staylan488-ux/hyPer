import { spawnSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { inflateRawSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';

import { DESIGNER_MOVEMENTS } from '@/lib/designerMovements';
import { EXERCISE_DEMOS, exerciseDemo } from '@/lib/exerciseDemos';
import { gearName } from '@/lib/exerciseNames';
import { movementHowTo } from '@/lib/movementHowTo';

// The how-to animations: which exercises have one, and that every file the
// phone and the guide name is there, small enough and silent (docs/exercise-demos.md).

const ROOT = path.resolve(__dirname, '..');
const APP = path.join(ROOT, 'native/assets/demos');
const SITE = path.join(ROOT, 'site/assets/demos');
const LIFTS = path.join(ROOT, 'native/modules/hyper-glass-field/ios/Resources');
/** The phone draws the lift itself and has only its first moment as a picture. The guide has movies. */
const FILES = [[APP, ['dark.webp', 'light.webp']], [SITE, ['dark.mp4', 'dark.webp', 'light.mp4', 'light.webp']]] as const;
const slugs = EXERCISE_DEMOS.map((demo) => demo.slug);

describe('which exercises have a demo', () => {
  const shared = (name: string, equipment: string | null) => ({ name, equipment, user_id: null });

  it('is a shared exercise by its own name and equipment, however the library spells the equipment', () => {
    for (const demo of EXERCISE_DEMOS) expect(exerciseDemo(shared(demo.name, demo.equipment))?.slug, demo.name).toBe(demo.slug);
    expect(exerciseDemo(shared('Incline Dumbbell Bench Press', 'Dumbbells'))?.slug).toBe('incline-dumbbell-bench-press');
  });

  it('is the sample workout’s shorter name for the same lift', () => {
    expect(exerciseDemo(shared('Incline Dumbbell Press', 'Dumbbell'))?.slug).toBe('incline-dumbbell-bench-press');
    expect(exerciseDemo(shared('Back Squat', 'Barbell'))?.slug).toBe('barbell-back-squat');
  });

  it('is never a person’s own exercise, a near name or other equipment', () => {
    expect(exerciseDemo({ name: 'Lat Pulldown', equipment: 'cable', user_id: 'someone' })).toBeNull();
    // Ownership missing from a joined read is not proof that it is shared.
    expect(exerciseDemo({ name: 'Lat Pulldown', equipment: 'cable' })).toBeNull();
    for (const [name, equipment] of [['Close-Grip Lat Pulldown', 'cable'], ['Machine Lat Pulldown', 'machine'], ['Lat Pulldown', 'machine'], ['Lat Pulldown', null], ['Front Squat', 'barbell'], ['Barbell Back Squat', 'smith machine'], ['Incline Barbell Bench Press', 'smith machine'], ['lat pulldown', 'cable']] as const) {
      expect(exerciseDemo(shared(name, equipment)), `${name}, ${equipment}`).toBeNull();
    }
    expect(exerciseDemo(null)).toBeNull();
  });

  it('is listed once, exists in the library, and has its steps', () => {
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const demo of EXERCISE_DEMOS) {
      expect(demo.slug).toBe(demo.name.toLowerCase().replace(/[^a-z]+/g, '-'));
      expect(gearName(DESIGNER_MOVEMENTS[demo.name]?.[3]), demo.name).toBe(demo.equipment);
      expect(movementHowTo(demo), demo.name).not.toBeNull();
    }
  });
});

describe('the demo files', () => {
  /** Kilobytes of 1,000, as the limits are set. */
  const size = (file: string) => statSync(file).size / 1000;

  it('are all there, and nothing is left over', () => {
    for (const [place, files] of FILES) {
      expect(readdirSync(place).filter((name) => !name.startsWith('.')).sort(), place).toEqual([...slugs].sort());
      for (const slug of slugs) expect(readdirSync(path.join(place, slug)).sort(), slug).toEqual(files);
    }
  });

  it('are named in full for Metro, each in its own place', () => {
    const map = readFileSync(path.join(ROOT, 'native/src/lib/demoStills.ts'), 'utf8');
    for (const slug of slugs) {
      const at = `../../assets/demos/${slug}`;
      expect(map).toContain(`'${slug}': { light: require('${at}/light.webp'), dark: require('${at}/dark.webp') },`);
    }
    expect(map.match(/require\('/g)).toHaveLength(slugs.length * 2);
  });

  it('stay within the size limits', () => {
    for (const slug of slugs) {
      for (const look of ['light', 'dark']) {
        expect(size(path.join(SITE, slug, `${look}.mp4`)), slug).toBeLessThanOrEqual(300);
        expect(size(path.join(SITE, slug, `${look}.webp`)), slug).toBeLessThanOrEqual(25);
        expect(size(path.join(APP, slug, `${look}.webp`)), slug).toBeLessThanOrEqual(40);
      }
      expect(size(path.join(LIFTS, `${slug}.bin`)), slug).toBeLessThanOrEqual(900);
    }
    // 20 MB at most on the phone for all 27, before the App Store packs them.
    const all = slugs.reduce((sum, slug) => sum + size(path.join(LIFTS, `${slug}.bin`)), 0);
    expect(all / slugs.length).toBeLessThanOrEqual(750);
  });

  it('are silent H.264 that starts at once', () => {
    for (const slug of slugs) {
      for (const look of ['light', 'dark']) {
        const file = path.join(SITE, slug, `${look}.mp4`);
        const bytes = readFileSync(file);
        expect(bytes.includes('avc1'), file).toBe(true);
        // No sound track: only a video handler.
        expect(bytes.includes('soun'), file).toBe(false);
        // The index before the picture, or a player waits for the end of the file.
        expect(bytes.indexOf('moov'), file).toBeLessThan(bytes.indexOf('mdat'));
      }
    }
  });

  const hasProbe = !spawnSync('ffprobe', ['-version']).error;
  it.skipIf(!hasProbe)('are 720 by 540 at 30 frames a second, both looks as long as each other', () => {
    for (const slug of slugs) {
      const [light, dark] = ['light', 'dark'].map((look) => {
        const { stdout } = spawnSync('ffprobe', ['-v', 'error', '-show_entries', 'stream=codec_name,width,height,r_frame_rate,nb_frames,pix_fmt', '-of', 'csv=p=0', path.join(SITE, slug, `${look}.mp4`)], { encoding: 'utf8' });
        return stdout.trim();
      });
      expect(light, slug).toMatch(/^h264,720,540,yuv420p,30\/1,\d+$/);
      expect(dark, slug).toBe(light);
    }
  });

  it('are in the app’s folder and not in a list anyone has to scroll past', () => {
    // The picker and every list stay still: only the How to do it section reaches for a demo.
    const users = ['components/ExercisePicker.tsx', 'components/WorkoutDay.tsx', 'components/TrainingChrome.tsx'].filter((file) => existsSync(path.join(ROOT, 'native/src', file)));
    expect(users.length).toBeGreaterThan(0);
    for (const file of users) expect(readFileSync(path.join(ROOT, 'native/src', file), 'utf8'), file).not.toMatch(/demoStills|LiveLift/);
  });
});

describe('the lifts the phone draws', () => {
  type Header = { rawLength: number; arrays: Record<string, { offset: number; count: number; components: number; type: string }>; parts: { name: string; material: string }[]; bones?: unknown[]; frames?: number; fps?: number; nodeCount?: number };
  /** As LiftScene.swift reads it: HYL1, the header's length, the header, the arrays. */
  const read = (name: string) => {
    const bytes = readFileSync(path.join(LIFTS, `${name}.bin`));
    expect(bytes.toString('latin1', 0, 4), name).toBe('HYL1');
    const end = 8 + bytes.readUInt32LE(4);
    const header = JSON.parse(bytes.toString('utf8', 8, end)) as Header;
    const raw = inflateRawSync(bytes.subarray(end));
    expect(raw.length, name).toBe(header.rawLength);
    return { header, raw };
  };
  const lifter = read('lifter').header;

  it('each have their file beside the lifter they share, and nothing else is there', () => {
    expect(readdirSync(LIFTS).filter((name) => !name.startsWith('.')).sort()).toEqual(['body.bin', 'lifter.bin', ...slugs.map((slug) => `${slug}.bin`)].sort());
  });

  it.each(slugs)('%s moves the lifter’s every point and is a whole rep', (slug) => {
    const { header: lift, raw } = read(slug);
    const points = lifter.arrays.position.count + lift.arrays.position.count;
    const corrections = lift.arrays.fixScale.count;
    expect(lift.arrays.openMean.count).toBe(points);
    expect(lift.arrays.fixBasis.count).toBe(points * corrections);
    expect(lift.arrays.rotation.count).toBe(lift.frames! * lift.nodeCount!);
    expect(lift.nodeCount).toBeGreaterThanOrEqual(lifter.bones!.length);
    expect(lift.fps).toBe(30);
    expect(lift.frames! / 30).toBeGreaterThan(3);
    // The weight is glass with a warm body inside, cold as the rep begins and ends. No weight, no warmth.
    const glass = lift.parts.filter((part) => part.material === 'glass');
    for (const part of glass) expect(lift.parts.map(({ name }) => name)).toContain(`${part.name}Core`);
    const heat = Array.from({ length: lift.arrays.heat.count }, (_, frame) => Math.abs(raw.readFloatLE(lift.arrays.heat.offset + frame * 4)));
    expect([heat[0], heat.at(-1)]).toEqual([0, 0]);
    expect(Math.max(...heat)).toBe(glass.length > 0 ? 1 : 0);
  });
});
