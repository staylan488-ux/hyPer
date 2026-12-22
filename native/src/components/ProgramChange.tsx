import { SymbolView, type SFSymbol } from 'expo-symbols';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { View } from 'react-native';
import { Pressable } from 'react-native-gesture-handler';
import Animated, { FadeIn, FadeOut, ReduceMotion } from 'react-native-reanimated';

import { normalizeSetRange } from '@/lib/setRangeNotes';
import type { DraftExercise } from '@/lib/splitDraft';
import { useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { GUTTER } from '~/lib/programDays';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { RollingText } from './RollingText';

const SET_LIMIT = 10;
const REP_LIMIT = 100;
const FIGURE = 36;

type Targets = Partial<Pick<DraftExercise, 'target_sets' | 'target_sets_min' | 'target_sets_max' | 'target_reps_min' | 'target_reps_max'>>;

const appear = FadeIn.duration(170).reduceMotion(ReduceMotion.Never);
const leave = FadeOut.duration(90).reduceMotion(ReduceMotion.Never);

/**
 * A movement's sets and reps, right under its layers. Each step goes to the
 * program at once, and the block grows or gives up a layer with it.
 */
export function ProgramChange({ row, paired, onChange, onSwap, onPair, onRemove }: {
  row: DraftExercise;
  paired: boolean;
  onChange: (targets: Targets) => void;
  onSwap: () => void;
  onPair: () => void;
  onRemove: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const [page, setPage] = useState<'sets' | 'reps' | 'range'>('sets');
  const { target_sets: sets, target_sets_min: fewest, target_sets_max: most, target_reps_min: from, target_reps_max: to } = row;
  const ranged = fewest !== most;
  const turn = (next: typeof page) => { haptics.select(); setPage(next); };

  // Without a range the count is the range; with one, a count past an edge widens it, so it never sticks there.
  const setSets = (value: number) => onChange({
    target_sets: value,
    target_sets_min: ranged ? Math.min(fewest, value) : value,
    target_sets_max: ranged ? Math.max(most, value) : value,
  });
  const setRange = (min: number, max: number) => {
    const range = normalizeSetRange(min, sets, max);
    onChange({ target_sets_min: range.minSets, target_sets: range.targetSets, target_sets_max: range.maxSets });
  };
  const openRange = () => {
    // A session may then run a set shorter or longer.
    if (!ranged) setRange(Math.max(1, sets - 1), Math.min(SET_LIMIT, sets + 1));
    turn('range');
  };
  const reps = from === to ? String(from) : `${from}–${to}`;
  const back = <Foot label="Sets" symbol="chevron.left" onPress={() => turn('sets')} />;

  return (
    <Animated.View entering={appear} exiting={leave} style={{ marginHorizontal: GUTTER }}>
      {page === 'sets' ? (
        <Animated.View key="sets" entering={appear} exiting={leave} style={[line, large && stack]}>
          <Steps label="Sets" value={sets} min={1} max={SET_LIMIT} unit={sets === 1 ? 'set' : 'sets'} onChange={setSets} />
          {large ? null : <BlancText size={20} weight="300" tone="upcoming" spoken={false} accessibilityElementsHidden>×</BlancText>}
          <Pressable
            accessibilityRole="button"
            accessibilityLabel={`${reps.replace('–', ' to ')} ${to === 1 ? 'rep' : 'reps'}`}
            accessibilityHint="Changes the reps"
            onPress={() => turn('reps')}
            style={({ pressed }) => ({ minHeight: 48, flexDirection: 'row', alignItems: 'center', gap: 6, opacity: pressed ? 0.5 : 1 })}>
            <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
              <BlancText variant="figure" size={FIGURE} weight="300" spoken={false} style={{ letterSpacing: -1 }}>{reps}</BlancText>
              <BlancText variant="secondary" tone="graphite" spoken={false}>{to === 1 ? 'rep' : 'reps'}</BlancText>
            </View>
            <SymbolView name="chevron.right" size={10} weight="semibold" tintColor={c.upcoming} />
          </Pressable>
        </Animated.View>
      ) : page === 'reps' ? (
        <Between key="reps" large={large}>
          <Steps label="Reps from" value={from} min={1} max={REP_LIMIT} onChange={(value) => onChange({ target_reps_min: value, ...(value > to ? { target_reps_max: value } : {}) })} />
          <Steps label="Reps to" value={to} min={1} max={REP_LIMIT} onChange={(value) => onChange({ target_reps_max: value, ...(value < from ? { target_reps_min: value } : {}) })} />
        </Between>
      ) : (
        <Between key="range" large={large}>
          {/* The fewest stays under the most, so the range never closes up under the finger. */}
          <Steps label="Fewest sets" value={fewest} min={1} max={most - 1} onChange={(value) => setRange(value, most)} />
          <Steps label="Most sets" value={most} min={fewest + 1} max={SET_LIMIT} onChange={(value) => setRange(fewest, value)} />
        </Between>
      )}
      <View style={[line, { marginTop: 8 }, large && stack]}>
        {page === 'sets' ? (
          <>
            <Foot label="Swap" onPress={() => { haptics.tap(); onSwap(); }} />
            <Foot label={paired ? 'Unlink' : 'Superset'} spoken={paired ? 'Unlink superset' : 'Add superset'} onPress={() => { haptics.tap(); onPair(); }} />
            <Foot label={ranged ? `${fewest}–${most} sets` : 'Set range'} spoken={ranged ? `Set range, ${fewest} to ${most}` : undefined} onPress={openRange} />
            <Foot label="Remove" onPress={() => { haptics.tap(); onRemove(); }} />
          </>
        ) : page === 'reps' ? (
          <>
            {back}
            <BlancText variant="footnote" tone="graphite">Fewest and most reps</BlancText>
          </>
        ) : (
          <>
            {back}
            <BlancText variant="footnote" tone="graphite">Fewest and most sets</BlancText>
            <Foot label="Turn off" spoken="Turn off the set range" onPress={() => { onChange({ target_sets_min: sets, target_sets_max: sets }); turn('sets'); }} />
          </>
        )}
      </View>
    </Animated.View>
  );
}

const line = { minHeight: 48, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' } as const;
const stack = { flexDirection: 'column', alignItems: 'flex-start', gap: 10 } as const;

function Between({ large, children }: { large: boolean; children: [ReactNode, ReactNode] }) {
  return (
    <Animated.View entering={appear} exiting={leave} style={[line, large && stack]}>
      {children[0]}
      <BlancText variant="secondary" tone="graphite" spoken={false} accessibilityElementsHidden>to</BlancText>
      {children[1]}
    </Animated.View>
  );
}

function Foot({ label, symbol, spoken, onPress }: { label: string; symbol?: SFSymbol; spoken?: string; onPress: () => void }) {
  const c = useBlanc();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel={spoken ?? label} onPress={onPress} hitSlop={{ left: 8, right: 8 }}
      style={({ pressed }) => ({ minHeight: 44, minWidth: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 5, opacity: pressed ? 0.5 : 1 })}>
      {symbol ? <SymbolView name={symbol} size={11} weight="semibold" tintColor={c.graphite} /> : null}
      <BlancText variant="secondary" weight="500" tone="graphite">{label}</BlancText>
    </Pressable>
  );
}

/** A number between its minus and plus. VoiceOver finds one element to step up and down. */
function Steps({ label, value, min, max, unit, onChange }: { label: string; value: number; min: number; max: number; unit?: string; onChange: (value: number) => void }) {
  // A held button reads the newest number at each step: it has moved on since the hold began.
  const latest = useRef({ value, min, max, onChange });
  useLayoutEffect(() => { latest.current = { value, min, max, onChange }; });
  const step = (by: number) => {
    const now = latest.current, next = now.value + by;
    if (next < now.min || next > now.max) return false;
    haptics.select();
    now.onChange(next);
    return true;
  };
  return (
    <View
      accessible
      accessibilityRole="adjustable"
      accessibilityLabel={label}
      accessibilityValue={{ text: String(value) }}
      accessibilityActions={[{ name: 'increment' }, { name: 'decrement' }]}
      onAccessibilityAction={({ nativeEvent }) => { step(nativeEvent.actionName === 'increment' ? 1 : -1); }}
      style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
      <RoundStep symbol="minus" enabled={value > min} step={() => step(-1)} />
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
        <RollingText variant="figure" size={FIGURE} weight="300" spoken={false} style={{ minWidth: 24, textAlign: unit ? 'right' : 'center' }}>{String(value)}</RollingText>
        {unit ? <BlancText variant="secondary" tone="graphite" spoken={false} style={{ minWidth: 30 }}>{unit}</BlancText> : null}
      </View>
      <RoundStep symbol="plus" enabled={value < max} step={() => step(1)} />
    </View>
  );
}

function RoundStep({ symbol, enabled, step }: { symbol: 'minus' | 'plus'; enabled: boolean; step: () => boolean }) {
  const c = useBlanc();
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  useEffect(() => stop, []);
  return (
    <Pressable
      accessible={false}
      disabled={!enabled}
      onPress={step}
      // Holding it keeps stepping, as iOS's stepper does.
      delayLongPress={350}
      onLongPress={() => {
        stop();
        if (step()) timer.current = setInterval(() => { if (!step()) stop(); }, 130);
      }}
      onPressOut={stop}
      style={({ pressed }) => ({ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: pressed ? c.pressed : c.fill })}>
      <SymbolView name={symbol} size={16} weight="medium" tintColor={enabled ? c.ink : c.upcoming} />
    </Pressable>
  );
}
