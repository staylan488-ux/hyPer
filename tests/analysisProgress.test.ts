import { describe, expect, it } from 'vitest';

import { advanceTrail, startTrail, trailAnnouncement, type AnalysisTrail } from '@/lib/analysisProgress';
import type { AnalysisProgress } from '@/lib/foodTrial';
import { createSseReader, parseProgress, productLabel, siteLabel, sseEvent } from '../supabase/functions/analyze-food-trial/progress';

const words = { photos: 0, hint: "six Trader Joe's chicken tikka samosas" };
const run = (meal: { photos: number; hint: string }, steps: AnalysisProgress[]): AnalysisTrail =>
  steps.reduce((trail, step) => advanceTrail(trail, step, meal), startTrail(meal));
const now = (trail: AnalysisTrail) => trail.lines.map(line => line.now);
const done = (trail: AnalysisTrail) => trail.lines.slice(0, -1).map(line => line.done);

describe('analysis trail', () => {
  it('starts with sending photos, or straight at reading a description', () => {
    expect(now(startTrail({ photos: 1, hint: '' }))).toEqual(['Sending your photo']);
    expect(now(startTrail({ photos: 2, hint: 'lunch' }))).toEqual(['Sending your photos']);
    expect(now(startTrail(words))).toEqual(['Reading your description']);
  });

  it('names what Gemini looks at', () => {
    expect(now(run({ photos: 1, hint: '' }, [{ step: 'look' }]))).toEqual(['Sending your photo', 'Looking at your photo']);
    expect(now(run({ photos: 2, hint: 'with rice' }, [{ step: 'look' }])).at(-1)).toBe('Looking at your photos and description');
    // a description alone was already reading: the server's first step changes nothing
    expect(now(run(words, [{ step: 'look' }]))).toEqual(['Reading your description']);
  });

  it('follows a researched meal in order, past steps in the past tense', () => {
    const trail = run(words, [
      { step: 'look' },
      { step: 'search', products: ["Trader Joe's Chicken Tikka Samosas", 'Kirkland Greek Yogurt'] },
      { step: 'compare', pages: 9 },
      { step: 'read', sites: ['traderjoes.com', 'fatsecret.com'] },
      { step: 'estimate' },
    ]);
    expect(now(trail).at(-1)).toBe('Working out portions and macros');
    expect(done(trail)).toEqual(['Read your description', 'Searched the web', 'Compared 9 pages', 'Read traderjoes.com and fatsecret.com']);
    expect(run(words, [{ step: 'search', products: ['A'] }]).lines.at(-1)?.detail).toBe('A');
    expect(now(run(words, [{ step: 'compare', pages: 1 }])).at(-1)).toBe('Checking the page found');
  });

  it('never repeats a step', () => {
    const once = run(words, [{ step: 'search', products: ['A'] }, { step: 'estimate' }]);
    expect(advanceTrail(once, { step: 'search', products: ['A'] }, words)).toBe(once);
  });

  it('announces each step once, with the products searched for', () => {
    expect(trailAnnouncement(run(words, [{ step: 'search', products: ['Fixture samosas'] }]))).toBe('Searching the web: Fixture samosas');
    expect(trailAnnouncement(run(words, [{ step: 'estimate' }]))).toBe('Working out portions and macros');
  });
});

describe('analysis steps on the wire', () => {
  it('names products and sites as people say them', () => {
    expect(productLabel({ brand: "Trader Joe's", product: 'Chicken Tikka Samosas', variant: '' })).toBe("Trader Joe's Chicken Tikka Samosas");
    expect(siteLabel('https://www.traderjoes.com/home/products/pdp/123')).toBe('traderjoes.com');
    expect(siteLabel('not a url')).toBeNull();
  });

  it('accepts only well-formed steps', () => {
    expect(parseProgress({ type: 'progress', step: 'search', products: ['A', 'B'] })).toEqual({ step: 'search', products: ['A', 'B'] });
    expect(parseProgress({ step: 'compare', pages: 4 })).toEqual({ step: 'compare', pages: 4 });
    for (const bad of [null, [], { step: 'search', products: [] }, { step: 'search', products: ['a', 'b', 'c'] }, { step: 'compare', pages: -1 },
      { step: 'compare', pages: 1.5 }, { step: 'read', sites: [7] }, { step: 'thought', text: 'Unused heading' }, { step: 'unknown' }]) {
      expect(parseProgress(bad)).toBeNull();
    }
  });

  it('reads server-sent events split anywhere, in any line ending', () => {
    const seen: string[] = [];
    const reader = createSseReader(data => seen.push(data));
    const wire = `${sseEvent({ a: 1 })}: comment\n\n${'data: {"b":2}\r\n\r\n'}data: {"c":\ndata: 3}\n\ndata: {"d":4}`;
    for (const piece of wire.match(/[\s\S]{1,3}/g)!) reader.push(piece);
    expect(seen).toEqual(['{"a":1}', '{"b":2}', '{"c":\n3}']);
    reader.end();
    expect(seen.at(-1)).toBe('{"d":4}');
  });
});
