import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { KEPT_SEARCH_LIMIT, KEPT_SEARCH_MS, keepSearch, readKeptSearch } from '@/lib/keptSearches';
import type { Food } from '@/types';
import { memoryStorage } from './memoryStorage';

const bar = (name = 'Protein bar · Quest'): Food => ({
  id: 'fatsecret:41:7', user_id: null, name, calories: 190, protein: 21, carbs: 21, fat: 9,
  serving_size: 60, serving_unit: 'g', serving_label: '1 bar', source: 'fatsecret', fdc_id: null,
  external_source: 'fatsecret', external_id: '41:7',
});
const keep = (query: string, foods = [bar()], user = 'user-a') => keepSearch(user, 'fatsecret', query, foods);
const read = (query: string, user = 'user-a') => readKeptSearch(user, 'fatsecret', query);

let phone: Storage;
const keys = () => Array.from({ length: phone.length }, (_, index) => phone.key(index)!);
const listOfWords = () => keys().find((key) => key.endsWith(':user-a'))!;
beforeEach(() => {
  phone = memoryStorage();
  vi.stubGlobal('localStorage', phone);
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T12:00:00Z') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('searches kept on the phone', () => {
  it('gives back the same foods for the same words, account and catalog only', () => {
    keep('Quest');
    expect(read('Quest')).toEqual([bar()]);
    expect(read('Quest bar')).toBeNull();
    expect(read('Quest', 'user-b')).toBeNull();
    expect(readKeptSearch('user-a', 'usda', 'Quest')).toBeNull();
  });

  it('runs out after 30 days, or when the phone’s clock was moved back', () => {
    keep('Quest');
    vi.setSystemTime(Date.now() + KEPT_SEARCH_MS - 1);
    expect(read('Quest')).toEqual([bar()]);
    vi.setSystemTime(Date.now() + 1);
    expect(read('Quest')).toBeNull();
    vi.setSystemTime(new Date('2026-12-24T11:59:59Z'));
    expect(read('Quest')).toBeNull();
    // asked again, the new answer replaces the old one
    keep('Quest', [bar('Protein bar, new recipe')]);
    expect(read('Quest')).toEqual([bar('Protein bar, new recipe')]);
  });

  it('keeps the latest 50 searches per account and leaves nothing of the rest behind', () => {
    keep('mine', [bar()], 'user-b');
    for (let index = 0; index < KEPT_SEARCH_LIMIT; index += 1) keep(`words ${index}`);
    keep('words 0');
    keep('one more');
    expect(read('words 0')).not.toBeNull();
    expect(read('words 1')).toBeNull();
    expect(read('words 2')).not.toBeNull();
    expect(read('one more')).not.toBeNull();
    expect(read('mine', 'user-b')).not.toBeNull();
    // 50 searches and their list for one account, one search and its list for the other
    expect(phone.length).toBe(KEPT_SEARCH_LIMIT + 1 + 2);
    expect(JSON.parse(phone.getItem(listOfWords())!)).toHaveLength(KEPT_SEARCH_LIMIT);
  });

  it('writes one search for an answer, not all of them', () => {
    const foods = Array.from({ length: 20 }, () => bar());
    for (let index = 0; index < KEPT_SEARCH_LIMIT; index += 1) keep(`words ${index}`, foods);
    const written = vi.spyOn(phone, 'setItem');
    keep('one more', foods);
    const size = written.mock.calls.reduce((sum, [, value]) => sum + value.length, 0);
    expect(size).toBeLessThan(2 * JSON.stringify(foods).length);
  });

  it('keeps no empty answer', () => {
    keep('Quest', []);
    expect(phone.length).toBe(0);
  });

  it.each([
    ['cut short', (raw: string) => raw.slice(0, -5)],
    ['of another shape', () => '[]'],
    ['with no foods', () => JSON.stringify({ at: Date.now(), foods: [] })],
    ['with a food missing its calories', (raw: string) => raw.replace('"calories":190', '"calories":null')],
    ['with a food from elsewhere', (raw: string) => raw.replace('"source":"fatsecret"', '"source":"custom"')],
    ['with no date', (raw: string) => raw.replace(/"at":\d+/, '"at":null')],
  ])('asks again for an entry %s', (_, damage) => {
    keep('Quest');
    const key = keys().find((name) => name.endsWith(':Quest'))!;
    phone.setItem(key, damage(phone.getItem(key)!));
    expect(read('Quest')).toBeNull();
    keep('Quest');
    expect(read('Quest')).toEqual([bar()]);
  });

  it('starts a new list when the list of words is damaged', () => {
    keep('Quest');
    phone.setItem(listOfWords(), '{"');
    keep('Barebells');
    expect(read('Barebells')).toEqual([bar()]);
  });

  it('gives its space back when the phone’s storage is full', () => {
    keep('Quest');
    vi.spyOn(phone, 'setItem').mockImplementation(() => { throw new Error('full'); });
    expect(() => keep('Barebells')).not.toThrow();
    expect(read('Barebells')).toBeNull();
    expect(phone.length).toBe(0);
  });

  it('does nothing without storage', () => {
    vi.stubGlobal('localStorage', undefined);
    expect(() => keep('Quest')).not.toThrow();
    expect(read('Quest')).toBeNull();
  });
});
