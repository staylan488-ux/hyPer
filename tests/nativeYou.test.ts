// @vitest-environment happy-dom
import { act, createElement, Fragment, useEffect, type ComponentType, type PropsWithChildren, type ReactElement, type ReactNode } from 'react';
import { createRoot, type Root } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from './helpers/deferred';
import { create } from 'zustand';

import * as dateFns from 'date-fns';

import { captureAccountScope, invalidateAccountScope } from '@/lib/accountScope';
import * as agentActions from '@/lib/agentActions';
import * as agentGrants from '@/lib/agentGrants';
import { createSaveGate } from '@/lib/requestGate';
import * as bodyWeightSummary from '@/lib/bodyWeightSummary';
import * as nutritionCalculator from '@/lib/nutritionCalculator';
import type { NutritionProfile } from '@/lib/nutritionProfile';
import * as decimalText from '@/lib/decimalText';
import * as nutritionWizard from '@/lib/nutritionWizard';
import * as settingsUx from '@/lib/settingsUx';
import * as weightDisplayCore from '@/lib/weightDisplayCore';
import * as weightHistory from '@/lib/weightHistory';
import * as weightTrend from '@/lib/weightTrend';
import * as whoopStatus from '@/lib/whoopStatus';
import type { WhoopLinkStart } from '@/lib/whoopClient';
import * as menu from '../native/src/lib/menu';
import type { MenuAction } from '../native/src/lib/menu';
import * as weightRate from '../native/src/lib/weightRate';
import * as weightTrendLine from '../native/src/lib/weightTrendLine';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { loadTargetEdits } from './helpers/targetEdits';
import { memoryStorage } from './memoryStorage';

type Read = { data: unknown; error: unknown };
type HealthResult = { imported: number };
type YouModule = {
  connectWhoop: () => Promise<{ ok: boolean; message: string } | null>;
  connectOrSyncHealth: () => Promise<boolean>;
  useHealthStore: { getState: () => { enabled: boolean; message: { text: string; alert?: boolean } | null } };
  useTargetsLoaded: (what: 'targets' | 'profile') => { loaded: boolean; failed: boolean; retry: () => void };
  loadTargets: () => Promise<boolean>;
  loadYou: (options?: { force?: boolean }) => Promise<void>;
  useTargetsStore: { getState: () => { status: 'loading' | 'ready' | 'error' } };
};

const saved = { id: 'macro-1', user_id: 'user-1', calories: 2400, protein: 180, carbs: 250, fat: 70, source: 'manual' };
const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);

/** The real lib/you.ts over in-memory stores; only device and backend boundaries are mocked. */
function youHarness() {
  const reads: Array<ReturnType<typeof deferred<Read>>> = [];
  const supabase = {
    from: vi.fn(() => ({
      select: () => ({
        eq: () => ({
          maybeSingle: () => {
            const read = deferred<Read>();
            reads.push(read);
            return read.promise;
          },
        }),
      }),
    })),
  };
  const health = {
    enabledFlag: false,
    connectOrSyncHealthWeights: vi.fn<(userId: string, enabled: boolean) => Promise<HealthResult>>(),
  };
  const preview = { active: false };
  const deleteManualBodyWeight = vi.fn<(userId: string, id: string) => Promise<void>>(async () => {});
  const getNutritionProfile = vi.fn<(userId: string) => Promise<NutritionProfile | null>>(async () => null);
  const getBodyWeightHistorySince = vi.fn<(userId: string, days: number) => Promise<unknown[]>>(async () => []);
  const getAllBodyWeights = vi.fn<(userId: string) => Promise<unknown[]>>(async () => []);
  const setAgentAccess = vi.fn(async () => {});
  const listAgentGrants = vi.fn<() => Promise<agentGrants.AgentGrant[]>>(async () => []);
  const revokeAgentGrant = vi.fn<(clientId: string) => Promise<void>>(async () => {});
  const listAgentActions = vi.fn<(userId: string) => Promise<agentActions.AgentAction[]>>(async () => []);
  const undoAgentAction = vi.fn<(userId: string, action: agentActions.AgentAction) => Promise<{ undoneAt: string; affected: 'nutrition' | 'weight' | 'program' }>>(
    async (_userId, action) => ({
      undoneAt: '2026-11-23T18:00:00.000Z',
      affected: action.undo_payload.kind === 'log_body_weight' ? 'weight' : 'nutrition',
    }),
  );
  const loadSavedMeals = vi.fn(async () => ({ meals: [], error: null }));
  const refreshAfterWrite = vi.fn(async () => {});
  const useAppStore = create(() => ({
    macroTarget: null as typeof saved | null,
    nutritionProfile: null,
    macroTargetLoadedForUserId: null as string | null,
    nutritionProfileLoadedForUserId: null as string | null,
    whoopConnection: null as { id: string } | null,
    updateMacroTarget: vi.fn<(target: unknown) => Promise<void>>(async () => {}),
    updateNutritionProfile: vi.fn<(input: unknown) => Promise<void>>(async () => {}),
    fetchTargetChange: vi.fn(async () => {}),
    fetchSplits: vi.fn(async () => {}),
    connectWhoop: vi.fn<(returnTo: string) => Promise<WhoopLinkStart | null>>(async () => null),
    fetchWhoopConnection: vi.fn(async () => null),
    syncWhoop: vi.fn(async () => null),
  }));
  const saves = { target: createSaveGate(), profile: createSaveGate() };
  const useAuthStore = create(() => ({ user: { id: 'user-1' } as { id: string } | null, earlyAccess: false }));
  const confirmWhoopConnect = vi.fn<(proof: string, receipt: string) => Promise<boolean | null>>(async () => true);
  const openAuthSessionAsync = vi.fn<(url: string, returnTo: string, options: unknown) => Promise<{ type: string; url?: string }>>(
    async () => ({ type: 'success', url: 'app.hyper.mobile://settings?whoop=pending&receipt=browser-response' }),
  );
  const imports = {
    'expo-router': { router: { push: vi.fn() } },
    'expo-web-browser': { openAuthSessionAsync },
    'react-native': { Appearance: { setColorScheme: vi.fn() } },
    zustand: { create },
    '@/lib/accountScope': { captureAccountScope },
    '@/lib/agentActions': { ...agentActions, listAgentActions, undoAgentAction },
    '@/lib/agentGrants': { ...agentGrants, listAgentGrants, setAgentAccess, revokeAgentGrant },
    '@/lib/foodTrial': { getFoodAnalysisMode: () => 'gemini', saveFoodAnalysisMode: vi.fn() },
    '@/lib/bodyWeightSummary': { WEIGHT_TREND_WINDOW_DAYS: 60 },
    '@/lib/healthWeights': {
      HEALTH_SYNC_STOPPED_MESSAGE: 'stopped',
      bodyWeightWindowStart: (days: number, now = new Date()) => new Date(now.getTime() - days * 86_400_000).toISOString(),
      connectOrSyncHealthWeights: health.connectOrSyncHealthWeights,
      deleteManualBodyWeight,
      getAllBodyWeights,
      getBodyWeightHistorySince,
      healthSyncMessage: () => 'Apple Health weight is up to date.',
      isHealthWeightSyncEnabled: () => health.enabledFlag,
      recordManualBodyWeight: vi.fn(),
      setHealthWeightSyncEnabled: (on: boolean) => { health.enabledFlag = on; },
    },
    '@/lib/mealComposition': { decodeMealComposition: () => null },
    '@/lib/nutritionProfile': { getNutritionProfile },
    '@/lib/savedMeals': { loadSavedMeals },
    '@/lib/supabase': { supabase },
    '@/lib/weightDisplayCore': { getPreferredWeightUnit: () => 'lb', setPreferredWeightUnit: vi.fn() },
    '@/lib/weightHistory': weightHistory,
    '@/lib/whoopStatus': whoopStatus,
    '@/lib/whoopClient': { confirmWhoopConnect },
    '@/stores/appStore': { useAppStore, macroTargetSaves: saves.target, nutritionProfileSaves: saves.profile },
    '@/stores/authStore': { useAuthStore },
    '~/lib/aiConsent': { useAiConsentStore: create(() => ({ granted: false })) },
    '~/lib/fuel': { useFuelStore: { getState: () => ({ refreshAfterWrite }) } },
    '~/lib/targetEdits': { resetTargetEdits: vi.fn() },
    '~/platform/previewFlag': { isPreviewActive: () => preview.active },
  };
  const you = loadNativeModule<YouModule>('lib/you.ts', imports);
  return { you, reads, saves, health, preview, useAppStore, useAuthStore, openAuthSessionAsync, confirmWhoopConnect, imports, getNutritionProfile, getBodyWeightHistorySince, getAllBodyWeights, deleteManualBodyWeight, loadSavedMeals, listAgentGrants, setAgentAccess, revokeAgentGrant, listAgentActions, undoAgentAction, refreshAfterWrite };
}

/** The app's own unsaved-target rules over this harness's stores. */
const targetEditsOf = (harness: ReturnType<typeof youHarness>) => loadTargetEdits({
  app: harness.useAppStore,
  auth: harness.useAuthStore,
  read: async () => ({ data: harness.useAppStore.getState().macroTarget, error: null }),
});

let root: Root | null = null;
async function mount(element: ReturnType<typeof createElement>) {
  const container = document.createElement('div');
  root = createRoot(container);
  await act(async () => { root!.render(element); });
  return container;
}

afterEach(async () => {
  if (root) await act(async () => { root!.unmount(); });
  root = null;
});

describe('You waits for the saved targets before starting from them', () => {
  it('reads the targets once when they are not read for this account, and reports when they are', async () => {
    const { you, reads, useAppStore } = youHarness();
    const seen: Array<{ loaded: boolean; failed: boolean }> = [];
    function Probe() {
      const state = you.useTargetsLoaded('targets');
      useEffect(() => { seen.push({ loaded: state.loaded, failed: state.failed }); });
      return null;
    }
    await mount(createElement(Probe));
    expect(reads).toHaveLength(1);
    expect(seen.at(-1)).toEqual({ loaded: false, failed: false });

    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(useAppStore.getState()).toMatchObject({ macroTarget: saved, macroTargetLoadedForUserId: 'user-1' });
    expect(seen.at(-1)).toEqual({ loaded: true, failed: false });
    expect(reads).toHaveLength(1);
  });

  it('says when the read failed and reads again on retry', async () => {
    const { you, reads } = youHarness();
    let latest!: ReturnType<YouModule['useTargetsLoaded']>;
    function Probe() {
      latest = you.useTargetsLoaded('profile');
      return null;
    }
    await mount(createElement(Probe));
    await act(async () => { reads[0].resolve({ data: null, error: new Error('offline') }); });
    expect(latest).toMatchObject({ loaded: false, failed: true });

    await act(async () => { latest.retry(); });
    expect(reads).toHaveLength(2);
    expect(latest.failed).toBe(false);
    await act(async () => { reads[1].resolve({ data: null, error: null }); });
    expect(latest).toMatchObject({ loaded: true, failed: false });
  });

  it('does not read again when the targets are already read for this account', async () => {
    const { you, reads, useAppStore } = youHarness();
    useAppStore.setState({ macroTarget: saved, macroTargetLoadedForUserId: 'user-1' });
    function Probe() {
      you.useTargetsLoaded('targets');
      return null;
    }
    await mount(createElement(Probe));
    expect(reads).toHaveLength(0);
  });
});

describe('Targets saved while an older read runs', () => {
  it('keep the saved numbers when that read lands after the save', async () => {
    const { you, reads, saves, useAppStore, getNutritionProfile } = youHarness();
    const profile = { user_id: 'user-1', goal: 'maintain' } as NutritionProfile;
    getNutritionProfile.mockResolvedValue(profile);
    // Two reads at once (the launch's and the edit sheet's); the second makes the sheet ready.
    const first = you.loadTargets();
    const second = you.loadTargets();
    await act(async () => { reads[1].resolve({ data: saved, error: null }); await second; });
    expect(useAppStore.getState().macroTarget).toEqual(saved);

    // 2,400 → 2,200 lands, as the store's save sets it.
    const changed = { ...saved, calories: 2200 };
    const newer = { ...profile, goal: 'cut' } as NutritionProfile;
    saves.target.saved();
    saves.profile.saved();
    useAppStore.setState({ macroTarget: changed, nutritionProfile: newer as never });
    await act(async () => { reads[0].resolve({ data: saved, error: null }); await first; });
    expect(useAppStore.getState().macroTarget).toEqual(changed);
    expect(useAppStore.getState().nutritionProfile).toBe(newer);

    // A read begun after the save shows what it reads.
    const later = you.loadTargets();
    await act(async () => { reads[2].resolve({ data: changed, error: null }); await later; });
    expect(useAppStore.getState()).toMatchObject({ macroTarget: changed, macroTargetLoadedForUserId: 'user-1' });
  });
});

