// React wiring for the run tracker engine: position source lifecycle, 1s UI
// tick, keep-awake, throttled crash-recovery snapshots, and audio cues on
// engine events. The `PositionSource` port is injectable so preview mode
// replays scripted scenarios through identical code — including a
// simulated clock, so a 10× replay still reads as real pace and elapsed time.
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  RUN_TRACKER_STORAGE_KEY,
  RUN_TRACKER_TRACE_STORAGE_KEY,
  advanceRecordedSample,
  createTracker,
  defaultTrackerConfig,
  finishTracker,
  isPaused,
  legacyNativeControlCursor,
  manualSplit,
  nativeResumePoint,
  toggleRest,
  pauseTracker,
  restoreTracker,
  restoreFinishedRun,
  restoreTrackerTrace,
  resumeTracker,
  serializeFinishedRun,
  serializeTracker,
  serializeTrackerTrace,
  withNativeControlSeq,
  type FinishedRun,
  type GpsSample,
  type GpsTracePoint,
  type RunMode,
  type TrackerEvent,
  type TrackerState,
} from '@/lib/runTracker';
import { playLapCue, playSprintEndCue, playSprintStartCue } from '@/lib/runTrackerCues';
import { hasNativeRun, NativeRun, type NativeRunControl } from '@/lib/nativeBridge';
import { createNativeRunSource, type NativeRunCursors } from '@/lib/nativeRunSource';
import { useKeepAwakeWhile } from '@/lib/keepAwake';
import { onAppVisible } from '@/lib/appVisibility';

export interface PositionSource {
  // simulated sources compress delivery but report a consistent clock
  getNowMs: () => number;
  start: (
    onSample: (sample: GpsSample) => void,
    // code: the native recorder's error code, when it gives one
    onError: (message: string, code?: string) => void,
    onControl?: (control: NativeRunControl) => void,
  ) => void;
  stop: (discard?: boolean) => void;
  // Native only: re-deliver samples the recorder persisted while the app was
  // suspended (locked screen); dedup makes it idempotent.
  resync?: () => void;
  // Native only: release JS listeners but keep native recording alive (tab
  // switch mid-run), so background samples are preserved for a later resume.
  detach?: () => void;
}

function createUnavailablePositionSource(): PositionSource {
  return {
    getNowMs: () => Date.now(),
    start: (_onSample, onError) => {
      onError('GPS is not available on this device.');
    },
    stop: () => undefined,
  };
}

function createDefaultPositionSource(
  runId: string,
  resume: boolean,
  cursors?: NativeRunCursors,
  onNativeReset?: (cursors: NativeRunCursors) => void,
  recoverLegacyControls?: (controls: NativeRunControl[]) => number,
): PositionSource {
  return hasNativeRun()
    ? createNativeRunSource(runId, resume, cursors, onNativeReset, recoverLegacyControls)
    : createUnavailablePositionSource();
}

// replays relative-time samples at `timeScale`× while getNowMs advances at the
// same compressed rate from the real start moment
export function createSimulatedSource(samples: GpsSample[], timeScale = 10): PositionSource {
  let interval: number | null = null;
  // bases must be valid from creation: the tracker reads getNowMs() for its
  // start timestamp BEFORE the replay starts
  let baseRealMs = Date.now();
  let baseSimMs = Date.now();

  const getNowMs = () => baseSimMs + (Date.now() - baseRealMs) * timeScale;

  return {
    getNowMs,
    start: (onSample) => {
      baseRealMs = Date.now();
      baseSimMs = baseRealMs;
      let cursor = 0;
      interval = window.setInterval(() => {
        const simNow = getNowMs();
        while (cursor < samples.length && baseSimMs + samples[cursor].t <= simNow) {
          const sample = samples[cursor];
          onSample({ ...sample, t: baseSimMs + sample.t });
          cursor += 1;
        }
        if (cursor >= samples.length && interval != null) {
          window.clearInterval(interval);
          interval = null;
        }
      }, 100);
    },
    stop: () => {
      if (interval != null) {
        window.clearInterval(interval);
        interval = null;
      }
    },
  };
}

const SNAPSHOT_THROTTLE_MS = 5000;
// A lap or sprint cue marks what is happening now. Events replayed from the
// native file after a resume (laps run while the screen was closed) still
// count, without a burst of old tones and haptics.
const CUE_MAX_AGE_MS = 10_000;
const TRACE_SNAPSHOT_THROTTLE_MS = 30_000;
const MAX_IN_MEMORY_TRACE_POINTS = 18_000;

