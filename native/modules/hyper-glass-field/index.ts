import { requireNativeView, requireOptionalNativeModule } from 'expo';
import type { ComponentType } from 'react';
import type { ViewProps } from 'react-native';

interface HyperGlassFieldNative {
  /** False when the phone has no Metal device or the shaders failed to build. */
  available?: boolean;
  /** A finger on the page, in window points: phase 0 down, 1 moved, 2 up or cancelled. */
  touch(phase: number, x: number, y: number): void;
  /** The page scrolled by (dx, dy) points. */
  stir(dx: number, dy: number): void;
  /** The warm wave from a press at (x, y), in window points. */
  wave(x: number, y: number): void;
  /** A raw splat in the reference's units: x, y in 0…1 with y up; colour 0 for none. */
  splat(x: number, y: number, dx: number, dy: number, r: number, g: number, b: number, radius: number): void;
  /** 'dark' or 'light' for every field, or null to let each follow its own. */
  setAppearance(appearance: 'dark' | 'light' | null): void;
  /** Force Reduce Motion on or off for every field, or null to follow iOS. */
  setReduceMotion(on: boolean | null): void;
}

export type HyperGlassFieldViewProps = ViewProps & {
  appearance?: 'dark' | 'light';
  reduceMotion?: boolean;
  /** Stops the field (and its GPU work) while true. */
  paused?: boolean;
  /** Logs GPU time per frame to the device log every 2 s (also `-hyperGlassStats 1`). */
  debugStats?: boolean;
  /**
   * Debug comparison only, one step per frame: 'reference' loops glass6.html's 10 s script as
   * approved (no keep-alive); 'keep' plays it once and runs on with the keep-alive; 'fade' the
   * same without it. 'keep' and 'fade' log the meter once a simulated second.
   */
  demo?: 'reference' | 'keep' | 'fade';
  /** Debug comparison only: simulated ms per demo frame (16, the reference recording's clock). */
  demoFrameMs?: number;
  /** Debug comparison only: draw the scripted finger as the reference does. */
  demoDot?: boolean;
  /** Debug comparison only: 'dir|name|k1,k2' saves those demo frames as PNGs in Documents/dir. */
  snapshot?: string;
};

/** Null in a build without the module (an older binary): nothing draws and every call is a no-op. */
export const glassNative = requireOptionalNativeModule<HyperGlassFieldNative>('HyperGlassField');

export const hasGlassField = glassNative != null && glassNative.available !== false;

export const HyperGlassFieldView: ComponentType<HyperGlassFieldViewProps> | null = hasGlassField
  ? requireNativeView<HyperGlassFieldViewProps>('HyperGlassField')
  : null;

type TideProps = ViewProps & {
  scope: string;
  progress: number;
  revision: number;
  active: boolean;
  light: boolean;
  contrast?: boolean;
  expanded: boolean;
};

/** Older development binaries can still log and show the numerical balance. */
export const HyperTideView = hasGlassField && requireOptionalNativeModule('HyperTide')
  ? requireNativeView<TideProps>('HyperTide')
  : null;

type PourProps = ViewProps & {
  /** One entry for each logged set, oldest first: which movement's tone it takes. */
  tones: number[];
  /** The layers that broke a record, from 0 at the floor: they keep a glow. */
  lit?: number[];
  /** The sets still to do, etched into the empty glass: which movement's tone each will take. */
  ahead?: number[];
  /** The layers of the whole block. */
  total: number;
  /** How many of them were already there when the glass was last on screen. */
  from: number;
  /** When the last layer has set, in seconds since 1970, or null while the rest is paused. */
  endsAt: number | null;
  /** Seconds left while it is paused. */
  held: number;
  /** The length of the whole rest, in seconds; 0 when nothing is cooling. */
  duration: number;
  /** Nothing is left to log: light keeps moving through the block. */
  finished: boolean;
  active: boolean;
  light: boolean;
  contrast?: boolean;
};

/** Null in an older binary: logging and resting work the same without it. */
export const HyperPourView = hasGlassField && requireOptionalNativeModule('HyperPour')
  ? requireNativeView<PourProps>('HyperPour')
  : null;