describe('Edit targets opened before the targets are read', () => {
  type FieldProps = {
    label: string;
    value: string;
    editable?: boolean;
    autoFocus?: boolean;
    onFocus: () => void;
    onBlur: () => void;
    onChangeText: (text: string) => void;
    ref?: (node: unknown) => void;
  };
  type ButtonProps = { title: string; busy?: boolean; disabled?: boolean; onPress: () => void };

  function sheetHarness(focus?: string, review?: { draft: settingsUx.TargetDraft; weighInFailed?: boolean }) {
    const harness = youHarness();
    const edits = targetEditsOf(harness);
    const fields: Record<string, FieldProps> = {};
    const buttons: Record<string, ButtonProps> = {};
    const focused: string[] = [];
    const text = ({ children }: PropsWithChildren) => createElement('span', null, children);
    const { TargetsEditor } = loadNativeModule<{ TargetsEditor: ComponentType<{ review?: typeof review; focus?: string }> }>('components/TargetsEditor.tsx', {
      '~/lib/adaptive': { adaptive: false },
      'react-native': { Keyboard: { dismiss: vi.fn() }, View: Wrap },
      'react-native-keyboard-controller': { KeyboardAwareScrollView: Wrap },
      'react-native-reanimated': { default: { View: Wrap } },
      '~/lib/motion': { rowEnter: undefined },
      '@/lib/settingsUx': settingsUx,
      '@/stores/appStore': { useAppStore: harness.useAppStore },
      '~/components/BlancText': { BlancText: text },
      '~/components/Capsule': { Capsule: (props: ButtonProps) => { buttons[props.title] = props; return null; } },
      '~/components/Form': {
        FieldRow: (props: FieldProps) => {
          fields[props.label] = props;
          props.ref?.({ focus: () => focused.push(props.label) });
          return null;
        },
        FormNote: text,
      },
      '~/components/Label': { Label: Wrap },
      '~/components/Row': { Hairline: () => null },
      '~/components/Section': { Section: Wrap },
      '~/components/SheetHeader': { SheetHeader: () => null },
      '~/lib/format': { formatWhole: (value: number) => String(Math.round(value)) },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/haptics': { haptics: { success: vi.fn(), error: vi.fn() } },
      '~/lib/leaveGuard': { useLeaveGuard: vi.fn(() => (run: () => void = () => {}) => run()) },
      '~/lib/targetEdits': edits,
      '~/lib/you': harness.you,
      '~/theme/blanc': { useBlanc: () => ({ ground: '#fff' }) },
    });
    const { default: Route } = loadNativeModule<{ default: ComponentType }>('app/targets-edit.tsx', {
      'expo-router': { useLocalSearchParams: () => ({ focus }) },
      '~/components/TargetsEditor': { TargetsEditor },
    });
    const Sheet = review ? () => createElement(TargetsEditor, { review }) : Route;
    return { ...harness, edits, Sheet, fields, buttons, focused };
  }

  it('holds the fields and Save until the read, then starts from the saved targets', async () => {
    const { Sheet, reads, fields, buttons, useAppStore } = sheetHarness();
    await mount(createElement(Sheet));

    expect(fields.Calories).toMatchObject({ value: '', editable: false });
    expect(buttons['Save targets'].busy).toBe(true);
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    expect(fields.Calories).toMatchObject({ value: '2400', editable: true });
    expect(fields.Protein.value).toBe('180');
    expect(buttons['Save targets']).toMatchObject({ busy: false, disabled: true });

    await act(async () => { fields.Protein.onChangeText('190'); });
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).toHaveBeenCalledWith(
      expect.objectContaining({ calories: 2400, protein: 190, carbs: 250, fat: 70 }),
    );
  });

  it('keeps the last split while calories are incomplete and holds invalid edits until corrected', async () => {
    const { Sheet, reads, fields, buttons, useAppStore } = sheetHarness();
    const page = await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    for (const text of ['24g50', '2,4', '999999', '0', '']) {
      await act(async () => { fields.Calories.onChangeText(text); });
      expect(fields.Calories.value).toBe(text);
      expect([fields.Carbs.value, fields.Fat.value]).toEqual(['250', '70']);
      expect(buttons['Save targets'].disabled).toBe(true);
      await act(async () => { buttons['Save targets'].onPress(); });
      expect(useAppStore.getState().updateMacroTarget).not.toHaveBeenCalled();
      if (text === '0') expect(page.textContent).toContain('above zero');
    }
    await act(async () => { fields.Calories.onChangeText('2'); });
    expect(fields.Calories.value).toBe('2');
    expect([fields.Carbs.value, fields.Fat.value]).toEqual(['250', '70']);
    await act(async () => { fields.Calories.onChangeText('2800'); });
    expect([fields.Carbs.value, fields.Fat.value]).toEqual(['319', '89']);
    expect(buttons['Save targets'].disabled).toBe(false);
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).toHaveBeenCalledWith(expect.objectContaining({ calories: 2800 }));
  });

  it('keeps Save disabled while the calorie field is hiding its mismatch warning', async () => {
    const { Sheet, reads, fields, buttons, useAppStore } = sheetHarness();
    const page = await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    await act(async () => { fields.Calories.onFocus(); fields.Calories.onChangeText('24'); });
    expect(page.textContent).not.toContain('add up to');
    expect(buttons['Save targets'].disabled).toBe(true);
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).not.toHaveBeenCalled();
    await act(async () => { fields.Calories.onBlur(); });
    expect(page.textContent).toContain('Check your 24 kcal target');
    await act(async () => { fields.Calories.onFocus(); fields.Calories.onChangeText('2450'); });
    expect(buttons['Save targets'].disabled).toBe(false);
  });

  it('still saves a 0 gram macro that was typed', async () => {
    const { Sheet, reads, fields, buttons, useAppStore } = sheetHarness();
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    await act(async () => { fields.Fat.onChangeText('0'); });
    expect(fields.Fat.value).toBe('0');
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).toHaveBeenCalledWith(expect.objectContaining({ fat: 0 }));
  });

  it('moves carbs and fat with a new calorie figure, protein staying put', async () => {
    const { Sheet, reads, fields, buttons, useAppStore } = sheetHarness('calories');
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    // Typed digit by digit, as the keyboard sends it.
    for (const text of ['2', '28', '280', '2800']) {
      await act(async () => { fields.Calories.onChangeText(text); });
    }
    expect([fields.Protein.value, fields.Carbs.value, fields.Fat.value]).toEqual(['180', '319', '89']);
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).toHaveBeenCalledWith(
      expect.objectContaining({ calories: 2800, protein: 180, carbs: 319, fat: 89, source: 'manual' }),
    );
  });

  it('keeps carbs or fat typed by hand when the calories change', async () => {
    const { Sheet, reads, fields } = sheetHarness();
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    await act(async () => { fields.Carbs.onChangeText('300'); });
    await act(async () => { fields.Calories.onChangeText('2800'); });
    // Fat takes the whole change: (2800 − 180×4 − 300×4) / 9.
    expect([fields.Protein.value, fields.Carbs.value, fields.Fat.value]).toEqual(['180', '300', '98']);

    await act(async () => { fields.Fat.onChangeText('60'); });
    await act(async () => { fields.Calories.onChangeText('3000'); });
    expect([fields.Protein.value, fields.Carbs.value, fields.Fat.value]).toEqual(['180', '300', '60']);
  });

  it('puts the cursor in the field it was opened from once the targets arrive', async () => {
    const { Sheet, reads, fields, focused } = sheetHarness('protein');
    await mount(createElement(Sheet));
    expect(fields.Protein.autoFocus).toBe(false);
    expect(focused).toEqual([]);

    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(focused).toEqual(['Protein']);
  });

  it('opens on a change Targets has not saved yet, and saving another number keeps it', async () => {
    const { Sheet, edits, fields, buttons, useAppStore } = sheetHarness();
    useAppStore.setState({ macroTarget: saved, macroTargetLoadedForUserId: 'user-1' });
    edits.beginTargetChange();
    edits.changeTargets({ calories: 2500, protein: 180, carbs: 266, fat: 74, source: 'manual' });
    await mount(createElement(Sheet));
    expect(['Calories', 'Protein', 'Carbs', 'Fat'].map((label) => fields[label].value)).toEqual(['2500', '180', '266', '74']);

    await act(async () => { fields.Protein.onChangeText('190'); });
    await act(async () => { buttons['Save targets'].onPress(); });
    const { updateMacroTarget } = useAppStore.getState();
    expect(updateMacroTarget.mock.calls).toEqual([[expect.objectContaining({ calories: 2500, protein: 190, carbs: 266, fat: 74 })]]);
    // The one it replaced is gone, on this phone too.
    expect(edits.pendingTargets()).toBeNull();
    expect(localStorage).toHaveLength(0);
  });

  it('can put an unsaved change back to the saved numbers', async () => {
    const { Sheet, edits, fields, buttons, useAppStore } = sheetHarness();
    useAppStore.setState({ macroTarget: saved, macroTargetLoadedForUserId: 'user-1' });
    edits.beginTargetChange();
    edits.changeTargets({ calories: 2440, protein: 190, carbs: 250, fat: 70, source: 'manual' });
    await mount(createElement(Sheet));
    await act(async () => { fields.Protein.onChangeText('180'); fields.Calories.onChangeText('2400'); });
    await act(async () => { fields.Carbs.onChangeText('250'); fields.Fat.onChangeText('70'); });
    expect(buttons['Save targets'].disabled).toBe(false);
    await act(async () => { buttons['Save targets'].onPress(); });
    expect(useAppStore.getState().updateMacroTarget).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ calories: 2400, protein: 180, carbs: 250, fat: 70 }));
    expect(edits.pendingTargets()).toBeNull();
  });

  it('offers Try again instead of Save when the read fails', async () => {
    const { Sheet, reads, buttons } = sheetHarness();
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: null, error: new Error('offline') }); });

    expect(buttons['Try again']).toBeDefined();
    await act(async () => { buttons['Try again'].onPress(); });
    expect(reads).toHaveLength(2);
  });

  it('opens at once with numbers the calculator or coach suggested', async () => {
    const { Sheet, fields, buttons } = sheetHarness(undefined, {
      draft: { calories: 2600, protein: 190, carbs: 280, fat: 75, source: 'calculated' },
    });
    await mount(createElement(Sheet));

    expect(fields.Calories).toMatchObject({ value: '2600', editable: true });
    expect(buttons['Save targets'].busy).toBe(false);
  });

  it('offers Done for an unchanged review and reports a failed weigh-in separately', async () => {
    const { Sheet, reads, buttons } = sheetHarness(undefined, {
      draft: { calories: 2400, protein: 180, carbs: 250, fat: 70, source: 'manual' },
      weighInFailed: true,
    });
    const page = await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(buttons.Done).toBeDefined();
    expect(page.textContent).toContain('weigh-in failed');
  });
});

describe('Calculate targets opened before the profile is read', () => {
  const profile: NutritionProfile = {
    user_id: 'user-1', sex: 'male', birth_year: new Date().getFullYear() - 34, height_cm: 180, body_fat_pct: null,
    activity: 'moderately_active', goal: 'cut', rate_pct_per_week: -0.5, unit_system: 'metric',
    adaptive_enabled: true, phase_started_on: '2026-09-01', expenditure_kcal: 2850,
    expenditure_confidence: 'learning', expenditure_updated_at: '2026-10-30',
  };
  type FieldProps = { label: string; value: string };
  type ButtonProps = { title: string; disabled?: boolean; onPress: () => void };

  function calculatorHarness() {
    const harness = youHarness();
    const fields: Record<string, FieldProps> = {};
    const buttons: Record<string, ButtonProps> = {};
    const spinner = vi.fn();
    const review = vi.fn(() => null);
    const recordManualBodyWeight = vi.fn<(userId: string, kilograms: number) => Promise<void>>(async () => {});
    const text = ({ children }: PropsWithChildren) => createElement('span', null, children);
    const Sheet = loadNativeModule<{ default: ComponentType }>('app/targets-calculate.tsx', {
      '@expo/ui/swift-ui': { Host: Wrap, Picker: Wrap, Text: Wrap },
      '@expo/ui/swift-ui/modifiers': { accessibilityLabel: () => null, pickerStyle: () => null, tag: () => null },
      'expo-router': { router: { back: vi.fn(), replace: vi.fn() } },
      'react-native': {
        ActivityIndicator: () => { spinner(); return null; },
        Keyboard: { dismiss: vi.fn() },
        Pressable: Wrap,
        ScrollView: Wrap,
        TextInput: () => null,
        View: Wrap,
      },
      'react-native-reanimated': { default: { View: Wrap } },
      '@/lib/decimalText': decimalText,
      '@/lib/healthWeights': { recordManualBodyWeight },
      '@/lib/nutritionCalculator': nutritionCalculator,
      '@/lib/nutritionWizard': nutritionWizard,
      '@/stores/appStore': { useAppStore: harness.useAppStore },
      '@/stores/authStore': { useAuthStore: harness.useAuthStore },
      '~/components/BlancText': { BlancText: text },
      '~/components/Capsule': { Capsule: (props: ButtonProps) => { buttons[props.title] = props; return null; } },
      '~/components/Form': { ChoiceRow: () => null, NumericInput: () => null, FieldRow: (props: FieldProps) => { fields[props.label] = props; return null; }, FormNote: text },
      '~/components/Label': { Label: Wrap },
      '~/components/RollingText': { RollingText: text },
      '~/components/Row': { Hairline: () => null, Row: () => null },
      '~/components/Section': { Section: Wrap },
      '~/components/SheetHeader': { SheetHeader: () => null },
      '~/components/Stepper': { Stepper: () => null },
      '~/components/TargetsEditor': { TargetsEditor: review },
      '~/lib/format': { formatWhole: (value: number) => String(Math.round(value)) },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/haptics': { haptics: { success: vi.fn(), error: vi.fn(), select: vi.fn() } },
      '~/lib/leaveGuard': { useLeaveGuard: vi.fn(() => (run: () => void = () => {}) => run()) },
      '~/lib/motion': { figureLayout: null },
      '~/lib/you': harness.you,
      '~/theme/blanc': { type: { field: {} }, useBlanc: () => ({ ground: '#fff', ink: '#000', pressed: '#eee', fill: '#ddd' }) },
    }).default;
    return { ...harness, Sheet, fields, buttons, spinner, recordManualBodyWeight, review };
  }

  it('waits for the saved profile, then keeps its learned burn when saved', async () => {
    const { Sheet, reads, fields, buttons, spinner, useAppStore, getNutritionProfile, getAllBodyWeights } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockResolvedValue([{ id: 'w1', kilograms: 82, measured_at: '2026-11-03T07:00:00Z', source: 'manual' }]);
    await mount(createElement(Sheet));

    expect(fields.Age).toBeUndefined();
    expect(spinner).toHaveBeenCalled();
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    expect(fields.Age.value).toBe('34');
    expect(fields.Weight.value).toBe('82');
    expect(fields.Height.value).toBe('180');
    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(useAppStore.getState().updateNutritionProfile).toHaveBeenCalledWith(
      expect.objectContaining({ expenditure_kcal: 2850, expenditure_confidence: 'learning', phase_started_on: '2026-09-01' }),
    );
  });

  it('starts with the last weigh-in even when it predates the trend and does not log it again', async () => {
    const { Sheet, reads, fields, buttons, you, getNutritionProfile, getAllBodyWeights, recordManualBodyWeight } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockResolvedValue([{ id: 'older', kilograms: 95, measured_at: '2024-07-08T07:00:00Z' }]);
    await (you as YouWeights).loadWeights({ all: true });
    expect((you as YouWeights).useWeightStore.getState().history).toEqual([]);
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(fields.Weight.value).toBe('95');
    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(recordManualBodyWeight).not.toHaveBeenCalled();
    expect(getAllBodyWeights).toHaveBeenCalledOnce();
  });

  it('waits for the full history if a recent-only read was empty', async () => {
    const { Sheet, reads, fields, you, getNutritionProfile, getAllBodyWeights } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    await (you as YouWeights).loadWeights();
    const history = deferred<unknown[]>();
    getAllBodyWeights.mockReturnValue(history.promise);
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(fields.Weight).toBeUndefined();
    await act(async () => { history.resolve([{ id: 'older', kilograms: 95, measured_at: '2024-07-08T07:00:00Z' }]); });
    expect(fields.Weight.value).toBe('95');
    expect(getAllBodyWeights).toHaveBeenCalledOnce();
  });

  it('shares the read already underway and respects a newer deletion from the trend window', async () => {
    const { Sheet, reads, fields, you, getNutritionProfile, getAllBodyWeights } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    const history = deferred<unknown[]>();
    getAllBodyWeights.mockReturnValue(history.promise);
    const weights = you as YouWeights;
    const first = weights.loadWeights({ all: true });
    await mount(createElement(Sheet));
    await act(async () => {
      reads[0].resolve({ data: saved, error: null });
      await weights.loadWeights(); // The newer read finds the recent entry gone.
    });
    expect(fields.Weight).toBeUndefined();
    await act(async () => {
      history.resolve([
        { id: 'deleted', kilograms: 80, measured_at: new Date().toISOString() },
        { id: 'older', kilograms: 95, measured_at: '2024-07-08T07:00:00Z' },
      ]);
      await first;
    });
    expect(getAllBodyWeights).toHaveBeenCalledOnce();
    expect(fields.Weight.value).toBe('95');
  });

  it('keeps what was typed when the weights are read again', async () => {
    const { Sheet, reads, fields, you } = calculatorHarness();
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    await act(async () => { (fields.Age as FieldProps & { onChangeText: (text: string) => void }).onChangeText('40'); });

    await act(async () => { await (you as unknown as { loadWeights: () => Promise<void> }).loadWeights(); });
    expect(fields.Age.value).toBe('40');
  });

  it('records no weigh-in when an Apple Health import lands while it is open and the weight is left alone', async () => {
    const { Sheet, reads, fields, buttons, you, getNutritionProfile, getAllBodyWeights, getBodyWeightHistorySince, recordManualBodyWeight } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockResolvedValue([{ id: 'w1', kilograms: 81, measured_at: '2026-11-03T07:00:00Z', source: 'manual' }]);
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(fields.Weight.value).toBe('81');

    getBodyWeightHistorySince.mockResolvedValue([
      { id: 'w2', kilograms: 80.4, measured_at: '2026-11-04T07:00:00Z', source: 'healthkit' },
      { id: 'w1', kilograms: 81, measured_at: '2026-11-03T07:00:00Z', source: 'manual' },
    ]);
    await act(async () => { await (you as unknown as { loadWeights: () => Promise<void> }).loadWeights(); });
    expect(fields.Weight.value).toBe('81');

    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(recordManualBodyWeight).not.toHaveBeenCalled();
  });

  it('records a weigh-in when the weight is changed', async () => {
    const { Sheet, reads, fields, buttons, getNutritionProfile, getAllBodyWeights, recordManualBodyWeight } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockResolvedValue([{ id: 'w1', kilograms: 81, measured_at: '2026-11-03T07:00:00Z', source: 'manual' }]);
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    await act(async () => { (fields.Weight as FieldProps & { onChangeText: (text: string) => void }).onChangeText('79.5'); });
    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(recordManualBodyWeight).toHaveBeenCalledWith('user-1', 79.5);
  });

  it('holds an invalid measurement and reviews targets in place even if a corrected weigh-in fails', async () => {
    const { Sheet, reads, fields, buttons, getNutritionProfile, recordManualBodyWeight, review } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    recordManualBodyWeight.mockRejectedValue(new Error('offline'));
    const page = await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    const weight = (text: string) => (fields.Weight as FieldProps & { onChangeText: (text: string) => void }).onChangeText(text);
    await act(async () => { weight('17..4'); });
    expect(buttons['Save profile and review'].disabled).toBe(true);
    expect(page.textContent).toContain('Enter a weight');
    await act(async () => { weight('79.5'); });
    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(recordManualBodyWeight).toHaveBeenCalledWith('user-1', 79.5);
    expect(review.mock.calls.at(-1)).toContainEqual(expect.objectContaining({
      review: expect.objectContaining({ profileSaved: true, weighInFailed: true }),
    }));
  });

  it('offers to retry a failed weight read before calculating and never saves a placeholder', async () => {
    const { Sheet, reads, fields, buttons, useAppStore, getNutritionProfile, getAllBodyWeights, recordManualBodyWeight } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockRejectedValueOnce(new Error('offline')).mockResolvedValueOnce([
      { id: 'old', kilograms: 95, measured_at: '2024-07-08T07:00:00Z' },
    ]);
    const page = await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });
    expect(page.textContent).toContain('last weigh-in');
    expect(fields.Weight).toBeUndefined();
    expect(buttons['Save profile and review']).toBeUndefined();
    await act(async () => { buttons['Try again'].onPress(); });
    expect(fields.Weight.value).toBe('95');

    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(useAppStore.getState().updateNutritionProfile).toHaveBeenCalled();
    expect(recordManualBodyWeight).not.toHaveBeenCalled();
  });

  it('still records a weight typed after the weights did not load', async () => {
    const { Sheet, reads, fields, buttons, getNutritionProfile, getAllBodyWeights, recordManualBodyWeight } = calculatorHarness();
    getNutritionProfile.mockResolvedValue(profile);
    getAllBodyWeights.mockRejectedValue(new Error('offline'));
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: saved, error: null }); });

    await act(async () => { buttons['Enter weight manually'].onPress(); });
    expect(fields.Weight.value).toBe('');
    expect(buttons['Save profile and review'].disabled).toBe(true);
    await act(async () => { (fields.Weight as FieldProps & { onChangeText: (text: string) => void }).onChangeText('80,5'); });
    await act(async () => { buttons['Save profile and review'].onPress(); });
    expect(recordManualBodyWeight).toHaveBeenCalledWith('user-1', 80.5);
  });

  it('offers Try again when the profile does not load', async () => {
    const { Sheet, reads, buttons, fields } = calculatorHarness();
    await mount(createElement(Sheet));
    await act(async () => { reads[0].resolve({ data: null, error: new Error('offline') }); });

    expect(fields.Age).toBeUndefined();
    await act(async () => { buttons['Try again'].onPress(); });
    expect(reads).toHaveLength(2);
  });
});

