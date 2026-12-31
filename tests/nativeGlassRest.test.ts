// Moving glass comes to rest when nobody touches the screen, so a phone left
// open (or a simulator left running) stops drawing.
import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const folder = 'native/modules/hyper-glass-field/ios';
const read = (file: string) => readFileSync(`${folder}/${file}`, 'utf8');
const drawing = readdirSync(folder).filter((file) => file.endsWith('.swift') && /CADisplayLink\(target: self/.test(read(file)));

describe('glass at rest', () => {
  it('knows every piece that draws on its own clock', () => {
    expect(drawing.sort()).toEqual(['GlassWorld.swift', 'HyperLiftModule.swift', 'HyperPourModule.swift', 'HyperTideModule.swift', 'LiveGlassView.swift']);
  });

  // The field behind the app has its own, shorter rest (GlassLook.restAfter), and a lift never moves by itself.
  it.each(drawing.filter((file) => file !== 'GlassWorld.swift' && file !== 'HyperLiftModule.swift'))('%s rests after a while and wakes at a touch', (file) => {
    const view = read(file);
    expect(view).toMatch(/: ExpoView, RestingGlass \{/);
    expect(view).toContain('GlassRest.add(self)');
    expect(view).toContain('GlassRest.attach(to: window)');
    expect(view).toContain('>= GlassRest.after');
    expect(view).toMatch(/func touched\(\) \{[^}]*if sleeping \{ update\(\) \}/);
    // Anything new to show also wakes it.
    expect(view).toMatch(/func update\(\) \{[^}]*sleeping = false/);
  });

  it('draws a lift only while it plays, turns or changes', () => {
    expect(read('HyperLiftModule.swift')).toContain('if !running, spin == .zero, going == nil, !stale { rest() }');
  });

  it("slows the day's orb to the other glass's pace once its liquid settles", () => {
    expect(read('HyperTideModule.swift')).toContain('pace(stirred ? 120 : 30)');
    expect(read('LiveGlassView.swift')).toContain('var resting: Float { 30 }');
  });
});
