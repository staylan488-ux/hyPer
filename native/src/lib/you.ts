// You: body weight, targets, saved meals, connections and appearance. The
// rules come from ../src; this file holds what the native screens share
// between them.
import { router } from 'expo-router';
import * as WebBrowser from 'expo-web-browser';
import { useEffect, useMemo, useState } from 'react';
import { Appearance } from 'react-native';
import { create } from 'zustand';

import { captureAccountScope } from '@/lib/accountScope';
import { listAgentActions, undoAgentAction, type AgentAction } from '@/lib/agentActions';
import { listAgentGrants, revokeAgentGrant, setAgentAccess, sortAgentGrants, type AgentAccess, type AgentGrant } from '@/lib/agentGrants';
import { getFoodAnalysisMode, saveFoodAnalysisMode } from '@/lib/foodTrial';
import { WEIGHT_TREND_WINDOW_DAYS } from '@/lib/bodyWeightSummary';
import {
  HEALTH_SYNC_STOPPED_MESSAGE,
  bodyWeightWindowStart,
  connectOrSyncHealthWeights,
  deleteManualBodyWeight,
  getAllBodyWeights,
  getBodyWeightHistorySince,
  healthSyncMessage,
  isHealthWeightSyncEnabled,
  recordManualBodyWeight,
  setHealthWeightSyncEnabled,
  type BodyWeightMeasurement,
} from '@/lib/healthWeights';
import { decodeMealComposition } from '@/lib/mealComposition';
import { getNutritionProfile } from '@/lib/nutritionProfile';
import { loadSavedMeals } from '@/lib/savedMeals';
import { supabase } from '@/lib/supabase';
import { getPreferredWeightUnit, setPreferredWeightUnit, type WeightUnit } from '@/lib/weightDisplayCore';
import { mergeWeightHistory } from '@/lib/weightHistory';
import { whoopCallbackStatus } from '@/lib/whoopStatus';
import { macroTargetSaves, nutritionProfileSaves, useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import type { Food } from '@/types';
import { useFuelStore } from '~/lib/fuel';
import { resetTargetEdits } from '~/lib/targetEdits';
import { isPreviewActive } from '~/platform/previewFlag';

const currentUserId = () => useAuthStore.getState().user?.id ?? null;

// ── Pull to refresh ──────────────────────────────────────────────────────

/**
 * Pull to refresh for a You screen: the spinner shows only while the pull's
 * own reload runs (a reload started elsewhere never spins it), and a failed
 * reload leaves what is shown, as each loader does.
 */
export function usePullRefresh(load: () => Promise<unknown>) {
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    if (refreshing) return;
    setRefreshing(true);
    try {
      await (load === loadYou ? loadYou({ force: true }) : load());
    } catch {
      // Each loader keeps what is shown and says so itself.
    } finally {
      setRefreshing(false);
    }
  };
  return { refreshing, refresh };
}

/**
 * Everything the You page shows: body weight, targets (when not yet read for
 * this account, or on refresh), connected agents, and WHOOP (when eligible or
 * already connected). Saved meals load on their own screen; reading all
 * weigh-ins once populates both the card and Body weight without a duplicate
 * recent-window read.
 */
export async function loadYou({ force = false }: { force?: boolean } = {}): Promise<void> {
  const auth = useAuthStore.getState();
  const userId = auth.user?.id ?? null;
  if (!userId) return;
  const app = useAppStore.getState();
  const targetsLoaded = app.macroTargetLoadedForUserId === userId && app.nutritionProfileLoadedForUserId === userId;
  if (!force && targetsLoaded && useTargetsStore.getState().status === 'loading') {
    useTargetsStore.setState({ status: 'ready' });
  }
  const tasks: Array<Promise<unknown>> = [
    loadWeights({ all: true }),
    loadAgentGrants(),
  ];
  if (force || !targetsLoaded) {
    tasks.push(loadTargets());
  }
  if (auth.earlyAccess || Boolean(app.whoopConnection)) {
    tasks.push(app.fetchWhoopConnection());
  }
  await Promise.allSettled(tasks);
}