describe('Apple Health switch after a failed first sync', () => {
  it('stays on when access was granted and only the first sync failed', async () => {
    const { you, health } = youHarness();
    health.connectOrSyncHealthWeights.mockImplementation(async () => {
      health.enabledFlag = true; // access granted, then the upload failed
      throw new Error('Network request failed');
    });

    await expect(you.connectOrSyncHealth()).resolves.toBe(false);
    expect(you.useHealthStore.getState()).toMatchObject({
      enabled: true,
      message: { text: 'Network request failed', alert: true },
    });
  });

  it('stays off when access was not granted', async () => {
    const { you, health } = youHarness();
    health.connectOrSyncHealthWeights.mockRejectedValue(new Error('Apple Health is unavailable on this device.'));

    await you.connectOrSyncHealth();
    expect(you.useHealthStore.getState().enabled).toBe(false);
  });
});

// Log weight takes a day, today by default, for a weigh-in that was missed.
describe('Logging a missed weigh-in', () => {
  type WeighIns = {
    weighInTime: (day: string, today: string, now?: Date) => Date;
    logWeighIn: (kilograms: number, measuredAt?: Date) => Promise<string | null>;
    useWeightStore: { setState: (state: { all: unknown[] | null }) => void };
  };
  const now = new Date(2026, 10, 7, 18, 45, 30);

  it('takes today’s weigh-in now, and an earlier day’s at the present time of day', () => {
    const you = youHarness().you as unknown as WeighIns;
    expect(you.weighInTime('2026-11-07', '2026-11-07', now)).toBe(now);
    expect(you.weighInTime('2026-11-06', '2026-11-07', now)).toEqual(new Date(2026, 10, 6, 18, 45));
    expect(you.weighInTime('2026-07-15', '2026-11-07', now)).toEqual(new Date(2026, 6, 15, 18, 45));
  });

  it('records the day picked, then reads every weigh-in again when they are all on show', async () => {
    const { you, imports, getAllBodyWeights, getBodyWeightHistorySince } = youHarness();
    const weighIns = you as unknown as WeighIns;
    const record = imports['@/lib/healthWeights'].recordManualBodyWeight;
    const july = new Date(2026, 6, 15, 18, 45);

    await expect(weighIns.logWeighIn(76.2, july)).resolves.toBeNull();
    expect(record).toHaveBeenCalledWith('user-1', 76.2, july);
    expect(getAllBodyWeights).not.toHaveBeenCalled();

    // The weigh-ins list has read them all: one dated before the recent window is listed too.
    weighIns.useWeightStore.setState({ all: [] });
    getBodyWeightHistorySince.mockClear();
    await weighIns.logWeighIn(76.2, july);
    expect(getAllBodyWeights).toHaveBeenCalledTimes(1);
    expect(getBodyWeightHistorySince).not.toHaveBeenCalled();
  });
});

describe('Connecting WHOOP', () => {
  const request = { authorizeUrl: 'https://example.invalid/oauth', proof: 'app-only' };
  it('starts the first import once connected', async () => {
    const { you, useAppStore, confirmWhoopConnect, openAuthSessionAsync } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);

    await expect(you.connectWhoop()).resolves.toEqual({ ok: true, message: 'WHOOP connected.' });
    expect(openAuthSessionAsync).toHaveBeenCalledWith(request.authorizeUrl, whoopStatus.WHOOP_RETURN, expect.anything());
    expect(confirmWhoopConnect).toHaveBeenCalledWith(request.proof, 'browser-response');
    expect(useAppStore.getState().fetchWhoopConnection).toHaveBeenCalledTimes(1);
    expect(useAppStore.getState().syncWhoop).toHaveBeenCalledTimes(1);
  });

  it('does not report a failed link when the final status is still unknown', async () => {
    const { you, useAppStore, confirmWhoopConnect } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);
    confirmWhoopConnect.mockResolvedValueOnce(null);
    await expect(you.connectWhoop()).resolves.toMatchObject({ message: expect.stringContaining('Refresh Connections') });
    expect(useAppStore.getState().syncWhoop).not.toHaveBeenCalled();
  });

  it('starts no import when the sign-in sheet is closed or fails', async () => {
    const { you, useAppStore, openAuthSessionAsync } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);
    openAuthSessionAsync.mockResolvedValueOnce({ type: 'cancel' });
    await expect(you.connectWhoop()).resolves.toBeNull();
    openAuthSessionAsync.mockResolvedValueOnce({ type: 'success', url: 'app.hyper.mobile://settings?whoop=error' });
    await expect(you.connectWhoop()).resolves.toMatchObject({ ok: false });
    expect(useAppStore.getState().syncWhoop).not.toHaveBeenCalled();
  });

  it('does not report a connection or import without signed-in confirmation', async () => {
    const { you, useAppStore, confirmWhoopConnect, openAuthSessionAsync } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);
    openAuthSessionAsync.mockResolvedValueOnce({ type: 'success', url: 'app.hyper.mobile://settings?whoop=connected' });
    await expect(you.connectWhoop()).resolves.toMatchObject({ ok: false });
    expect(confirmWhoopConnect).not.toHaveBeenCalled();
    confirmWhoopConnect.mockResolvedValueOnce(false);
    await expect(you.connectWhoop()).resolves.toMatchObject({ ok: false });
    expect(useAppStore.getState().fetchWhoopConnection).not.toHaveBeenCalled();
    expect(useAppStore.getState().syncWhoop).not.toHaveBeenCalled();
  });

  it('drops a browser return if the account changed while the sheet was open', async () => {
    const { you, useAppStore, confirmWhoopConnect, openAuthSessionAsync } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);
    openAuthSessionAsync.mockImplementationOnce(async () => {
      invalidateAccountScope();
      return { type: 'success', url: 'app.hyper.mobile://settings?whoop=pending&receipt=browser-response' };
    });
    await expect(you.connectWhoop()).resolves.toBeNull();
    expect(confirmWhoopConnect).not.toHaveBeenCalled();
    expect(useAppStore.getState().syncWhoop).not.toHaveBeenCalled();
  });

  it('keeps a failed first import quiet', async () => {
    const { you, useAppStore } = youHarness();
    useAppStore.getState().connectWhoop.mockResolvedValue(request);
    useAppStore.getState().syncWhoop.mockRejectedValue(new Error('offline'));
    await expect(you.connectWhoop()).resolves.toMatchObject({ ok: true });
  });

  it('reads no consent address as connected only with sample data', async () => {
    const { you, useAppStore, preview } = youHarness();
    await expect(you.connectWhoop()).resolves.toMatchObject({ ok: false });
    expect(useAppStore.getState().syncWhoop).not.toHaveBeenCalled();

    preview.active = true;
    await expect(you.connectWhoop()).resolves.toEqual({ ok: true, message: 'WHOOP connected.' });
    expect(useAppStore.getState().syncWhoop).toHaveBeenCalledTimes(1);
  });

  it('says so when signed out', async () => {
    const { you, useAppStore } = youHarness();
    useAppStore.getState().connectWhoop.mockRejectedValue(new Error('You are signed out. Sign in and try again.'));
    await expect(you.connectWhoop()).resolves.toEqual({
      ok: false,
      message: 'Could not start the WHOOP connection. You are signed out. Sign in and try again.',
    });
  });
});

describe('Food analysis after the Mac worker is saved', () => {
  it('shows the saved address on the way back', async () => {
    type RowProps = { title: string; value?: string };
    const rows: Record<string, RowProps> = {};
    const settings = { url: '', provider: 'openai' };
    let focus: (() => void) | null = null;
    const text = ({ children }: PropsWithChildren) => createElement('span', null, children);
    const Screen = loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/analysis.tsx', {
      'expo-router': {
        router: { push: vi.fn() },
        Stack: { Screen: () => null },
        useFocusEffect: (effect: () => void) => {
          focus = effect;
          useEffect(() => effect(), [effect]);
        },
      },
      'react-native': { View: Wrap },
      '@/lib/foodTrial': { getFoodTrialStatus: vi.fn() },
      '@/lib/foodTrialUsage': { foodTrialUsageLine: vi.fn() },
      '@/lib/photoAnalysis': { getPhotoWorkerSettings: () => ({ ...settings }) },
      '@/lib/sessionUser': {},
      '@/lib/supabase': { supabase: {} },
      '~/components/Form': { ChoiceRow: () => null, FormNote: text, ToggleRow: () => null },
      '~/components/Label': { Label: Wrap },
      '~/components/Row': { Hairline: () => null, Row: (props: RowProps) => { rows[props.title] = props; return null; } },
      '~/components/TabScroll': { TabScroll: Wrap },
      '~/lib/accessibility': silentAccessibility,
      '~/lib/aiConsent': { askAiConsent: vi.fn(), setAiConsent: vi.fn(), useAiConsentStore: create(() => ({ granted: true })) },
      // The Mac worker is an early feature: this account has it.
      '~/lib/earlyAccess': { useEarlyAccess: () => true },
      '~/lib/you': { chooseAnalysisMode: vi.fn(), useAnalysisModeStore: create(() => ({ mode: 'worker' })) },
      '~/theme/blanc': { space: { section: 32 } },
    }).default;
    await mount(createElement(Screen));
    expect(rows['Mac worker'].value).toBe('Not set');

    // Saved on the Mac worker screen, then Back.
    settings.url = 'https://studio.tail1234.ts.net';
    await act(async () => { focus?.(); });
    expect(rows['Mac worker'].value).toBe('studio.tail1234.ts.net');
  });
});

// The clock Body weight reads; a test moves it past midnight ('' is the real clock).
const clock = { key: '' };
const clockKey = () => clock.key || dateFns.format(new Date(), 'yyyy-MM-dd');

type ChartProps = { calendar?: weightHistory.WeightChartWindow; summary?: string; span?: string; points?: weightTrend.WeightTrendPoint[]; compact?: boolean };
/** Where the You pages last went. */
const pushed = vi.fn();
type RowSeen = { title: string; detail?: string; value?: string; quiet?: boolean; accessibilityLabel?: string; onPress?: () => void };
type PressSeen = {
  accessibilityLabel?: string;
  accessibilityHint?: string;
  accessibilityActions?: Array<{ name: string; label: string }>;
  onAccessibilityAction?: (event: { nativeEvent: { actionName: string } }) => void;
  onPress?: () => void;
  onLongPress?: () => void;
};
type Modifier = Record<string, unknown> | null;
type PickerSeen = { selection: string; onSelectionChange: (next: string) => void; modifiers?: Modifier[] };
type HostSeen = { matchContents?: boolean | { vertical?: boolean; horizontal?: boolean }; style?: Record<string, unknown>; children?: ReactElement<PickerSeen> };
type SectionListSeen = {
  sections: Array<{ key?: string; title?: string; note?: string; data: unknown[] }>;
  initialNumToRender?: number;
  maxToRenderPerBatch?: number;
  windowSize?: number;
  stickySectionHeadersEnabled?: boolean;
  keyExtractor?: (item: unknown, index: number) => string;
};
type SwipeSeen = { name: string; actions: Array<{ label: string; destructive?: boolean; onPress: () => void }> };
type Seen = {
  /** The Adaptive layout, instead of the previous one. */
  adaptive?: boolean;
  charts?: ChartProps[];
  rows?: RowSeen[];
  pickers?: PickerSeen[];
  hosts?: HostSeen[];
  texts?: Array<{ modifiers?: Modifier[]; children?: unknown }>;
  sections?: Array<{ title: string; note?: string; action?: { title: string } }>;
  lists?: SectionListSeen[];
  swipes?: SwipeSeen[];
  scrolls?: Array<((event: unknown) => void) | undefined>;
  /** Each hold menu's actions, as drawn. */
  holds?: MenuAction[][];
  presses?: PressSeen[];
  alerts?: string[];
};
type YouWeights = YouModule & {
  loadWeights: (options?: { all?: boolean }) => Promise<void>;
  logWeighIn: (kilograms: number, measuredAt?: Date) => Promise<string | null>;
  deleteWeighIn: (entry: unknown) => Promise<boolean>;
  useWeightStore: { getState: () => { history: Array<{ id: string }>; all: Array<{ id: string }> | null; allFailed: boolean; failed: boolean; loading: boolean; loggedRevision: number } };
  resetYou: () => void;
};

