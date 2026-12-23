import { SymbolView } from 'expo-symbols';
import type { ReactNode } from 'react';
import { Pressable, useWindowDimensions, View, type PressableProps } from 'react-native';

import { useLargeText } from '~/lib/accessibility';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { pageInset, row } from './DailyPage';

/** The side of the square an object stands in: Fuel's orb fills it, the workout's glass is as tall. */
export function useObjectSize(): number {
  const { width, fontScale } = useWindowDimensions();
  const large = useLargeText();
  return Math.round(large ? Math.max(82, Math.min(120, width - 116 - 52 * fontScale)) : Math.min(width, 440) * 0.36);
}

/** The room over and under a scene. A short phone gives some up, so the week stays above the tab bar. */
function useSceneRoom() {
  const short = useWindowDimensions().height < 700;
  return { paddingTop: short ? 12 : 22, paddingBottom: short ? 14 : 25 };
}

/**
 * One part of the day: a few words and what to do next, beside the thing
 * being made. Fuel's orb and the workout's glass share it, so they stand on
 * one line down the page. At larger text sizes the object goes under the words.
 */
export function DayScene({ words, press, action, object }: {
  words: ReactNode;
  press: PressableProps;
  action: ReactNode;
  object: ReactNode;
}) {
  const size = useObjectSize();
  const large = useLargeText();
  const room = useSceneRoom();
  return (
    <View style={[pageInset, room]}>
      <View style={[row, { gap: 10, minHeight: size - 4 }]}>
        <View style={{ flex: 1, gap: 16, minHeight: size - 18, justifyContent: 'space-between' }}>
          {words ? (
            <Pressable accessibilityRole="button" {...press} style={({ pressed }) => ({ minHeight: 44, opacity: pressed ? 0.6 : 1 })}>
              {words}
            </Pressable>
          ) : <View style={{ minHeight: 55 }} />}
          {!large ? action : null}
        </View>
        {!large && object ? (
          <Pressable onPress={press.onPress} accessible={false} style={{ width: size, alignItems: 'center' }}>{object}</Pressable>
        ) : null}
      </View>
      {large ? (
        <View style={[row, { flexWrap: 'wrap', justifyContent: 'space-between', marginTop: 10 }]}>
          {action}
          <View style={{ marginLeft: 'auto' }}>{object}</View>
        </View>
      ) : null}
    </View>
  );
}

/** Holds a scene's place while what it shows is read, so nothing under it jumps. */
export function SceneSpace() {
  const { paddingTop, paddingBottom } = useSceneRoom();
  return <View style={{ height: useObjectSize() - 4 + paddingTop + paddingBottom }} />;
}

export function SceneTitle({ children, symbol = 'chevron.right' }: { children: string; symbol?: 'chevron.right' | 'chevron.down' }) {
  const c = useBlanc();
  const { width } = useWindowDimensions();
  const size = width < 365 || children.length > 15 ? 20 : 23;
  return (
    <View style={[row, { gap: 6 }]}>
      <BlancText variant="title" size={size} weight="500" style={{ flexShrink: 1, lineHeight: size + 6, letterSpacing: -0.76 }}>
        {children}
      </BlancText>
      <SymbolView name={symbol} size={13} tintColor={c.graphite} />
    </View>
  );
}