// ── Body weight ──────────────────────────────────────────────────────────

type WeightState = {
  /** The weigh-ins of the last WEIGHT_TREND_WINDOW_DAYS days, newest first. */
  history: BodyWeightMeasurement[];
  /** Where `history`'s window starts (an ISO time), from the read that brought it. */
  historySince: string | null;
  loading: boolean;
  failed: boolean;
  unit: WeightUnit;
  /**
   * Every weigh-in, newest first, from the last full read (Body weight and
   * All weigh-ins ask for one); null until one lands. Its recent part is
   * shown from `history`, which every log and sync reads again.
   */
  all: BodyWeightMeasurement[] | null;
  /** The last full read failed: only the recent weigh-ins can be shown. */
  allFailed: boolean;
  /**
   * Counts the weigh-ins logged here, each once it is saved and on show. A
   * delete, a sync or a refresh leaves it alone: only a new one is news.
   */
  loggedRevision: number;
};

export const useWeightStore = create<WeightState>(() => ({
  history: [],
  historySince: null,
  loading: true,
  failed: false,
  unit: getPreferredWeightUnit(),
  all: null,
  allFailed: false,
  loggedRevision: 0,
}));

/** The full read failed before one ever landed: older weigh-ins may be missing, so having none here is not having none. */
export const olderWeighInsMissing = (state: WeightState) => state.allFailed && state.all === null;
/** Every weigh-in has been read, so there are none when none are here. */
export const allWeighInsRead = (state: WeightState) => state.all !== null;

// Reads can overlap (a log's read while the screen's full read runs). Each
// takes a number; an answer is shown only if no read started after it has
// been shown already, so a slow older read can't hide a weigh-in just logged.
let readsStarted = 0;
let recentShown = 0;
let allShown = 0;
/** The reads still running, each with its account's check and whether it reads every weigh-in. */
const readsRunning = new Map<number, { isCurrent: () => boolean; all: boolean }>();

/**
 * Weigh-ins deleted here, or being deleted. A read that started before a
 * delete landed still holds the row; it must not bring it back (nothing
 * would take it away again for one older than the recent window).
 */
const removedWeighIns = new Set<string>();
const withoutRemoved = (list: BodyWeightMeasurement[]) =>
  removedWeighIns.size === 0 ? list : list.filter((entry) => !removedWeighIns.has(entry.id));

/** The weigh-in in its place, newest first, instead of any earlier version of it. */
const withWeighIn = (list: BodyWeightMeasurement[], entry: BodyWeightMeasurement) =>
  [entry, ...list.filter((other) => other.id !== entry.id)].sort((a, b) => Date.parse(b.measured_at) - Date.parse(a.measured_at));

/**
 * Reads the weigh-ins of the last WEIGHT_TREND_WINDOW_DAYS days, newest
 * first, or with `all` every weigh-in (which brings the recent ones too). A
 * failed read keeps what is shown.
 */
export async function loadWeights({ all = false }: { all?: boolean } = {}): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  const isCurrent = captureAccountScope();
  const read = ++readsStarted;
  readsRunning.set(read, { isCurrent, all });
  useWeightStore.setState({ loading: true });
  const now = new Date();
  const since = bodyWeightWindowStart(WEIGHT_TREND_WINDOW_DAYS, now);
  try {
    if (all) {
      const everything = withoutRemoved(await getAllBodyWeights(userId));
      if (!isCurrent()) return;
      const sinceMs = Date.parse(since);
      const recent = read >= recentShown ? everything.filter((entry) => Date.parse(entry.measured_at) >= sinceMs) : null;
      if (recent) recentShown = read;
      if (read >= allShown) allShown = read;
      useWeightStore.setState({
        ...(read === allShown ? { all: everything, allFailed: false } : null),
        ...(recent ? { history: recent, historySince: since, failed: false } : null),
      });
    } else {
      const history = withoutRemoved(await getBodyWeightHistorySince(userId, WEIGHT_TREND_WINDOW_DAYS, now));
      if (isCurrent() && read >= recentShown) {
        recentShown = read;
        useWeightStore.setState({ history, historySince: since, failed: false });
      }
    }
  } catch {
    // Said only while nothing newer is shown.
    if (isCurrent()) {
      useWeightStore.setState({
        ...(read >= recentShown ? { failed: true } : null),
        ...(all && read >= allShown ? { allFailed: true } : null),
      });
    }
  } finally {
    readsRunning.delete(read);
    // Loading while another read for this account still runs.
    if (isCurrent()) useWeightStore.setState({ loading: [...readsRunning.values()].some((running) => running.isCurrent()) });
  }
}

