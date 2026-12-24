// The words on a movement's history page. Pure, so the root test suite covers
// them (tests/nativeMovementHistory.test.ts).
import { format, parseISO } from 'date-fns';

import { isBodyweightSet, type LiftSummary, type MovementHistory, type MovementMode, type SetFigures, type TrendPoint } from '@/lib/movementHistory';

import { formatLoad, formatSet, formatWhole } from './format';

/** "Sat, Nov 8" this year, "Nov 8, 2025" before it, "Today" today. */
export function sessionDate(day: string, todayKey: string): string {
  if (day === todayKey) return 'Today';
  const date = parseISO(day);
  return day.slice(0, 4) === todayKey.slice(0, 4) ? format(date, 'EEE, MMM d') : format(date, 'MMM d, yyyy');
}

/**
 * A session's sets on one line, in order: "225 × 5 · 225 × 5 · 215 × 6",
 * or "12 · 10 · 8 reps" when none moved a load. A 0 × 0 set (a hold, a miss)
 * stays, as it was logged.
 */
export function setsLine(sets: SetFigures[]): string {
  if (sets.length === 0) return '';
  if (sets.every((set) => set.weight === 0)) {
    const reps = sets.map((set) => String(set.reps));
    const last = sets[sets.length - 1].reps;
    return `${reps.join(' · ')} ${sets.length === 1 && last === 1 ? 'rep' : 'reps'}`;
  }
  return sets.map((set) => formatSet(set.weight, set.reps, { unit: false })).join(' · ');
}

/** A trend point read on the chart: "225 lb × 5 · est. max 262 lb", "225 lb × 1", or "14 reps". */
export function trendPointLabel(point: Pick<TrendPoint, 'set' | 'value'>, mode: MovementMode): string {
  const set = formatSet(point.set.weight, point.set.reps);
  if (mode === 'reps' || point.set.reps === 1) return set;
  return `${set} · est. max ${formatWhole(point.value)} lb`;
}

const signed = (value: number) => (value > 0 ? `+${value}` : value < 0 ? `−${Math.abs(value)}` : '0');

/**
 * The chart's resting line, first session to latest: "+15 lb since Mar 4",
 * "+3 reps since Mar 4", or "Level since Mar 4". Empty with under two sessions.
 */
export function trendSummary(history: Pick<MovementHistory, 'trend' | 'mode'>, todayKey: string): string {
  const { trend, mode } = history;
  if (trend.length < 2) return '';
  const first = trend[0];
  const change = Math.round(trend[trend.length - 1].value - first.value);
  const since = `since ${first.day.slice(0, 4) === todayKey.slice(0, 4) ? format(parseISO(first.day), 'MMM d') : format(parseISO(first.day), 'MMM d, yyyy')}`;
  if (change === 0) return `Level ${since}`;
  const unit = mode === 'load' ? 'lb' : Math.abs(change) === 1 ? 'rep' : 'reps';
  return `${signed(change)} ${unit} ${since}`;
}

export type RecordRow = { key: string; title: string; value: string; day: string; detail?: string };

/**
 * The Records rows: the estimated max with the set that made it, the
 * heaviest load (left out when it is that same set), and the most
 * bodyweight reps. Each names its day.
 */
export function recordRows(records: MovementHistory['records'], todayKey: string): RecordRow[] {
  const rows: RecordRow[] = [];
  const { estMax, heaviest, mostReps } = records;
  if (estMax) {
    const single = estMax.reps === 1;
    rows.push({
      key: 'max',
      title: 'Est. max',
      value: `${single ? formatLoad(estMax.weight) : formatWhole(estMax.value)} lb`,
      day: estMax.day,
      // A single is its own max: the set would only repeat the figure.
      detail: [single ? null : formatSet(estMax.weight, estMax.reps), sessionDate(estMax.day, todayKey)].filter(Boolean).join(' · '),
    });
  }
  const sameSet = heaviest && estMax && heaviest.workoutId === estMax.workoutId && heaviest.weight === estMax.weight && heaviest.reps === estMax.reps;
  if (heaviest && !sameSet) {
    rows.push({ key: 'heaviest', title: 'Heaviest', value: formatSet(heaviest.weight, heaviest.reps), day: heaviest.day, detail: sessionDate(heaviest.day, todayKey) });
  }
  if (mostReps && isBodyweightSet(mostReps)) {
    rows.push({ key: 'reps', title: 'Most reps', value: formatSet(0, mostReps.reps), day: mostReps.day, detail: sessionDate(mostReps.day, todayKey) });
  }
  return rows;
}

/** The figure at the top: the latest session's estimated max (lb) or most reps, with what it is. */
export function latestFigure(history: Pick<MovementHistory, 'trend' | 'mode'>): { figure: string; unit: string; what: string } | null {
  const latest = history.trend[history.trend.length - 1];
  if (!latest) return null;
  if (history.mode === 'reps') return { figure: String(latest.value), unit: latest.value === 1 ? 'rep' : 'reps', what: 'Most reps' };
  return { figure: latest.set.reps === 1 ? formatLoad(latest.set.weight) : formatWhole(latest.value), unit: 'lb', what: 'Est. max' };
}