type BodyProps = ViewProps & {
  /** For each of anatomy's BODY_MUSCLES, 0 to 1: how much of its planned week is done. */
  shares: number[];
  /** For each of them, 0 to 1: how warm it still is from training. */
  warmth: number[];
  /** The one the page is talking about, as its place in that list, or -1. The others step back. */
  chosen: number;
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the flat figure stands in. */
export const HyperBodyView = hasGlassField && requireOptionalNativeModule('HyperBody')
  ? requireNativeView<BodyProps>('HyperBody')
  : null;

type OrbsProps = ViewProps & {
  /** How full each day is, 0 to 1, the oldest first. */
  levels: number[];
  /** The days that reached their target, by place: they hold an ember. */
  lit: number[];
  /** Of those, the ones past it where that is a warning: their ember is red. */
  over: number[];
  /** The day the page is talking about, by place, or -1. The others step back. */
  chosen: number;
  /** Between two orbs, in points. */
  gap: number;
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the bar charts stand in. */
export const HyperOrbsView = hasGlassField && requireOptionalNativeModule('HyperOrbs')
  ? requireNativeView<OrbsProps>('HyperOrbs')
  : null;

type TrendProps = ViewProps & {
  /** The trend a day at a time, the oldest first: 0 at the lowest to 1 at the highest. */
  line: number[];
  /** Each day's own reading on the same scale, or -1 for a day without one. */
  marks: number[];
  /** Whether there is a reading at all: without one the glass lies cold. */
  lit: boolean;
  /** Increments only when a brand-new weigh-in is saved, triggering the flare. */
  revision?: number;
  /** Where along the line the best of them is, 0 the oldest to 1 the newest: copper runs into the glass there. Left out or -1 for none. */
  peak?: number;
  /** The one being read, on the same scale: a hair of light stands on it. Left out or -1 for none. */
  selected?: number;
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the small line chart stands in. */
export const HyperTrendView = hasGlassField && requireOptionalNativeModule('HyperTrend')
  ? requireNativeView<TrendProps>('HyperTrend')
  : null;

type ShelfProps = ViewProps & {
  /** Every `ShelfPiece` (native/src/lib/historyShelves.ts), as JSON. */
  pieces: string;
  /** Which month: another one is another set of pieces. */
  scene: string;
  /** What the piece up close stands on, from the top of the screen. */
  floor: number;
  /** 0 on the shelves, 1 up close. */
  open?: number;
  /** Which slot is in front up close, and where between two it is. */
  at?: number;
  /** The top of the screen in this view. */
  origin?: number;
  /** How far a finger has pulled the piece from its place. */
  pullX?: number;
  pullY?: number;
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the month grid and its list stand in. */
export const HyperShelfView = hasGlassField && requireOptionalNativeModule('HyperShelf')
  ? requireNativeView<ShelfProps>('HyperShelf')
  : null;

type PlanProps = ViewProps & {
  /** Every `PlanDay` (native/src/lib/programDays.ts), as JSON. */
  days: string;
  /** Which program: another one is another set of days. */
  scene: string;
  /** The right edge of the day in front, what it stands on, and what the row of small ones stands on. */
  right: number;
  floor: number;
  row: number;
  /** The middle of the row's first place, and how far it is to the next. */
  first: number;
  gap: number;
  /** Which day is in front, and where between two it is. */
  at?: number;
  /** How far a long row has moved along. */
  slide?: number;
  /** The key of the movement being changed, or ''. */
  chosen: string;
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the lists stand in. */
export const HyperPlanView = hasGlassField && requireOptionalNativeModule('HyperPlan')
  ? requireNativeView<PlanProps>('HyperPlan')
  : null;

type SharesProps = ViewProps & {
  /** Protein, carbs and fat, each as its part of the calories. Less than all of them leaves the crown empty. */
  shares: number[];
  /** The one being changed, by place, 3 for the calories as a whole, or -1. */
  chosen: number;
  /** Where the orb stands in this view: the middle of it across and down, and its radius. */
  orb: number[];
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the list of numbers stands in. */
export const HyperSharesView = hasGlassField && requireOptionalNativeModule('HyperShares')
  ? requireNativeView<SharesProps>('HyperShares')
  : null;

type PathProps = ViewProps & {
  /** How long a stone is along the path (native/src/lib/runPath.ts). */
  stone: number;
  /** 0 whole, 1 cut into stones all the way, 2 with only the first cut made. */
  cut: 0 | 1 | 2;
  /** 0 cold, 1 still warm underfoot, 2 heat runs off along it. */
  heat: 0 | 1 | 2;
  /** The horizon and where it fades out underfoot, from the top of this view, and how near things look, in points. */
  stage: number[];
  active: boolean;
  light: boolean;
  contrast: boolean;
};

/** Null in an older binary: the segmented control and its menu stand in. */
export const HyperPathView = hasGlassField && requireOptionalNativeModule('HyperPath')
  ? requireNativeView<PathProps>('HyperPath')
  : null;

type LiftProps = ViewProps & {
  /** Its file in ios/Resources: the demo's slug. */
  lift: string;
  /** What VoiceOver says it shows. */
  label: string;
  /** Shown, in the same update that takes the still away. */
  revealed: boolean;
  playing: boolean;
  /** Its page is the one in front. */
  active: boolean;
  light: boolean;
  contrast: boolean;
  ink: string;
  line: string;
  /** It is drawn, and can be revealed. */
  onReady?: () => void;
  /** The rep is done. */
  onEnd?: () => void;
  /** It stopped by itself: scrubbed by hand, out of sight, or another page or app over it. */
  onStop?: () => void;
  onTap?: () => void;
  onFail?: () => void;
};

/** The points under a lift that its line takes. */
export const LIFT_LINE_HEIGHT = 44;

/** Null in an older binary: the still stands in. */
export const HyperLiftView = hasGlassField && requireOptionalNativeModule('HyperLift')
  ? requireNativeView<LiftProps>('HyperLift')
  : null;