/**
 * Every weigh-in, newest first, once a full read has landed: the full read for
 * older ones joined to the recent read. After a failed full read, the recent
 * ones alone; before any, null.
 */
export function useAllWeighIns(): BodyWeightMeasurement[] | null {
  const history = useWeightStore((state) => state.history);
  const since = useWeightStore((state) => state.historySince);
  const all = useWeightStore((state) => state.all);
  const allFailed = useWeightStore((state) => state.allFailed);
  return useMemo(() => (all ? mergeWeightHistory(history, since, all) : allFailed ? history : null), [history, since, all, allFailed]);
}

/** The latest measurement has no age limit. A screen opened outside You
 * may only have the trend window, or still be waiting for its first read. */
export function useLatestWeighIn() {
  const recent = useWeightStore((state) => state.history[0]);
  const all = useAllWeighIns();
  const loading = useWeightStore((state) => state.loading);
  const failed = useWeightStore((state) => state.failed || olderWeighInsMissing(state));
  const needsHistory = !recent && all === null;
  useEffect(() => {
    // Share a read already underway. If it was recent-only and came back
    // empty, try the full history when it finishes.
    if (needsHistory && ![...readsRunning.values()].some((read) => read.isCurrent())) {
      void loadWeights({ all: true });
    }
  }, [needsHistory, loading]);
  return { latest: recent ?? all?.[0] ?? null, loading: loading || needsHistory, failed };
}

export function setWeightUnit(unit: WeightUnit) {
  setPreferredWeightUnit(unit);
  useWeightStore.setState({ unit });
}

/**
 * When a weigh-in logged for a day ('yyyy-MM-dd') was taken: now for today;
 * on an earlier day, that day at the present time of day.
 */
export function weighInTime(day: string, today: string, now = new Date()): Date {
  if (day >= today) return now;
  const [year, month, date] = day.split('-').map(Number);
  return new Date(year, month - 1, date, now.getHours(), now.getMinutes());
}

/**
 * Records a typed weigh-in, now or on an earlier day, and shows it in the
 * history already read; then reloads the history, holding the caller only when
 * none was read yet.
 * Returns an error message or null. With every weigh-in on show
 * (the weigh-ins list), or a read of them all still on its way (You's first
 * load), it reads them all again, so one dated before the recent window is
 * listed too: the read on its way may have left before this weigh-in.
 */
