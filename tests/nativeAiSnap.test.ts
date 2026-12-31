// @vitest-environment happy-dom
import { act, createElement, Fragment, useEffect, useState, type ComponentType, type PropsWithChildren } from 'react';
import { createRoot, type Root } from './helpers/testPage';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { deferred } from './helpers/deferred';

import * as analysisProgress from '@/lib/analysisProgress';
import * as foodAnalysisActivitySync from '@/lib/foodAnalysisActivitySync';
import * as foodTrialReview from '@/lib/foodTrialReview';
import * as foodUnits from '@/lib/foodUnits';
import { previewFoodTrialResult } from '@/lib/foodTrial';
import * as keptEstimates from '@/lib/keptEstimates';
import { loadNativeModule } from './helpers/loadNativeModule';
import { silentAccessibility } from './helpers/silentAccessibility';
import { memoryStorage } from './memoryStorage';

// Snap a meal on the AI tab: each new camera request opens the camera once and
// analyzes the photo with no tap; everything that holds work blocks it.

const CAMERA_OFF = 'Camera access is off. Allow Camera for hyPer in Settings, then try again.';
const Wrap = ({ children }: PropsWithChildren) => createElement(Fragment, null, children);
const Empty = () => null;
const noop = () => {};

type Photo = { uri: string; width: number; height: number };
type Draft = { hint: string; answer: string; photos: Photo[]; clarificationUsed: boolean; result: unknown; items: unknown[]; saveAsReusable: boolean; saveStarted: boolean };
type Button = { title: string; busy?: boolean; disabled?: boolean; onPress: () => void };
type TabProps = { draft: Draft; setDraft: (update: (draft: Draft) => Draft) => void; cameraRequest?: number; addPhotoRequest?: number };
type AnalyzeRequest = { images: unknown[]; hint: string };

const capsules: Record<string, Button> = {};
type Press = PropsWithChildren<{ accessibilityLabel?: string; accessibilityHint?: string; accessibilityActions?: Array<{ name: string; label: string }>; onPress: () => void }>;
const pressables: Record<string, Press> = {};
let sheet: ((index: number) => Promise<void> | void) | undefined;
let sheetOptions: { options: string[] } | undefined;
let up = false;
const pick = vi.fn<(source: 'camera' | 'library') => Promise<Photo | null>>();
let analysis = deferred<unknown>();
const analyze = vi.fn((request: AnalyzeRequest) => {
  void request;
  return analysis.promise;
});
const announce = vi.fn();
// The steps the progress card is showing, by their running words.
let shownTrail: string[] | null = null;
const openSettings = vi.fn();
const ask = vi.fn<(title: string, words: string, choices: { text: string; onPress?: () => void }[]) => void>();
const enterManually = vi.fn();
const logger = {
  purpose: 'log',
  editing: null,
  selectedKey: '2026-11-03',
  beginBusy: () => noop,
  beginSave: () => noop,
  when: {},
  groups: [],
  getDestination: () => ({ when: logger.when, groups: logger.groups }),
  reloadSavedMeals: noop,
  complete: noop,
  addIngredients: noop,
  enterManually,
};
// The answer to "Send this to Google Gemini?": allowed unless a test says otherwise.
let allowed = true;
const askAiConsent = vi.fn(async () => allowed);
let visible = true;
const visibleListeners = new Set<() => void>();
const syncActivity = vi.fn();
const endActivity = vi.fn();
const endBgTask = vi.fn();
const startBgTask = vi.fn(() => ({ isExpired: () => false, wasBackgrounded: () => !visible, end: endBgTask }));
const waitForForeground = vi.fn(async () => {});
// A refusal the service gave a reason for ("daily", "everyone", "paused").
class Refusal extends Error {
  readonly limit: string;
  constructor(limit: string) { super('Refused.'); this.limit = limit; }
}

