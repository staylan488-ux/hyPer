import { NativeHealth, hasNativeHealth } from '@/lib/nativeBridge';
import {
  buildManualWeightMeasurement,
  normalizeNativeWeightSample,
  setHealthWeightSyncEnabled,
  type BodyWeightMeasurement,
} from '@/lib/healthWeightCore';
import { runSaveWithRetry } from '@/lib/saveWorkoutSet';
import { supabase } from '@/lib/supabase';

export {
  HEALTH_WEIGHT_SYNC_ENABLED_KEY,
  buildManualWeightMeasurement,
  isHealthWeightSyncEnabled,
  isPlausibleBodyWeightKg,
  normalizeNativeWeightSample,
  setHealthWeightSyncEnabled,
  type BodyWeightMeasurement,
  type BodyWeightSource,
} from '@/lib/healthWeightCore';

const HEALTH_WEIGHT_SYNC_CURSOR_PREFIX = 'hyper:health-weight-sync-cursor:';
const HEALTH_WEIGHT_SYNCED_IDS_PREFIX = 'hyper:health-weight-synced-ids:';
const HEALTH_WEIGHT_OVERLAP_MS = 24 * 60 * 60 * 1_000;
const HEALTH_WEIGHT_SYNCED_IDS_RETENTION_MS = 48 * 60 * 60 * 1_000;
const HEALTH_WEIGHT_SYNCED_IDS_MAX = 500;

export interface HealthWeightSyncResult {
  imported: number;
  latest: BodyWeightMeasurement | null;
}

export interface SyncNativeBodyWeightsOptions {
  /** Fetch the latest measurement after syncing (off by default to avoid redundant reads). */
  includeLatest?: boolean;
}

function cursorKey(userId: string): string {
  return `${HEALTH_WEIGHT_SYNC_CURSOR_PREFIX}${userId}`;
}

function syncedIdsKey(userId: string): string {
  return `${HEALTH_WEIGHT_SYNCED_IDS_PREFIX}${userId}`;
}

type SyncedIdEntry = [id: string, measuredAtMs: number];

function readSyncedIds(userId: string): Map<string, number> {
  const result = new Map<string, number>();
  try {
    const raw = localStorage.getItem(syncedIdsKey(userId));
    if (!raw) return result;
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return result;
    for (const item of parsed) {
      if (Array.isArray(item) && typeof item[0] === 'string' && typeof item[1] === 'number' && Number.isFinite(item[1])) {
        result.set(item[0], item[1]);
      }
    }
  } catch {
    // Corrupt or unavailable storage: fall back to idempotent upsert.
  }
  return result;
}

function writeSyncedIds(userId: string, synced: Map<string, number>, cursorMs: number): void {
  const cutoff = Number.isFinite(cursorMs) ? cursorMs - HEALTH_WEIGHT_SYNCED_IDS_RETENTION_MS : Number.NEGATIVE_INFINITY;
  const entries: SyncedIdEntry[] = [];
  for (const [id, at] of synced) {
    if (at >= cutoff) entries.push([id, at]);
  }
  if (entries.length > HEALTH_WEIGHT_SYNCED_IDS_MAX) {
    entries.sort((a, b) => a[1] - b[1]);
    entries.splice(0, entries.length - HEALTH_WEIGHT_SYNCED_IDS_MAX);
  }
  try {
    localStorage.setItem(syncedIdsKey(userId), JSON.stringify(entries));
  } catch {
    // Storage full/unavailable: next sync safely re-upserts idempotently.
  }
}

/** Where getBodyWeightHistorySince's window starts: `days` days before `now`, as an ISO time. */
export function bodyWeightWindowStart(days: number, now: Date = new Date()): string {
  return new Date(now.getTime() - days * 24 * 60 * 60 * 1_000).toISOString();
}

/**
 * Weigh-ins from the last `days` calendar days, newest first, every one of
 * them (read in pages, as getAllBodyWeights does). A row limit would let
 * several weigh-ins in one day eat the window; the trend estimator needs a
 * date range.
 */
export async function getBodyWeightHistorySince(
  userId: string,
  days: number,
  now: Date = new Date(),
  pageSize = BODY_WEIGHT_PAGE_SIZE,
): Promise<BodyWeightMeasurement[]> {
  return readBodyWeights(userId, bodyWeightWindowStart(days, now), pageSize);
}

/** Rows per request when reading weigh-ins: the API's own cap. */
export const BODY_WEIGHT_PAGE_SIZE = 1_000;
// Years of several-a-day Apple Health readings still fit; a runaway loop doesn't.
const BODY_WEIGHT_MAX_PAGES = 100;

/** Every weigh-in, newest first, read a page at a time (see readBodyWeights). */
export async function getAllBodyWeights(userId: string, pageSize = BODY_WEIGHT_PAGE_SIZE): Promise<BodyWeightMeasurement[]> {
  return readBodyWeights(userId, null, pageSize);
}