export async function logWeighIn(kilograms: number, measuredAt: Date = new Date()): Promise<string | null> {
  const userId = currentUserId();
  if (!userId) return 'Sign in again to log your weight.';
  const isCurrent = captureAccountScope();
  const before = useWeightStore.getState();
  const existing = [...before.history, ...(before.all ?? [])];
  const existingIds = new Set(existing.map((item) => item.id));
  const existingExternalIds = new Set(existing.flatMap((item) => (item.external_id ? [item.external_id] : [])));
  let saved: BodyWeightMeasurement | undefined;
  try {
    saved = await recordManualBodyWeight(userId, kilograms, measuredAt);
  } catch (error) {
    return error instanceof Error ? error.message : 'Could not save that weigh-in.';
  }
  const wasCorrection = Boolean(
    saved && (existingIds.has(saved.id) || (saved.external_id != null && existingExternalIds.has(saved.external_id))),
  );
  if (!isCurrent()) return null;
  const { all, historySince } = useWeightStore.getState();
  const allWanted = all !== null || [...readsRunning.values()].some((running) => running.all && running.isCurrent());
  // Before any history is read, one weigh-in would pass for all of it: it waits for the reload.
  const entry = historySince !== null && saved && !removedWeighIns.has(saved.id) ? saved : null;
  if (entry) {
    // It counts as a read, so one that left before the save can't hide it.
    recentShown = ++readsStarted;
    if (all) allShown = recentShown;
    useWeightStore.setState(({ history }) => ({
      ...(Date.parse(entry.measured_at) >= Date.parse(historySince ?? '') ? { history: withWeighIn(history, entry) } : null),
      ...(all ? { all: withWeighIn(all, entry) } : null),
    }));
  }
  const reload = loadWeights({ all: allWanted });
  // Only celebrate a genuinely new weigh-in, once it is on show; same-minute corrections stay quiet.
  const celebrate = () => useWeightStore.setState((state) => ({ loggedRevision: state.loggedRevision + 1 }));
  if (entry) {
    if (!wasCorrection) celebrate();
    return null;
  }
  await reload;
  if (isCurrent() && !wasCorrection && !useWeightStore.getState().failed) celebrate();
  return null;
}

// ── Apple Health ─────────────────────────────────────────────────────────

type HealthState = { enabled: boolean; busy: boolean; message: { text: string; alert?: boolean } | null };

export const useHealthStore = create<HealthState>(() => ({
  enabled: isHealthWeightSyncEnabled(),
  busy: false,
  message: null,
}));

/** First tap: asks iOS for access and turns automatic sync on. Later taps sync now. */
export async function connectOrSyncHealth(): Promise<boolean> {
  const userId = currentUserId();
  const { enabled, busy } = useHealthStore.getState();
  if (!userId || busy) return false;
  useHealthStore.setState({ busy: true, message: null });
  try {
    const result = await connectOrSyncHealthWeights(userId, enabled);
    useHealthStore.setState({ enabled: true, message: { text: healthSyncMessage(result) } });
    // An import can bring years of older weigh-ins: once every weigh-in was read, read them all again.
    await loadWeights({ all: useWeightStore.getState().all !== null });
    return true;
  } catch (error) {
    useHealthStore.setState({
      // The switch follows the stored setting: once access was granted it is
      // on, even if that first sync failed, and automatic sync retries.
      enabled: isHealthWeightSyncEnabled(),
      message: { text: error instanceof Error ? error.message : 'Apple Health sync failed.', alert: true },
    });
    return false;
  } finally {
    useHealthStore.setState({ busy: false });
  }
}

/** Stops automatic sync on this phone; imported weigh-ins and iOS's permission stay. */
export function stopHealthSync() {
  setHealthWeightSyncEnabled(false);
  useHealthStore.setState({ enabled: false, message: { text: HEALTH_SYNC_STOPPED_MESSAGE } });
}

// ── Targets ──────────────────────────────────────────────────────────────

type TargetsState = {
  status: 'loading' | 'ready' | 'error';
  message: { text: string; alert?: boolean } | null;
};

export const useTargetsStore = create<TargetsState>(() => ({ status: 'loading', message: null }));

/**
 * Reads the saved targets and nutrition profile together. A successful empty
 * read clears them; a failed one keeps what is shown, and so does a read that
 * a save overtook (the save's own values are newer). True once they are read
 * for this account.
 */
export async function loadTargets(): Promise<boolean> {
  const userId = currentUserId();
  if (!userId) return false;
  const isCurrent = captureAccountScope();
  const targetBeforeSaves = macroTargetSaves.begin();
  const profileBeforeSaves = nutritionProfileSaves.begin();
  useTargetsStore.setState({ status: 'loading' });
  // The last change's line: its own quiet read, which never fails the targets.
  void useAppStore.getState().fetchTargetChange();
  try {
    const [target, profile] = await Promise.all([
      supabase.from('macro_targets').select('*').eq('user_id', userId).maybeSingle(),
      getNutritionProfile(userId),
    ]);
    if (target.error) throw target.error;
    if (!isCurrent()) return false;
    useAppStore.setState({
      ...(targetBeforeSaves() ? { macroTarget: target.data ?? null, macroTargetLoadedForUserId: userId, macroTargetLoadFailed: false } : null),
      ...(profileBeforeSaves() ? { nutritionProfile: profile, nutritionProfileLoadedForUserId: userId } : null),
    });
    useTargetsStore.setState({ status: 'ready' });
    return true;
  } catch {
    if (isCurrent()) useTargetsStore.setState({ status: 'error' });
    return false;
  }
}