const { AiTab, emptyAi } = loadNativeModule<{ AiTab: ComponentType<TabProps>; emptyAi: (hint?: string) => Draft }>('fuel/AiTab.tsx', {
  'expo-image': { Image: Empty },
  // Each symbol by its name, inside the pressable VoiceOver names.
  'expo-symbols': { SymbolView: ({ name }: { name: string }) => createElement('i', { 'data-symbol': name }) },
  'react-native': {
    Alert: { alert: ask },
    Linking: { openSettings },
    Pressable: (props: Press) => {
      if (props.accessibilityLabel) pressables[props.accessibilityLabel] = props;
      return createElement('div', { 'data-label': props.accessibilityLabel }, props.children);
    },
    Keyboard: { dismiss: noop },
    TextInput: Empty,
    View: Wrap,
  },
  'react-native-reanimated': { default: { View: Wrap }, LayoutAnimationConfig: Wrap },
  '@/lib/analysisProgress': analysisProgress,
  '@/lib/appVisibility': {
    isAppVisible: () => visible,
    onAppVisible: (listener: () => void) => {
      visibleListeners.add(listener);
      return () => visibleListeners.delete(listener);
    },
  },
  '@/lib/foodAnalysisActivitySync': foodAnalysisActivitySync,
  '@/lib/foodTrialReview': foodTrialReview,
  '@/lib/foodUnits': foodUnits,
  '@/lib/keptEstimates': keptEstimates,
  '@/stores/authStore': { useAuthStore: { getState: () => ({ user: { id: 'user-1' } }) } },
  '@/lib/foodTrial': {
    aiLimitOf: (error: unknown) => (error instanceof Refusal ? error.limit : null),
    analyzeFoodTrial: analyze,
    trialFoodTotals: () => ({ calories: 0, protein: 0, carbs: 0, fat: 0 }),
    trialIngredientFood: noop,
    trialItemFood: noop,
    trialLogSource: noop,
  },
  '@/lib/foodTrialUsage': { usageResetLabel: () => 'at 5 PM' },
  '@/lib/mealComposition': { createMealIngredient: noop },
  '@/lib/saveMealFoods': {},
  '~/components/BlancText': { BlancText: Wrap },
  '~/components/Capsule': {
    Capsule: (props: Button) => {
      capsules[props.title] = props;
      return createElement('button', { 'data-title': props.title, 'data-busy': props.busy ? 'yes' : 'no' });
    },
  },
  '~/components/Form': {
    FieldArea: Wrap,
    FieldRow: Empty,
    FormNote: ({ alert, children }: PropsWithChildren<{ alert?: boolean }>) => createElement('p', alert ? { 'data-alert': 'yes' } : {}, children),
    NumberFieldRow: Empty,
    ToggleRow: Empty,
  },
  '~/components/Label': { Label: Wrap },
  '~/components/HoldMenu': { HoldMenu: Wrap, hasHoldMenu: true, showActionSheet: noop },
  '~/components/RollingText': { RollingText: Wrap },
  '~/components/Row': { Hairline: Empty },
  '~/components/Section': { Section: Wrap },
  '~/components/SwipeRow': { closeOpenSwipeRow: () => false, SwipeRow: Wrap },
  // VoiceOver is off in a test; what the tab announces is recorded.
  '~/lib/accessibility': { ...silentAccessibility, announce },
  // Sending was allowed before, and food analysis is on.
  '~/lib/aiConsent': { askAiConsent },
  '~/lib/appConfig': { useAiPaused: () => false },
  '~/lib/foodAnalysisActivity': {
    syncFoodAnalysisActivity: syncActivity,
    endFoodAnalysisActivity: endActivity,
    startFoodAnalysisBackgroundTask: startBgTask,
    waitForAppForeground: waitForForeground,
  },
  '~/lib/format': { formatWhole: String },
  '~/lib/foodLogger': { workerAccessToken: async () => 'token' },
  '~/lib/haptics': { haptics: { tap: noop, select: noop, success: noop, error: noop } },
  '~/lib/motion': { figureLayout: {}, rowEnter: {}, rowExit: {}, rowLayout: {} },
  '~/platform/previewFlag': { isPreviewActive: () => false },
  '~/theme/blanc': { space: { gutter: 20, inset: 16 }, type: { fieldLines: {} }, useBlanc: () => ({}) },
  './AnalysisProgress': {
    AnalysisProgress: ({ trail }: { trail: { lines: { now: string }[] } }) => {
      shownTrail = trail.lines.map((line) => line.now);
      return createElement('section', { 'data-progress': 'yes' });
    },
  },
  './context': { useLoggerActions: () => logger, useLoggerState: () => logger },
  './photoPicker': {
    ...loadNativeModule<Record<string, unknown>>('fuel/photoPicker.ts', {
      './foodCamera': { CAMERA_OFF, openFoodCamera: () => pick('camera') },
      '~/lib/choices': {}, 'expo-image-manipulator': {}, 'react-native': {}, '@/lib/photoReview': {},
    }),
    prepareImage: async () => ({ imageBase64: 'b64', mimeType: 'image/jpeg' }),
    foodPickerUp: () => up,
    // a photo's menu (photoPicker holds it as up until it answers)
    showPhotoChoices: (options: { options: string[] }, callback: (index: number) => Promise<void>) => { sheetOptions = options; sheet = callback; },
    dropPhotoChoices: noop,
  },
  './WhenBlock': { WhenBlock: Empty },
}, { compile: true });