/**
 * The weigh-ins measured at or after `since` (an ISO time; null: all of
 * them), newest first, read a page at a time because one request returns at
 * most BODY_WEIGHT_PAGE_SIZE rows. Each page after the first starts at the
 * last time read (not at a row count), so a weigh-in deleted or added mid-read
 * can't shift an untouched one past the next page. That time's rows are read
 * again and kept once. A page holding nothing but that time goes on through
 * the rest of it by id (the order within a time), then steps past it.
 */
async function readBodyWeights(userId: string, since: string | null, pageSize: number): Promise<BodyWeightMeasurement[]> {
  const rows: BodyWeightMeasurement[] = [];
  const seen = new Set<string>();
  // Where the next page starts: at this time, after this id within it, or just before it.
  let fromTime: string | null = null;
  let afterId: string | null = null;
  let pastTime = false;
  for (let page = 0; page < BODY_WEIGHT_MAX_PAGES; page++) {
    let query = supabase
      .from('body_weight_measurements')
      .select('*')
      .eq('user_id', userId);
    if (since !== null) query = query.gte('measured_at', since);
    if (fromTime !== null) {
      if (afterId !== null) query = query.eq('measured_at', fromTime).gt('id', afterId);
      else query = pastTime ? query.lt('measured_at', fromTime) : query.lte('measured_at', fromTime);
    }
    const { data, error } = await query
      .order('measured_at', { ascending: false })
      .order('id', { ascending: true })
      .limit(pageSize);
    if (error) throw new Error(error.message);
    const read = (data || []) as BodyWeightMeasurement[];
    for (const row of read) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
      rows.push(row);
    }
    if (afterId !== null) {
      // The rest of that time: on by id while pages fill, then past it.
      if (read.length < pageSize) {
        afterId = null;
        pastTime = true;
      } else {
        afterId = read[read.length - 1].id;
      }
      continue;
    }
    if (read.length < pageSize) break;
    const last = read[read.length - 1];
    if (last.measured_at === fromTime && !pastTime) afterId = last.id;
    else pastTime = false;
    fromTime = last.measured_at;
  }
  return rows;
}