/**
 * Whether the saved targets (or the nutrition profile) are read for the
 * signed-in account, reading them if not. The edit sheet and the calculator
 * start from them, so they wait: opened before the read (Fuel's figures on a
 * cold launch) they began at the defaults, and saving wrote those over the
 * real targets, or a profile without its learned burn.
 */
export function useTargetsLoaded(what: 'targets' | 'profile'): { loaded: boolean; failed: boolean; retry: () => void } {
  const userId = useAuthStore((state) => state.user?.id ?? null);
  const loaded = useAppStore((state) =>
    userId !== null
    && (what === 'targets' ? state.macroTargetLoadedForUserId : state.nutritionProfileLoadedForUserId) === userId);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (loaded) return;
    let live = true;
    void loadTargets().then((ok) => {
      if (live && !ok) setFailed(true);
    });
    return () => {
      live = false;
    };
  }, [loaded, attempt]);
  const retry = () => {
    setFailed(false);
    setAttempt((count) => count + 1);
  };
  return { loaded, failed: !loaded && failed, retry };
}

// ── Saved meals ──────────────────────────────────────────────────────────

type MealsState = { meals: Food[] | null; failed: boolean };

export const useYouMealsStore = create<MealsState>(() => ({ meals: null, failed: false }));

/** The saved meals, one per name, as Fuel's Saved tab lists them. */
export async function loadYouMeals(): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  const isCurrent = captureAccountScope();
  const { meals, error } = await loadSavedMeals(userId);
  if (!isCurrent()) return;
  if (error) useYouMealsStore.setState((state) => ({ failed: true, meals: state.meals ?? [] }));
  else useYouMealsStore.setState({ meals, failed: false });
}

// ── Food analysis ────────────────────────────────────────────────────────

export type AnalysisMode = 'gemini' | 'worker';

/** Gemini (hosted) or the Mac worker, kept on this phone. */
export const useAnalysisModeStore = create<{ mode: AnalysisMode }>(() => ({ mode: getFoodAnalysisMode() }));

export function chooseAnalysisMode(mode: AnalysisMode) {
  saveFoodAnalysisMode(mode);
  useAnalysisModeStore.setState({ mode });
}

// ── Early features ───────────────────────────────────────────────────────

let followingEarlyAccess = false;
/**
 * A phone left on the Mac worker by an early account goes back to Gemini once
 * the server clearly says the signed-in account has no early features. Once per launch.
 */
export function followEarlyAccess(): void {
  if (followingEarlyAccess) return;
  followingEarlyAccess = true;
  const settle = (state: ReturnType<typeof useAuthStore.getState>) => {
    if (state.user && state.betaAccess === 'approved' && !state.earlyAccess && useAnalysisModeStore.getState().mode === 'worker') {
      chooseAnalysisMode('gemini');
    }
  };
  settle(useAuthStore.getState());
  useAuthStore.subscribe(settle);
}

/** Opens a saved meal for editing: its numbers, or the meal builder for a built meal. */
export function editSavedMeal(meal: Food) {
  if (decodeMealComposition(meal.description)) router.push({ pathname: '/log-food', params: { savedMeal: meal.id } });
  else router.push({ pathname: '/saved-meal', params: { id: meal.id } });
}

// ── WHOOP ────────────────────────────────────────────────────────────────

/**
 * The return address WHOOP's consent screen may send back to. The whoop-oauth
 * function accepts only one app address, the released app's, so the test app
 * uses it too: iOS's sign-in sheet catches the return inside the sheet, so it
 * never reaches the released app.
 */