const shot: Photo = { uri: 'shot', width: 10, height: 10 };
let current: Draft;
function Host({ request, initial, addPhoto = 0 }: { request: number; initial?: Draft; addPhoto?: number }) {
  const [draft, setDraft] = useState<Draft>(() => initial ?? emptyAi());
  useEffect(() => { current = draft; });
  return createElement(AiTab, { draft, setDraft: (update) => setDraft(update), cameraRequest: request, addPhotoRequest: addPhoto });
}

let host: HTMLDivElement;
let root: Root;
const render = async (request: number, initial?: Draft, addPhoto = 0) => {
  await act(async () => { root.render(createElement(Host, { request, initial, addPhoto })); });
};
const settle = () => act(async () => { for (let tick = 0; tick < 20; tick += 1) await Promise.resolve(); });
const alertText = () => host.querySelector('[data-alert]')?.textContent ?? null;
const hasCapsule = (title: string) => host.querySelector(`button[data-title="${title}"]`) !== null;

beforeEach(() => {
  up = false;
  allowed = true;
  visible = true;
  visibleListeners.clear();
  syncActivity.mockReset();
  endActivity.mockReset();
  endBgTask.mockReset();
  startBgTask.mockClear();
  analyze.mockClear();
  shownTrail = null;
  sheet = undefined;
  sheetOptions = undefined;
  for (const key of Object.keys(pressables)) delete pressables[key];
  analysis = deferred();
  pick.mockReset();
  for (const key of Object.keys(capsules)) delete capsules[key];
  host = document.createElement('div');
  document.body.appendChild(host);
  root = createRoot(host);
});
afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
});