function weightScreenImports(you: YouModule, seen: Seen) {
  const text = ({ children }: PropsWithChildren) => createElement('span', null, children);
  const rowMock = { Hairline: () => null, Row: (props: RowSeen) => { seen.rows?.push(props); return null; } };
  const motion = { blockExit: null, figureLayout: null, rowEnter: null, rowExit: null, rowLayout: null };
  const weighInRows = loadNativeModule('components/WeighInRows.tsx', {
    'date-fns': dateFns,
    'react-native': { Alert: { alert: (title: string) => { seen.alerts?.push(title); } }, View: Wrap },
    'react-native-reanimated': { default: { View: Wrap } },
    '@/lib/weightDisplayCore': weightDisplayCore,
    '~/lib/accessibility': silentAccessibility,
    '~/lib/fuel': { dayKey: (date: Date) => dateFns.format(date, 'yyyy-MM-dd') },
    '~/lib/haptics': { haptics: { success: vi.fn(), error: vi.fn() } },
    '~/lib/motion': motion,
    '~/lib/you': you,
    '~/theme/blanc': { useBlanc: () => ({ label: '#fff' }) },
    './BlancText': { BlancText: text },
    './Label': { Label: Wrap },
    './Row': rowMock,
    './SwipeRow': {
      dismissOpenSwipeRow: () => {},
      SwipeRow: (props: PropsWithChildren<SwipeSeen>) => {
        seen.swipes?.push({ name: props.name, actions: props.actions });
        return createElement(Fragment, null, props.children);
      },
    },
  });
  // The real menu's VoiceOver actions and sheet; the hold itself (iOS's context menu) keeps what it offers.
  const holdMenu = loadNativeModule<Record<string, unknown>>('components/HoldMenu.tsx', {
    '~/lib/choices': { presentChoices: vi.fn() },
    'react-native': { ActionSheetIOS: { showActionSheetWithOptions: vi.fn() }, View: Wrap },
    '../../modules/hyper-menu': { HyperMenuView: null, hasHyperMenu: false },
    '~/lib/menu': menu,
    '~/theme/blanc': { radius: { label: 12 }, useBlanc: () => ({ label: '#fff' }) },
    './SwipeRow': { dismissOpenSwipeRow: () => {} },
  });
  return {
    '@expo/ui/swift-ui': {
      Host: (props: PropsWithChildren<HostSeen>) => {
        seen.hosts?.push(props as HostSeen);
        return createElement(Fragment, null, props.children);
      },
      Picker: (props: PropsWithChildren<PickerSeen>) => {
        seen.pickers?.push(props);
        return createElement(Fragment, null, props.children);
      },
      Text: (props: PropsWithChildren<{ modifiers?: Modifier[] }>) => {
        seen.texts?.push(props);
        return createElement(Fragment, null, props.children);
      },
    },
    // Each modifier as what it sets, so a test can read a control's style and labels.
    '@expo/ui/swift-ui/modifiers': {
      accessibilityLabel: (label: string) => ({ accessibilityLabel: label }),
      pickerStyle: (style: string) => ({ pickerStyle: style }),
      tag: (value: string) => ({ tag: value }),
    },
    'date-fns': dateFns,
    'expo-router': { router: { push: pushed }, Stack: { Screen: () => null } },
    'react-native': {
      ActivityIndicator: () => null,
      Alert: { alert: (title: string) => { seen.alerts?.push(title); } },
      Platform: { OS: 'ios' },
      Pressable: (props: PropsWithChildren<PressSeen>) => {
        seen.presses?.push(props);
        return createElement(Fragment, null, props.children);
      },
      RefreshControl: () => null,
      SectionList: (props: SectionListSeen & {
        renderSectionHeader?: (info: { section: SectionListSeen['sections'][number] }) => ReactNode;
        renderItem: (info: { item: unknown; index: number; section: SectionListSeen['sections'][number] }) => ReactNode;
        ListHeaderComponent?: ReactNode;
        ListEmptyComponent?: ReactNode;
        ListFooterComponent?: ReactNode;
        refreshControl?: ReactNode;
      }) => {
        seen.lists?.push(props);
        if (props.sections.length === 0) {
          return createElement(Fragment, null, props.refreshControl, props.ListHeaderComponent, props.ListEmptyComponent, props.ListFooterComponent);
        }
        const limit = props.initialNumToRender ?? Infinity;
        let rendered = 0;
        const nodes: ReactNode[] = [];
        for (let sectionIndex = 0; sectionIndex < props.sections.length; sectionIndex += 1) {
          if (rendered >= limit) break;
          const section = props.sections[sectionIndex];
          nodes.push(createElement(Fragment, { key: `h-${section.key ?? sectionIndex}` }, props.renderSectionHeader?.({ section })));
          for (let index = 0; index < section.data.length && rendered < limit; index += 1) {
            const item = section.data[index];
            const key = props.keyExtractor ? props.keyExtractor(item, index) : `${sectionIndex}-${index}`;
            nodes.push(createElement(Fragment, { key }, props.renderItem({ item, index, section })));
            rendered += 1;
          }
        }
        return createElement(Fragment, null, props.refreshControl, props.ListHeaderComponent, ...nodes, props.ListFooterComponent);
      },
      View: Wrap,
    },
    'react-native-safe-area-context': { initialWindowMetrics: { insets: { top: 59, bottom: 34, left: 0, right: 0 } } },
    'react-native-reanimated': { default: { View: Wrap }, LayoutAnimationConfig: Wrap },
    '@/lib/bodyWeightSummary': bodyWeightSummary,
    '@/lib/weightDisplayCore': weightDisplayCore,
    '@/lib/weightHistory': weightHistory,
    '@/lib/weightTrend': weightTrend,
    '~/components/BlancText': { BlancText: text },
    '~/components/Capsule': { Capsule: () => null },
    '~/components/GlassField': { makeGlassScrollStir: () => () => {} },
    '~/components/HoldMenu': {
      ...holdMenu,
      hasHoldMenu: true,
      HoldMenu: (props: PropsWithChildren<{ actions: MenuAction[] }>) => {
        seen.holds?.push(props.actions);
        return createElement(Fragment, null, props.children);
      },
    },
    '~/components/Label': { Label: Wrap },
    '~/components/RollingText': { RollingText: text },
    '~/components/Row': rowMock,
    '~/components/Section': {
      Section: (props: PropsWithChildren<{ title: string; note?: string; action?: { title: string } }>) => {
        seen.sections?.push(props);
        return createElement(Fragment, null, props.children);
      },
    },
    '~/components/SwipeRow': { dismissOpenSwipeRow: () => {} },
    '~/components/TabScroll': {
      TabScroll: (props: PropsWithChildren<{ onScroll?: (event: unknown) => void }>) => {
        seen.scrolls?.push(props.onScroll);
        return createElement(Fragment, null, props.children);
      },
      tabBarCover: () => 83,
    },
    '~/components/WeighInRows': weighInRows,
    '~/components/WeightChart': { WeightChart: (props: ChartProps) => { seen.charts?.push(props); return null; } },
    '~/lib/accountData': { useCurrentDayKey: clockKey },
    '~/lib/adaptive': { adaptive: seen.adaptive ?? false },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/haptics': { haptics: { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() } },
    '~/lib/motion': motion,
    '~/lib/scrollRoom': { scrollRoomExtra: () => 0 },
    '~/lib/weightRate': weightRate,
    '~/lib/weightTrendLine': weightTrendLine,
    '~/lib/workoutBar': { useWorkoutBarShown: () => false },
    '~/lib/you': you,
    '~/theme/blanc': { space: { gutter: 20, inset: 16, section: 32 }, useBlanc: () => ({ label: '#fff' }), figureLead: () => 0, restingFigure: {} },
  };
}

function loadWeightScreen(you: YouModule, seen: Seen, options: { compile?: boolean } = {}) {
  return loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/weight.tsx', weightScreenImports(you, seen), options).default;
}

type HeroProps = { weight: string | null; unit: string; line: string | null; calendar: weightHistory.WeightChartWindow; loading: boolean; failed: boolean };

/** You itself, over the same lib/you.ts as Body weight; `pressed` collects the weight card's VoiceOver label. */
function loadYouScreen(you: YouModule, seen: Seen, harness: ReturnType<typeof youHarness>, pressed: string[], options: { compile?: boolean } = {}, hero?: HeroProps[], edits = targetEditsOf(harness)) {
  const imports = {
    ...weightScreenImports(you, seen),
    '~/lib/targetEdits': edits,
    '~/components/DailyPage': { usePageHeight: () => 720, Masthead: () => null, DailyLink: (props: RowSeen) => { seen.rows?.push(props); return null; }, ActionLine: Wrap, MainAction: () => null },
    '~/components/WeightHero': { WeightHero: (props: HeroProps) => { hero?.push(props); return null; } },
    '../../../../modules/hyper-glass-field': { HyperTrendView: hero ? () => null : null },
    '~/lib/adaptive': { adaptive: !!hero },
    '~/components/Form': { MenuRow: ({ label }: { label: string }) => createElement('span', null, label) },
    'expo-symbols': { SymbolView: () => null },
    'react-native': {
      Pressable: (props: PropsWithChildren<{ accessibilityLabel?: string }>) => {
        if (props.accessibilityLabel) pressed.push(props.accessibilityLabel);
        return createElement(Fragment, null, props.children);
      },
      RefreshControl: () => null,
      useWindowDimensions: () => ({ fontScale: 1 }),
      View: Wrap,
    },
    '@/lib/agentGrants': agentGrants,
    '@/stores/appStore': { useAppStore: harness.useAppStore },
    '@/stores/authStore': { useAuthStore: harness.useAuthStore },
    '~/components/FuelReminderSetting': { FuelReminderSetting: ({ rows }: { rows: ReactElement }) => rows },
    '~/lib/aiConsent': harness.imports['~/lib/aiConsent'],
    '~/lib/earlyAccess': { useEarlyAccess: () => false },
    '~/lib/format': { formatWhole: String },
    '~/lib/fuel': { dayKey: (date: Date) => dateFns.format(date, 'yyyy-MM-dd') },
    '~/lib/setEntry': {
      chooseEffortScale: vi.fn(),
      EFFORT_SCALE_LABELS: { rir: 'Reps in reserve', rpe: 'RPE' },
      useEffortScaleStore: create(() => ({ scale: 'rir' })),
    },
  };
  return loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/index.tsx', imports, options).default;
}

function loadWeighInsScreen(you: YouModule, seen: Seen, options: { compile?: boolean } = {}) {
  return loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/weigh-ins.tsx', weightScreenImports(you, seen), options).default;
}

// The chart's range picker (Units is the other one on the page).
const rangePicker = (pickers: NonNullable<Seen['pickers']>) => pickers.filter((picker) => picker.selection !== 'lb' && picker.selection !== 'kg').at(-1)!;

const weighIn = (id: string, kilograms: number, measuredAt: string, source = 'manual') => ({
  id, user_id: 'user-1', source, external_id: id, measured_at: measuredAt, kilograms, source_bundle: 'app.hyper', source_name: 'hyPer',
});

function youWeights() {
  const harness = youHarness();
  const you = loadNativeModule<YouWeights>('lib/you.ts', { ...harness.imports, '@/lib/bodyWeightSummary': bodyWeightSummary });
  return { harness, you };
}

describe('Body weight chart', () => {
  afterEach(() => { clock.key = ''; });

  it('reads every weigh-in and draws the days the chosen range covers', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([
      weighIn('w3', 79.5, '2026-11-03T15:00:00Z'),
      weighIn('w2', 79, '2026-10-01T15:00:00Z'),
      weighIn('w1', 78, '2026-05-01T15:00:00Z'),
    ]);
    const charts: ChartProps[] = [];
    const pickers: NonNullable<Seen['pickers']> = [];
    const Screen = loadWeightScreen(you, { charts, pickers });
    await mount(createElement(Screen));

    expect(harness.getAllBodyWeights).toHaveBeenCalledWith('user-1');
    // Three months to start, ending today.
    const threeMonths = charts.at(-1)!.calendar!;
    expect(threeMonths).toMatchObject({ endDay: '2026-11-05', slots: 90 });
    // May to October is a break of months: the line starts again at Oct 1, not on held days before it.
    expect(threeMonths.series[0].date).toBe(dateFns.format(new Date('2026-10-01T15:00:00Z'), 'yyyy-MM-dd'));
    expect(charts.at(-1)!.span).toBe('last 3 months');

    // All goes back to the first weigh-in, six months ago.
    await act(async () => { rangePicker(pickers).onSelectionChange('all'); });
    const everything = charts.at(-1)!.calendar!;
    expect(everything.startDay).toBe(dateFns.format(new Date('2026-05-01T15:00:00Z'), 'yyyy-MM-dd'));
    expect(everything.series.at(-1)!.date).toBe(dateFns.format(new Date('2026-11-03T15:00:00Z'), 'yyyy-MM-dd'));
    // The rate beside the change is the same days' average, at a summary's one decimal.
    expect(charts.at(-1)!.summary).toMatch(/^\+\d+\.\d lb since May\u00a0[0-9]+\u00a0· \+\d+\.\d lb\/wk$/);
  });

  it('draws the chart for someone back after months away', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([
      ...Array.from({ length: 3 }, (_, index) => weighIn(`n${index}`, 70, `2026-11-0${3 - index}T15:00:00Z`)),
      weighIn('old', 90, '2025-01-10T15:00:00Z'),
    ]);
    const charts: ChartProps[] = [];
    const pickers: NonNullable<Seen['pickers']> = [];
    await mount(createElement(loadWeightScreen(you, { charts, pickers })));
    expect(charts.length).toBeGreaterThan(0);
    await act(async () => { rangePicker(pickers).onSelectionChange('all'); });
    // The trend starts again at the first weigh-in back.
    expect(charts.at(-1)!.calendar!.series.at(-1)!.ewmaKg).toBeCloseTo(70, 6);
  });

  it('says when older weigh-ins could not be read, rather than calling the recent ones all of them', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getBodyWeightHistorySince.mockResolvedValue([
      weighIn('w2', 80, '2026-11-03T15:00:00Z'),
      weighIn('w1', 80.4, '2026-10-20T15:00:00Z'),
    ]);
    await you.loadWeights();
    harness.getAllBodyWeights.mockRejectedValue(new Error('offline'));
    const charts: ChartProps[] = [];
    const pickers: NonNullable<Seen['pickers']> = [];
    const page = await mount(createElement(loadWeightScreen(you, { charts, pickers })));
    await act(async () => {});
    expect(page.textContent).toContain('Couldn’t load your older weigh-ins. Pull down to try again.');
    await act(async () => { rangePicker(pickers).onSelectionChange('all'); });
    expect(charts.at(-1)!.span).toBe('recent weigh-ins only');
  });

  it('says when the chosen range has no weigh-ins', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([
      weighIn('w2', 80, '2026-08-01T15:00:00Z'),
      weighIn('w1', 79, '2026-07-20T15:00:00Z'),
    ]);
    const charts: ChartProps[] = [];
    const pickers: NonNullable<Seen['pickers']> = [];
    await mount(createElement(loadWeightScreen(you, { charts, pickers })));
    await act(async () => { rangePicker(pickers).onSelectionChange('1m'); });
    expect(charts.at(-1)!.calendar!.series).toHaveLength(0);
    expect(charts.at(-1)!.summary).toBe('No weigh-ins in the last month');
  });
});

describe('All weigh-ins', () => {
  afterEach(() => { clock.key = ''; });

  it('lists every weigh-in by month, newest first, with each month’s average', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([
      weighIn('n1', 81, '2026-11-02T15:00:00Z'),
      weighIn('o2', 80.5, '2026-10-20T15:00:00Z'),
      weighIn('o1', 79.5, '2026-10-10T15:00:00Z'),
      weighIn('d1', 75, '2025-12-15T15:00:00Z'),
    ]);
    const sections: NonNullable<Seen['sections']> = [];
    const rows: RowSeen[] = [];
    await mount(createElement(loadWeighInsScreen(you, { sections, rows })));
    const months = sections.slice(-3);
    expect(months.map((month) => month.title)).toEqual(['November', 'October', 'December 2025']);
    // Kept on one line at the largest text sizes.
    expect(months[1].note).toBe(`avg\u00a0${weightDisplayCore.formatWeight(80, 'lb')}\u00a0lb`);
    expect(new Set(rows.map((row) => row.title)).size).toBe(4);
  });
});

