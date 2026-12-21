import { useImperativeHandle, useRef, useState, type Ref } from 'react';
import { Pressable, StyleSheet, TextInput, useWindowDimensions, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';
import Animated from 'react-native-reanimated';

import { speak, useLargeText, useScreenReader } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { figureLayout } from '~/lib/motion';
import { SCRUB_START, scrubNumber, scrubTicks } from '~/lib/numberEntry';
import { editorial, type as typeScale, useBlanc } from '~/theme/blanc';
import { roleScale } from '~/theme/textSize';

import { BlancText } from './BlancText';
import type { TextField } from './Form';
import { RollingText } from './RollingText';
import { useNumberEntry } from './useNumberEntry';

export type SetField = 'weight' | 'reps';
type NumberProps = {
  ref: Ref<TextField>;
  value: string;
  caption?: { text: string; spoken: string } | null;
  label: string;
  unit: string;
  size: number;
  step: number;
  field: SetField;
  onChange: (text: string) => void;
  onFocus: () => void;
  onBlur: () => void;
  onNext?: () => void;
  dim: boolean;
  disabled: boolean;
};

/**
 * The same digits stay on the page while the iOS number pad is open.
 * The text field takes keystrokes and hardware Return. The full figure and
 * its unit share one target, so a horizontal adjustment never opens the pad.
 */
function WorkoutNumber({ ref, value, size, unit, caption, label, step, field, onChange, onFocus, onBlur, onNext, dim, disabled }: NumberProps) {
  const c = useBlanc();
  const reader = useScreenReader();
  const large = useLargeText();
  const input = useRef<TextField>(null);
  useImperativeHandle(ref, () => input.current as TextField);
  const keyboardType = field === 'weight' ? 'decimal-pad' : 'number-pad';
  const entry = useNumberEntry({ value, keyboardType, onChangeText: onChange, onFocus, onBlur });
  const gesture = useRef({ start: '', shown: '' });
  const [dragging, setDragging] = useState(false);
  const scrub = Gesture.Pan()
    .enabled(!reader && !entry.focused && !dim && !disabled)
    .maxPointers(1)
    .activeOffsetX([-SCRUB_START, SCRUB_START])
    .failOffsetY([-9, 9])
    .runOnJS(true)
    .onStart(() => {
      gesture.current = { start: value, shown: value };
      setDragging(true);
    })
    .onUpdate(({ translationX }) => {
      const current = gesture.current;
      const next = scrubNumber(current.start, scrubTicks(translationX), step);
      if (current.shown === next) return;
      current.shown = next;
      haptics.select();
      onChange(next);
    })
    .onFinalize((_event, success) => {
      if (!success && gesture.current.shown !== gesture.current.start) onChange(gesture.current.start);
      setDragging(false);
      gesture.current = { start: '', shown: '' };
    });

  const active = entry.focused || dragging;
  const tone = dim || (!active && !value) ? 'graphite' : 'ink';
  // The native rolling layer is for scrubbing. Keep a single text layer
  // throughout typing so its baseline cannot jump as the pad is dismissed.
  const Digit = dragging ? RollingText : BlancText;
  const actions = [
    { name: 'increment', label: `Increase by ${step}` },
    { name: 'decrement', label: `Decrease by ${step}` },
  ];
  return (
    <GestureDetector gesture={scrub}>
      <View style={{ alignItems: 'center', minWidth: 52 }}>
        <Pressable
          accessible={false}
          disabled={disabled}
          onPress={() => {
            if (!input.current?.isFocused()) haptics.tap();
            input.current?.focus();
          }}
          style={{ minWidth: 50, minHeight: 56, alignItems: 'center', justifyContent: 'center' }}>
          <View
            accessibilityElementsHidden
            importantForAccessibility="no-hide-descendants"
            pointerEvents="none"
            style={{ flexDirection: 'row', alignItems: 'baseline', gap: 5 }}>
            <Digit
              variant="figure"
              tone={tone}
              spoken={false}
              style={[editorial.figure(size), active && { fontWeight: '400' }]}>
              {value || '–'}
            </Digit>
            <Animated.View layout={dragging ? figureLayout : undefined}>
              <BlancText variant="body" tone={active ? 'ink' : 'graphite'} weight="500" maxFontSizeMultiplier={1.5}>{unit}</BlancText>
            </Animated.View>
          </View>
          <TextInput
            ref={input}
            accessibilityLabel={label}
            accessibilityHint={caption ? caption.spoken : undefined}
            accessibilityActions={actions}
            onAccessibilityAction={({ nativeEvent }) => {
              const delta = nativeEvent.actionName === 'increment' ? 1 : nativeEvent.actionName === 'decrement' ? -1 : 0;
              const next = scrubNumber(value, delta, step);
              if (disabled || next === value) return;
              haptics.select();
              onChange(next);
            }}
            editable={!disabled}
            pointerEvents={reader ? 'auto' : 'none'}
            value={value}
            onChangeText={onChange}
            onFocus={onFocus}
            onBlur={onBlur}
            keyboardType={keyboardType}
            returnKeyType="default"
            submitBehavior={onNext ? 'submit' : 'blurAndSubmit'}
            onSubmitEditing={onNext}
            maxLength={6}
            caretHidden={!reader}
            selectTextOnFocus={reader}
            selectionColor={c.ink}
            lineBreakModeIOS="tail"
            style={[StyleSheet.absoluteFill, typeScale.field, { color: 'transparent', padding: 0 }]}
            {...entry.props}
            placeholderTextColor="transparent"
          />
        </Pressable>
        {!large && caption ? (
          <View pointerEvents="none" accessibilityElementsHidden style={{ position: 'absolute', top: '100%', width: 132 }}>
            <BlancText variant="footnote" tone="graphite" spoken={false} style={{ textAlign: 'center' }}>{caption.text}</BlancText>
          </View>
        ) : null}
      </View>
    </GestureDetector>
  );
}

export function WorkoutNumbers({ weight, reps, bodyweight, step, editing, onFocus, onBlur, disabled }: {
  weight: Pick<NumberProps, 'ref' | 'value' | 'caption' | 'onChange' | 'onNext'>;
  reps: Pick<NumberProps, 'ref' | 'value' | 'caption' | 'onChange'>;
  bodyweight: boolean;
  step: number;
  editing: SetField | null;
  onFocus: (field: SetField) => void;
  onBlur: (field: SetField) => void;
  disabled: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const large = useLargeText();
  const units = bodyweight ? 108 : 66;
  const available = width - 32 - (large ? 84 : 48 + units * Math.min(1.5, fontScale));
  const digits = [weight.value, reps.value].map((v) => Math.max(1, v.replace(/[.,]/, '').length + (/[.,]/.test(v) ? 0.5 : 0)));
  const count = large ? Math.max(...digits) : digits[0] + digits[1];
  const size = Math.max(20, Math.min(38, Math.floor(available / (count * 0.59 * roleScale('figure', fontScale)))));
  const captions = [weight.caption?.spoken, reps.caption?.spoken].filter(Boolean).join(' · ');
  return (
    <View style={{ alignItems: 'center', gap: 8 }}>
      <View style={{ flexDirection: large ? 'column' : 'row', minHeight: 60, gap: large ? 2 : 10, justifyContent: 'center', alignItems: 'center' }}>
        <WorkoutNumber
          {...weight}
          field="weight"
          step={step}
          size={size}
          unit={bodyweight ? 'lb added' : 'lb'}
          label={bodyweight ? 'Added weight in pounds, optional' : 'Weight in pounds'}
          onFocus={() => onFocus('weight')}
          onBlur={() => onBlur('weight')}
          dim={editing === 'reps'}
          disabled={disabled}
        />
        {!large ? <BlancText variant="figure" size={22} tone="graphite" accessibilityElementsHidden>×</BlancText> : null}
        <WorkoutNumber
          {...reps}
          field="reps"
          step={1}
          size={size}
          unit={reps.value === '1' ? 'rep' : 'reps'}
          label="Reps"
          onFocus={() => onFocus('reps')}
          onBlur={() => onBlur('reps')}
          dim={editing === 'weight'}
          disabled={disabled}
        />
      </View>
      {large && captions ? <BlancText variant="secondary" tone="graphite">{speak(captions)}</BlancText> : null}
    </View>
  );
}
