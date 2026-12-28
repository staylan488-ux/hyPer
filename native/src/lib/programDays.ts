// Pure: a program's days as blocks of glass (ProgramDays). Every set planned is a layer, the
// day's first movement on top, and each movement's words stand beside its own layers.
import { addDays, differenceInCalendarDays, format } from 'date-fns';

import { exerciseName, savedMovementName, type KnownNames } from '@/lib/exerciseNames';
import { exerciseBlocks, dayLabel, type DraftExercise, type DraftSplit } from '@/lib/splitDraft';
import { plural, visibleTemplateItems } from '@/lib/programSummary';
import type { FlexDayTemplate } from '@/types';

import { BLOCK_WIDTH, spread } from './pourModel';
import { planTarget, targetsLine, targetWords } from './programTargets';

export type PlanRow = {
  /** The movement itself, so its layers and words stay the same ones through a save, which gives its row a new id. */
  key: string;
  /** Its row in the program; '' in a quick start, which has none. */
  id: string;
  name: string;
  sets: number;
  /** "4 sets of 6–8" */
  line: string | null;
  /** The movement it is done together with. */
  partner: string | null;
};

/** A day of the program, or a quick start. */
export type PlanStop = { id: string; name: string; rows: PlanRow[]; sets: number };

/** A movement is in a day once. An old program that has it twice keeps both apart. */
function keysOf(ids: readonly string[]): string[] {
  const seen = new Map<string, number>();
  return ids.map((id) => {
    const times = (seen.get(id) ?? 0) + 1;
    seen.set(id, times);
    return times === 1 ? id : `${id}#${times}`;
  });
}

const stop = (id: string, name: string, rows: PlanRow[]): PlanStop => ({ id, name, rows, sets: rows.reduce((sum, row) => sum + row.sets, 0) });

export function programStops(program: DraftSplit): PlanStop[] {
  return program.days.map((day, index) => {
    const keys = keysOf(day.exercises.map((row) => row.exercise_id));
    const partners = new Map<DraftExercise, string>();
    for (const block of exerciseBlocks(day.exercises)) {
      if (block.length > 1) block.forEach((row, at) => partners.set(row, exerciseName(block[at === 0 ? 1 : 0].exercise)));
    }
    return stop(day.id, dayLabel(day, index), day.exercises.map((row, at) => ({
      key: keys[at],
      id: row.id,
      name: exerciseName(row.exercise),
      sets: row.target_sets,
      line: targetWords(targetsLine(row)),
      partner: partners.get(row) ?? null,
    })));
  });
}

export function quickStartStops(templates: readonly FlexDayTemplate[], names?: KnownNames): PlanStop[] {
  return templates.map((template) => {
    const items = visibleTemplateItems(template), keys = keysOf(items.map((item) => item.exercise_id));
    const paired = (group: string | null | undefined, own: string) => {
      const partner = group ? items.find((item) => item.superset_group_id === group && item.exercise_id !== own) : null;
      return partner ? savedMovementName(partner, names) : null;
    };
    return stop(template.id, template.label, items.map((item, at) => {
      const target = planTarget(item);
      return {
        key: keys[at],
        id: '',
        name: savedMovementName(item, names) ?? 'Movement',
        // One that names no sets still has its place in the block.
        sets: Math.max(1, Math.round(item.target_sets ?? 1)),
        line: target ? targetWords(target) : null,
        partner: paired(item.superset_group_id, item.exercise_id),
      };
    }));
  });
}

/** "Superset · 3 sets of 8–12" */
export const rowLine = (row: PlanRow) => [row.partner ? 'Superset' : null, row.line].filter(Boolean).join(' · ') || null;

/** "Today · 6 movements · 18 sets" */
export const stopLine = ({ rows, sets }: PlanStop, when: string | null) =>
  [when, ...(rows.length > 0 ? [plural(rows.length, 'movement'), plural(sets, 'set')] : ['No movements yet'])].filter(Boolean).join(' · ');