describe('Weigh-in rows', () => {
  afterEach(() => { clock.key = ''; });

  it('read on one line: when leads, quiet, and VoiceOver hears the weight first', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([weighIn('w1', 80, '2026-11-02T15:00:00Z')]);
    const rows: RowSeen[] = [];
    await mount(createElement(loadWeighInsScreen(you, { rows })));
    const row = rows.at(-1)!;
    const when = dateFns.format(new Date('2026-11-02T15:00:00Z'), 'MMM d, h:mm a');
    expect(row).toMatchObject({ title: when, quiet: true });
    expect(row.detail).toBeUndefined();
    expect(row.accessibilityLabel).toBe(`${weightDisplayCore.formatWeight(80, 'lb')} lb, ${when}`);
  });
});

describe('All weigh-ins with a long history', () => {
  afterEach(() => { clock.key = ''; });

  it('restores a swiped weigh-in in the full list and alerts if deletion fails', async () => {
    const { harness, you } = youWeights();
    const entry = weighIn('w1', 80, new Date().toISOString());
    harness.getAllBodyWeights.mockResolvedValue([entry]);
    harness.deleteManualBodyWeight.mockRejectedValueOnce(new Error('offline'));
    const seen: Seen = { lists: [], swipes: [], alerts: [] };
    await mount(createElement(loadWeighInsScreen(you, seen)));
    await act(async () => { seen.swipes![0].actions[0].onPress(); });
    expect(seen.alerts).toEqual(['Not deleted']);
    expect(seen.lists!.at(-1)!.sections[0].data).toEqual([entry]);
  });

  it('virtualizes weigh-ins in SectionList with a bounded initial draw, preserves swipe delete, and compiles under React Compiler', async () => {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(
      Array.from({ length: 200 }, (_, index) => weighIn(`w${index}`, 80, dateFns.subDays(new Date(2026, 10, 5, 8), index).toISOString())),
    );
    const rows: RowSeen[] = [];
    const lists: SectionListSeen[] = [];
    const swipes: SwipeSeen[] = [];
    const Screen = loadWeighInsScreen(you, { rows, lists, swipes }, { compile: true });
    await mount(createElement(Screen));
    const drawn = () => new Set(rows.map((row) => row.title)).size;
    expect(drawn()).toBe(16);

    const list = lists.at(-1)!;
    expect(list.initialNumToRender).toBe(16);
    expect(list.maxToRenderPerBatch).toBe(16);
    expect(list.windowSize).toBe(7);
    expect(list.stickySectionHeadersEnabled).toBe(false);
    // All 200 entries are handed to SectionList grouped by month so it can virtualize and recycle rows on scroll.
    const totalItems = list.sections.reduce((sum, section) => sum + section.data.length, 0);
    expect(totalItems).toBe(200);

    // Swipe-to-delete on a manual weigh-in deletes it optimistically.
    const firstSwipe = swipes.find((swipe) => swipe.actions.some((action) => action.label === 'Delete'));
    expect(firstSwipe).toBeDefined();
    await act(async () => { firstSwipe!.actions[0].onPress(); });
    expect(harness.deleteManualBodyWeight).toHaveBeenCalledWith('user-1', 'w0');
    expect(you.useWeightStore.getState().all?.some((entry) => entry.id === 'w0')).toBe(false);
  });
});

describe('Reading every weigh-in', () => {
  it.each(['current', 'backdated'])('keeps a %s weigh-in logged while the first full list is on its way', async (when) => {
    const { harness, you } = youWeights();
    const slow = deferred<unknown[]>();
    const measuredAt = when === 'backdated' ? dateFns.subDays(new Date(), 120) : new Date();
    const added = weighIn('new', 82, measuredAt.toISOString());
    const old = weighIn('old', 79, dateFns.subDays(measuredAt, 180).toISOString());
    const existing = when === 'backdated' ? [] : [old];
    harness.getAllBodyWeights.mockReturnValueOnce(slow.promise).mockResolvedValueOnce([added, ...existing]);
    const full = you.loadWeights({ all: true });
    expect(await you.logWeighIn(82, when === 'backdated' ? measuredAt : undefined)).toBeNull();
    expect(harness.getAllBodyWeights).toHaveBeenCalledTimes(2);
    // Only the older request lacks the new entry. It finishes last.
    slow.resolve(existing);
    await full;
    const state = you.useWeightStore.getState();
    expect(state.history.map((entry) => entry.id)).toEqual(when === 'backdated' ? [] : ['new']);
    expect(state.all?.map((entry) => entry.id)).toEqual(when === 'backdated' ? ['new'] : ['new', 'old']);
    expect(state.loading).toBe(false);
  });

  it('says a failed full read failed, even when a recent read lands after it started', async () => {
    const { harness, you } = youWeights();
    const slow = deferred<unknown[]>();
    harness.getAllBodyWeights.mockReturnValueOnce(slow.promise.then(() => { throw new Error('offline'); }));
    const full = you.loadWeights({ all: true });
    await you.loadWeights();
    slow.resolve([]);
    await full;
    const state = you.useWeightStore.getState();
    expect(state.allFailed).toBe(true);
    // The recent read worked, so the screen isn't told the weigh-ins failed.
    expect(state.failed).toBe(false);
  });

  it('keeps a deleted weigh-in deleted when a full read that started before the delete lands after it', async () => {
    const { harness, you } = youWeights();
    const recent = weighIn('recent', 81, new Date().toISOString());
    const old = weighIn('old', 78, '2026-01-01T15:00:00Z');
    harness.getAllBodyWeights.mockResolvedValue([recent, old]);
    await you.loadWeights({ all: true });

    const slow = deferred<unknown[]>();
    harness.getAllBodyWeights.mockReturnValueOnce(slow.promise);
    const full = you.loadWeights({ all: true });
    expect(await you.deleteWeighIn(old)).toBe(true);
    // The read was answered before the delete reached the server.
    slow.resolve([recent, old]);
    await full;
    expect(you.useWeightStore.getState().all?.map((entry) => entry.id)).toEqual(['recent']);
  });

  it('takes a deleted weigh-in out of every list and puts it back where it was if the delete fails', async () => {
    const { harness, you } = youWeights();
    const recent = weighIn('recent', 81, new Date().toISOString());
    const old = weighIn('old', 78, '2026-01-01T15:00:00Z');
    harness.getAllBodyWeights.mockResolvedValue([recent, old]);
    await you.loadWeights({ all: true });

    harness.deleteManualBodyWeight.mockRejectedValueOnce(new Error('offline'));
    const pending = you.deleteWeighIn(old);
    expect(you.useWeightStore.getState().all?.map((entry) => entry.id)).toEqual(['recent']);
    expect(await pending).toBe(false);
    expect(you.useWeightStore.getState().all?.map((entry) => entry.id)).toEqual(['recent', 'old']);
    // It was never among the recent ones, so it doesn't land there.
    expect(you.useWeightStore.getState().history.map((entry) => entry.id)).toEqual(['recent']);

    expect(await you.deleteWeighIn(recent)).toBe(true);
    expect(you.useWeightStore.getState().history).toEqual([]);
    expect(you.useWeightStore.getState().all?.map((entry) => entry.id)).toEqual(['old']);
  });
});

describe('A weigh-in just saved', () => {
  const ago = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString();
  const older = [weighIn('monday', 81, ago(3)), weighIn('spring', 78, ago(200))];
  const ids = (list: Array<{ id: string }> | null) => list?.map(({ id }) => id);
  /** Every weigh-in read, then a log whose reload waits for `reload`. */
  async function logged(entry: ReturnType<typeof weighIn>, kilograms = Number(entry.kilograms), list: unknown[] = older) {
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(list);
    await you.loadWeights({ all: true });
    const reload = deferred<unknown[]>();
    harness.getAllBodyWeights.mockReturnValueOnce(reload.promise);
    harness.imports['@/lib/healthWeights'].recordManualBodyWeight.mockResolvedValueOnce(entry);
    expect(await you.logWeighIn(kilograms)).toBeNull();
    return { harness, you, state: () => you.useWeightStore.getState(), land: (rows: unknown[]) => act(async () => { reload.resolve(rows); }) };
  }

  it('shows without waiting for the history to be read again, and that read changes nothing', async () => {
    const today = weighIn('today', 82, ago(0));
    const { state, land } = await logged(today);
    expect(ids(state().history)).toEqual(['today', 'monday']);
    expect(ids(state().all)).toEqual(['today', 'monday', 'spring']);
    await land([today, ...older]);
    expect(ids(state().history)).toEqual(['today', 'monday']);
    expect(ids(state().all)).toEqual(['today', 'monday', 'spring']);
    expect(state().loading).toBe(false);
  });

  it('takes the place of an earlier one in the same minute, beside a reading from Apple Health', async () => {
    const minute = ago(0);
    const health = { ...weighIn('scale', 81.8, minute), source: 'apple_health', external_id: 'scale' };
    const first = weighIn('today', 82, minute);
    const { state } = await logged({ ...first, kilograms: 81.4 }, 81.4, [first, health, ...older]);
    expect(ids(state().history)).toEqual(['today', 'scale', 'monday']);
    expect(state().history[0]).toMatchObject({ kilograms: 81.4 });
    expect(state().loggedRevision).toBe(0);
  });

  it('takes its place by date when it is for an earlier day', async () => {
    const { state } = await logged(weighIn('last week', 80, ago(6)));
    expect(ids(state().history)).toEqual(['monday', 'last week']);
    // Before the recent weigh-ins it is only among all of them.
    const missed = await logged(weighIn('winter', 77, ago(300)));
    expect(ids(missed.state().history)).toEqual(['monday']);
    expect(ids(missed.state().all)).toEqual(['monday', 'spring', 'winter']);
  });

  it('never stands for the whole history before that has been read', async () => {
    const { harness, you } = youWeights();
    const today = weighIn('today', 82, ago(0));
    const reload = deferred<unknown[]>();
    harness.getBodyWeightHistorySince.mockReturnValueOnce(reload.promise);
    harness.imports['@/lib/healthWeights'].recordManualBodyWeight.mockResolvedValueOnce(today);
    // The sheet stays up until the weigh-in is there to be seen.
    let closed = false;
    const logging = you.logWeighIn(82).then((failure) => { closed = true; return failure; });
    await act(async () => {});
    expect(closed).toBe(false);
    expect(you.useWeightStore.getState()).toMatchObject({ history: [], all: null, loading: true, loggedRevision: 0 });
    await act(async () => { reload.resolve([today, older[0]]); });
    expect(await logging).toBeNull();
    expect(ids(you.useWeightStore.getState().history)).toEqual(['today', 'monday']);
    expect(you.useWeightStore.getState().loggedRevision).toBe(1);

    // A history that did not load is no moment to celebrate.
    const failing = youWeights();
    failing.harness.getBodyWeightHistorySince.mockRejectedValueOnce(new Error('offline'));
    failing.harness.imports['@/lib/healthWeights'].recordManualBodyWeight.mockResolvedValueOnce(today);
    expect(await failing.you.logWeighIn(82)).toBeNull();
    await act(async () => {});
    expect(failing.you.useWeightStore.getState()).toMatchObject({ history: [], failed: true, loggedRevision: 0 });
  });

  it('is not hidden by a read that left before it was saved', async () => {
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(older);
    await you.loadWeights({ all: true });
    const left = deferred<unknown[]>();
    harness.getAllBodyWeights.mockReturnValueOnce(left.promise).mockReturnValueOnce(new Promise(() => {}));
    void you.loadWeights({ all: true });
    harness.imports['@/lib/healthWeights'].recordManualBodyWeight.mockResolvedValueOnce(weighIn('today', 82, ago(0)));
    await you.logWeighIn(82);
    await act(async () => { left.resolve(older); });
    expect(ids(you.useWeightStore.getState().history)).toEqual(['today', 'monday']);
    expect(ids(you.useWeightStore.getState().all)).toEqual(['today', 'monday', 'spring']);
  });

  it('stays deleted when it is deleted before the history is read again', async () => {
    const today = weighIn('today', 82, ago(0));
    const { you, state, land } = await logged(today);
    expect(await you.deleteWeighIn(today)).toBe(true);
    await land([today, ...older]);
    expect(ids(state().history)).toEqual(['monday']);
    expect(ids(state().all)).toEqual(['monday', 'spring']);
  });

  it('shows nothing when the save failed, or when the account changed meanwhile', async () => {
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(older);
    await you.loadWeights({ all: true });
    const record = harness.imports['@/lib/healthWeights'].recordManualBodyWeight;
    record.mockRejectedValueOnce(new Error('offline'));
    expect(await you.logWeighIn(82)).toBe('offline');
    expect(ids(you.useWeightStore.getState().history)).toEqual(['monday']);

    const save = deferred<unknown>();
    record.mockReturnValueOnce(save.promise);
    const logging = you.logWeighIn(82);
    invalidateAccountScope();
    you.resetYou();
    harness.useAuthStore.setState({ user: { id: 'user-2' } });
    const theirs = [weighIn('theirs', 60, ago(1))];
    harness.getAllBodyWeights.mockResolvedValue(theirs);
    await you.loadWeights({ all: true });
    save.resolve(weighIn('today', 82, ago(0)));
    expect(await logging).toBeNull();
    expect(you.useWeightStore.getState()).toMatchObject({ history: theirs, all: theirs, loggedRevision: 0 });
  });
});

describe('A new weigh-in', () => {
  it('is counted once saved and on show, and nothing else is', async () => {
    const { harness, you } = youWeights();
    const counted = () => you.useWeightStore.getState().loggedRevision;
    const record = harness.imports['@/lib/healthWeights'].recordManualBodyWeight;
    const entry = weighIn('w1', 81, new Date().toISOString());
    harness.getAllBodyWeights.mockResolvedValue([entry]);
    expect(counted()).toBe(0);
    await you.loadWeights({ all: true });
    expect(counted()).toBe(0);

    // It counts as it shows, once saved; the reload behind it adds nothing.
    const reload = deferred<unknown[]>();
    harness.getAllBodyWeights.mockReturnValueOnce(reload.promise);
    const save = deferred<unknown>();
    record.mockReturnValueOnce(save.promise);
    const logging = you.logWeighIn(82);
    await act(async () => {});
    expect(counted()).toBe(0);
    const second = weighIn('w2', 82, new Date().toISOString());
    save.resolve(second);
    expect(await logging).toBeNull();
    expect(counted()).toBe(1);
    expect(you.useWeightStore.getState().all).toHaveLength(2);
    await act(async () => { reload.resolve([second, entry]); });
    expect(counted()).toBe(1);
    expect(you.useWeightStore.getState().all).toHaveLength(2);

    record.mockRejectedValueOnce(new Error('Could not save that weigh-in.'));
    expect(await you.logWeighIn(83)).toBe('Could not save that weigh-in.');
    expect(counted()).toBe(1);

    // Same-minute correction (upserts an existing entry id) does not celebrate.
    record.mockResolvedValueOnce(entry);
    harness.getAllBodyWeights.mockResolvedValueOnce([entry]);
    expect(await you.logWeighIn(81.5)).toBeNull();
    expect(counted()).toBe(1);

    // Saved and on show, it counts though the reload behind it fails.
    record.mockResolvedValueOnce(weighIn('w3', 82.5, new Date().toISOString()));
    harness.getAllBodyWeights.mockRejectedValueOnce(new Error('offline'));
    expect(await you.logWeighIn(82.5)).toBeNull();
    await act(async () => {});
    expect(counted()).toBe(2);
    expect(you.useWeightStore.getState().history[0].id).toBe('w3');

    expect(await you.deleteWeighIn(entry)).toBe(true);
    harness.deleteManualBodyWeight.mockRejectedValueOnce(new Error('offline'));
    expect(await you.deleteWeighIn(weighIn('w2', 82, new Date().toISOString()))).toBe(false);
    await you.loadWeights();
    await you.loadWeights({ all: true });
    expect(counted()).toBe(2);

    you.resetYou();
    expect(counted()).toBe(0);
  });
});