export async function getLatestBodyWeight(userId: string): Promise<BodyWeightMeasurement | null> {
  const { data, error } = await supabase
    .from('body_weight_measurements')
    .select('*')
    .eq('user_id', userId)
    .order('measured_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(error.message);
  return data as BodyWeightMeasurement | null;
}

/**
 * Record a weigh-in the user typed. After a dropped connection it is sent once
 * more: the row is the account's for that minute, so it can't be saved twice.
 */
export async function recordManualBodyWeight(
  userId: string,
  kilograms: number,
  measuredAt: Date = new Date(),
): Promise<BodyWeightMeasurement> {
  const row = buildManualWeightMeasurement(userId, kilograms, measuredAt);
  if (!row) throw new Error('That weight does not look right. Enter a value between 0 and 500 kg.');

  let lastTry: AbortSignal | undefined;
  const { data, error } = await runSaveWithRetry((signal) => {
    lastTry = signal;
    return supabase
      .from('body_weight_measurements')
      .upsert(row, { onConflict: 'user_id,source,external_id' })
      .select()
      .abortSignal(signal)
      .single();
  }).catch((failure: unknown) => {
    // The helper's own timeout names a set, and the sheet shows the message.
    throw lastTry?.aborted ? new Error('Could not save that weigh-in. Check your connection and try again.') : failure;
  });
  if (error) throw new Error(error.message);
  return data as BodyWeightMeasurement;
}

/**
 * Removes a weigh-in the person typed. Apple Health readings are left alone:
 * they belong to Health, and a later sync could bring them back.
 */
export async function deleteManualBodyWeight(userId: string, measurementId: string): Promise<void> {
  const { error } = await supabase
    .from('body_weight_measurements')
    .delete()
    .eq('id', measurementId)
    .eq('user_id', userId)
    .eq('source', 'manual');
  if (error) throw new Error(error.message);
}

/** The native reader returns at most this many samples, oldest first. */
const HEALTH_WEIGHT_PAGE_SIZE = 500;
/** Catch-up bound per sync (10,000 samples); a later trigger continues from the cursor. */
const HEALTH_WEIGHT_MAX_PASSES = 20;

/** Only move the cursor forward, so an overlapping slower sync cannot rewind it. */
function advanceCursor(userId: string, candidate: string): void {
  const stored = localStorage.getItem(cursorKey(userId));
  const storedTime = stored ? Date.parse(stored) : Number.NaN;
  if (Number.isFinite(storedTime) && Date.parse(candidate) <= storedTime) return;
  localStorage.setItem(cursorKey(userId), candidate);
}

/** Stop before the next native read or upload; an upload already sent may still finish. */
function checkSyncCancelled(signal?: AbortSignal): void {
  if (signal?.aborted) throw new DOMException('Apple Health sync stopped.', 'AbortError');
}

export async function syncNativeBodyWeights(
  userId: string,
  signal?: AbortSignal,
  options?: SyncNativeBodyWeightsOptions,
): Promise<HealthWeightSyncResult> {
  checkSyncCancelled(signal);
  const includeLatest = options?.includeLatest === true;
  if (!hasNativeHealth()) {
    return { imported: 0, latest: includeLatest ? await getLatestBodyWeight(userId) : null };
  }

  const previousCursor = localStorage.getItem(cursorKey(userId));
  let since = previousCursor
    ? new Date(Math.max(0, Date.parse(previousCursor) - HEALTH_WEIGHT_OVERLAP_MS)).toISOString()
    : undefined;
  const syncedIds = readSyncedIds(userId);
  const importedIds = new Set<string>();
  let previousNewest: number | undefined;

  // Samples come back oldest first, so a large backlog is read page by page.
  // Pages overlap at their boundary second; previously-synced external_ids
  // are skipped so foreground resumes don't re-upsert unchanged weigh-ins.
  for (let pass = 0; pass < HEALTH_WEIGHT_MAX_PASSES; pass++) {
    checkSyncCancelled(signal);
    const { samples } = await NativeHealth.readWeightSamples({ since, limit: HEALTH_WEIGHT_PAGE_SIZE });
    checkSyncCancelled(signal);
    const rows = samples
      .map((sample) => normalizeNativeWeightSample(userId, sample))
      .filter((sample): sample is NonNullable<typeof sample> => sample != null);
    const pageSeen = new Set<string>();
    const unsyncedRows = rows.filter((row) => {
      if (syncedIds.has(row.external_id) || pageSeen.has(row.external_id)) return false;
      pageSeen.add(row.external_id);
      return true;
    });

    if (unsyncedRows.length > 0) {
      const { error } = await supabase
        .from('body_weight_measurements')
        .upsert(unsyncedRows, { onConflict: 'user_id,source,external_id' });
      if (error) throw new Error(error.message);

      for (const row of unsyncedRows) {
        importedIds.add(row.external_id);
        syncedIds.set(row.external_id, Date.parse(row.measured_at));
      }
      const latestTimestamp = unsyncedRows.reduce(
        (latest, row) => row.measured_at > latest ? row.measured_at : latest,
        unsyncedRows[0].measured_at,
      );
      advanceCursor(userId, latestTimestamp);
      const currentCursor = localStorage.getItem(cursorKey(userId));
      writeSyncedIds(userId, syncedIds, currentCursor ? Date.parse(currentCursor) : Date.parse(latestTimestamp));
    }

    // A successful upload owns its cursor even if Stop was tapped while it
    // was in flight. A later sync can safely pick up the remaining pages.
    checkSyncCancelled(signal);

    // A short raw page is the end of the backlog (normalization may drop rows
    // from a full page, so the raw count decides).
    if (samples.length < HEALTH_WEIGHT_PAGE_SIZE) break;
    const newest = samples.reduce((latest, sample) => {
      const time = Date.parse(sample.measuredAt);
      return Number.isFinite(time) && time > latest ? time : latest;
    }, Number.NEGATIVE_INFINITY);
    // Stop when a page cannot move forward, e.g. 500+ samples in one second.
    if (!Number.isFinite(newest) || (previousNewest !== undefined && newest <= previousNewest)) break;
    previousNewest = newest;
    since = new Date(newest).toISOString();
  }

  checkSyncCancelled(signal);
  return {
    imported: importedIds.size,
    latest: includeLatest ? await getLatestBodyWeight(userId) : null,
  };
}

export async function enableNativeBodyWeightSync(userId: string): Promise<HealthWeightSyncResult> {
  if (!hasNativeHealth()) throw new Error('Apple Health is only available in the iPhone app.');
  const access = await NativeHealth.requestBodyMeasurementAccess();
  if (!access.available) throw new Error('Apple Health is unavailable on this device.');
  await NativeHealth.enableWeightUpdates();
  setHealthWeightSyncEnabled(true);
  return syncNativeBodyWeights(userId);
}

/**
 * You's Apple Health button: the first tap asks for access and turns on
 * automatic sync; later taps sync now.
 */
export function connectOrSyncHealthWeights(userId: string, enabled: boolean): Promise<HealthWeightSyncResult> {
  return enabled ? syncNativeBodyWeights(userId) : enableNativeBodyWeightSync(userId);
}

export function healthSyncMessage(result: HealthWeightSyncResult): string {
  return result.imported > 0
    ? `Imported ${result.imported} Apple Health weight entr${result.imported === 1 ? 'y' : 'ies'}.`
    : 'Apple Health weight is up to date.';
}

export const HEALTH_SYNC_STOPPED_MESSAGE = 'Automatic weight sync stopped. Existing measurements were kept.';