describe('AI tab: Snap a meal', () => {
  it('takes one photo and starts one analysis with it, without a tap', async () => {
    const photo = deferred<Photo | null>();
    pick.mockReturnValueOnce(photo.promise);
    await render(0);
    await render(1);
    expect(pick).toHaveBeenCalledOnce();
    expect(pick).toHaveBeenCalledWith('camera');
    await act(async () => { photo.resolve(shot); });
    await settle();
    expect(analyze).toHaveBeenCalledOnce();
    expect(analyze.mock.calls[0][0].images).toHaveLength(1);
    expect(announce).toHaveBeenCalledWith('Analyzing meal');
    expect(current.photos).toEqual([shot]);
    // The steps take Analyze meal's place while it runs.
    expect(hasCapsule('Analyze meal')).toBe(false);
    expect(shownTrail).toEqual(['Sending your photo']);
  });

  it('shows each step the analysis reports, then the button again', async () => {
    pick.mockResolvedValueOnce(shot);
    await render(0);
    await render(1);
    await settle();
    const { onProgress } = analyze.mock.calls[0][0] as AnalyzeRequest & { onProgress: (step: unknown) => void };
    await act(async () => { onProgress({ step: 'look' }); });
    await act(async () => { onProgress({ step: 'search', products: ['Fixture samosas'] }); });
    expect(shownTrail).toEqual(['Sending your photo', 'Looking at your photo', 'Searching the web']);
    await act(async () => { analysis.reject(new Error('Analysis did not finish successfully.')); });
    await settle();
    expect(host.querySelector('[data-progress]')).toBeNull();
    expect(hasCapsule('Analyze meal')).toBe(true);
    expect(alertText()).toBe('Analysis did not finish successfully.');
  });

  it('leaves the tab as it was when the camera is cancelled', async () => {
    pick.mockResolvedValueOnce(null);
    await render(0);
    await render(1);
    await settle();
    expect(analyze).not.toHaveBeenCalled();
    expect(alertText()).toBeNull();
    expect(current.photos).toEqual([]);
  });

  it('says camera access is off, with the way to Settings', async () => {
    pick.mockRejectedValueOnce(new Error(CAMERA_OFF));
    await render(0);
    await render(1);
    await settle();
    expect(alertText()).toBe(CAMERA_OFF);
    expect(hasCapsule('Open Settings')).toBe(true);
    capsules['Open Settings'].onPress();
    expect(openSettings).toHaveBeenCalledOnce();
    expect(analyze).not.toHaveBeenCalled();
  });

  it('never opens a second picker', async () => {
    up = true;
    await render(0);
    await render(1);
    expect(pick).not.toHaveBeenCalled();
  });

  it('does not open the camera while an analysis runs', async () => {
    pick.mockResolvedValueOnce(shot);
    await render(0);
    await render(1);
    await settle();
    expect(analyze).toHaveBeenCalledOnce();
    await render(2);
    expect(pick).toHaveBeenCalledOnce();
  });

  it('does not open the camera over an estimate or with two photos', async () => {
    await render(0, { ...emptyAi(), result: { items: [], clarification: 'Which sauce?', summary: '', sources: [] } });
    await render(1, undefined);
    expect(pick).not.toHaveBeenCalled();
    await act(async () => root.unmount());
    root = createRoot(host);
    await render(0, { ...emptyAi(), photos: [shot, shot] });
    await render(1);
    expect(pick).not.toHaveBeenCalled();
  });

  it('does not replay a request it was mounted with', async () => {
    await render(1);
    expect(pick).not.toHaveBeenCalled();
    pick.mockResolvedValueOnce(null);
    await render(2);
    expect(pick).toHaveBeenCalledOnce();
  });

  it('adds the photo Log food’s Photo button takes, and waits for Analyze meal so words can join it', async () => {
    pick.mockResolvedValueOnce(shot);
    await render(0, undefined, 0);
    await render(0, undefined, 1);
    await settle();
    expect(pick).toHaveBeenCalledOnce();
    expect(pick).toHaveBeenCalledWith('camera');
    expect(current.photos).toEqual([shot]);
    expect(analyze).not.toHaveBeenCalled();
    expect(hasCapsule('Analyze meal')).toBe(true);
  });

  it('does not open the camera from Photo over an estimate', async () => {
    await render(0, { ...emptyAi(), result: { items: [], summary: 'Eggs' } } as Draft, 0);
    await render(0, undefined, 1);
    await settle();
    expect(pick).not.toHaveBeenCalled();
  });

  it('analyzes the photo together with a typed description', async () => {
    pick.mockResolvedValueOnce(shot);
    await render(0, emptyAi('Two eggs on toast'));
    await render(1);
    await settle();
    expect(analyze).toHaveBeenCalledOnce();
    expect(analyze.mock.calls[0][0]).toMatchObject({ hint: 'Two eggs on toast' });
    expect(analyze.mock.calls[0][0].images).toHaveLength(1);
  });

  it('opens the same camera straight from Add photo, with no choices asked first', async () => {
    pick.mockRejectedValueOnce(new Error(CAMERA_OFF));
    await render(0);
    await act(async () => { pressables['Add photo'].onPress(); });
    await settle();
    expect(sheet).toBeUndefined();
    expect(pick).toHaveBeenCalledOnce();
    expect(pick).toHaveBeenCalledWith('camera');
    expect(alertText()).toBe(CAMERA_OFF);
    expect(hasCapsule('Open Settings')).toBe(true);
  });

  it('adds the photo the camera screen hands back from Add photo, without analyzing it', async () => {
    pick.mockResolvedValueOnce(shot);
    await render(0);
    await act(async () => { pressables['Add photo'].onPress(); });
    await settle();
    expect(current.photos).toEqual([shot]);
    expect(analyze).not.toHaveBeenCalled();
  });
});

describe('AI tab: a photo added', () => {
  it('marks the photo with an ellipsis, not a cross, since a press opens its menu', async () => {
    await render(0, { ...emptyAi(), photos: [shot] });
    const tile = host.querySelector('[data-label="Meal photo 1"]');
    expect(tile).not.toBeNull();
    expect([...tile!.querySelectorAll('[data-symbol]')].map((symbol) => symbol.getAttribute('data-symbol'))).toEqual(['ellipsis']);
    expect(host.querySelector('[data-symbol="xmark"]')).toBeNull();
    // the whole tile is the button, named for VoiceOver, with Remove photo as its own action
    expect(pressables['Meal photo 1']).toMatchObject({ accessibilityHint: 'Offers to remove it', accessibilityActions: [{ name: 'remove', label: 'Remove photo' }] });
    await act(async () => { pressables['Meal photo 1'].onPress(); });
    expect(sheetOptions!.options).toEqual(['Remove photo', 'Cancel']);
    await act(async () => { await sheet!(1); });
    expect(current.photos).toEqual([shot]);
    await act(async () => { pressables['Meal photo 1'].onPress(); });
    await act(async () => { await sheet!(0); });
    expect(current.photos).toEqual([]);
    expect(host.querySelector('[data-label="Meal photo 1"]')).toBeNull();
  });
});