describe('Leaving an account', () => {
  it('forgets which weigh-ins were deleted, so a later read lists everything the account has', async () => {
    const { harness, you } = youWeights();
    const entry = weighIn('w1', 81, new Date().toISOString());
    harness.getAllBodyWeights.mockResolvedValue([entry]);
    await you.loadWeights({ all: true });
    expect(await you.deleteWeighIn(entry)).toBe(true);
    await you.loadWeights({ all: true });
    expect(you.useWeightStore.getState().all).toEqual([]);

    you.resetYou();
    await you.loadWeights({ all: true });
    expect(you.useWeightStore.getState().all?.map((each) => each.id)).toEqual(['w1']);
  });

  it('lets go of an unsaved target change', () => {
    const { harness, you } = youWeights();
    you.resetYou();
    expect(harness.imports['~/lib/targetEdits'].resetTargetEdits).toHaveBeenCalledOnce();
  });
});

describe("Body weight's Recent", () => {
  afterEach(() => { clock.key = ''; });

  const at = (date: number, hour: number) => new Date(2026, 10, date, hour).toISOString();
  const spoken = (kilograms: number, when: string) => `${weightDisplayCore.formatWeight(kilograms, 'lb')} lb, ${when}`;
  // The weigh-in rows drawn, by what VoiceOver hears.
  const listed = (rows: RowSeen[]) => [...new Set(rows.filter((row) => row.accessibilityLabel?.includes(' lb, ')).map((row) => row.accessibilityLabel))];
  const three = () => [weighIn('w3', 81, at(5, 8)), weighIn('w2', 80.5, at(4, 8)), weighIn('w1', 80, at(3, 8))];

  async function open(entries: ReturnType<typeof weighIn>[], adaptive = false) {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(entries);
    const rows: RowSeen[] = [];
    const sections: NonNullable<Seen['sections']> = [];
    const Screen = loadWeightScreen(you, { rows, sections, adaptive });
    const page = await mount(createElement(Screen));
    rows.length = 0;
    sections.length = 0;
    await act(async () => { root!.render(createElement(Screen)); });
    return { you, rows, sections, page };
  }

  it('starts at the weigh-in before the figure’s, and still leads to every one', async () => {
    const { rows, sections, page } = await open(three());
    // The figure says the latest weigh-in…
    expect(page.textContent).toContain('Today, 8:00 AM');
    // …so Recent begins with the one before it.
    expect(listed(rows)).toEqual([spoken(80.5, 'Nov 4, 8:00 AM'), spoken(80, 'Nov 3, 8:00 AM')]);
    expect(sections.map((section) => section.title)).toContain('Recent');
    // Everything fits in Recent, but the latest weigh-in's row (and its Delete) is in All weigh-ins.
    expect(rows.some((row) => row.title === 'All weigh-ins')).toBe(true);
  });

  it('shows the six previous weigh-ins and a link to the full list without repeating the count', async () => {
    const entries = Array.from({ length: 9 }, (_, index) => weighIn(String(index), 80 - index, at(5 - index, 8)));
    const { rows } = await open(entries);
    expect(listed(rows)).toHaveLength(6);
    const all = rows.find((row) => row.title === 'All weigh-ins');
    expect(all).toBeDefined();
    expect(all?.value).toBeUndefined();
  });

  it('is left to All weigh-ins in the Adaptive layout, where the chart already shows the recent ones', async () => {
    const { rows, sections, page } = await open(three(), true);
    expect(page.textContent).toContain('Today, 8:00 AM');
    expect(sections.map((section) => section.title)).not.toContain('Recent');
    expect(listed(rows)).toEqual([]);
    expect(rows.map((row) => row.title)).toEqual(['All weigh-ins', 'Apple Health']);
  });

  it('offers no weigh-ins to open in the Adaptive layout until there is one', async () => {
    const { rows } = await open([], true);
    expect(rows.map((row) => row.title)).toEqual(['Apple Health']);
  });

  it('is left out with only one weigh-in, while All weigh-ins still opens it', async () => {
    const { rows, sections, page } = await open([weighIn('w1', 81, at(5, 8))]);
    expect(page.textContent).toContain('Today, 8:00 AM');
    expect(sections.map((section) => section.title)).not.toContain('Recent');
    expect(listed(rows)).toEqual([]);
    expect(rows.some((row) => row.title === 'All weigh-ins')).toBe(true);
  });

  it('moves the figure and the list on when the latest weigh-in is deleted elsewhere', async () => {
    const entries = three();
    const { you, rows, sections, page } = await open(entries);

    rows.length = 0;
    await act(async () => { await (you as YouWeights).deleteWeighIn(entries[0]); });
    expect(page.textContent).toContain('Nov 4, 8:00 AM');
    expect(page.textContent).not.toContain('Today, 8:00 AM');
    expect(listed(rows)).toEqual([spoken(80, 'Nov 3, 8:00 AM')]);

    // Down to one: Recent goes, All weigh-ins stays.
    rows.length = 0;
    sections.length = 0;
    await act(async () => { await (you as YouWeights).deleteWeighIn(entries[1]); });
    expect(page.textContent).toContain('Nov 3, 8:00 AM');
    expect(sections.map((section) => section.title)).not.toContain('Recent');
    expect(listed(rows)).toEqual([]);
    expect(rows.some((row) => row.title === 'All weigh-ins')).toBe(true);
  });
});

describe("Body weight's latest weigh-in", () => {
  afterEach(() => { clock.key = ''; });

  const at = (date: number, hour: number) => new Date(2026, 10, date, hour).toISOString();

  async function open(entries: ReturnType<typeof weighIn>[]) {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(entries);
    const seen: Seen = { holds: [], presses: [], alerts: [], rows: [] };
    const page = await mount(createElement(loadWeightScreen(you, seen)));
    // The figure's button, as last drawn.
    const hero = () => seen.presses!.filter((props) => props.accessibilityLabel?.startsWith('Body weight')).at(-1)!;
    const settle = () => act(async () => { for (let tick = 0; tick < 10; tick += 1) await Promise.resolve(); });
    return { harness, seen, page, hero, settle };
  }

  it('holds for its Delete, as its row would, and offers it to VoiceOver; a tap still logs a weigh-in', async () => {
    const { harness, seen, page, hero, settle } = await open([weighIn('w2', 81, at(5, 8)), weighIn('w1', 80.5, at(4, 8))]);
    const held = seen.holds!.at(-1)!;
    expect(held.map((action) => action.title)).toEqual(['Delete weigh-in']);
    // It leaves at once, as a row's Delete does, without asking.
    expect(held[0]).toMatchObject({ destructive: true, removes: true });
    expect(hero().accessibilityActions).toEqual([{ name: 'menu:0', label: 'Delete weigh-in' }]);
    // iOS's context menu owns the hold.
    expect(hero().onLongPress).toBeUndefined();
    expect(hero().accessibilityHint).toBe('Logs a weigh-in');

    // VoiceOver's Delete takes the rows' path: the figure moves to the one before.
    await act(async () => { hero().onAccessibilityAction!({ nativeEvent: { actionName: 'menu:0' } }); });
    await settle();
    expect(harness.deleteManualBodyWeight).toHaveBeenCalledWith('user-1', 'w2');
    expect(page.textContent).toContain('Nov 4, 8:00 AM');
    expect(page.textContent).not.toContain('Today, 8:00 AM');
    expect(seen.alerts).toEqual([]);
  });

  it('runs the same delete from the hold, and puts the weigh-in back with an alert when it fails', async () => {
    const { harness, seen, page, settle } = await open([weighIn('w2', 81, at(5, 8)), weighIn('w1', 80.5, at(4, 8))]);
    harness.deleteManualBodyWeight.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { seen.holds!.at(-1)![0].run!(); });
    await settle();
    expect(harness.deleteManualBodyWeight).toHaveBeenCalledWith('user-1', 'w2');
    expect(seen.alerts).toEqual(['Not deleted']);
    expect(page.textContent).toContain('Today, 8:00 AM');
  });

  it('offers nothing to hold for a weigh-in from Apple Health, which stays in Health', async () => {
    const { seen, hero } = await open([weighIn('h1', 81, at(5, 8), 'healthkit'), weighIn('w1', 80.5, at(4, 8))]);
    expect(seen.holds!.at(-1)).toEqual([]);
    expect(hero().accessibilityActions).toBeUndefined();
  });
});

it('shows that food analysis will ask first until this account has allowed it', async () => {
  const { harness, you } = youWeights();
  const rows: RowSeen[] = [];
  await mount(createElement(loadYouScreen(you, { rows }, harness, [])));
  const summary = () => rows.filter((row) => row.title === 'Food analysis').at(-1)?.value;
  const { useAiConsentStore } = harness.imports['~/lib/aiConsent'];
  expect(summary()).toBe('Ask first');
  await act(async () => { useAiConsentStore.setState({ granted: true }); });
  expect(summary()).toBe('Gemini');
  await act(async () => { useAiConsentStore.setState({ granted: false }); });
  expect(summary()).toBe('Ask first');
});

describe("You's weight card", () => {
  afterEach(() => { clock.key = ''; });

  // Every other morning from `first` to Nov 4, gaining steadily.
  const gaining = (first: Date) => {
    const entries: ReturnType<typeof weighIn>[] = [];
    for (let date = first, index = 0; date <= new Date(2026, 10, 4, 23); date = dateFns.addDays(date, 2), index += 1) {
      entries.unshift(weighIn(`w${index}`, 78 + index * 0.03, date.toISOString()));
    }
    return entries;
  };

  /** Body weight at its default range, then You over the same weigh-ins. */
  async function detailThenCard(entries: ReturnType<typeof weighIn>[], options: { compile?: boolean } = {}, hero?: HeroProps[]) {
    clock.key = '2026-11-05';
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue(entries);
    const detailCharts: ChartProps[] = [];
    await mount(createElement(loadWeightScreen(you, { charts: detailCharts })));
    const detail = detailCharts.at(-1)!;
    await act(async () => { root!.unmount(); });
    root = null;

    const cardCharts: ChartProps[] = [];
    const sections: NonNullable<Seen['sections']> = [];
    const pressed: string[] = [];
    const page = await mount(createElement(loadYouScreen(you, { charts: cardCharts, sections }, harness, pressed, options, hero)));
    await act(async () => {});
    // "+4.1 lb since Aug 8 · +0.3 lb/wk": the change, then the rate.
    const [change, rate] = detail.summary!.split('\u00a0· ');
    return { detail, since: change.slice(change.indexOf('since')), rate, card: cardCharts.at(-1)!, page, pressed, sections };
  }

  it('says the rate and the span Body weight says for its default range', async () => {
    const { detail, since, rate, card, page, pressed } = await detailThenCard(gaining(new Date(2026, 5, 1, 8)), { compile: true });
    expect(since).toBe('since Aug\u00a08');
    expect(rate).toMatch(/^\+\d+\.\d lb\/wk$/);
    expect(page.textContent).toContain(`${rate} ${since}`);
    expect(page.textContent).not.toContain('over 3 weeks');
    // VoiceOver hears the rate as words, the date's no-break space as a space.
    expect(pressed.find((label) => label.startsWith('Body weight'))).toContain(`a week ${since.replace('\u00a0', ' ')}`);
    // Its line is drawn over the same days, edge to edge.
    expect(card.compact).toBe(true);
    expect(card.points!.map((point) => point.date)).toEqual(detail.calendar!.series.map((point) => point.date));
  });

  it('gives the glass the same weigh-in, words and days', async () => {
    const hero: HeroProps[] = [];
    const { detail, since, rate } = await detailThenCard(gaining(new Date(2026, 5, 1, 8)), { compile: true }, hero);
    const shown = hero.at(-1)!;
    expect(shown).toMatchObject({ unit: 'lb', line: `${rate} ${since}`, loading: false, failed: false });
    expect(Number(shown.weight)).toBeGreaterThan(170);
    expect(shown.calendar.series.map((point) => point.date)).toEqual(detail.calendar!.series.map((point) => point.date));
  });

  it('says the same shorter span when the weigh-ins start inside the range', async () => {
    const { since, rate, page } = await detailThenCard(gaining(new Date(2026, 9, 1, 8)));
    expect(since).toBe('since Oct\u00a01');
    expect(page.textContent).toContain(`${rate} ${since}`);
  });

  it('starts at the latest run of weigh-ins after a long break, not at one weigh-in months before', async () => {
    // One weigh-in in August, then every other morning from Oct 1.
    const entries = [...gaining(new Date(2026, 9, 1, 8)), weighIn('aug', 77, new Date(2026, 7, 27, 8).toISOString())];
    const { detail, card, page } = await detailThenCard(entries);
    // Body weight's three months still show the August weigh-in.
    expect(detail.calendar!.series[0].date).toBe('2026-08-27');
    expect(page.textContent).toMatch(/\+\d+\.\d lb\/wk since Oct\u00a01/);
    expect(card.points![0].date).toBe('2026-10-01');
  });

  it('says the change while the latest run is under two weeks', async () => {
    const { page } = await detailThenCard([
      weighIn('b', 78.4, new Date(2026, 10, 4, 8).toISOString()),
      weighIn('a', 78, new Date(2026, 9, 28, 8).toISOString()),
      weighIn('aug', 77, new Date(2026, 7, 27, 8).toISOString()),
    ]);
    expect(page.textContent).toMatch(/\+\d+\.\d lb since Oct\u00a028/);
  });

  it('says there are none only once every weigh-in has been read', async () => {
    clock.key = '2026-11-05';
    for (const glass of [false, true]) {
      const { harness, you } = youWeights();
      // None in the last weeks, and the older ones not read: not the same as none.
      const slow = deferred<unknown[]>();
      harness.getAllBodyWeights.mockReturnValueOnce(slow.promise.then(() => { throw new Error('offline'); }));
      const pressed: string[] = [];
      const hero: HeroProps[] = [];
      const page = await mount(createElement(loadYouScreen(you, {}, harness, pressed, { compile: true }, glass ? hero : undefined)));
      await act(async () => { await you.loadWeights(); });
      if (glass) expect(hero.at(-1)).toMatchObject({ weight: null, loading: true, failed: false });
      expect(page.textContent).not.toContain('No weigh-ins yet');

      await act(async () => { slow.resolve([]); });
      expect(you.useWeightStore.getState()).toMatchObject({ history: [], all: null, failed: false, allFailed: true, loading: false });
      if (glass) expect(hero.at(-1)).toMatchObject({ weight: null, loading: false, failed: true });
      else expect(pressed.at(-1)).toBe('Body weight, not loaded. Open to try again.');
      expect(page.textContent).not.toContain('No weigh-ins yet');

      // Read, and there are none.
      await act(async () => { await you.loadWeights({ all: true }); });
      if (glass) expect(hero.at(-1)).toMatchObject({ weight: null, loading: false, failed: false });
      else expect(pressed.at(-1)).toBe('Body weight, no weigh-ins yet. Log one to start your trend.');
      await act(async () => { root!.unmount(); });
      root = null;
    }
  });

  it('has no Training group: Adaptive scheduling sits with the training mode on Program', async () => {
    const { page, sections } = await detailThenCard(gaining(new Date(2026, 9, 1, 8)));
    expect(sections.map((section) => section.title)).toContain('App');
    expect(sections.map((section) => section.title)).not.toContain('Training');
    expect(page.textContent).not.toContain('Training');
    expect(page.textContent).not.toContain('Adaptive scheduling');
  });

  it('heads Body weight, Food and App with one section header system', async () => {
    const { sections } = await detailThenCard(gaining(new Date(2026, 9, 1, 8)));
    // Each group is a Section (20/600 at the card edge), only Body weight with an action.
    expect([...new Set(sections.map((section) => section.title))]).toEqual(['Body weight', 'Food', 'App']);
    expect(sections.find((section) => section.title === 'Body weight')?.action?.title).toBe('Log');
    expect(sections.filter((section) => section.title !== 'Body weight').every((section) => !section.action)).toBe(true);
  });
});