const WHOOP_RETURN = 'app.hyper.mobile://settings';

/** The first import; one that fails waits for Sync now or the next return to the app. */
function startWhoopImport() {
  useAppStore.getState().syncWhoop().catch(() => {});
}

/**
 * Connects WHOOP through iOS's sign-in sheet, then starts the first import
 * (the sheet never sends the app to the background, so the foreground sync
 * would wait for the next return). Null when the person closed the sheet.
 */
export async function connectWhoop(): Promise<{ ok: boolean; message: string } | null> {
  try {
    const authorizeUrl = await useAppStore.getState().connectWhoop(WHOOP_RETURN);
    if (!authorizeUrl) {
      // Sample data connects without a consent screen.
      if (!isPreviewActive()) return { ok: false, message: 'WHOOP connection failed. Try again.' };
      startWhoopImport();
      return { ok: true, message: 'WHOOP connected.' };
    }
    const result = await WebBrowser.openAuthSessionAsync(authorizeUrl, WHOOP_RETURN, { preferEphemeralSession: false });
    if (result.type === 'cancel' || result.type === 'dismiss') return null;
    if (result.type !== 'success' || whoopCallbackStatus(result.url) !== 'connected') {
      return { ok: false, message: 'WHOOP connection failed. Try again.' };
    }
    await useAppStore.getState().fetchWhoopConnection();
    startWhoopImport();
    return { ok: true, message: 'WHOOP connected.' };
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return { ok: false, message: `Could not start the WHOOP connection. ${reason}`.trim() };
  }
}

// ── Appearance ───────────────────────────────────────────────────────────

export type AppearanceChoice = 'system' | 'light' | 'dark';

// The same key the web app used.
const THEME_KEY = 'hyper-theme';

function storedAppearance(): AppearanceChoice {
  try {
    const saved = globalThis.localStorage?.getItem(THEME_KEY);
    if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
  } catch {
    // Unreadable storage follows the phone.
  }
  return 'system';
}

function applyAppearance(choice: AppearanceChoice) {
  Appearance.setColorScheme(choice === 'system' ? 'auto' : choice);
}

export const useAppearanceStore = create<{ choice: AppearanceChoice }>(() => ({ choice: storedAppearance() }));

/** Applies the saved choice; called once before the first screen draws. */
export function restoreAppearance() {
  const choice = useAppearanceStore.getState().choice;
  if (choice !== 'system') applyAppearance(choice);
}

export function chooseAppearance(choice: AppearanceChoice) {
  try {
    globalThis.localStorage?.setItem(THEME_KEY, choice);
  } catch {
    // The choice still applies until the app closes.
  }
  applyAppearance(choice);
  useAppearanceStore.setState({ choice });
}

export const APPEARANCE_LABELS: Record<AppearanceChoice, string> = {
  system: 'Automatic',
  light: 'Light',
  dark: 'Dark',
};

// ── AI agents ────────────────────────────────────────────────────────────

type AgentGrantsState = {
  /** Connected OAuth agents, newest first; null until the first read lands. */
  grants: AgentGrant[] | null;
  loading: boolean;
  failed: boolean;
};

export const useAgentGrantsStore = create<AgentGrantsState>(() => ({
  grants: null,
  loading: false,
  failed: false,
}));

let agentReadsStarted = 0;
let agentReadsShown = 0;
const agentReadsRunning = new Map<number, () => boolean>();
/** Agents currently being disconnected so an overlapping read does not bring them back. */
const revokingAgents = new Set<string>();