/** When each day comes next, going by the schedule from `first` on: "Today", "Tomorrow", "Friday", and by its date from a week out. */
export function comingUp(days: number, planned: (date: Date) => { id: string } | null, first: Date, now: Date): Map<string, string> {
  const when = new Map<string, string>();
  for (let offset = 0; offset < Math.min(days, 7) * 7 && when.size < days; offset += 1) {
    const date = addDays(first, offset), day = planned(date);
    if (day && !when.has(day.id)) {
      const away = differenceInCalendarDays(date, now);
      when.set(day.id, away === 0 ? 'Today' : away === 1 ? 'Tomorrow' : format(date, away < 7 ? 'EEEE' : 'EEE, MMM d'));
    }
  }
  return when;
}

// ── Where it all stands ───────────────────────────────────────

export const GUTTER = 16;
/** Between a movement's words and the block, for the line that joins them. */
export const LINE_ROOM = 14;
/** A layer, while the day has room for it. */
const LAYER = 25.2;
const SHORTEST = 96;
/** From the floor of the block down to the row's, and from there to the foot of the page: its names. */
const ABOVE_ROW = 112;
const UNDER_ROW = 49;
/** The title over the block. */
const HEAD = 88;
/** A day in the row keeps room for a finger. */
const NARROWEST = 56;
/** The block and its words settle together when a layer is added: the glass's own spring. */
export const GROW = { mass: 1, stiffness: 81, damping: 14 };

/** The words' first line, and the room above it in its touch. */
export const firstLine = (text: number) => 6 + 10 * text;
/** How tall a movement's words are until they have been laid out. */
export function wordsHeight(row: PlanRow, column: number, text: number): number {
  const lines = (words: string, letter: number) => Math.max(1, Math.ceil((words.length * letter * text) / column));
  return 12 + (lines(row.name, 7.9) * 21 + lines(rowLine(row) ?? '', 6.4) * 19) * text;
}

/**
 * The page from the bar down to the tab bar, `free` points of it. It grows, and
 * scrolls, when the words of the longest day (`words`) need more than there is.
 */
export function planStage(free: number, text: number, words: number) {
  const head = HEAD * text, below = ABOVE_ROW + UNDER_ROW + (text - 1) * 60;
  const floor = Math.round(Math.max(free - below, head + Math.max(SHORTEST, words)));
  return { head, floor, row: Math.round(floor + ABOVE_ROW + (text - 1) * 40), height: Math.round(floor + below) };
}

export const dayHeight = (sets: number, room: number) => Math.round(Math.min(room, Math.max(SHORTEST, sets * LAYER)));

/**
 * The row along the bottom: how far apart its places are, and how far it moves
 * along to show them all. One too long for the screen is cut through the middle
 * of a place, so it is seen to go on.
 */
export function rowPlaces(width: number, count: number) {
  const room = width - GUTTER * 2, most = room / NARROWEST;
  const gap = room / (count <= most ? Math.max(1, count) : Math.floor(most - 0.5) + 0.5);
  return { gap, first: GUTTER + gap / 2, over: Math.max(0, gap * count - room) };
}

/** How far a row too long for the screen has moved, to keep the one in front on it. */
export function rowSlide(at: number, gap: number, over: number, width: number): number {
  'worklet';
  return Math.min(over, Math.max(0, (at + 0.5) * gap - (width - GUTTER * 2) / 2));
}

/** A day's block and words: each movement's layers, and where its words go, down from the top of the page. */
export function placeDay({ rows, sets }: PlanStop, floor: number, head: number, heights: readonly number[], text: number) {
  const height = dayHeight(sets, floor - head), inset = BLOCK_WIDTH * 0.0225, layer = (height - inset * 2) / Math.max(1, sets);
  let under = floor - height + inset;
  const bands = rows.map((row) => {
    const band = { top: under, height: row.sets * layer, center: under + (row.sets * layer) / 2 };
    under += band.height;
    return band;
  });
  const tops = spread(bands.map((band) => band.center - head - firstLine(text)), heights, floor + 14 - head, 0).map((top) => top + head);
  return { height, bands, tops };
}

/** The glass's own list of days (HyperPlanView). */
export const plannedGlass = (stops: readonly PlanStop[], room: number) => JSON.stringify(stops.map(({ id, sets, rows }, slot) => ({
  id, slot, big: [BLOCK_WIDTH, dayHeight(sets, room)], small: [27, Math.min(50, 24 + sets * 1.05)], runs: rows.map(({ key, sets: count }) => ({ key, count })),
})));
