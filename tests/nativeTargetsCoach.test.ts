// @vitest-environment happy-dom
import { AuthRetryableFetchError } from '@supabase/supabase-js';
import { act, createElement, useEffect, useRef, type PropsWithChildren } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { create } from 'zustand';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import { noSignInMessage } from '@/lib/sessionUser';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Suggest targets (native/src/app/targets-coach.tsx): a failed request shows
// its error in an alert note, which VoiceOver hears once.

const announce = vi.fn();
// As lib/accessibility's: announces a message when it appears or changes.
function useAnnounce(message: string | null | undefined | false) {
  const last = useRef<string | null>(null);
  useEffect(() => {
    const now = message || null;
    if (now && now !== last.current) announce(now);
    last.current = now;
  }, [message]);
}
// As components/Form's: an alert note announces its text.
const FormNote = ({ children, alert }: PropsWithChildren<{ alert?: boolean }>) => {
  useAnnounce(alert ? String(children) : null);
  return createElement('p', { role: alert ? 'alert' : undefined }, children);
};
const Box = ({ children }: PropsWithChildren) => createElement('div', null, children);
const Capsule = ({ title, onPress, disabled }: { title: string; onPress: () => void; disabled?: boolean }) =>
  createElement('button', { onClick: onPress, disabled }, title);
const getSession = vi.fn();
const getBodyWeightHistorySince = vi.fn<() => Promise<unknown[]>>(async () => []);
const suggest = vi.fn();
const app = create(() => ({ nutritionProfile: { goal: 'maintain' } as { goal: string } | null, macroTarget: { calories: 2600, protein: 160 } }));
const auth = create<{ user: { id: string } | null }>(() => ({ user: { id: 'sample' } }));
let unsaved: { calories: number; protein: number } | null = null;
const buildCoachContext = vi.fn<(...args: unknown[]) => object>(() => ({}));
const loadWeights = vi.fn();
const weights = create(() => ({ latest: { kilograms: 95 } as { kilograms: number } | null, loading: false, failed: false }));

const { default: TargetsCoachSheet } = loadNativeModule<{ default: () => ReturnType<typeof createElement> }>('app/targets-coach.tsx', {
  'expo-router': { router: { back: () => {}, replace: () => {} } },
  'react-native': { Keyboard: { dismiss: () => {} }, ScrollView: Box, TextInput: () => null, View: Box },
  '@/lib/accountScope': { captureAccountScope },
  '@/lib/healthWeights': { getBodyWeightHistorySince },
  '@/lib/nutritionCoach': { buildCoachContext, coachSource: () => 'gemini', coachTrendKgPerWeek: () => null, requestTargetSuggestion: suggest },
  '@/lib/photoAnalysis': { COACH_GOALS_KEY: 'coach-goals' },
  '@/lib/sessionUser': { noSignInMessage },
  '@/lib/supabase': { supabase: { auth: { getSession } } },
  '@/lib/weightTrend': { buildWeightTrend: () => null },
  '@/stores/appStore': { useAppStore: app },
  '@/stores/authStore': { useAuthStore: auth },
  '~/components/BlancText': { BlancText: Box },
  '~/components/Capsule': { Capsule },
  '~/components/Form': { FieldArea: Box, FormNote, ToggleRow: () => null },
  '~/components/GlassButton': { GlassButton: () => null },
  '~/components/Label': { Label: Box },
  '~/components/Row': { Row: Capsule },
  '~/lib/accessibility': { ...silentAccessibility, announce, useAnnounce },
  // Allowed before: the request goes straight out.
  '~/lib/aiConsent': { askAiConsent: async () => true },
  '~/lib/haptics': { haptics: { error: () => {}, success: () => {} } },
  '~/lib/leaveGuard': { useLeaveGuard: () => {} },
  '~/lib/targetEdits': { pendingTargets: () => unsaved },
  '~/platform/previewFlag': { isPreviewActive: () => false },
  '~/lib/you': { useLatestWeighIn: weights, loadWeights },
  '~/components/TargetsEditor': {
    TargetsEditor: ({ review }: { review: { draft: { calories: number }; coach: { rationale: string } } }) =>
      createElement('p', null, review.draft.calories, ' ', review.coach.rationale),
  },
  './targets-calculate': {
    default: ({ onProfileSaved }: { onProfileSaved: (failed: boolean) => void }) =>
      createElement('button', { onClick: () => {
        app.setState({ nutritionProfile: { goal: 'maintain' } });
        onProfileSaved(true);
      } }, 'Finish setup'),
  },
  '~/theme/blanc': { space: { gutter: 16 }, type: { fieldLines: {} }, useBlanc: () => ({ ink: '#000', upcoming: '#777', ground: '#fff' }) },
});