describe('AI tab: permission and limits', () => {
  it('sends nothing until sending to Gemini is allowed, and keeps the photo', async () => {
    allowed = false;
    pick.mockResolvedValueOnce(shot);
    await render(0);
    await render(1);
    await settle();
    expect(askAiConsent).toHaveBeenCalledOnce();
    expect(analyze).not.toHaveBeenCalled();
    expect(current.photos).toEqual([shot]);
    expect(hasCapsule('Analyze meal')).toBe(true);
  });

  it('says the daily limit is reached and offers Manual with the meal’s words', async () => {
    await render(0, { ...emptyAi('Six samosas\nwith chutney') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    await act(async () => { analysis.reject(new Refusal('daily')); });
    await settle();
    expect(host.textContent).toContain('You’ve used today’s AI estimates');
    expect(host.textContent).toContain('They start again at 5 PM.');
    expect(announce).toHaveBeenCalledWith('You’ve used today’s AI estimates');
    // The limit replaces Analyze meal: tapping it again would only be refused.
    expect(hasCapsule('Analyze meal')).toBe(false);
    expect(alertText()).toBeNull();
    capsules['Enter it yourself'].onPress();
    expect(enterManually).toHaveBeenCalledWith('Six samosas');
  });

  it('explains when only new accounts have reached their shared limit', async () => {
    await render(0, { ...emptyAi('Six samosas') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    await act(async () => { analysis.reject(new Refusal('newAccounts')); });
    await settle();
    expect(host.textContent).toContain('New accounts have reached today’s shared limit');
    expect(host.textContent).not.toContain('for everyone');
  });

  it('says when the limit for everyone is reached, or analysis is paused', async () => {
    await render(0, { ...emptyAi('Six samosas') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    await act(async () => { analysis.reject(new Refusal('everyone')); });
    await settle();
    expect(host.textContent).toContain('hyPer reached today’s limit for everyone.');
    await act(async () => root.unmount());
    root = createRoot(host);
    analysis = deferred();
    await render(0, { ...emptyAi('Six samosas') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    await act(async () => { analysis.reject(new Refusal('paused')); });
    await settle();
    expect(host.textContent).toContain('AI estimates are paused');
  });
});

describe('AI tab: background continuation and Dynamic Island', () => {
  const readyResult = {
    provider: 'gemini',
    model: 'gemini-3.8-flash',
    modelVersion: null,
    responseId: null,
    researchProvider: 'tavily',
    summary: 'Estimated from product label.',
    items: [{
      name: 'Chicken tikka samosas',
      quantity: 6,
      unit: 'piece',
      basisQuantity: 3,
      calories: 180,
      protein: 6,
      carbs: 24,
      fat: 7,
      evidence: 'label' as const,
      notes: '',
      sourceIndexes: [],
      amountConfirmed: true,
    }],
    sources: [],
    searchSuggestionsHtml: null,
    originalText: '',
    usage: { elapsedMs: 8000 },
  };

  it('starts the background task and Live Activity, streams real steps, alerts on background completion and clears on return', async () => {
    await render(0, { ...emptyAi('Six Trader Joe’s chicken tikka samosas') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();

    expect(startBgTask).toHaveBeenCalledOnce();
    expect(syncActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'running',
      title: 'Reading your description',
      detail: 'Six Trader Joe’s chicken tikka samosas',
    }));

    const { onProgress } = analyze.mock.calls[0][0] as AnalyzeRequest & { onProgress: (step: unknown) => void };
    // User switches to YouTube while Gemini searches.
    visible = false;
    await act(async () => { onProgress({ step: 'search', products: ['Trader Joe’s Samosas'] }); });
    expect(syncActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'running',
      title: 'Searching the web',
      detail: 'Trader Joe’s Samosas',
    }));

    await act(async () => { analysis.resolve(readyResult); });
    await settle();

    expect(endBgTask).toHaveBeenCalledOnce();
    expect(endActivity).not.toHaveBeenCalled();
    expect(syncActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'ready',
      title: 'Estimate ready',
      calories: 360,
      itemCount: 1,
      alertTitle: 'Estimate ready',
    }));
    expect(current.items).toHaveLength(1);

    // User taps back from YouTube: finished Live Activity dismisses immediately.
    visible = true;
    await act(async () => {
      for (const listener of visibleListeners) listener();
    });
    expect(endActivity).toHaveBeenCalledOnce();
  });

  it('ends the Live Activity immediately without alerting when the estimate finishes in the foreground', async () => {
    await render(0, { ...emptyAi('Two eggs on toast') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();

    await act(async () => { analysis.resolve(readyResult); });
    await settle();

    expect(endBgTask).toHaveBeenCalledOnce();
    expect(endActivity).toHaveBeenCalledOnce();
    expect(syncActivity.mock.calls.every(([payload]) => payload.phase === 'running')).toBe(true);
  });

  it('updates the Dynamic Island when a follow-up question or failure lands while away', async () => {
    await render(0, { ...emptyAi('Mystery bowl') });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    visible = false;
    await act(async () => { analysis.resolve({ ...readyResult, items: [], clarification: 'Was it chicken or tofu?' }); });
    await settle();
    expect(syncActivity).toHaveBeenLastCalledWith(expect.objectContaining({
      phase: 'clarify',
      title: 'One quick detail',
      detail: 'Was it chicken or tofu?',
      alertTitle: 'One quick detail',
    }));
  });
});

describe('a meal described again in the same words', () => {
  const answer = { ...previewFoodTrialResult, summary: 'Two foods.' };
  const describeMeal = async (hint: string, photos: Photo[] = []) => {
    await render(0, { ...emptyAi(hint), photos });
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
  };
  const closeSheet = async () => {
    await act(async () => { root.unmount(); });
    root = createRoot(host);
    analysis = deferred();
  };
  beforeEach(() => {
    ask.mockReset();
    vi.stubGlobal('localStorage', memoryStorage());
  });
  afterEach(() => vi.unstubAllGlobals());

  it('shows its estimate at once the next time, and asks the AI nothing', async () => {
    await describeMeal('Six samosas');
    await act(async () => { analysis.resolve(answer); });
    await settle();
    await closeSheet();
    startBgTask.mockClear();
    syncActivity.mockClear();
    announce.mockClear();
    await describeMeal(' six  Samosas');
    expect(analyze).toHaveBeenCalledOnce();
    expect(current.items).toMatchObject([{ name: 'Example samosas (test fixture)', key: expect.any(String) }]);
    expect(current.result).toMatchObject({ summary: 'Two foods.' });
    expect(announce).toHaveBeenCalledWith('Estimate ready · 1 food · 0 kcal');
    expect(startBgTask).not.toHaveBeenCalled();
    expect(syncActivity).not.toHaveBeenCalled();
  });

  it('asks again after the estimate was discarded', async () => {
    await describeMeal('Six samosas');
    await act(async () => { analysis.resolve(answer); });
    await settle();
    await act(async () => { capsules['Change meal'].onPress(); });
    await act(async () => { ask.mock.calls[0][2].find(({ text }) => text === 'Discard')!.onPress!(); });
    analysis = deferred();
    await act(async () => { capsules['Analyze meal'].onPress(); });
    await settle();
    expect(analyze).toHaveBeenCalledTimes(2);
  });

  it('always asks about a photo, and keeps neither its estimate nor a question', async () => {
    await describeMeal('Six samosas', [shot]);
    await act(async () => { analysis.resolve(answer); });
    await settle();
    await closeSheet();
    await describeMeal('Six samosas');
    await act(async () => { analysis.resolve({ ...answer, items: [], clarification: 'How big?' }); });
    await settle();
    await closeSheet();
    await describeMeal('Six samosas');
    expect(analyze).toHaveBeenCalledTimes(3);
  });

  it('still asks before anything was allowed, even for a kept estimate', async () => {
    keptEstimates.keepEstimate('user-1', 'Six samosas', answer);
    allowed = false;
    await describeMeal('Six samosas');
    expect(current.result).toBeNull();
    expect(analyze).not.toHaveBeenCalled();
  });
});
