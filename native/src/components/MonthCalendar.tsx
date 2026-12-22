import { addMonths, format, isSameMonth } from 'date-fns';
import { SymbolView } from 'expo-symbols';
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentRef, type ReactNode } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Gesture, GestureDetector } from 'react-native-gesture-handler';

import { buildCalendarDays } from '@/lib/nutritionCalendar';
import { announce, useLargeText, useReduceMotion } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { useBlanc, type Palette } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { GlassButton } from './GlassButton';
import { Label } from './Label';

/** Monday first, as the training week and every calendar in the app. */
export const WEEKDAYS = ['M', 'T', 'W', 'T', 'F', 'S', 'S'] as const;

/**
 * The month is a fixed grid of day cells, seven across: its text stops growing
 * at about iOS's largest standard size, as Calendar's does; the month's name
 * above carries the large text.
 */
const CELL_TEXT_MAX = 1.3;
const PAGED_DAY_ROW = 48;

export type CalendarDayCell = {
  date: Date;
  key: string;
  label: string;
  number: string;
  inMonth: boolean;
  selected: boolean;
  today: boolean;
  future: boolean;
};

type GridProps = {
  month: Date;
  /** Selected date key ("yyyy-MM-dd"), or null on offscreen neighbour pages. */
  selectedKey: string | null;
  todayKey: string;
  variant: 'paged' | 'sheet';
  interactive?: boolean;
  dayLabel: (cell: CalendarDayCell) => string;
  renderMark: (cell: CalendarDayCell, c: Palette) => ReactNode;
  onSelectDay: (date: Date, key: string) => void;
};

export type MonthCalendarProps = {
  /**
   * `paged` uses a native horizontal paging ScrollView inside a Label so
   * sideways swipes win over iOS's swipe-back on pushed screens (History).
   * `sheet` sits straight on a formSheet with GlassButton arrows and a pan swipe (Fuel month).
   */
  variant: 'paged' | 'sheet';
  month: Date;
  selectedKey: string;
  todayKey: string;
  hasNext: boolean;
  onStepMonth: (step: -1 | 1) => void;
  dayLabel: (cell: CalendarDayCell) => string;
  renderMark: (cell: CalendarDayCell, c: Palette) => ReactNode;
  onSelectDay: (date: Date, key: string) => void;
};

/**
 * Shared Monday-first month calendar used by History (`paged`) and Fuel month
 * (`sheet`). Announces month turns to VoiceOver and keeps exact per-surface
 * navigation gestures and Blanc chrome.
 */
export function MonthCalendar(props: MonthCalendarProps) {
  const monthName = format(props.month, 'MMMM yyyy');
  const shownMonth = useRef(monthName);
  useEffect(() => {
    if (shownMonth.current !== monthName) announce(monthName);
    shownMonth.current = monthName;
  }, [monthName]);

  if (props.variant === 'paged') return <PagedMonthCalendar {...props} monthName={monthName} />;
  return <SheetMonthCalendar {...props} monthName={monthName} />;
}