/** The day a lift was last done, short enough for a row: "Dec 22", "Dec 22, 2025" before this year. */
export function shortDay(day: string, todayKey: string): string {
  if (day === todayKey) return 'Today';
  return format(parseISO(day), day.slice(0, 4) === todayKey.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy');
}

/** A lift's line in the browser: its latest figure, and the quiet words under its name. */
export type LiftLine = {
  figure: { figure: string; unit: string; what: string } | null;
  /** "70 lb × 6 · 14 sessions" for one trained today, "70 lb × 6 · Dec 22" for the rest. */
  detail: string;
};

/**
 * What the browser's row says beside the name. Trained today, the day is known
 * and how often is the news; otherwise it is when. Bodyweight reps are the
 * figure, so the line does not repeat them. Always derived from the actual
 * latest session (never an older weighted session paired with today's date).
 */
export function liftLine(
  lift: Pick<LiftSummary, 'trend' | 'mode' | 'trainedToday' | 'sessionCount' | 'lastDay'> &
    Partial<Pick<LiftSummary, 'latestTopLoad' | 'latestEstMax' | 'latestTopReps'>>,
  todayKey: string,
): LiftLine {
  const often = lift.sessionCount === 1 ? 'First session' : `${lift.sessionCount} sessions`;
  const when = lift.trainedToday ? often : shortDay(lift.lastDay, todayKey);
  if ('latestTopLoad' in lift || 'latestTopReps' in lift) {
    if (lift.latestTopLoad && lift.latestEstMax != null) {
      const figure = {
        figure: lift.latestTopLoad.reps === 1 ? formatLoad(lift.latestTopLoad.weight) : formatWhole(lift.latestEstMax),
        unit: 'lb',
        what: 'Est. max',
      };
      return { figure, detail: [formatSet(lift.latestTopLoad.weight, lift.latestTopLoad.reps), when].join(' · ') };
    }
    if (lift.latestTopReps) {
      const reps = lift.latestTopReps.reps;
      return { figure: { figure: String(reps), unit: reps === 1 ? 'rep' : 'reps', what: 'Most reps' }, detail: when };
    }
    return { figure: null, detail: when };
  }
  const latest = lift.trend[lift.trend.length - 1];
  const set = latest && lift.mode === 'load' ? formatSet(latest.set.weight, latest.set.reps) : null;
  return {
    figure: latestFigure(lift),
    detail: [set, when].filter(Boolean).join(' · '),
  };
}

/** What a lift's glass says over it, at rest and while a session is read. */
export type LiftWords = {
  figure: string;
  unit: string;
  /** Under the figure, a part at a time: "Est. max", "70 lb × 6", "Today". */
  parts: string[];
  /** Under that: how far it has come, or what came of the session being read. Empty when there is nothing to say. */
  line: string;
  /** Whether that line is about the all-time best: it takes the copper dot. */
  best: boolean;
};

/**
 * The words over the glass for the latest session, or for the one at `index`
 * in the trend. At rest the second line is the whole way, "+18 lb since Aug 3",
 * led by "New best" (or "All-time best", after the day) when the latest is it. Reading an earlier
 * session it turns round and says what has changed since: "+12 lb since then".
 */
export function liftWords(
  history: Pick<MovementHistory, 'trend' | 'mode'>,
  best: number,
  index: number | null,
  todayKey: string,
): LiftWords | null {
  const { trend, mode } = history;
  const newest = trend.length - 1;
  const at = index === null || index < 0 || index > newest ? newest : index;
  const point = trend[at];
  const figure = latestFigure({ trend: trend.slice(0, at + 1), mode });
  if (!point || !figure) return null;
  const single = mode === 'load' && point.set.reps === 1;
  // A single was lifted, not estimated, and bodyweight reps are the figure itself.
  const parts = [
    ...(single ? [] : [figure.what]),
    ...(mode === 'reps' ? [] : [formatSet(point.set.weight, point.set.reps)]),
    sessionDate(point.day, todayKey),
  ];
  if (trend.length < 2) return { figure: figure.figure, unit: figure.unit, parts, line: '', best: false };
  if (index === null) {
    const whole = trendSummary(history, todayKey);
    // Fresh today it is news; after that it is simply the best.
    const lead = point.day === todayKey ? 'New best' : 'All-time best';
    return { figure: figure.figure, unit: figure.unit, parts, line: at === best ? `${lead} · ${whole}` : whole, best: at === best };
  }
  if (at === best) return { figure: figure.figure, unit: figure.unit, parts, line: 'All-time best', best: true };
  if (at === newest) return { figure: figure.figure, unit: figure.unit, parts, line: 'Latest session', best: false };
  const change = Math.round(trend[newest].value - point.value);
  const unit = mode === 'load' ? 'lb' : Math.abs(change) === 1 ? 'rep' : 'reps';
  return {
    figure: figure.figure,
    unit: figure.unit,
    parts,
    line: change === 0 ? 'Level with the latest' : `${signed(change)} ${unit} since then`,
    best: false,
  };
}
