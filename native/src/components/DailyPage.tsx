import { format, parseISO } from 'date-fns';
import { SymbolView, type SFSymbol } from 'expo-symbols';
import { useContext, type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Pressable, StyleSheet, useWindowDimensions, View, type AccessibilityActionEvent, type ViewStyle } from 'react-native';
import { initialWindowMetrics } from 'react-native-safe-area-context';

import { useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { haptics } from '~/lib/haptics';
import { editorial, space, useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { BrandMark, HEADER_MARK_SIZE } from './BrandMark';
import { Capsule } from './Capsule';
import { closeOpenSwipeRow } from './SwipeRow';
import { useWorkoutBarShown } from '~/lib/workoutBar';
import { tabBarCover, TabRefreshing } from './TabScroll';

export const pageInset = { marginHorizontal: space.gutter };
export const row = { flexDirection: 'row', alignItems: 'center', gap: 8 } as const;
export const between = { ...row, justifyContent: 'space-between' } as const;
export const pageTop = initialWindowMetrics?.insets.top ?? 59;
export type MoveActions = { label: string; run: () => void }[];

export function moveActions(actions?: MoveActions) {
  return {
    accessibilityActions: actions?.map(({ label }) => ({ name: label, label })),
    onAccessibilityAction: (event: AccessibilityActionEvent) => actions?.find(({ label }) => label === event.nativeEvent.actionName)?.run(),
  };
}

export function usePageHeight(withWorkoutBar = false) {
  const accessory = useWorkoutBarShown((state) => withWorkoutBar && state.shown);
  return useWindowDimensions().height - pageTop - tabBarCover(accessory);
}

export function Masthead({ title, children, onLayout }: {
  title: 'Today' | 'Train' | 'Fuel' | 'You';
  children?: ReactNode;
  onLayout?: ComponentProps<typeof View>['onLayout'];
}) {
  const large = useLargeText();
  const day = useCurrentDayKey();
  const refreshing = useContext(TabRefreshing);
  return (
    <View onLayout={onLayout} style={[pageInset, between, { minHeight: 60 }, large && { flexWrap: 'wrap', paddingVertical: 10 }]}>
      <View style={row}>
        <BrandMark size={HEADER_MARK_SIZE} tight anchor={title === 'Today'} />
        <BlancText variant="section" accessibilityRole="header" style={editorial.masthead}>{title}</BlancText>
        {refreshing ? <ActivityIndicator size="small" accessibilityLabel="Refreshing" /> : null}
      </View>
      {children ?? <BlancText variant="secondary" tone="graphite">{format(parseISO(day), 'EEE, MMM d')}</BlancText>}
    </View>
  );
}

export function Rule() {
  const c = useBlanc();
  return <View style={{ backgroundColor: c.track, height: Math.max(StyleSheet.hairlineWidth, 0.7) }} />;
}

export function Headline({ children, center, small }: { children: string; center?: boolean; small?: boolean }) {
  const size = small || children.length > 32 ? 25 : center ? 29 : 27;
  return (
    <BlancText
      variant="title"
      dynamicTypeRamp="title1"
      accessibilityRole="header"
      lineBreakStrategyIOS="standard"
      style={[editorial.headline(size), center ? { textAlign: 'center' } : { marginLeft: -size * 0.045 }]}>
      {children}
    </BlancText>
  );
}

// Pair the action with its reading. The section grows with the text, and
// never borrows space from the rest of the page to fill a tall screen.
export function ActionLine({ children, action, stack }: {
  children: ReactNode;
  action?: ReactNode;
  stack?: boolean;
}) {
  const { width, fontScale } = useWindowDimensions();
  const below = stack || width < 360 || fontScale > 1.18;
  return (
    <View style={below ? { alignItems: 'stretch', gap: 18 } : [between, { gap: 14 }]}>
      <View style={below ? undefined : { flex: 1 }}>{children}</View>
      {action ? <View style={below ? { alignSelf: 'flex-start', maxWidth: '100%' } : undefined}>{action}</View> : null}
    </View>
  );
}

export function MainAction({ symbol, style, ...props }: Pick<ComponentProps<typeof Capsule>, 'title' | 'busy' | 'disabled' | 'onPress' | 'accessibilityLabel' | 'style' | 'tone' | 'variant'> & {
  symbol?: SFSymbol;
}) {
  const c = useBlanc();
  const icon = symbol ?? (props.title === 'Start workout' ? 'play.fill' : undefined);
  return (
    <Capsule
      {...props}
      style={{ alignSelf: 'center', ...style }}
      icon={icon ? <SymbolView name={icon} size={15} weight="medium" tintColor={c.ink} /> : undefined}
    />
  );
}

export function DisclosureTitle({ title }: { title: string }) {
  const c = useBlanc();
  return (
    <View style={[row, { justifyContent: 'center' }]}>
      <View style={{ flexShrink: 1 }}><Headline center>{title}</Headline></View>
      <SymbolView name="chevron.right" size={14} weight="medium" tintColor={c.graphite} />
    </View>
  );
}

export function tap(action: () => void) {
  if (closeOpenSwipeRow()) return;
  haptics.tap();
  action();
}

export function TextAction({ label, spoken, symbol, iconOnly, onPress, disabled, strong, style }: {
  label: string;
  /** What VoiceOver says, where the label needs the page around it. */
  spoken?: string;
  symbol?: SFSymbol;
  iconOnly?: boolean;
  onPress: () => void;
  disabled?: boolean;
  strong?: boolean;
  style?: ViewStyle;
}) {
  const c = useBlanc();
  return (
    <Pressable
      accessibilityLabel={spoken ?? label}
      accessibilityRole="button"
      accessibilityState={{ disabled: !!disabled }}
      disabled={disabled}
      onPress={() => tap(onPress)}
      style={({ pressed }) => [row, { minHeight: 44, minWidth: 44, justifyContent: 'center', opacity: pressed || disabled ? 0.5 : 1 }, style]}>
      {symbol ? <SymbolView name={symbol} size={iconOnly ? 19 : 15} weight="medium" tintColor={c.ink} /> : null}
      {!iconOnly ? <BlancText variant="secondary" weight={strong ? '600' : '500'} style={{ flexShrink: 1 }}>{label}</BlancText> : null}
    </Pressable>
  );
}

export function DailyLink({ title, value, onPress, expanded }: {
  title: string;
  value?: string;
  onPress: () => void;
  expanded?: boolean;
}) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <View style={pageInset}>
      <Rule />
      <Pressable
        accessibilityRole="button"
        accessibilityState={expanded === undefined ? undefined : { expanded }}
        onPress={() => tap(onPress)}
        style={({ pressed }) => [row, { paddingVertical: 13, minHeight: 60, opacity: pressed ? 0.55 : 1 }]}>
        {/* Wrap the whole value below its label when the two won't fit together. */}
        <View style={[
          { flex: 1, rowGap: 4 },
          large ? { alignItems: 'flex-start' } : { ...between, flexWrap: 'wrap', columnGap: 16 },
        ]}>
          <BlancText weight="500">{title}</BlancText>
          {value ? <BlancText variant="secondary" tone="graphite">{value}</BlancText> : null}
        </View>
        <SymbolView name={expanded ? 'chevron.down' : 'chevron.right'} size={12} tintColor={c.graphite} />
      </Pressable>
    </View>
  );
}