/** Reads connected OAuth agents for the signed-in account. A failed read keeps what is shown. */
export async function loadAgentGrants(): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  const isCurrent = captureAccountScope();
  const read = ++agentReadsStarted;
  agentReadsRunning.set(read, isCurrent);
  useAgentGrantsStore.setState({ loading: true });
  try {
    const grants = (await listAgentGrants()).filter((grant) => !revokingAgents.has(grant.clientId));
    if (isCurrent() && read >= agentReadsShown) {
      agentReadsShown = read;
      useAgentGrantsStore.setState({ grants, failed: false });
    }
  } catch {
    if (isCurrent() && read >= agentReadsShown) {
      useAgentGrantsStore.setState({ failed: true });
    }
  } finally {
    agentReadsRunning.delete(read);
    if (isCurrent()) {
      useAgentGrantsStore.setState({ loading: [...agentReadsRunning.values()].some((active) => active()) });
    }
  }
}

export async function saveAgentAccess(grant: AgentGrant, access: AgentAccess): Promise<boolean> {
  const userId = currentUserId();
  if (!userId || revokingAgents.has(grant.clientId) || !useAgentGrantsStore.getState().grants?.includes(grant)) return false;
  const isCurrent = captureAccountScope();
  try {
    await setAgentAccess(userId, grant, access);
    if (!isCurrent()) return false;
    agentReadsShown = ++agentReadsStarted;
    useAgentGrantsStore.setState((state) => ({
      grants: state.grants?.map((item) => item.clientId === grant.clientId && item.grantedAt === grant.grantedAt
        ? { ...item, access } : item) ?? null,
    }));
    return true;
  } catch {
    return false;
  }
}

/** Disconnects an OAuth agent optimistically; puts it back if revocation fails. */
export async function disconnectAgent(grant: AgentGrant): Promise<boolean> {
  const userId = currentUserId();
  if (!userId || revokingAgents.has(grant.clientId)) return false;
  const isCurrent = captureAccountScope();
  revokingAgents.add(grant.clientId);
  useAgentGrantsStore.setState((state) => ({
    grants: state.grants ? state.grants.filter((candidate) => candidate.clientId !== grant.clientId) : state.grants,
  }));
  try {
    await revokeAgentGrant(grant.clientId);
    // Ignore any read that began before this revoke succeeded; later reads see a reconnect cleanly.
    agentReadsShown = Math.max(agentReadsShown, ++agentReadsStarted);
    return true;
  } catch {
    if (isCurrent()) {
      useAgentGrantsStore.setState((state) => ({
        grants: state.grants ? sortAgentGrants([...state.grants, grant]) : [grant],
      }));
    }
    return false;
  } finally {
    revokingAgents.delete(grant.clientId);
  }
}

// ── Recent agent activity ────────────────────────────────────────────────

type AgentActionsState = {
  /** Recent MCP write actions, newest first; null until the first read lands. */
  actions: AgentAction[] | null;
  loading: boolean;
  failed: boolean;
  /** True when the backend does not have public.agent_actions yet. */
  tableMissing: boolean;
  /** Action IDs whose Undo request is currently in flight. */
  undoingIds: string[];
};

export const useAgentActionsStore = create<AgentActionsState>(() => ({
  actions: null,
  loading: false,
  failed: false,
  tableMissing: false,
  undoingIds: [],
}));

let agentActionReadsStarted = 0;
let agentActionReadsShown = 0;
const agentActionReadsRunning = new Map<number, () => boolean>();

/** Reads recent agent writes for the signed-in account. A failed read keeps what is shown. */
export async function loadAgentActions(): Promise<void> {
  const userId = currentUserId();
  if (!userId) return;
  const isCurrent = captureAccountScope();
  const read = ++agentActionReadsStarted;
  agentActionReadsRunning.set(read, isCurrent);
  useAgentActionsStore.setState({ loading: true });
  try {
    const { actions, tableMissing } = await listAgentActions(userId);
    if (isCurrent() && read >= agentActionReadsShown) {
      agentActionReadsShown = read;
      useAgentActionsStore.setState({ actions, failed: false, tableMissing });
    }
  } catch {
    if (isCurrent() && read >= agentActionReadsShown) {
      useAgentActionsStore.setState({ failed: true });
    }
  } finally {
    agentActionReadsRunning.delete(read);
    if (isCurrent()) {
      useAgentActionsStore.setState({ loading: [...agentActionReadsRunning.values()].some((active) => active()) });
    }
  }
}