describe("You's links", () => {
  it('leads to History, in You, and no longer to the week', async () => {
    const { harness, you } = youWeights();
    const rows: RowSeen[] = [];
    await mount(createElement(loadYouScreen(you, { rows }, harness, [], { compile: true }, [])));
    const titles = [...new Set(rows.map((row) => row.title))];
    expect(titles.filter((title) => ['History', 'Nutrition targets', 'Preferences', 'This week'].includes(title!))).toEqual(['History', 'Nutrition targets', 'Preferences']);
    pushed.mockClear();
    rows.find((row) => row.title === 'History')!.onPress!();
    expect(pushed).toHaveBeenCalledWith('/you/history');
  });

  it('leads to the exercises made by hand, in the App group', async () => {
    const { harness, you } = youWeights();
    const rows: RowSeen[] = [];
    await mount(createElement(loadYouScreen(you, { rows }, harness, [], { compile: true })));
    pushed.mockClear();
    rows.find((row) => row.title === 'Your exercises')!.onPress!();
    expect(pushed).toHaveBeenCalledWith('/you/exercises');
  });
});

describe("You's targets row", () => {
  it('shows a change made on Targets, and says while it is only on this phone', async () => {
    for (const [glass, title] of [[false, 'Targets'], [true, 'Nutrition targets']] as const) {
      const { harness, you } = youWeights();
      harness.useAppStore.setState({ macroTarget: saved, macroTargetLoadedForUserId: 'user-1' });
      const { updateMacroTarget } = harness.useAppStore.getState();
      const edits = targetEditsOf(harness);
      const rows: RowSeen[] = [];
      await mount(createElement(loadYouScreen(you, { rows }, harness, [], { compile: true }, glass ? [] : undefined, edits)));
      const value = () => rows.filter((row) => row.title === title).at(-1)?.value;
      expect(value()).toBe('2400 kcal');

      // A save on its way says nothing; one that failed does, until it lands.
      updateMacroTarget.mockRejectedValueOnce(new Error('offline'));
      await act(async () => { edits.beginTargetChange(); edits.changeTargets({ calories: 2450, protein: 180, carbs: 258, fat: 72, source: 'manual' }); });
      expect(value()).toBe('2450 kcal');
      await act(async () => { await edits.saveTargetEdits(); });
      expect(value()).toBe('2450 kcal · Not saved');
      updateMacroTarget.mockImplementationOnce(async (next) => { harness.useAppStore.setState({ macroTarget: { ...saved, ...(next as object) } }); });
      await act(async () => { await edits.saveTargetEdits(); });
      expect(value()).toBe('2450 kcal');
      await act(async () => { root!.unmount(); });
      root = null;
      localStorage.clear();
    }
  });
});

describe("Body weight's Units", () => {
  it('is the native segmented control the chart range is, sized at the row’s trailing edge, and still saves the unit', async () => {
    const { harness, you } = youWeights();
    harness.getAllBodyWeights.mockResolvedValue([weighIn('w2', 79, '2026-11-03T15:00:00Z'), weighIn('w1', 78, '2026-10-01T15:00:00Z')]);
    const seen: Seen = { pickers: [], hosts: [], texts: [] };
    await mount(createElement(loadWeightScreen(you, seen)));

    const units = seen.pickers!.filter((picker) => picker.selection === 'lb').at(-1)!;
    const range = rangePicker(seen.pickers!);
    expect(units.modifiers).toContainEqual({ pickerStyle: 'segmented' });
    expect(range.modifiers).toContainEqual({ pickerStyle: 'segmented' });

    // Both hosts match only their height: a host matching both ways shrinks a segmented control to its smallest.
    const hostOf = (picker: PickerSeen) => seen.hosts!.filter((host) => host.children?.props.selection === picker.selection).at(-1)!;
    expect(hostOf(units).matchContents).toEqual({ vertical: true });
    expect(hostOf(range).matchContents).toEqual({ vertical: true });
    expect(hostOf(units).style).toEqual({ width: 140 });

    // VoiceOver still hears each segment by its unit's name.
    const labels = seen.texts!.flatMap((text) => text.modifiers ?? []).map((modifier) => modifier?.accessibilityLabel).filter(Boolean);
    expect(labels).toEqual(expect.arrayContaining(['Pounds', 'Kilograms']));

    // A choice is saved for next time and shown at once.
    const save = harness.imports['@/lib/weightDisplayCore'].setPreferredWeightUnit;
    await act(async () => { units.onSelectionChange('kg'); });
    expect(save).toHaveBeenCalledWith('kg');
    expect(you.useWeightStore.getState()).toMatchObject({ unit: 'kg' });
    // The unit already chosen does nothing.
    save.mockClear();
    const now = seen.pickers!.filter((picker) => picker.selection === 'kg').at(-1)!;
    await act(async () => { now.onSelectionChange('kg'); });
    expect(save).not.toHaveBeenCalled();
  });
});

describe("Body weight's recent weigh-ins, as the app compiles it", () => {
  afterEach(() => { clock.key = ''; });

  it("stop calling a weigh-in Today once midnight passes, though the weigh-ins did not change", async () => {
    const harness = youHarness();
    const you = loadNativeModule<YouModule>('lib/you.ts', { ...harness.imports, '@/lib/bodyWeightSummary': bodyWeightSummary });
    const weighedAt = new Date();
    weighedAt.setHours(7, 0, 0, 0);
    // The figure shows the later one; Recent lists the 7:00 AM weigh-in under it.
    const later = new Date(weighedAt);
    later.setHours(8);
    harness.getAllBodyWeights.mockResolvedValue([
      { id: 'w2', kilograms: 81.2, measured_at: later.toISOString(), source: 'manual' },
      { id: 'w1', kilograms: 81, measured_at: weighedAt.toISOString(), source: 'manual' },
    ]);
    clock.key = dateFns.format(weighedAt, 'yyyy-MM-dd');
    const rows: RowSeen[] = [];
    const Screen = loadWeightScreen(you, { rows }, { compile: true });
    await mount(createElement(Screen));
    const weighIn = () => rows.filter((row) => row.title.includes('7:00 AM')).at(-1)?.title;
    expect(weighIn()).toBe('Today, 7:00 AM');

    // left open overnight; the screen renders again with the same weigh-ins
    clock.key = dateFns.format(dateFns.addDays(weighedAt, 1), 'yyyy-MM-dd');
    await act(async () => { root!.render(createElement(Screen)); });
    expect(weighIn()).toBe(`${dateFns.format(weighedAt, 'MMM d')}, 7:00 AM`);
  });
});

