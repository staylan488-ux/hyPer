import { useState, type ReactNode } from 'react';
import { View } from 'react-native';
import Animated, { LinearTransition, useAnimatedStyle, type SharedValue } from 'react-native-reanimated';

import { speak, useLargeText } from '~/lib/accessibility';
import { REACH } from '~/lib/historyMotion';
import { BLOCK_WIDTH } from '~/lib/pourModel';
import { firstLine, GROW, GUTTER, LINE_ROOM, placeDay, rowLine, wordsHeight, type PlanRow, type PlanStop } from '~/lib/programDays';
import { editorial, useBlancTheme } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { HoldTap, menuAccessibility, type MenuAction } from './HoldMenu';
import { LeaderLine } from './LeaderLine';

const move = LinearTransition.springify().mass(GROW.mass).stiffness(GROW.stiffness).damping(GROW.damping);

export type RowActions = { press: () => void; hint: string; menu: MenuAction[] };

/** What belongs to one place along the row: it travels with its block, and gives way to the next one's. */
export function Along({ slot, at, far, children }: { slot: number; at: SharedValue<number>; /** As far as its glass goes, or as far as words do. */ far?: boolean; children: ReactNode }) {
  const style = useAnimatedStyle(() => {
    const away = slot - at.get();
    return { opacity: Math.max(0, 1 - Math.abs(away) * (far ? 1.15 : 2.4)), transform: [{ translateX: away * (far ? REACH : 70) }] };
  });
  return <Animated.View pointerEvents="box-none" style={[{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0 }, style]}>{children}</Animated.View>;
}

/** A day's name over the page, with when it is and how much there is to it. */
export function StopTitle({ title, line, aside, wrap }: { title: string; line: ReactNode; aside?: ReactNode; wrap?: boolean }) {
  return (
    <View style={{ marginHorizontal: GUTTER, paddingTop: 10, flexDirection: wrap ? 'column' : 'row', alignItems: wrap ? 'flex-start' : 'center', gap: 12 }}>
      <View style={wrap ? undefined : { flex: 1 }}>
        <BlancText variant="title" dynamicTypeRamp="title1" accessibilityRole="header" numberOfLines={wrap ? undefined : 1} adjustsFontSizeToFit={!wrap} minimumFontScale={0.65} style={[editorial.headline(28), { marginLeft: -1.2 }]}>
          {title}
        </BlancText>
        {typeof line === 'string' ? <BlancText variant="secondary" tone="graphite">{line}</BlancText> : line}
      </View>
      {aside}
    </View>
  );
}

const spokenRow = (row: PlanRow) => speak([row.name, row.line ? `${row.line}${/ of /.test(row.line) ? ' reps' : ''}` : null, row.partner ? `superset with ${row.partner}` : null].filter(Boolean).join(', '));

/**
 * The words of a day, each beside its own layers of the block. A tap on either
 * is the same tap. The block itself is drawn behind this by the page.
 */
export function DayRows({ stop, width, floor, head, text, chosen, here, actionsOf }: {
  stop: PlanStop;
  width: number;
  floor: number;
  /** Where the words may start, under the day's name. */
  head: number;
  text: number;
  /** The movement being changed. */
  chosen: string | null;
  /** It is the day in front: the others can only be seen. */
  here: boolean;
  /** Null where a movement is only shown. */
  actionsOf: ((row: PlanRow) => RowActions) | null;
}) {
  const { contrast } = useBlancTheme();
  const large = useLargeText();
  const [sizes, setSizes] = useState<Record<string, { height?: number; name?: number }>>({});
  const measure = (key: string, size: { height?: number; name?: number }) => setSizes((all) => {
    const was = all[key] ?? {}, next = { ...was, ...size };
    return was.height === next.height && was.name === next.name ? all : { ...all, [key]: next };
  });
  const column = large ? width - GUTTER * 2 : width - GUTTER * 2 - BLOCK_WIDTH - LINE_ROOM;
  const heights = stop.rows.map((row) => sizes[row.key]?.height ?? wordsHeight(row, column, text));
  const { bands, tops } = placeDay(stop, floor, head, heights, text);

  return (
    <>
      {stop.rows.map((row, index) => {
        const actions = actionsOf?.(row) ?? null, more = menuAccessibility(actions?.menu ?? []);
        const quiet = chosen !== null && chosen !== row.key ? (contrast ? 0.5 : 0.26) : 1;
        const size = sizes[row.key];
        const words = (
          <View onLayout={({ nativeEvent }) => measure(row.key, { height: nativeEvent.layout.height })} style={{ paddingVertical: 6 }}>
            <BlancText weight="500" size={16} spoken={false} style={{ lineHeight: 21, letterSpacing: -0.2 }} onTextLayout={({ nativeEvent }) => measure(row.key, { name: nativeEvent.lines[0]?.width ?? 0 })}>
              {row.name}
            </BlancText>
            {rowLine(row) ? <BlancText variant="footnote" size={14} tone="graphite" spoken={false} style={{ lineHeight: 19, fontVariant: ['tabular-nums'] }}>{rowLine(row)}</BlancText> : null}
          </View>
        );
        const element = {
          accessible: true,
          accessibilityLabel: spokenRow(row),
          accessibilityElementsHidden: !here,
          ...(actions ? {
            accessibilityRole: 'button' as const,
            accessibilityHint: actions.hint,
            accessibilityState: { selected: chosen === row.key },
            accessibilityActions: more.actions,
            onAccessibilityAction: (event: { nativeEvent: { actionName: string } }) => { more.run(event.nativeEvent.actionName); },
            onAccessibilityTap: actions.press,
          } : {}),
        };
        if (large) {
          return (
            <View key={row.key} {...element} style={{ marginHorizontal: GUTTER, opacity: quiet }}>
              {actions ? <HoldTap enabled={here} actions={actions.menu} onPress={actions.press}>{words}</HoldTap> : words}
            </View>
          );
        }
        const line = firstLine(text), end = bands[index].center - tops[index];
        return (
          <Animated.View key={row.key} layout={here ? move : undefined} pointerEvents="box-none" style={{ position: 'absolute', top: tops[index], left: GUTTER, right: GUTTER, height: heights[index] }}>
            <View pointerEvents="none" style={{ position: 'absolute', top: 0, left: 0, right: 0, bottom: 0, opacity: quiet }}>
              {size?.name !== undefined ? <LeaderLine from={size.name + 9} to={column + LINE_ROOM + 1} y={line} end={end} strong={chosen === row.key} /> : null}
            </View>
            <View {...element} style={{ width: column, opacity: quiet }}>
              {actions ? <HoldTap enabled={here} actions={actions.menu} onPress={actions.press}>{words}</HoldTap> : words}
            </View>
            {actions ? (
              <View accessible={false} accessibilityElementsHidden style={{ position: 'absolute', right: 0, width: BLOCK_WIDTH, top: end - bands[index].height / 2, height: bands[index].height }}>
                <HoldTap enabled={here} style={{ flex: 1 }} actions={actions.menu} onPress={actions.press} />
              </View>
            ) : null}
          </Animated.View>
        );
      })}
    </>
  );
}