function PagedMonthCalendar({
  month,
  monthName,
  selectedKey,
  todayKey,
  hasNext,
  onStepMonth,
  dayLabel,
  renderMark,
  onSelectDay,
}: MonthCalendarProps & { monthName: string }) {
  const scroller = useRef<ComponentRef<typeof ScrollView>>(null);
  const reduceMotion = useReduceMotion();
  // An arrow ticks as it is pressed, so the page turn it starts stays quiet.
  const arrowTurn = useRef(false);
  const [width, setWidth] = useState(0);
  const pages = useMemo(
    () => (hasNext ? [addMonths(month, -1), month, addMonths(month, 1)] : [addMonths(month, -1), month]),
    [month, hasNext],
  );

  // A new month sits on the middle page; jump there without animation, in the
  // same frame as the new grids, so the turn looks seamless.
  useLayoutEffect(() => {
    if (width > 0) scroller.current?.scrollTo({ x: width, animated: false });
  }, [month, width]);

  const turn = (step: 1 | -1) => {
    if (arrowTurn.current) arrowTurn.current = false;
    else haptics.select();
    onStepMonth(step);
  };

  return (
    <Label style={{ marginTop: 6, paddingTop: 4, paddingBottom: 4, overflow: 'hidden' }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', paddingLeft: 18, paddingRight: 6 }}>
        <BlancText variant="headline" style={{ flex: 1 }} accessibilityRole="header">
          {monthName}
        </BlancText>
        <MonthArrow
          symbol="chevron.left"
          label="Previous month"
          onPress={() => {
            // Reduce Motion: change the month in place instead of sliding the grid.
            if (reduceMotion) {
              arrowTurn.current = true;
              turn(-1);
              return;
            }
            arrowTurn.current = width > 0;
            scroller.current?.scrollTo({ x: 0, animated: true });
          }}
        />
        <MonthArrow
          symbol="chevron.right"
          label="Next month"
          disabled={!hasNext}
          onPress={() => {
            if (reduceMotion) {
              arrowTurn.current = true;
              turn(1);
              return;
            }
            arrowTurn.current = width > 0;
            scroller.current?.scrollTo({ x: width * 2, animated: true });
          }}
        />
      </View>
      <WeekdayRow paddingHorizontal={8} marginTop={2} />
      <ScrollView
        showsVerticalScrollIndicator={false}
        ref={scroller}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        scrollsToTop={false}
        // As tall as this month's weeks; the neighbours clip while they slide in.
        style={{ height: (buildCalendarDays(month).length / 7) * PAGED_DAY_ROW + 2 }}
        onLayout={(event) => setWidth(event.nativeEvent.layout.width)}
        onScrollBeginDrag={() => {
          arrowTurn.current = false;
        }}
        // Also fires after the arrows' animated scroll.
        onMomentumScrollEnd={(event) => {
          if (width <= 0) return;
          const page = Math.round(event.nativeEvent.contentOffset.x / width);
          if (page !== 1) turn(page === 0 ? -1 : 1);
        }}>
        {pages.map((page, index) => (
          <View key={index} style={{ width: width || undefined }}>
            {/* The chosen day is always in this month, and a cell shows it only in its own
                month, so the neighbours never draw it and a tap redraws one grid. */}
            <MonthGrid
              month={page}
              selectedKey={index === 1 ? selectedKey : null}
              todayKey={todayKey}
              variant="paged"
              interactive={index === 1}
              dayLabel={dayLabel}
              renderMark={renderMark}
              onSelectDay={onSelectDay}
            />
          </View>
        ))}
      </ScrollView>
    </Label>
  );
}

function SheetMonthCalendar({
  month,
  monthName,
  selectedKey,
  todayKey,
  hasNext,
  onStepMonth,
  dayLabel,
  renderMark,
  onSelectDay,
}: MonthCalendarProps & { monthName: string }) {
  const large = useLargeText();
  // The chevrons tap on their own; a swipe ticks as the month changes.
  const swipe = Gesture.Pan()
    .activeOffsetX([-24, 24])
    .failOffsetY([-14, 14])
    .runOnJS(true)
    .onEnd((event) => {
      if (event.translationX < -50 && hasNext) {
        haptics.select();
        onStepMonth(1);
      } else if (event.translationX > 50) {
        haptics.select();
        onStepMonth(-1);
      }
    });

  return (
    <>
      <View style={{ flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingHorizontal: 16, paddingTop: 16, ...(large ? { gap: 8 } : null) }}>
        <GlassButton symbol="chevron.left" accessibilityLabel="Previous month" onPress={() => onStepMonth(-1)} />
        <BlancText variant="headline" accessibilityRole="header" style={large ? { flexShrink: 1, textAlign: 'center' } : undefined}>
          {monthName}
        </BlancText>
        <GlassButton symbol="chevron.right" accessibilityLabel="Next month" disabled={!hasNext} onPress={() => onStepMonth(1)} />
      </View>

      <GestureDetector gesture={swipe}>
        <View>
          {/* Each day's own name says its weekday. */}
          <WeekdayRow paddingHorizontal={12} marginTop={18} maxFontSizeMultiplier={CELL_TEXT_MAX} />
          <MonthGrid
            month={month}
            selectedKey={selectedKey}
            todayKey={todayKey}
            variant="sheet"
            interactive
            dayLabel={dayLabel}
            renderMark={renderMark}
            onSelectDay={onSelectDay}
          />
        </View>
      </GestureDetector>
    </>
  );
}

function WeekdayRow({
  paddingHorizontal,
  marginTop,
  maxFontSizeMultiplier,
}: {
  paddingHorizontal: number;
  marginTop: number;
  maxFontSizeMultiplier?: number;
}) {
  return (
    <View
      style={{ flexDirection: 'row', paddingHorizontal, marginTop }}
      importantForAccessibility="no-hide-descendants"
      accessibilityElementsHidden>
      {WEEKDAYS.map((weekday, index) => (
        <BlancText key={index} variant="footnote" tone="graphite" maxFontSizeMultiplier={maxFontSizeMultiplier} style={{ flex: 1, textAlign: 'center' }}>
          {weekday}
        </BlancText>
      ))}
    </View>
  );
}

function MonthGrid({ month, selectedKey, todayKey, variant, interactive = true, dayLabel, renderMark, onSelectDay }: GridProps) {
  const c = useBlanc();
  // Each cell's date and words, worked out once per month.
  const baseCells = useMemo(
    () =>
      buildCalendarDays(month).map((date) => ({
        date,
        key: format(date, 'yyyy-MM-dd'),
        label: format(date, 'EEEE, MMMM d'),
        number: format(date, 'd'),
        inMonth: isSameMonth(date, month),
      })),
    [month],
  );
  const sheet = variant === 'sheet';

  return (
    <View
      style={{ flexDirection: 'row', flexWrap: 'wrap', paddingHorizontal: sheet ? 12 : 8, marginTop: sheet ? 6 : 2 }}
      importantForAccessibility={interactive ? 'auto' : 'no-hide-descendants'}
      accessibilityElementsHidden={!interactive}>
      {baseCells.map((base) => {
        if (!base.inMonth) {
          return (
            <View
              key={base.key}
              style={sheet ? { width: `${100 / 7}%`, alignItems: 'center', paddingVertical: 3 } : { width: `${100 / 7}%`, height: PAGED_DAY_ROW }}>
              {sheet ? <View style={{ height: 48 }} /> : null}
            </View>
          );
        }
        const cell: CalendarDayCell = {
          ...base,
          selected: base.key === selectedKey,
          today: base.key === todayKey,
          future: base.key > todayKey,
        };
        const disabled = sheet && cell.future;
        return (
          <View
            key={cell.key}
            style={sheet ? { width: `${100 / 7}%`, alignItems: 'center', paddingVertical: 3 } : { width: `${100 / 7}%`, height: PAGED_DAY_ROW }}>
            <Pressable
              disabled={disabled}
              accessibilityRole="button"
              accessibilityLabel={dayLabel(cell)}
              accessibilityState={sheet ? { selected: cell.selected, disabled } : { selected: cell.selected }}
              onPress={() => {
                haptics.select();
                onSelectDay(cell.date, cell.key);
              }}
              style={
                sheet
                  ? ({ pressed }) => ({
                      width: 44,
                      height: 48,
                      alignItems: 'center',
                      justifyContent: 'center',
                      gap: 4,
                      opacity: cell.future ? 0.3 : pressed ? 0.5 : 1,
                    })
                  : { width: '100%', height: PAGED_DAY_ROW, alignItems: 'center', justifyContent: 'flex-start', paddingTop: 2 }
              }>
              <View
                style={
                  sheet
                    ? {
                        width: 36,
                        height: 36,
                        borderRadius: 18,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: cell.selected ? c.capsule : 'transparent',
                      }
                    : {
                        width: 34,
                        height: 34,
                        borderRadius: 17,
                        alignItems: 'center',
                        justifyContent: 'center',
                        backgroundColor: cell.selected ? c.ink : 'transparent',
                      }
                }>
                <BlancText
                  variant="body"
                  weight={cell.today || cell.selected ? '600' : sheet ? '400' : undefined}
                  tone={sheet ? (cell.selected ? 'onCapsule' : 'ink') : undefined}
                  maxFontSizeMultiplier={CELL_TEXT_MAX}
                  style={{
                    fontVariant: ['tabular-nums'],
                    ...(sheet ? null : { color: cell.selected ? c.ground : cell.future ? c.upcoming : c.ink }),
                  }}>
                  {cell.number}
                </BlancText>
              </View>
              {renderMark(cell, c)}
            </Pressable>
          </View>
        );
      })}
    </View>
  );
}

export function MonthArrow({ symbol, label, small, disabled = false, onPress }: { symbol: 'chevron.left' | 'chevron.right'; label: string; small?: boolean; disabled?: boolean; onPress: () => void }) {
  const c = useBlanc();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={() => {
        haptics.select();
        onPress();
      }}
      style={({ pressed }) => ({ width: 44, height: 44, alignItems: 'center', justifyContent: 'center', opacity: pressed ? 0.45 : 1 })}>
      {/* With no month to turn to, the chevron stays in its place in the quiet upcoming grey. */}
      <SymbolView name={symbol} size={small ? 12 : 16} weight="semibold" tintColor={disabled ? c.upcoming : c.ink} />
    </Pressable>
  );
}