describe('AI agents in Connections', () => {
  afterEach(() => { clock.key = ''; });

  type AgentsYou = YouModule & {
    loadAgentGrants: () => Promise<void>;
    disconnectAgent: (grant: agentGrants.AgentGrant) => Promise<boolean>;
    loadAgentActions: () => Promise<void>;
    undoRecentAgentAction: (action: agentActions.AgentAction) => Promise<{ ok: boolean; error?: string }>;
    resetYou: () => void;
    useAgentGrantsStore: { getState: () => { grants: agentGrants.AgentGrant[] | null; loading: boolean; failed: boolean } };
    useAgentActionsStore: { getState: () => { actions: agentActions.AgentAction[] | null; failed: boolean; undoingIds: string[] } };
  };

  function connectionsHarness() {
    const harness = youHarness();
    const you = harness.you as unknown as AgentsYou;
    const rows: Array<{ title: string; detail?: string | readonly string[]; value?: string; onPress?: () => void; menu?: MenuAction[] }> = [];
    const capsules: Array<{ title: string; accessibilityLabel?: string; busy?: boolean; onPress?: () => void }> = [];
    const sections: Array<{ title: string }> = [];
    const swipes: Array<{ name: string; actions: Array<{ label: string; destructive?: boolean; onPress: () => void }> }> = [];
    const notes: Array<{ text: string; alert?: boolean }> = [];
    const announcements: string[] = [];
    const alerts: Array<{ title: string; message?: string }> = [];
    const sheets: Array<{ title?: string; message?: string; choose: (index: number) => void }> = [];
    const copyText = vi.fn<(text: string) => Promise<boolean>>(async () => true);
    const share = vi.fn<(content: { message: string }) => Promise<unknown>>(async () => ({ action: 'sharedAction' }));
    const foregrounds: Array<() => void> = [];
    const text = ({ children }: PropsWithChildren) => createElement('span', null, children);
    const Screen = loadNativeModule<{ default: ComponentType }>('app/(tabs)/you/connections.tsx', {
      'expo-router': {
        Stack: { Screen: () => null },
        useFocusEffect: (effect: () => void) => {
          useEffect(() => effect(), [effect]);
        },
      },
      '~/lib/choices': {
        presentChoices: (options: { title?: string; message?: string }, callback: (index: number) => void) => {
          sheets.push({ title: options.title, message: options.message, choose: callback });
        },
      },
      'react-native': {
        Alert: { alert: (title: string, message?: string) => { alerts.push({ title, message }); } },
        RefreshControl: () => null,
        Share: { share },
        View: Wrap,
      },
      'react-native-reanimated': { default: { View: Wrap } },
      '@/lib/agentActions': agentActions,
      '@/lib/agentGrants': agentGrants,
      '@/lib/appVisibility': {
        onAppVisible: (listener: () => void) => {
          foregrounds.push(listener);
          return () => {
            const idx = foregrounds.indexOf(listener);
            if (idx >= 0) foregrounds.splice(idx, 1);
          };
        },
      },
      '@/lib/whoopStatus': { whoopSyncMessage: () => 'Up to date', whoopSyncedLabel: () => 'synced just now' },
      '@/stores/appStore': { useAppStore: harness.useAppStore },
      '~/components/BlancText': { BlancText: text },
      '~/components/Capsule': {
        Capsule: (props: { title: string; accessibilityLabel?: string; busy?: boolean; onPress?: () => void }) => {
          capsules.push(props);
          return null;
        },
      },
      '~/components/Form': {
        FormNote: ({ children, alert }: PropsWithChildren<{ alert?: boolean }>) => {
          notes.push({ text: String(children), alert });
          return createElement('span', null, children);
        },
        ToggleRow: () => null,
      },
      '~/components/Label': { Label: Wrap },
      '~/components/Row': {
        Hairline: () => null,
        Row: (props: { title: string; detail?: string | readonly string[]; value?: string; onPress?: () => void }) => {
          rows.push(props);
          return null;
        },
      },
      '~/components/Section': {
        Section: (props: PropsWithChildren<{ title: string }>) => {
          sections.push({ title: props.title });
          return createElement(Fragment, null, props.children);
        },
      },
      '~/components/SwipeRow': {
        SwipeRow: (props: PropsWithChildren<{ name: string; actions: Array<{ label: string; destructive?: boolean; onPress: () => void }> }>) => {
          swipes.push({ name: props.name, actions: props.actions });
          return createElement(Fragment, null, props.children);
        },
      },
      '~/components/TabScroll': { TabScroll: Wrap },
      '~/lib/accessibility': { ...silentAccessibility, announce: (message: string) => { announcements.push(message); } },
      '~/lib/accountData': { useCurrentDayKey: clockKey },
      '~/lib/earlyAccess': { useEarlyAccess: () => false },
      '~/lib/haptics': { haptics: { tap: vi.fn(), select: vi.fn(), success: vi.fn(), error: vi.fn() } },
      '~/lib/motion': { rowEnter: null, rowExit: null, rowLayout: null },
      '~/lib/you': you,
      '../../../../modules/hyper-view': { copyText },
    }, { compile: true }).default;
    return {
      harness,
      you,
      Screen,
      rows,
      capsules,
      sections,
      swipes,
      notes,
      announcements,
      alerts,
      sheets,
      copyText,
      share,
      triggerForeground: () => { foregrounds.forEach((listener) => listener()); },
    };
  }

  it('finds Disconnect on reopening even after losing early access', async () => {
    const { harness, Screen, rows } = connectionsHarness();
    expect(harness.useAuthStore.getState().earlyAccess).toBe(false);
    harness.useAppStore.getState().fetchWhoopConnection.mockImplementationOnce(async () => {
      harness.useAppStore.setState({ whoopConnection: { id: 'existing' } });
      return null;
    });
    await mount(createElement(Screen));
    expect(rows.some(row => row.title === 'Disconnect')).toBe(true);
    expect(rows.some(row => row.title === 'Connect WHOOP')).toBe(false);
  });

  it('copies, previews and shares the public prompt separately from the manual server address', async () => {
    clock.key = '2026-11-23';
    const { Screen, rows, announcements, copyText, share, alerts } = connectionsHarness();
    await mount(createElement(Screen));
    const row = (title: string) => rows.filter((item) => item.title === title).at(-1)!;
    const prompt = () => row('Setup prompt');
    const menu = (title: string) => prompt().menu?.find((item) => item.title === title)?.run?.();
    menu('View prompt');
    expect(alerts.at(-1)?.message).toBe(agentGrants.MCP_SETUP_PROMPT);
    expect(copyText).not.toHaveBeenCalled();

    await act(async () => { prompt().onPress?.(); });
    expect(copyText).toHaveBeenCalledWith(agentGrants.MCP_SETUP_PROMPT);
    expect(announcements).toContain('Setup prompt copied. Paste it into your agent.');
    expect(prompt().value).toBe('Copied');
    expect(row('Server address')).toMatchObject({ detail: 'https://mcp.thehyper.app', value: 'Copy' });
    await act(async () => { row('Server address').onPress?.(); });
    expect(prompt().value).toBe('Copy');
    expect(row('Server address').value).toBe('Copied');
    expect(copyText).toHaveBeenLastCalledWith('https://mcp.thehyper.app');
    expect(announcements).toContain('Server address copied');

    copyText.mockResolvedValueOnce(false);
    await act(async () => { menu('Copy prompt'); });
    expect(share).toHaveBeenCalledWith({ message: agentGrants.MCP_SETUP_PROMPT });
    expect(prompt().value).toBe('Copy');

    copyText.mockResolvedValueOnce(false);
    await act(async () => { row('Server address').onPress?.(); });
    expect(share).toHaveBeenLastCalledWith({ message: 'https://mcp.thehyper.app' });
  });

  it('opens per-agent permissions and keeps the last confirmed setting when a save fails', async () => {
    clock.key = '2026-11-23';
    const grant: agentGrants.AgentGrant = {
      clientId: 'client', name: 'Claude', host: 'claude.ai', grantedAt: '2026-11-23T11:00:00Z',
      access: { nutrition: 'edit', weight: 'recent_log', workouts: 'off', programs: 'off' },
    };
    const { harness, Screen, rows, sheets, alerts, announcements } = connectionsHarness();
    harness.listAgentGrants.mockResolvedValue([grant]);
    await mount(createElement(Screen));
    const row = (name: string) => rows.filter((item) => item.title === name).at(-1)!;
    await act(async () => { row('Claude').onPress?.(); });
    expect(row('Workouts').value).toBe('Off');
    await act(async () => { row('Workouts').onPress?.(); });
    await act(async () => { sheets.at(-1)!.choose(1); });
    expect(harness.setAgentAccess).toHaveBeenCalledWith('user-1', grant, { ...grant.access, workouts: 'read' });
    expect(row('Workouts').value).toBe('Read only');
    expect(announcements).toContain('Workouts access changed to Read only');
    harness.setAgentAccess.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { row('Workouts').onPress?.(); });
    await act(async () => { sheets.at(-1)!.choose(2); });
    expect(alerts.at(-1)?.title).toBe('Couldn’t confirm access');
    expect(row('Workouts').value).toBe('Read only');
  });

  it('offers program changes with Workouts on, and takes them away when it goes off', async () => {
    clock.key = '2026-11-23';
    const access = { nutrition: 'off', weight: 'off', workouts: 'read', programs: 'off' } as const;
    const grant: agentGrants.AgentGrant = { clientId: 'client', name: 'Claude', host: 'claude.ai', grantedAt: '2026-11-23T11:00:00Z', access };
    const earlier: agentGrants.AgentGrant = { ...grant, clientId: 'earlier', name: 'Earlier', access: { ...access, programs: null } };
    const { harness, Screen, rows, sheets, alerts } = connectionsHarness();
    harness.listAgentGrants.mockResolvedValue([grant, earlier]);
    await mount(createElement(Screen));
    const press = async (name: string) => { await act(async () => { rows.filter((item) => item.title === name).at(-1)!.onPress?.(); }); };
    const row = (name: string) => rows.filter((item) => item.title === name).at(-1);
    await press('Claude');
    expect(row('Program changes')?.value).toBe('Off');
    await press('Program changes');
    expect(sheets.at(-1)?.title).toBe('Claude · Program changes');
    await act(async () => { sheets.at(-1)!.choose(1); });
    expect(harness.setAgentAccess).toHaveBeenLastCalledWith('user-1', expect.anything(), { ...access, programs: 'edit' });
    expect(row('Program changes')?.value).toBe('Create and edit');

    await press('Workouts');
    rows.length = 0;
    await act(async () => { sheets.at(-1)!.choose(0); });
    expect(harness.setAgentAccess).toHaveBeenLastCalledWith('user-1', expect.anything(), { ...access, workouts: 'off', programs: 'off' });
    expect(row('Workouts')?.value).toBe('Off');
    expect(rows.filter((item) => item.title === 'Program changes' && item.value !== 'Create and edit')).toEqual([]);

    // Connected before programs were shared: it has to be connected again, so there is nothing to choose.
    await press('Earlier');
    expect(row('Program changes')?.value).toBe('Off');
    const asked = sheets.length;
    await press('Program changes');
    expect(sheets).toHaveLength(asked);
    expect(alerts.at(-1)?.title).toBe('Connect it again first');
  });

  it('lists connected agents, disconnects via swipe or tap confirmation, and restores on failure', async () => {
    clock.key = '2026-11-23';
    const claude: agentGrants.AgentGrant = {
      clientId: 'client-claude',
      name: 'Claude',
      host: 'claude.ai',
      grantedAt: new Date(2026, 10, 23, 9, 0).toISOString(),
    };
    const { harness, you, Screen, rows, swipes, announcements, alerts, sheets, triggerForeground } = connectionsHarness();
    harness.listAgentGrants.mockResolvedValue([claude]);
    await mount(createElement(Screen));

    const claudeRow = () => rows.filter((row) => row.title === 'Claude').at(-1);
    expect(claudeRow()?.detail).toEqual(['claude.ai', 'Connected today']);

    // Tapping asks first; Cancel leaves it connected.
    await act(async () => { claudeRow()?.onPress?.(); });
    expect(sheets.at(-1)?.title).toBe('Disconnect Claude?');
    await act(async () => { sheets.at(-1)!.choose(1); });
    expect(harness.revokeAgentGrant).not.toHaveBeenCalled();

    // Failed revoke puts the agent back and alerts.
    harness.revokeAgentGrant.mockRejectedValueOnce(new Error('offline'));
    await act(async () => { swipes.at(-1)!.actions[0].onPress(); });
    expect(alerts.map((a) => a.title)).toContain('Not disconnected');
    expect(you.useAgentGrantsStore.getState().grants).toEqual([claude]);

    // Confirmed tap disconnects optimistically and announces.
    await act(async () => { claudeRow()?.onPress?.(); });
    await act(async () => { sheets.at(-1)!.choose(0); });
    expect(harness.revokeAgentGrant).toHaveBeenCalledWith('client-claude');
    expect(you.useAgentGrantsStore.getState().grants).toEqual([]);
    expect(announcements).toContain('Claude disconnected');

    // Returning from another app refreshes connected agents.
    harness.listAgentGrants.mockClear();
    await act(async () => { triggerForeground(); });
    expect(harness.listAgentGrants).toHaveBeenCalledTimes(1);
  });

  it('keeps a disconnected agent gone when an older read finishes late, and clears on sign-out', async () => {
    const harness = youHarness();
    const you = harness.you as unknown as AgentsYou;
    const claude: agentGrants.AgentGrant = {
      clientId: 'client-claude',
      name: 'Claude',
      host: 'claude.ai',
      grantedAt: '2026-11-23T12:00:00Z',
    };
    const slowRead = deferred<agentGrants.AgentGrant[]>();
    harness.listAgentGrants.mockResolvedValueOnce([claude]);
    await you.loadAgentGrants();

    harness.listAgentGrants.mockReturnValueOnce(slowRead.promise);
    const pendingRead = you.loadAgentGrants();
    expect(await you.disconnectAgent(claude)).toBe(true);
    slowRead.resolve([claude]);
    await pendingRead;
    expect(you.useAgentGrantsStore.getState().grants).toEqual([]);

    harness.listAgentGrants.mockResolvedValueOnce([claude]);
    await you.loadAgentGrants();
    expect(you.useAgentGrantsStore.getState().grants).toEqual([claude]);

    you.resetYou();
    expect(you.useAgentGrantsStore.getState()).toEqual({ grants: null, loading: false, failed: false });
  });

  it('offers Try again when loading connected agents fails', async () => {
    const { harness, Screen, rows, notes } = connectionsHarness();
    harness.listAgentGrants.mockRejectedValueOnce(new Error('offline'));
    await mount(createElement(Screen));

    expect(notes.some((note) => note.alert && note.text.includes('Couldn’t load connected agents'))).toBe(true);
    const retry = rows.filter((row) => row.title === 'Try again').at(-1);
    expect(retry).toBeDefined();
    harness.listAgentGrants.mockResolvedValueOnce([]);
    await act(async () => { retry!.onPress?.(); });
    expect(harness.listAgentGrants).toHaveBeenCalledTimes(2);
  });

  it('shows connected agents on the You screen Connections row', async () => {
    clock.key = '2026-11-23';
    const { harness, you } = youWeights();
    harness.listAgentGrants.mockResolvedValue([
      { clientId: 'c1', name: 'Claude', host: 'claude.ai', grantedAt: '2026-11-23T12:00:00Z' },
    ]);
    const rows: RowSeen[] = [];
    const pressed: string[] = [];
    await mount(createElement(loadYouScreen(you, { rows }, harness, pressed, { compile: true })));
    await act(async () => {});
    const connectionsRow = rows.filter((row) => row.title === 'Connections').at(-1);
    expect(connectionsRow?.value).toBe('Claude');
  });

  it('shows Recent activity with 1-tap Undo, refreshes Fuel or Weight, and hides an empty list', async () => {
    clock.key = '2026-11-23';
    const loggedAt = new Date(2026, 10, 23, 15, 12).toISOString();
    const foodAction: agentActions.AgentAction = {
      id: 'act-1',
      user_id: 'user-1',
      created_at: loggedAt,
      client_id: 'client-claude',
      agent_name: null,
      tool_name: 'log_food',
      summary: 'Logged Whey Shake',
      undo_payload: {
        kind: 'log_food',
        date: '2026-11-23',
        meal: 'snack',
        log_ids: ['nl-1'],
        total_calories: 120,
        item_count: 1,
        first_food_name: 'Whey Shake',
      },
      undone_at: null,
    };
    const weightAction: agentActions.AgentAction = {
      id: 'act-2',
      user_id: 'user-1',
      created_at: loggedAt,
      client_id: 'client-claude',
      agent_name: null,
      tool_name: 'log_body_weight',
      summary: 'Logged body weight',
      undo_payload: { kind: 'log_body_weight', weight_id: 'w-1', kilograms: 80, measured_at: loggedAt },
      undone_at: null,
    };

    const { harness, you, Screen, capsules, sections, announcements, alerts } = connectionsHarness();
    harness.listAgentGrants.mockResolvedValue([
      { clientId: 'client-claude', name: 'Claude', host: 'claude.ai', grantedAt: loggedAt },
    ]);
    harness.listAgentActions.mockResolvedValue([foodAction, weightAction]);

    const page = await mount(createElement(Screen));
    expect(sections.map((section) => section.title)).toContain('Recent activity');
    expect(page.textContent).toContain('Logged Whey Shake');
    expect(page.textContent).toContain('Claude · 120 kcal · Snack · Today, 3:12 PM');
    expect(page.textContent).toContain('Logged 176.4 lb');

    // Failed undo shows an alert and keeps the Undo button available.
    harness.undoAgentAction.mockRejectedValueOnce(new Error('This entry was already deleted.'));
    const undoFood = () => capsules.filter((button) => button.accessibilityLabel === 'Undo Logged Whey Shake').at(-1)!;
    await act(async () => { undoFood().onPress?.(); });
    expect(alerts.at(-1)).toEqual({ title: 'Not undone', message: 'This entry was already deleted.' });
    expect(you.useAgentActionsStore.getState().actions?.[0].undone_at).toBeNull();

    // Successful food undo marks undone, refreshes Fuel, and announces.
    await act(async () => { undoFood().onPress?.(); });
    expect(harness.undoAgentAction).toHaveBeenCalledWith('user-1', foodAction);
    expect(harness.refreshAfterWrite).toHaveBeenCalledTimes(1);
    expect(you.useAgentActionsStore.getState().actions?.[0].undone_at).toBeTruthy();
    expect(announcements).toContain('Logged Whey Shake undone');
    expect(page.textContent).toContain('Undone · Claude · 120 kcal · Snack');

    // Successful weight undo triggers weight reload.
    const undoWeight = capsules.filter((button) => button.accessibilityLabel === 'Undo Logged 176.4 lb').at(-1)!;
    await act(async () => { undoWeight.onPress?.(); });
    expect(harness.getBodyWeightHistorySince).toHaveBeenCalled();
    expect(announcements).toContain('Logged 176.4 lb undone');

    // A program put back is read again, so the screens do not keep showing the change.
    const programAction: agentActions.AgentAction = {
      ...foodAction, id: 'act-3', tool_name: 'update_program', summary: 'Upper lower: added Bench press', undo_payload: { kind: 'update_program', program_id: 'p-1' },
    };
    harness.undoAgentAction.mockResolvedValueOnce({ undoneAt: loggedAt, affected: 'program' });
    await expect(you.undoRecentAgentAction(programAction)).resolves.toEqual({ ok: true });
    expect(harness.useAppStore.getState().fetchSplits).toHaveBeenCalledExactlyOnceWith({ force: true });

    // Sign-out clears recent agent actions.
    await act(async () => { you.resetYou(); });
    expect(you.useAgentActionsStore.getState().actions).toBeNull();

    sections.length = 0;
    harness.listAgentActions.mockResolvedValueOnce([]);
    await act(async () => { await you.loadAgentActions(); });
    expect(sections.some((section) => section.title === 'Recent activity')).toBe(false);
  });
});

describe('loadYou query deduplication', () => {
  it('avoids overlapping weight, saved-meal, loaded-target and non-eligible WHOOP queries', async () => {
    const { harness, you } = youWeights();
    const recent = weighIn('w1', 80, new Date().toISOString());
    const older = weighIn('w0', 79, '2025-01-01T12:00:00Z');
    harness.getAllBodyWeights.mockResolvedValue([recent, older]);
    harness.useAppStore.setState({ macroTargetLoadedForUserId: 'user-1', nutritionProfileLoadedForUserId: 'user-1' });

    await you.loadYou();

    // Only one full weight read populates both `all` and recent `history`.
    expect(harness.getAllBodyWeights).toHaveBeenCalledTimes(1);
    expect(harness.getBodyWeightHistorySince).not.toHaveBeenCalled();
    expect(you.useWeightStore.getState().all?.map((entry) => entry.id)).toEqual(['w1', 'w0']);
    expect(you.useWeightStore.getState().history.map((entry) => entry.id)).toEqual(['w1']);
    expect(harness.listAgentGrants).toHaveBeenCalledTimes(1);
    expect(harness.loadSavedMeals).not.toHaveBeenCalled();
    expect(harness.reads).toHaveLength(0);
    expect(harness.useAppStore.getState().fetchWhoopConnection).not.toHaveBeenCalled();
    expect(you.useTargetsStore.getState().status).toBe('ready');

    // Pull-to-refresh (`force: true`) still refreshes targets, and eligible accounts still refresh WHOOP.
    harness.useAuthStore.setState({ earlyAccess: true });
    const forced = you.loadYou({ force: true });
    expect(harness.reads).toHaveLength(1);
    harness.reads[0].resolve({ data: saved, error: null });
    await forced;
    expect(harness.useAppStore.getState().fetchWhoopConnection).toHaveBeenCalledTimes(1);
  });
});

beforeEach(() => {
  vi.stubGlobal('localStorage', memoryStorage());
});
afterEach(() => vi.unstubAllGlobals());

it('shows the last weigh-in of any age and keeps the typed weight through unit switches', async () => {
  const { you, getAllBodyWeights } = youHarness();
  getAllBodyWeights.mockResolvedValue([{ id: 'older', kilograms: 95, measured_at: '2024-07-08T11:00:00Z' }]);
  await (you as YouWeights).loadWeights({ all: true });
  const logWeighIn = vi.fn(async () => null);
  const leave = vi.fn();
  let field!: { value: string; placeholder: string; onChangeText: (text: string) => void };
  let toggle!: (unit: 'lb' | 'kg') => void;
  let save!: () => void;
  const Sheet = loadNativeModule<{ default: ComponentType }>('app/log-weight.tsx', {
    '~/lib/adaptive': { adaptive: false },
    'date-fns': dateFns,
    'react-native': { Keyboard: { dismiss: vi.fn() }, View: Wrap, ScrollView: Wrap },
    '@expo/ui/swift-ui': {
      Text: Wrap, Host: Wrap,
      Picker: (props: { onSelectionChange: typeof toggle }) => { toggle = props.onSelectionChange; return null; },
    },
    '@expo/ui/swift-ui/modifiers': { tag: vi.fn(), accessibilityLabel: vi.fn(), pickerStyle: vi.fn() },
    '@/lib/bodyWeightSummary': bodyWeightSummary,
    '@/lib/weightDisplayCore': weightDisplayCore,
    '~/components/BlancText': { BlancText: Wrap },
    '~/components/Capsule': { Capsule: (props: { onPress: typeof save }) => { save = props.onPress; return null; } },
    '~/components/FigureInput': { FigureInput: (props: typeof field) => { field = props; return null; } },
    '~/components/Form': { PickerRow: () => null },
    '~/components/Label': { Label: Wrap },
    '~/components/SheetHeader': { SheetHeader: () => null },
    '~/lib/accessibility': silentAccessibility,
    '~/lib/accountData': { useCurrentDayKey: () => '2026-12-14' },
    '~/lib/haptics': { haptics: { select: vi.fn(), success: vi.fn(), error: vi.fn() } },
    '~/lib/leaveGuard': { useLeaveGuard: () => leave },
    '~/lib/you': { ...you, logWeighIn },
    '~/theme/blanc': { useBlanc: () => ({}), space: {} },
  }).default;
  const page = await mount(createElement(Sheet));
  expect(field.placeholder).toBe(weightDisplayCore.formatWeight(95, 'lb'));
  expect(page.textContent).toContain('Last weighed');
  await act(async () => field.onChangeText('173.4'));
  await act(async () => toggle('kg'));
  expect(field.value).toBe('78.7');
  await act(async () => toggle('lb'));
  expect(field.value).toBe('173.4');
  await act(async () => toggle('kg'));
  await act(async () => field.onChangeText('78,21'));
  await act(async () => toggle('lb'));
  await act(async () => save());
  expect(logWeighIn).toHaveBeenCalledWith(78.21, expect.any(Date));
  expect(leave).toHaveBeenCalledTimes(1);
});
