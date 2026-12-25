import { memo, useCallback, useMemo } from 'react';
import { SymbolView } from 'expo-symbols';
import { ActivityIndicator, Pressable, useWindowDimensions, View } from 'react-native';
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated';

import { decodeMealComposition } from '@/lib/mealComposition';
import { servingLabel } from '@/lib/nutritionLedger';
import { mealSuggestions, rankRecentFoods, type RecentFood, type RecentLog } from '@/lib/recentFoods';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import type { MenuAction } from '~/components/HoldMenu';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { SwipeRow } from '~/components/SwipeRow';
import { useBlanc } from '~/theme/blanc';
import { useAnnounce, useLargeText } from '~/lib/accessibility';
import { today } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { blockExit, rowEnter, rowExit, rowLayout } from '~/lib/motion';

import { useLoggerActions, useLoggerSavedMeals, useLoggerState } from './context';
import { Empty, PickerFoodRow, foodLine, quickAddMenu } from './FoodLists';
import { useLoggerSaving, useQuickAddRowState } from './quickAddStore';
import { useHiddenRecentFoods, useRecentLogs } from './recent';
import { useQuickAdd } from './useQuickAdd';

/** "150 g · 31 g protein": what + logs (its kcal sits on the right). */
function usualLine(recent: RecentFood, amount: string, saved: boolean): string {
  const line = foodLine(recent.food, recent.servings, amount);
  return saved ? `${line} · Saved` : line;
}

type Shortlist = {
  meal: RecentLog['meal_type'];
  todayKey: string;
  openRecent: () => void;
  openSaved: () => void;
};

function Library({ actions, count }: { actions: Shortlist; count?: number }) {
  const c = useBlanc();
  const large = useLargeText();
  const saving = useLoggerSaving();
  return (
    <View style={{ marginHorizontal: 16, borderTopWidth: 0.5, borderTopColor: c.track, paddingVertical: 10, flexDirection: large ? 'column' : 'row', alignItems: large ? 'stretch' : 'center' }}>
      {(['Recent', 'Saved'] as const).map((name, i) => (
        <Pressable
          key={name}
          accessibilityRole="button"
          accessibilityLabel={name}
          accessibilityValue={i === 0 && count !== undefined ? { text: count + ' foods' } : undefined}
          disabled={saving}
          onPress={i === 0 ? actions.openRecent : actions.openSaved}
          style={({ pressed }) => ({ minHeight: 44, flex: large ? undefined : 1, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 8, opacity: saving || pressed ? 0.5 : 1 })}>
          {i === 1 && !large ? <View style={{ position: 'absolute', left: 0, height: 16, width: 0.5, backgroundColor: c.track }} /> : null}
          <SymbolView name={i === 0 ? 'clock.arrow.circlepath' : 'bookmark'} size={17} tintColor={c.ink} />
          <BlancText variant="bodyStrong" size={16}>{name}</BlancText>
          {i === 0 && count !== undefined ? <BlancText variant="secondary" tone="graphite">{count}</BlancText> : null}
        </Pressable>
      ))}
    </View>
  );
}

/**
 * Recent: the foods eaten lately, the most often eaten first. + logs the usual
 * amount at once into the sheet's meal; a tap reviews it at that amount; a
 * swipe or hold hides one until it is logged again.
 */