/** Reverses a single agent action and refreshes Fuel or Body weight right away. */
export async function undoRecentAgentAction(action: AgentAction): Promise<{ ok: boolean; error?: string }> {
  const userId = currentUserId();
  if (!userId || action.undone_at) return { ok: false };
  if (useAgentActionsStore.getState().undoingIds.includes(action.id)) return { ok: false };
  const isCurrent = captureAccountScope();
  useAgentActionsStore.setState((state) => ({
    undoingIds: state.undoingIds.includes(action.id) ? state.undoingIds : [...state.undoingIds, action.id],
  }));
  try {
    const { undoneAt, affected } = await undoAgentAction(userId, action);
    if (!isCurrent()) return { ok: false };
    agentActionReadsShown = Math.max(agentActionReadsShown, ++agentActionReadsStarted);
    useAgentActionsStore.setState((state) => ({
      actions: state.actions
        ? state.actions.map((candidate) => (candidate.id === action.id ? { ...candidate, undone_at: undoneAt } : candidate))
        : state.actions,
    }));
    if (affected === 'program') {
      void useAppStore.getState().fetchSplits({ force: true });
    } else if (affected === 'workout') {
      void useAppStore.getState().calculateWeeklyVolume();
    } else if (affected === 'weight') {
      void loadWeights({ all: useWeightStore.getState().all !== null });
    } else if (affected === 'meals') {
      void loadYouMeals();
      void useFuelStore.getState().refreshAfterWrite();
    } else {
      void useFuelStore.getState().refreshAfterWrite();
    }
    return { ok: true };
  } catch (error) {
    return {
      ok: false,
      error: error instanceof Error && error.message ? error.message : 'Check your connection and try again.',
    };
  } finally {
    if (isCurrent()) {
      useAgentActionsStore.setState((state) => ({
        undoingIds: state.undoingIds.filter((id) => id !== action.id),
      }));
    }
  }
}

// ── Sign-out ─────────────────────────────────────────────────────────────

/** Leaves nothing of this account in You's screens. */
export function resetYou() {
  useWeightStore.setState({ history: [], historySince: null, loading: true, failed: false, all: null, allFailed: false, loggedRevision: 0 });
  removedWeighIns.clear();
  useTargetsStore.setState({ status: 'loading', message: null });
  resetTargetEdits();
  useYouMealsStore.setState({ meals: null, failed: false });
  useHealthStore.setState({ busy: false, message: null });
  revokingAgents.clear();
  useAgentGrantsStore.setState({ grants: null, loading: false, failed: false });
  useAgentActionsStore.setState({ actions: null, loading: false, failed: false, tableMissing: false, undoingIds: [] });
}

/** Deletes a typed weigh-in; it leaves the list at once and comes back if the delete fails. */
export async function deleteWeighIn(measurement: BodyWeightMeasurement): Promise<boolean> {
  const userId = currentUserId();
  if (!userId || measurement.source !== 'manual') return false;
  const isCurrent = captureAccountScope();
  const before = useWeightStore.getState();
  const has = (list: BodyWeightMeasurement[] | null) => list?.some((entry) => entry.id === measurement.id) ?? false;
  const wasRecent = has(before.history);
  const wasInAll = has(before.all);
  const without = (list: BodyWeightMeasurement[]) => list.filter((entry) => entry.id !== measurement.id);
  // Kept out of any read that lands from now on, unless the delete fails.
  removedWeighIns.add(measurement.id);
  useWeightStore.setState((state) => ({ history: without(state.history), all: state.all ? without(state.all) : null }));
  try {
    await deleteManualBodyWeight(userId, measurement.id);
    return true;
  } catch {
    removedWeighIns.delete(measurement.id);
    // Back where it was, in each list it was in.
    if (isCurrent()) {
      useWeightStore.setState((state) => ({
        history: wasRecent ? withWeighIn(state.history, measurement) : state.history,
        all: wasInAll && state.all ? withWeighIn(state.all, measurement) : state.all,
      }));
    }
    return false;
  }
}
