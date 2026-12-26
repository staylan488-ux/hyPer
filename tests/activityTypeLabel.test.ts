import { describe, expect, it } from 'vitest';

import { activityTypeLabel } from '@/lib/activityMetrics';
import { resolveActivityTitle } from '@/lib/activitySessions';

describe('activityTypeLabel', () => {
  it('uses the fixed label for a known type', () => {
    expect(activityTypeLabel({ activity_type: 'bike_ride' })).toBe('Bike ride');
  });

  it('uses the user name for a custom "other" activity', () => {
    expect(activityTypeLabel({ activity_type: 'other', custom_type: 'Yoga' })).toBe('Yoga');
  });

  it('falls back to "Other" when the custom name is blank', () => {
    expect(activityTypeLabel({ activity_type: 'other', custom_type: '   ' })).toBe('Other');
    expect(activityTypeLabel({ activity_type: 'other', custom_type: null })).toBe('Other');
  });

  it('ignores a stray custom name on a known type', () => {
    // the DB constraint forbids this pairing, but the UI must not mislabel it
    expect(activityTypeLabel({ activity_type: 'golf', custom_type: 'Yoga' })).toBe('Golf');
  });
});

describe('resolveActivityTitle', () => {
  it('shows the custom name rather than "Other" for a named activity', () => {
    expect(resolveActivityTitle({ activity_type: 'other', custom_type: null, title: null })).toBe('Other');
    // regression: the row title fell back to the raw type label, so a WHOOP
    // ski import read "Other" even though its type label said "Skiing"
    expect(resolveActivityTitle({
      activity_type: 'other', custom_type: 'Skiing', title: null,
    })).toBe('Skiing');
  });

  it('still prefers an explicit user title', () => {
    expect(resolveActivityTitle({
      activity_type: 'other', custom_type: 'Skiing', title: 'Backcountry day',
    })).toBe('Backcountry day');
  });
});