export interface UseRunTracker {
  state: TrackerState | null;
  finishedRun: FinishedRun | null;
  nowMs: number;
  gpsError: string | null;
  resumable: boolean;
  paused: boolean;
  start: (mode: RunMode, autoLapM: number | null, source?: PositionSource) => void;
  resume: (source?: PositionSource) => void;
  split: () => boolean;
  toggleRest: () => void;
  resting: boolean;
  finish: () => FinishedRun | null;
  discard: () => void;
}

interface InitialRunStorage {
  finishedRun: FinishedRun | null;
  resumable: boolean;
}

// Parse persisted recovery state once on mount instead of repeating
// localStorage reads and JSON.parse calls across separate state initializers.
function readInitialRunStorage(): InitialRunStorage {
  try {
    const raw = localStorage.getItem(RUN_TRACKER_STORAGE_KEY);
    if (!raw) return { finishedRun: null, resumable: false };
    const now = Date.now();
    const finishedRun = restoreFinishedRun(raw, now);
    if (finishedRun) return { finishedRun, resumable: false };
    return { finishedRun: null, resumable: restoreTracker(raw, now) != null };
  } catch {
    return { finishedRun: null, resumable: false };
  }
}

export function useRunTracker(): UseRunTracker {
  const [state, setState] = useState<TrackerState | null>(null);
  const [recovery, setRecovery] = useState<InitialRunStorage>(readInitialRunStorage);
  const { finishedRun, resumable } = recovery;
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [gpsError, setGpsError] = useState<string | null>(null);

  const stateRef = useRef<TrackerState | null>(null);
  const sourceRef = useRef<PositionSource | null>(null);
  const lastSnapshotRef = useRef(0);
  const traceRef = useRef<GpsTracePoint[]>([]);
  const lastTraceSnapshotRef = useRef(0);
  // Native resume from a snapshot without cursors: samples at or before this
  // time were already counted, so the full re-drain must skip them.
  const replayCutoffMsRef = useRef<number | null>(null);
  // The error on screen. A signal error ends with the next fix after it; a
  // storage failure (the recorder's PERSISTENCE_FAILED) stays for the run.
  const gpsErrorRef = useRef<{ atMs: number; stays: boolean } | null>(null);

  const applyEvents = useCallback((events: TrackerEvent[], atMs?: number) => {
    const now = sourceRef.current?.getNowMs() ?? Date.now();
    if (atMs != null && now - atMs > CUE_MAX_AGE_MS) return;
    for (const event of events) {
      if (event.type === 'lap_completed') playLapCue();
      else if (event.type === 'sprint_started') playSprintStartCue();
      else if (event.type === 'sprint_completed') playSprintEndCue();
    }
  }, []);

  const commit = useCallback((next: TrackerState, sampleT?: number) => {
    stateRef.current = next;
    setState(next);

    const t = sampleT ?? sourceRef.current?.getNowMs() ?? Date.now();
    if (t - lastSnapshotRef.current >= SNAPSHOT_THROTTLE_MS) {
      lastSnapshotRef.current = t;
      try {
        localStorage.setItem(RUN_TRACKER_STORAGE_KEY, serializeTracker(next, t));
      } catch {
        // storage full/blocked — tracking continues without state recovery
      }
      // When the native recorder is active, its durable JSONL file already
      // persists every GPS sample on disk, so skip multi-megabyte synchronous
      // SQLite localStorage writes for the 18,000-point in-memory trace.
      if (!hasNativeRun() && t - lastTraceSnapshotRef.current >= TRACE_SNAPSHOT_THROTTLE_MS) {
        lastTraceSnapshotRef.current = t;
        try {
          localStorage.setItem(
            RUN_TRACKER_TRACE_STORAGE_KEY,
            serializeTrackerTrace(next.runId, t, traceRef.current),
          );
        } catch {
          // Diagnostics are optional; never let quota pressure affect tracking.
        }
      }
    }
  }, []);

  const stopSource = useCallback((discard = false) => {
    sourceRef.current?.stop(discard);
    sourceRef.current = null;
  }, []);

  const finishAt = useCallback((now: number): FinishedRun | null => {
    const current = stateRef.current;
    if (!current) return null;

    const run = finishTracker(current, now, [...traceRef.current]);
    stopSource(false);
    const finished: TrackerState = { ...current, status: 'finished' };
    stateRef.current = finished;
    setState(finished);
    setRecovery({ finishedRun: run, resumable: false });
    try {
      localStorage.setItem(RUN_TRACKER_STORAGE_KEY, serializeFinishedRun(run, Date.now()));
      localStorage.removeItem(RUN_TRACKER_TRACE_STORAGE_KEY);
    } catch {
      // ignore
    }
    return run;
  }, [stopSource]);

  const attachSource = useCallback(
    (source: PositionSource) => {
      sourceRef.current = source;
      gpsErrorRef.current = null;
      setGpsError(null);
      source.start(
        (sample) => {
          const current = stateRef.current;
          if (!current || current.status !== 'running') return;
          const { state: next, events, observation } = advanceRecordedSample(
            current,
            sample,
            replayCutoffMsRef.current,
          );
          if (observation) {
            traceRef.current.push(observation);
            if (traceRef.current.length > MAX_IN_MEMORY_TRACE_POINTS) {
              traceRef.current = traceRef.current.slice(-MAX_IN_MEMORY_TRACE_POINTS);
            }
          }
          commit(next, sample.t);
          applyEvents(events, sample.t);
          const error = gpsErrorRef.current;
          if (error && !error.stays && sample.t > error.atMs) {
            gpsErrorRef.current = null;
            setGpsError(null);
          }
        },
        (message, code) => {
          const stays = code === 'PERSISTENCE_FAILED';
          // a signal error does not hide a storage failure
          if (!stays && gpsErrorRef.current?.stays) return;
          gpsErrorRef.current = { atMs: source.getNowMs(), stays };
          setGpsError(message);
        },
        (control) => {
          const current = stateRef.current;
          if (!current || current.status !== 'running') return;
          if (control.action === 'finish') {
            finishAt(control.timestampMs);
            return;
          }

          const result = control.action === 'split'
            ? manualSplit(current, control.timestampMs)
            : current.config.mode === 'free'
              ? {
                  state: isPaused(current)
                    ? resumeTracker(current, control.timestampMs)
                    : pauseTracker(current, control.timestampMs),
                  events: [],
                }
              : toggleRest(current, control.timestampMs);
          commit(withNativeControlSeq(result.state, control.sequence), control.timestampMs);
          applyEvents(result.events, control.timestampMs);
        },
      );
    },
    [applyEvents, commit, finishAt],
  );

  const start = useCallback(
    (mode: RunMode, autoLapM: number | null, source?: PositionSource) => {
      const now = source?.getNowMs() ?? Date.now();
      const tracker = createTracker(defaultTrackerConfig(mode, autoLapM), now);
      const activeSource = source ?? createDefaultPositionSource(tracker.runId, false);
      traceRef.current = [];
      replayCutoffMsRef.current = null;
      stateRef.current = tracker;
      setState(tracker);
      setRecovery({ finishedRun: null, resumable: false });
      lastSnapshotRef.current = now;
      lastTraceSnapshotRef.current = now;
      try {
        localStorage.setItem(RUN_TRACKER_STORAGE_KEY, serializeTracker(tracker, now));
        localStorage.removeItem(RUN_TRACKER_TRACE_STORAGE_KEY);
      } catch {
        // storage full/blocked — tracking continues without recovery
      }
      attachSource(activeSource);
    },
    [attachSource],
  );

  const resume = useCallback(
    (source?: PositionSource) => {
      // Native kept recording controls while JS was away. Replay against the
      // saved pause state so a lock-screen Resume does not become another
      // Pause, and background GPS recorded during rest remains excluded.
      const nativeRun = hasNativeRun();
      const restored = restoreTracker(localStorage.getItem(RUN_TRACKER_STORAGE_KEY), Date.now(), {
        preservePause: !source && nativeRun,
      });
      if (!restored) {
        setRecovery((prev) => (prev.resumable ? { ...prev, resumable: false } : prev));
        return;
      }
      traceRef.current = nativeRun
        ? []
        : restoreTrackerTrace(
            localStorage.getItem(RUN_TRACKER_TRACE_STORAGE_KEY),
            restored.runId,
          );
      stateRef.current = restored;
      setState(restored);
      setRecovery((prev) => (prev.resumable ? { ...prev, resumable: false } : prev));
      const resumePoint = nativeResumePoint(restored);
      replayCutoffMsRef.current = source || !nativeRun ? null : resumePoint.replayCutoffMs;
      const onNativeReset = (cursors: NativeRunCursors) => {
        // The recorder's sequence is behind the saved cursors (a fresh file,
        // or a sequence that fell back after a failed write), so its numbers
        // repeat ones this snapshot already applied. Filter those by time:
        // anything genuinely new is later than the snapshot's last sample.
        replayCutoffMsRef.current = restored.lastSampleMs;
        const current = stateRef.current;
        if (current?.runId === restored.runId && current.status === 'running') {
          commit({ ...current, nativeSampleSeq: cursors.sample, nativeControlSeq: cursors.control });
        }
      };
      const recoverLegacyControls = restored.legacyNativeControls
        ? (controls: NativeRunControl[]) => {
            const cursor = legacyNativeControlCursor(restored.legacyNativeControls!, controls);
            const current = stateRef.current;
            if (current?.runId === restored.runId && current.status === 'running') {
              commit({ ...current, nativeControlSeq: cursor, legacyNativeControls: undefined });
            }
            return cursor;
          }
        : undefined;
      attachSource(source ?? createDefaultPositionSource(
        restored.runId, true, resumePoint.cursors, onNativeReset, recoverLegacyControls,
      ));
    },
    [attachSource, commit],
  );

  const split = useCallback((): boolean => {
    const current = stateRef.current;
    const source = sourceRef.current;
    if (!current || !source) return false;
    const { state: next, events } = manualSplit(current, source.getNowMs());
    if (next === current) return false;
    commit(next);
    applyEvents(events);
    return true;
  }, [applyEvents, commit]);

  const restToggle = useCallback(() => {
    const current = stateRef.current;
    const source = sourceRef.current;
    if (!current || !source) return;
    const now = source.getNowMs();
    const { state: next, events } = current.config.mode === 'free'
      ? {
          state: isPaused(current) ? resumeTracker(current, now) : pauseTracker(current, now),
          events: [],
        }
      : toggleRest(current, now);
    commit(next);
    applyEvents(events);
  }, [applyEvents, commit]);

  const finish = useCallback((): FinishedRun | null => {
    const source = sourceRef.current;
    return finishAt(source?.getNowMs() ?? Date.now());
  }, [finishAt]);

  const discard = useCallback(() => {
    const hadSource = sourceRef.current != null;
    stopSource(true);
    if (!hadSource && hasNativeRun()) {
      void NativeRun.stopRecording({ discard: true }).catch(() => undefined);
    }
    stateRef.current = null;
    traceRef.current = [];
    setState(null);
    gpsErrorRef.current = null;
    setGpsError(null);
    setRecovery({ finishedRun: null, resumable: false });
    try {
      localStorage.removeItem(RUN_TRACKER_STORAGE_KEY);
      localStorage.removeItem(RUN_TRACKER_TRACE_STORAGE_KEY);
    } catch {
      // ignore
    }
  }, [stopSource]);

  // 1s UI tick driven by the source clock (compressed in simulation).
  // depends on the boolean, NOT the state object — state changes on every GPS
  // sample and would reset the interval before it ever fires
  const isRunning = state?.status === 'running';
  useEffect(() => {
    if (!isRunning) return;
    const interval = window.setInterval(() => {
      setNowMs(sourceRef.current?.getNowMs() ?? Date.now());
    }, 1000);
    return () => window.clearInterval(interval);
  }, [isRunning]);

  // Keep the screen awake while tracking via expo-keep-awake (native/src/platform/keepAwake.ts).
  useKeepAwakeWhile(isRunning);

  // Native: re-drain samples the recorder persisted while the app was
  // suspended (locked screen mid-run), which live listeners never received.
  useEffect(() => {
    if (!isRunning) return;
    return onAppVisible(() => sourceRef.current?.resync?.());
  }, [isRunning]);

  // On unmount: if a run is still active (e.g. navigating to another tab), keep
  // native recording alive in the background and only detach JS listeners — a
  // resume re-drains the durable file. Finish/discard stop recording explicitly.
  useEffect(() => {
    return () => {
      const current = stateRef.current;
      const source = sourceRef.current;
      if (source?.detach && current && current.status !== 'finished') {
        // Snapshot exactly what was applied, so the resume cursors and the
        // restored distance match and no sample is counted twice.
        const now = source.getNowMs();
        try {
          localStorage.setItem(RUN_TRACKER_STORAGE_KEY, serializeTracker(current, now));
          if (!hasNativeRun()) {
            localStorage.setItem(
              RUN_TRACKER_TRACE_STORAGE_KEY,
              serializeTrackerTrace(current.runId, now, traceRef.current),
            );
          }
        } catch {
          // storage full/blocked — a resume falls back to the last snapshot
        }
        source.detach();
        sourceRef.current = null;
      } else {
        stopSource();
      }
    };
  }, [stopSource]);

  return {
    state,
    finishedRun,
    // A fix can land just before the next UI tick. Never divide its new
    // distance by an older elapsed time, especially just after a split.
    nowMs: Math.max(nowMs, state?.lastSampleMs ?? 0, state?.lastAcceptedMs ?? 0, state?.lapStartMs ?? 0),
    gpsError,
    resumable,
    paused: state != null && isPaused(state),
    start,
    resume,
    split,
    toggleRest: restToggle,
    resting: state != null && (state.config.mode === 'free' ? isPaused(state) : state.lapKind === 'rest'),
    finish,
    discard,
  };
}