let root: Root;
let host: HTMLDivElement;

  beforeEach(() => {
    announce.mockClear();
    suggest.mockClear();
    buildCoachContext.mockClear();
    weights.setState({ latest: { kilograms: 95 }, failed: false });
    getBodyWeightHistorySince.mockReset().mockResolvedValue([]);
    app.setState({ nutritionProfile: { goal: 'maintain' }, macroTarget: { calories: 2600, protein: 160 } });
    auth.setState({ user: { id: 'sample' } });
    unsaved = null;
  // Own storage, as the other suites do: from Node 25, Node's built-in
  // localStorage (undefined without --localstorage-file) hides happy-dom's.
  const data = new Map<string, string>([['coach-goals', 'Keep my weight while getting stronger']]);
  vi.stubGlobal('localStorage', {
    getItem: (key: string) => data.get(key) ?? null,
    setItem: (key: string, value: string) => { data.set(key, value); },
    removeItem: (key: string) => { data.delete(key); },
  });
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(() => {
  act(() => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

describe('Suggest targets', () => {
  it('returns to the goal after profile setup and waits for an explicit request', async () => {
    app.setState({ nutritionProfile: null });
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('Finish setup');
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toContain('weigh-in failed');
    expect(host.querySelector('button')!.disabled).toBe(false);
    expect(suggest).not.toHaveBeenCalled();
  });

  it('reviews the proposed calories and explanation in the open sheet', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'test', user: { id: 'sample' } } } });
    suggest.mockResolvedValue({ calories: 2160, protein: 150, carbs: 255, fat: 60, rationale: 'Sample rationale' });
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    await act(async () => host.querySelector('button')!.click());
    expect(host.textContent).toBe('2160 Sample rationale');
  });

  it('includes the last known weight even without enough recent measurements for a trend', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'test', user: { id: 'sample' } } } });
    suggest.mockResolvedValue({ calories: 2160, protein: 150, carbs: 255, fat: 60, rationale: 'Sample rationale' });
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    await act(async () => host.querySelector('button')!.click());
    expect(buildCoachContext.mock.lastCall![1]).toBe(95);
    expect(buildCoachContext.mock.lastCall![3]).toMatchObject({ trendKgPerWeek: null });
  });

  it('warns when the last weight is unavailable and offers a retry without sending the goal', async () => {
    weights.setState({ latest: null, failed: true });
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    expect(host.textContent).toContain('last weigh-in');
    await act(async () => [...host.querySelectorAll('button')].find(button => button.textContent === 'Retry weigh-in')!.click());
    expect(loadWeights).toHaveBeenCalledWith({ all: true });
    expect(suggest).not.toHaveBeenCalled();
  });

  it('starts from the targets on Targets, with a change there that is not saved yet', async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: 'test', user: { id: 'sample' } } } });
    suggest.mockResolvedValue({ calories: 2160, protein: 150, carbs: 255, fat: 60, rationale: 'Sample rationale' });
    for (const [now, given] of [[{ calories: 2600, protein: 165 }, 165], [null, 160]] as const) {
      unsaved = now;
      await act(async () => { root.render(createElement(TargetsCoachSheet, { key: given })); });
      await act(async () => host.querySelector('button')!.click());
      expect(buildCoachContext.mock.lastCall![2]).toMatchObject({ protein: given });
    }
  });

  it('shows the error and announces it to VoiceOver once', async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    await act(async () => {
      root.render(createElement(TargetsCoachSheet));
    });
    await act(async () => host.querySelector('button')!.click());

    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Your session expired. Sign out and back in.');
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith('Your session expired. Sign out and back in.');
  });

  it('blames the connection, not the sign-in, when an expired one could not be refreshed offline', async () => {
    getSession.mockResolvedValue({ data: { session: null }, error: new AuthRetryableFetchError('Failed to fetch', 0) });
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    await act(async () => host.querySelector('button')!.click());
    expect(host.querySelector('[role="alert"]')?.textContent).toBe('Couldn’t reach hyPer. Check your connection and try again.');
  });

  it('aborts without calling the coach if the account switches while weight history loads', async () => {
    let finishWeights: (rows: unknown[]) => void = () => {};
    getSession.mockResolvedValue({ data: { session: { access_token: 'token-a', user: { id: 'user-a' } } } });
    auth.setState({ user: { id: 'user-a' } });
    getBodyWeightHistorySince.mockImplementationOnce(() => new Promise((resolve) => { finishWeights = resolve; }));
    await act(async () => { root.render(createElement(TargetsCoachSheet)); });
    await act(async () => { host.querySelector('button')!.click(); });
    // Account B signs in before weight history settles.
    invalidateAccountScope();
    auth.setState({ user: { id: 'user-b' } });
    app.setState({ macroTarget: { calories: 1800, protein: 110 } });
    await act(async () => { finishWeights([]); });
    expect(suggest).not.toHaveBeenCalled();
    expect(buildCoachContext).not.toHaveBeenCalled();
  });
});