export function RecentTab({ userId, opening, shortlist }: { userId: string; opening: boolean; shortlist?: Shortlist }) {
  const { height } = useWindowDimensions();
  const { chooseFood, composeMeal } = useLoggerActions();
  const { purpose } = useLoggerState();
  // Rows subscribe to their own quick-add state directly; RecentTab never re-renders on +.
  const { add: quickAdd, takeOut: quickTakeOut, destinationPrefix, enabled } = useQuickAdd();
  const { logs, failed, version, settle, retry } = useRecentLogs(userId);
  const { hidden, hide } = useHiddenRecentFoods(userId);
  const day = shortlist?.todayKey;
  const foods = useMemo(() => (logs ? rankRecentFoods(logs, day ?? today(), { hidden }) : null), [logs, hidden, day]);
  const meal = shortlist?.meal;
  const suggested = useMemo(() => day && logs && foods ? mealSuggestions(logs, day, foods, meal, hidden) : null, [day, logs, foods, meal, hidden]);
  // A recipe correction leaves earlier logs intact. Two rows can have
  // exactly the same name. Mark only the version in Saved.
  const savedMeals = useLoggerSavedMeals();
  const savedIds = useMemo(() => new Set(savedMeals?.map((meal) => meal.id)), [savedMeals]);
  useAnnounce(!foods && failed ? 'Recent foods could not load.' : null);

  const add = useCallback(
    (recent: RecentFood) => {
      settle();
      void quickAdd(recent.key, recent.food, { servings: recent.servings, source: recent.source });
    },
    [settle, quickAdd],
  );
  const takeOut = useCallback(
    (recent: RecentFood) => {
      settle();
      void quickTakeOut(recent.key);
    },
    [settle, quickTakeOut],
  );
  const open = useCallback(
    (recent: RecentFood) => {
      settle();
      if (purpose === 'log' && Boolean(decodeMealComposition(recent.food.description))) composeMeal(recent.food, false, recent.servings);
      else chooseFood(recent.food, null, recent.servings);
    },
    [settle, purpose, composeMeal, chooseFood],
  );
  const hideFood = useCallback(
    (recent: RecentFood) => {
      settle();
      haptics.success();
      hide(recent.key);
    },
    [settle, hide],
  );

  if (!foods) {
    const status = failed ? (
      <View style={{ alignItems: 'center', gap: 14, marginTop: 32 }}>
        <BlancText variant="secondary" tone="graphite">
          Recent foods could not load.
        </BlancText>
        <Capsule title="Retry" variant="quiet" onPress={retry} />
      </View>
    ) : (
      <ActivityIndicator style={{ marginTop: 32 }} />
    );
    return shortlist ? <View style={{ flexGrow: 1 }}><View style={{ flexGrow: 1 }}>{status}</View><Library actions={shortlist} /></View> : status;
  }

  // Mount the visible rows with all their actions. The header and entry
  // controls take at least 200 pt and a FoodRow at least 60 pt. The rest
  // can attach their swipe gestures after the push, keeping the same keys.
  const visible = suggested?.items ?? (opening ? foods.slice(0, Math.max(1, Math.ceil((height - 200) / 60))) : foods);
  // The first list shows at once; fresh data swaps it without motion; a hidden food slides away.
  const list = (
    <LayoutAnimationConfig key={version} skipEntering skipExiting>
      {/* A finger on the list, to scroll or to tap +, holds it as it is: a fresh read never swaps the row under it. */}
      <View onTouchStart={foods.length > 0 ? settle : undefined}>
        {/* The figures' column goes unlabelled, as in Fuel's lists; VoiceOver says calories on each row. */}
        {foods.length > 0 ? (
          <Label style={{ marginTop: suggested ? 7 : 14, overflow: 'hidden' }} exiting={blockExit} layout={rowLayout}>
            {visible.map((recent, index) => (
              <RecentRow
                key={recent.key}
                recent={recent}
                saved={savedIds.has(recent.food.id)}
                rowHeight={suggested ? Math.max(62, Math.min(80, Math.round(height * 0.088))) : undefined}
                divided={!suggested && index > 0}
                destinationPrefix={destinationPrefix}
                purpose={purpose}
                quickAdd={enabled}
                onAdd={add}
                onTakeOut={takeOut}
                onOpen={open}
                onHide={hideFood}
              />
            ))}
          </Label>
        ) : null}
        {foods.length === 0 ? (
          <Animated.View entering={rowEnter} layout={rowLayout}>
            <Empty
              text={
                logs && logs.length > 0
                  ? 'Hidden foods come back when you log them again.'
                  : purpose === 'ingredients'
                    ? 'Search above or scan a barcode. Foods you log show up here.'
                    : 'Search above, scan a barcode or snap a meal. Foods you log show up here.'
              }
            />
          </Animated.View>
        ) : null}
      </View>
    </LayoutAnimationConfig>
  );
  if (!shortlist) return list;
  return (
    <View style={{ flexGrow: 1 }}>
      <View style={{ flexGrow: 1, paddingBottom: 16 }}>
        {foods.length ? (
          <BlancText accessibilityRole="header" variant="headline" size={18} style={{ marginHorizontal: 16, marginTop: 22 }}>
            {suggested?.title}
          </BlancText>
        ) : null}
        {list}
      </View>
      <Library actions={shortlist} count={foods.length} />
    </View>
  );
}

/** One recent food; drawn again only when its own food or quick-add state, or the sheet's purpose, changes. */
const RecentRow = memo(function RecentRow({ recent, rowHeight, saved, divided, destinationPrefix, purpose, quickAdd, onAdd, onTakeOut, onOpen, onHide }: {
  recent: RecentFood;
  rowHeight?: number;
  saved: boolean;
  divided: boolean;
  destinationPrefix: string;
  purpose: 'log' | 'ingredients';
  quickAdd: boolean;
  onAdd: (recent: RecentFood) => void;
  onTakeOut: (recent: RecentFood) => void;
  onOpen: (recent: RecentFood) => void;
  onHide: (recent: RecentFood) => void;
}) {
  const state = useQuickAddRowState(purpose, destinationPrefix, recent.key);
  // A built meal logs again whole; as an ingredient it goes through the review, as on Saved.
  const canQuickAdd = quickAdd && (purpose === 'log' || !decodeMealComposition(recent.food.description));
  // A hold offers the usual amount at once (or, once added, taking it back out), the review, and hiding the food.
  const amount = servingLabel({ servings: recent.servings, food: recent.food });
  const menu: MenuAction[] = [
    ...(canQuickAdd
      ? quickAddMenu({ purpose, state, logTitle: `Log ${amount} now`, onAdd: () => onAdd(recent), onTakeOut: () => onTakeOut(recent) })
      : []),
    { title: 'Review and log', symbol: 'list.bullet.rectangle', run: () => onOpen(recent) },
    ...(purpose === 'log'
      ? [{ title: 'Hide from Recent', subtitle: 'It comes back when you log it again', symbol: 'eye.slash', destructive: true, removes: true, run: () => onHide(recent) }]
      : []),
  ];
  const row = (
    <PickerFoodRow
      compact={Boolean(rowHeight)}
      rowHeight={rowHeight}
      food={recent.food}
      state={state}
      detail={rowHeight ? amount : usualLine(recent, amount, saved)}
      servings={recent.servings}
      onOpen={() => onOpen(recent)}
      onAdd={canQuickAdd ? () => onAdd(recent) : undefined}
      onTakeOut={() => onTakeOut(recent)}
      menu={menu}
    />
  );
  return (
    <Animated.View entering={rowEnter} exiting={rowExit} layout={rowLayout}>
      {divided ? <Hairline /> : null}
      {purpose === 'log' ? (
        <SwipeRow name={recent.food.name} actions={[{ label: 'Hide', destructive: true, onPress: () => onHide(recent) }]}>
          {row}
        </SwipeRow>
      ) : (
        row
      )}
    </Animated.View>
  );
});
