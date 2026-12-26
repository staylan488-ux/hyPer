import { SymbolView } from 'expo-symbols';
import { memo, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { ActivityIndicator, Alert, Linking, Pressable, TextInput, View, type ViewStyle } from 'react-native';
import Animated, { LayoutAnimationConfig } from 'react-native-reanimated';

import { formatMeasurementAmount } from '@/lib/foodUnits';
import { prepareGenericFoods, searchGenericFoods } from '@/lib/genericFoods';
import { keepSearch, readKeptSearch, type SearchCatalog } from '@/lib/keptSearches';
import { decodeMealComposition } from '@/lib/mealComposition';
import { servingLabel } from '@/lib/nutritionLedger';
import { filterSavedMeals, retireSavedMeal } from '@/lib/savedMeals';
import { getSessionUserId } from '@/lib/sessionUser';
import { foodLookupFailure, searchFatSecretFoodsSecure, searchUsdaFoodsSecureStrict, withUsdaPortion, type FoodLookupFailure } from '@/lib/usdaClient';
import { useAuthStore } from '@/stores/authStore';
import type { Food } from '@/types';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { HoldMenu, hasHoldMenu, menuAccessibility, showActionSheet, type MenuAction } from '~/components/HoldMenu';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { closeOpenSwipeRow, SwipeRow, useSwipeActions } from '~/components/SwipeRow';
import { formatWhole } from '~/lib/format';
import { speak, useAnnounce, useLargeText } from '~/lib/accessibility';
import { haptics } from '~/lib/haptics';
import { blockExit, rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { type as typeScale, useBlanc } from '~/theme/blanc';

import { useLoggerActions, useLoggerSavedMeals, useLoggerState, type QuickAddState } from './context';
import { useQuickAddRowState } from './quickAddStore';
import { saveQuickAdd, useQuickAdd } from './useQuickAdd';

export { saveQuickAdd, useQuickAdd };
export type AddState = QuickAddState;

/** What a failed + says: its save did not answer and may have landed (+ retries the same entry), or it was never sent. */
const QUICK_ADD_FAILED = { error: "Couldn't confirm.", unsent: 'Not logged.' } as const;

/** How many USDA portions this session keeps. */
const USDA_CACHE_LIMIT = 50;
/** How many foods a search lists before Show more. */
const SEARCH_FIRST = 8;
/** How many brand results a search lists before Show more. */
const BRANDS_FIRST = 6;
/** Words shorter than this are not sent to FatSecret: too few letters to name a brand. */
const BRANDS_MIN_LETTERS = 3;
/** After FatSecret answers that it is switched off, it is not asked again for this long. */
const BRANDS_OFF_FOR_MS = 10 * 60_000;
let brandsOffUntil = 0;
/** A result with its household portion, by fdc_id, with the result it was read for. */
const usdaPortions = new Map<string, { food: Food; full: Food }>();

/** Keeps the newest entries; a Map lists keys oldest first. */
function remember<V>(cache: Map<string, V>, key: string, value: V) {
  cache.delete(key);
  cache.set(key, value);
  if (cache.size > USDA_CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
}

const signedInUser = () => useAuthStore.getState().user?.id;

/** What this phone keeps for the exact query, so searching it again, even another day, needs no new lookup. */
function keptSearch(catalog: SearchCatalog, query: string): Food[] | null {
  const userId = signedInUser();
  return userId ? readKeptSearch(userId, catalog, query) : null;
}

/** USDA search, from the phone when the same query found foods before. A failed lookup throws. */
async function searchUsda(query: string): Promise<Food[]> {
  const kept = keptSearch('usda', query);
  if (kept) return kept;
  const userId = signedInUser();
  const foods = await searchUsdaFoodsSecureStrict(query);
  if (userId) keepSearch(userId, 'usda', query, foods);
  return foods;
}

/** True while FatSecret is known to be switched off. */
function brandsAreOff(): boolean {
  return Date.now() < brandsOffUntil;
}

/**
 * Packaged and restaurant food for the typed words, from FatSecret. Null when
 * there is none to show because FatSecret is off or did not answer: brand
 * results are an extra under the plain food, so their failure says nothing.
 */
async function searchBrands(query: string): Promise<Food[] | null> {
  if (brandsAreOff()) return null;
  const kept = keptSearch('fatsecret', query);
  if (kept) return kept;
  const userId = signedInUser();
  try {
    const foods = await searchFatSecretFoodsSecure(query);
    if (foods === null) brandsOffUntil = Date.now() + BRANDS_OFF_FOR_MS;
    else if (userId) keepSearch(userId, 'fatsecret', query, foods);
    return foods;
  } catch {
    return null;
  }
}

/** A result with its household portion, read once per food this session. */
async function usdaWithPortion(food: Food): Promise<Food> {
  const key = food.fdc_id;
  const kept = key ? usdaPortions.get(key) : undefined;
  if (kept && JSON.stringify(kept.food) === JSON.stringify(food)) return kept.full;
  const full = await withUsdaPortion(food);
  // Only a portion found is kept: a failed or empty detail read is tried again next time.
  if (key && full !== food) remember(usdaPortions, key, { food, full });
  return full;
}

/**
 * Macros as VoiceOver should say them: "250 calories, protein 20 grams,
 * carbs 30 grams, fat 8 grams" for the "250 kcal · P 20 · C 30 · F 8" on screen.
 */
export function spokenMacros(
  totals: { calories: number; protein: number; carbs: number; fat: number },
  round: (value: number) => number | string = Math.round,
): string {
  return speak(`${round(totals.calories)} kcal · protein ${round(totals.protein)} g · carbs ${round(totals.carbs)} g · fat ${round(totals.fat)} g`);
}

/**
 * A search or filter field in the quiet fill capsule, iOS 26's rounded search
 * field. `style` places it (it sits 16 points in and 12 down by default).
 */
export function SearchField({ value, onChange, placeholder, onSubmit, onFocus, editable, style, trailing }: {
  trailing?: ReactNode;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  onSubmit?: () => void;
  onFocus?: () => void;
  editable?: boolean;
  style?: ViewStyle;
}) {
  const c = useBlanc();
  const large = useLargeText();
  return (
    <View
      style={[
        {
          flexDirection: 'row',
          alignItems: 'center',
          gap: 8,
          // The field's text grows at the accessibility sizes; the capsule grows with it.
          ...(large ? { minHeight: 44, paddingVertical: 8 } : { height: 44 }),
          marginHorizontal: 16,
          marginTop: 12,
          paddingLeft: 14,
          paddingRight: trailing ? 3 : 14,
          borderRadius: 22,
          borderCurve: 'continuous',
          backgroundColor: c.fill,
          opacity: editable === false ? 0.4 : 1,
        },
        style,
      ]}>
      {/* The field is named for VoiceOver; the glyph is only its look. */}
      <SymbolView name="magnifyingglass" size={16} weight="medium" tintColor={c.graphite} accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />
      <TextInput
        selectionColor={c.ink}
        value={value}
        onChangeText={onChange}
        onSubmitEditing={onSubmit}
        onFocus={onFocus}
        editable={editable}
        placeholder={placeholder}
        placeholderTextColor={c.graphite}
        returnKeyType="search"
        clearButtonMode={trailing ? 'never' : 'while-editing'}
        autoCorrect={false}
        accessibilityRole="search"
        accessibilityLabel={placeholder}
        lineBreakModeIOS="tail"
        style={[typeScale.field, { flex: 1, color: c.ink, padding: 0 }]}
      />
      {trailing}
    </View>
  );
}

/**
 * "150 g · 31 g protein": the amount (left out when it is only "1 serving")
 * and its protein, as Fuel's entries write a food. Kcal sits on the right.
 * `composed` says whether it is a built meal when the caller has decoded it.
 */
export function foodLine(food: Food, servings = 1, amount?: string | null, composed?: boolean): string {
  const unit = food.serving_unit?.trim().toLowerCase();
  const measured = Boolean(unit && unit !== 'serving');
  const shown = amount ?? ((composed ?? Boolean(decodeMealComposition(food.description))) ? 'Meal' : measured || servings !== 1 ? servingLabel({ servings, food }) : null);
  const protein = Math.round(food.protein * servings);
  return [shown, protein > 0 ? `${protein} g protein` : null].filter(Boolean).join(' · ');
}

/** One food: tap to review it; the round button logs it at once (one serving unless `servings` says). */
export function FoodRow({ food, compact, rowHeight, selected, state, opening, onOpen, onAdd, onTakeOut, menu, onLongPress, showBasis, detail, composed, servings = 1 }: {
  food: Food;
  state?: AddState;
  compact?: boolean;
  rowHeight?: number;
  selected?: boolean;
  /** A built meal, when the list has already decoded it. */
  composed?: boolean;
  /** The quiet line in place of the food's amount and protein. */
  detail?: string;
  /** What + logs, in servings of the food, for the line once it is added. */
  servings?: number;
  /** Tapped and loading its review: the round button spins meanwhile. */
  opening?: boolean;
  /** Search results: say what one serving is, since + logs exactly that. */
  showBasis?: boolean;
  onOpen: () => void;
  onAdd?: () => void;
  /** The tick's tap once it is added: takes that entry back out. */
  onTakeOut?: () => void;
  /** What a hold offers, as iOS's context menu. */
  menu?: MenuAction[];
  onLongPress?: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  // VoiceOver offers the hold menu's items (or the long-press action) and
  // the swipe actions the menu does not cover as the row's own.
  const held = menu && menu.length > 0 ? menuAccessibility(menu) : null;
  const heldLabels = new Set(held ? ['More', ...held.actions.map((action) => action.label)] : []);
  const swipe = (useSwipeActions() ?? []).filter((action) => !heldLabels.has(action.label));
  const actions = [
    ...(held ? held.actions : onLongPress ? [{ name: 'longpress', label: 'More actions' }] : []),
    ...swipe.map((action) => ({ name: `swipe:${action.label}`, label: action.label })),
  ];
  const longPress = held ? (hasHoldMenu ? undefined : () => showActionSheet(food.name, menu ?? [])) : onLongPress;
  const kcal = formatWhole(food.calories * servings);
  // The highlight takes the whole row, the round button's end too, as an iOS cell's does.
  const [pressed, setPressed] = useState(false);
  // A failed quick add may still have landed, so the row says only what is
  // known; its retry reuses the same entry id, so it can't log twice.
  const failure = state === 'error' || state === 'unsent' ? QUICK_ADD_FAILED[state] : null;
  const line = failure
    ? `${failure} Tap + to try again.`
    : selected ? servingLabel({ servings, food })
    : state === 'done'
      ? 'Added'
      : detail
        ? detail
        : foodLine(food, servings, showBasis ? food.serving_label ?? `${formatMeasurementAmount(food.serving_size || 100)} ${food.serving_unit || 'g'}` : null, composed);
  // The same line in words: "150 g · 31 g protein" as "150 grams, 31 grams protein", "+" as Add.
  const spokenLine = failure ? `${failure} Use Add to try again.` : speak(line);
  const row = (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingRight: 16, backgroundColor: pressed ? c.pressed : 'transparent' }}>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={[food.name, spokenLine, speak(`${kcal} kcal`)].filter(Boolean).join(', ')}
        accessibilityActions={actions.length > 0 ? actions : undefined}
        onAccessibilityAction={(event) => {
          const name = event.nativeEvent.actionName;
          if (held?.run(name)) return;
          if (name === 'longpress') onLongPress?.();
          else swipe.find((action) => `swipe:${action.label}` === name)?.onPress();
        }}
        onPressIn={() => setPressed(true)}
        onPressOut={() => setPressed(false)}
        onPress={() => {
          // a tap while another row stands open only closes that row, as in Mail
          if (closeOpenSwipeRow()) return;
          haptics.tap();
          onOpen();
        }}
        onLongPress={
          longPress
            ? () => {
                if (closeOpenSwipeRow()) return;
                haptics.select();
                longPress();
              }
            : undefined
        }
        style={{
          flex: 1,
          minWidth: 0,
          flexDirection: 'row',
          alignItems: 'center',
          gap: 12,
          minHeight: rowHeight ?? 60,
          paddingVertical: 10,
          paddingLeft: 18,
          // with no round button the row keeps its 32 points, so kcal stays in its column
          paddingRight: onAdd || opening ? 12 : 44,
        }}>
        {/* At the accessibility sizes the lines wrap and the kcal goes under them instead of squeezing them. */}
        <View style={{ flex: 1, minWidth: 0 }}>
          <BlancText variant="bodyStrong" weight={compact ? '400' : undefined} numberOfLines={large ? undefined : compact ? 2 : 1}>
            {food.name}
          </BlancText>
          {line ? (
            <BlancText variant="secondary" tone={failure ? 'live' : 'graphite'} size={compact ? 14 : undefined} style={{ marginTop: compact ? 4 : 1 }} numberOfLines={large || failure ? undefined : 1}>
              {line}
            </BlancText>
          ) : null}
          {large && !compact ? (
            <BlancText variant="secondary" tone="graphite" style={{ marginTop: 1, fontVariant: ['tabular-nums'] }}>
              {`${kcal} kcal`}
            </BlancText>
          ) : null}
        </View>
        {/* On the food name's line, as Fuel's day list sets it. */}
        {large || compact ? null : (
          <BlancText variant="secondary" tone="graphite" style={[{ fontVariant: ['tabular-nums'] }, line ? { alignSelf: 'flex-start', marginTop: 2 } : null]}>
            {kcal}
          </BlancText>
        )}
      </Pressable>
      {onAdd || opening ? (
        <RoundButton
          symbol={selected || state === 'done' ? 'checkmark' : 'plus'}
          label={selected ? `Remove ${food.name} from meal` : opening ? `Opening ${food.name}` : state === 'done' ? `${food.name} added. Take it out` : `Add ${food.name}`}
          busy={state === 'saving' || opening}
          done={selected || state === 'done'}
          onPress={() => (selected || state === 'done' ? onTakeOut?.() : onAdd?.())}
        />
      ) : null}
    </View>
  );
  return held && hasHoldMenu ? (
    <HoldMenu actions={menu ?? []}>
      {row}
    </HoldMenu>
  ) : (
    row
  );
}

// The same choice follows a food between suggestions, Recent, Saved and
// Search. A checked ingredient only touches the draft, never the diary.
export function PickerFoodRow(props: ComponentProps<typeof FoodRow>) {
  const { selection } = useLoggerState();
  const item = selection?.byFood.get(props.food.id);
  if (!selection || !item || !props.onAdd) return <FoodRow {...props} />;
  const remove = () => selection.remove(item.id);
  return (
    <FoodRow
      {...props}
      selected
      servings={item.servings}
      onTakeOut={remove}
      menu={[{ title: 'Remove from meal', symbol: 'minus.circle', run: remove }]}
    />
  );
}

/** A quiet disc with an ink mark; the food just logged gets the ink disc and its tick. */
function RoundButton({ symbol, label, busy, done, onPress }: {
  symbol: 'plus' | 'checkmark';
  label: string;
  busy?: boolean;
  /** Already logged: the ink tick, and a tap on it takes the entry back out (it never logs twice). */
  done?: boolean;
  onPress: () => void;
}) {
  const c = useBlanc();
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={label}
      disabled={busy}
      accessibilityState={{ disabled: Boolean(busy), busy: Boolean(busy) }}
      // a 32-point disc, 44 points to touch
      hitSlop={6}
      onPress={() => {
        haptics.tap();
        onPress();
      }}
      style={({ pressed }) => ({
        width: 32,
        height: 32,
        borderRadius: 16,
        alignItems: 'center',
        justifyContent: 'center',
        backgroundColor: done ? c.capsule : c.fill,
        opacity: pressed ? 0.6 : 1,
        transform: [{ scale: pressed ? 0.92 : 1 }],
      })}>
      {busy ? (
        <ActivityIndicator size="small" color={c.ink} />
      ) : (
        <SymbolView name={symbol} size={14} weight="bold" tintColor={done ? c.onCapsule : c.ink} />
      )}
    </Pressable>
  );
}

/**
 * The hold menu's quick add (VoiceOver offers it too), saying what it does
 * now: log the food, or take back out the entry its tick stands for. None
 * while either runs, as the round button is busy then.
 */
export function quickAddMenu({ purpose, state, logTitle, onAdd, onTakeOut }: {
  purpose: 'log' | 'ingredients';
  state?: AddState;
  logTitle: string;
  onAdd: () => void;
  onTakeOut: () => void;
}): MenuAction[] {
  if (purpose === 'ingredients') return [{ title: 'Add as ingredient', symbol: 'plus.circle', run: onAdd }];
  if (state === 'saving') return [];
  if (state === 'done') return [{ title: 'Take it out', symbol: 'minus.circle', destructive: true, run: onTakeOut }];
  return [{ title: logTitle, symbol: 'plus.circle', run: onAdd }];
}

/**
 * Saved meals: review, quick add; each meal swipes (or holds) for Edit and
 * Delete, which VoiceOver offers as the row's own actions. A new saved meal is
 * the sheet's row under the list, as Build a meal is under Recent.
 */
export function SavedTab({ onEditSavedMeal }: { onEditSavedMeal: (meal: Food) => void }) {
  const { chooseFood, composeMeal, reloadSavedMeals } = useLoggerActions();
  const { purpose } = useLoggerState();
  const meals = useLoggerSavedMeals();
  const { add: quickAdd, takeOut: quickTakeOut, destinationPrefix, enabled } = useQuickAdd();

  const open = useCallback(
    (meal: Food) => {
      if (purpose === 'log' && decodeMealComposition(meal.description)) composeMeal(meal);
      else chooseFood(meal);
    },
    [purpose, composeMeal, chooseFood],
  );
  const add = useCallback((meal: Food) => void quickAdd(meal.id, meal), [quickAdd]);
  const takeOut = useCallback((meal: Food) => void quickTakeOut(meal.id), [quickTakeOut]);

  // A deleted meal slides away at once (no question, as a swipe in Mail; past
  // logs keep it) and comes back if retiring it fails.
  const [hidden, setHidden] = useState<Set<string>>(new Set());
  const remove = useCallback(
    (meal: Food) => {
      void (async () => {
        setHidden((current) => new Set(current).add(meal.id));
        const userId = await getSessionUserId();
        const { error } = userId
          ? await retireSavedMeal(userId, meal.id).catch((failure: unknown) => ({ error: failure }))
          : { error: new Error('signed out') };
        if (error) {
          haptics.error();
          setHidden((current) => {
            const next = new Set(current);
            next.delete(meal.id);
            return next;
          });
          Alert.alert('Not deleted', userId ? 'Check your connection and try again.' : 'Please sign in again to delete saved meals.');
          return;
        }
        haptics.success();
        await reloadSavedMeals();
      })();
    },
    [reloadSavedMeals],
  );

  // The sheet's Search foods field finds saved meals as well, so this list has no filter of its own.
  const visible = (meals ?? []).filter((meal) => !hidden.has(meal.id));
  const rows = visible.map((meal, index) => (
    <SavedRow
      key={meal.id}
      meal={meal}
      divided={index > 0}
      destinationPrefix={destinationPrefix}
      purpose={purpose}
      quickAdd={enabled}
      onOpen={open}
      onAdd={add}
      onTakeOut={takeOut}
      onEdit={onEditSavedMeal}
      onRemove={remove}
    />
  ));

  // Leaving the tab drops the list at once; only a deleted meal slides away.
  return (
    <LayoutAnimationConfig skipEntering skipExiting>
      <View>
        {visible.length > 0 ? (
          // 14 points down, where Recent's card starts.
          <Label style={{ marginTop: 14, overflow: 'hidden' }} entering={rowEnter} exiting={blockExit} layout={rowLayout}>
            {rows}
          </Label>
        ) : null}
        {meals === null ? <ActivityIndicator style={{ marginTop: 32 }} /> : null}
        {meals !== null && visible.length === 0 ? (
          <Animated.View entering={rowEnter} layout={rowLayout}>
            <Empty text="No saved meals yet." />
          </Animated.View>
        ) : null}
      </View>
    </LayoutAnimationConfig>
  );
}

/** One saved meal; drawn again only when its own meal or quick-add state changes. */
const SavedRow = memo(function SavedRow({ meal, divided, destinationPrefix, purpose, quickAdd, onOpen, onAdd, onTakeOut, onEdit, onRemove }: {
  meal: Food;
  divided: boolean;
  destinationPrefix: string;
  purpose: 'log' | 'ingredients';
  quickAdd: boolean;
  onOpen: (meal: Food) => void;
  onAdd: (meal: Food) => void;
  onTakeOut: (meal: Food) => void;
  onEdit: (meal: Food) => void;
  onRemove: (meal: Food) => void;
}) {
  const state = useQuickAddRowState(purpose, destinationPrefix, meal.id);
  // Decoded once for the quick add, the menu and the row's line.
  const composed = Boolean(decodeMealComposition(meal.description));
  const canQuickAdd = quickAdd && !composed;
  const menu: MenuAction[] = [
    ...(canQuickAdd
      ? quickAddMenu({ purpose, state, logTitle: 'Log one serving now', onAdd: () => onAdd(meal), onTakeOut: () => onTakeOut(meal) })
      : []),
    { title: 'Review and log', symbol: 'list.bullet.rectangle', run: () => onOpen(meal) },
    ...(purpose === 'log'
      ? [
          { title: 'Edit saved meal', symbol: 'pencil', run: () => onEdit(meal) },
          { title: 'Delete', subtitle: 'Past logged entries stay', symbol: 'trash', destructive: true, removes: true, run: () => onRemove(meal) },
        ]
      : []),
  ];
  const row = (
    <PickerFoodRow
      food={meal}
      composed={composed}
      state={state}
      onOpen={() => onOpen(meal)}
      onAdd={canQuickAdd ? () => onAdd(meal) : undefined}
      onTakeOut={() => onTakeOut(meal)}
      menu={menu}
    />
  );
  return (
    <Animated.View entering={rowEnter} exiting={rowExit} layout={rowLayout}>
      {divided ? <Hairline /> : null}
      {purpose === 'log' ? (
        <SwipeRow
          name={meal.name}
          actions={[
            { label: 'Edit', onPress: () => onEdit(meal) },
            { label: 'Delete', destructive: true, onPress: () => onRemove(meal) },
          ]}>
          {row}
        </SwipeRow>
      ) : (
        row
      )}
    </Animated.View>
  );
});

/**
 * What a failed search says. Only a request that got no answer blames the
 * connection: when hyPer answered and the lookup behind it failed, the phone's
 * connection is fine and saying otherwise sends the person the wrong way.
 */
const SEARCH_FAILURES: Record<FoodLookupFailure, string> = {
  offline: 'The search failed. Check your connection.',
  unavailable: 'The food database didn’t answer. Try again.',
  limited: 'Too many searches for now. Try again in a minute.',
};

/**
 * USDA search results for the words in Log food's Search foods field (two
 * letters or more), with Retry on failure. The sheet owns the field and its
 * words, so they outlast a food's review and an ingredient added.
 */
export function SearchTab({ query }: { query: string }) {
  const { beginRead, chooseFood, composeMeal, enterManually } = useLoggerActions();
  const { purpose } = useLoggerState();
  const savedMeals = useLoggerSavedMeals();
  // USDA's last answer, with the words it answers (no foods: the search failed, and why).
  const [found, setFound] = useState<{ query: string; foods: Food[] | null; failure?: FoodLookupFailure } | null>(null);
  const [attempt, setAttempt] = useState(0);
  const [opening, setOpening] = useState<string | null>(null);
  const pendingPortion = useRef(0);
  const { add: quickAdd, takeOut: quickTakeOut, destinationPrefix, enabled } = useQuickAdd();
  const trimmed = query.trim();
  // A late portion must never reopen Search or replace a newer choice.
  useLayoutEffect(() => {
    setOpening(null);
    return () => { pendingPortion.current += 1; };
  }, [trimmed]);
  // The app's own list of USDA's generic foods answers as each letter is typed,
  // the plain food first and each with its everyday serving (@/lib/genericFoods).
  // USDA's live search, below, is asked only for words the list has nothing for.
  const local = useMemo(() => searchGenericFoods(trimmed), [trimmed]);
  const listed = local.length > 0;
  // Reading the list takes a moment, once: on the first letter, before the second starts a search.
  useEffect(() => {
    if (trimmed.length === 1) prepareGenericFoods();
  }, [trimmed]);
  // The first few show, and the rest once Show more is pressed for these words.
  const [more, setMore] = useState<string | null>(null);
  // A result's portion read claims the sheet until the review opens, so Snap a
  // meal can't hide that review behind the camera. Closing meanwhile loses
  // nothing, so it is not held (beginRead, not beginBusy).
  useEffect(() => {
    if (!opening) return;
    return beginRead();
  }, [opening, beginRead]);
  // Only an answer to the words in the field shows. Once they change, the
  // last words' results give way to the spinner, so no row on screen (or its +)
  // belongs to other words.
  const answer: typeof found = listed
    ? { query: trimmed, foods: more === trimmed ? local : local.slice(0, SEARCH_FIRST) }
    : trimmed.length >= 2 && found?.query === trimmed ? found : null;
  const results = answer?.foods ?? null;
  // Packaged and restaurant food, from FatSecret, under the plain food. Its
  // answer is for the words it was asked with; no foods means none to show
  // (FatSecret is off or did not answer), which is said nowhere.
  const [brandsFound, setBrandsFound] = useState<{ query: string; foods: Food[] | null } | null>(null);
  // Once FatSecret has said it is off, this sheet asks no more and waits for nothing.
  const [brandsOff, setBrandsOff] = useState(brandsAreOff);
  const brandsWanted = !brandsOff && trimmed.length >= BRANDS_MIN_LETTERS;
  const brandAnswer = brandsWanted && brandsFound?.query === trimmed ? brandsFound : null;
  const brandsPending = brandsWanted && brandAnswer === null;
  const allBrands = brandAnswer?.foods ?? [];
  const brands = more === trimmed ? allBrands : allBrands.slice(0, BRANDS_FIRST);
  // Brand results are an answer too: USDA's failure is only said when there are none.
  const failure = answer !== null && answer.foods === null && !brandsPending && allBrands.length === 0 ? SEARCH_FAILURES[answer.failure ?? 'offline'] : null;
  const searching = trimmed.length >= 2 && answer === null;
  const count = (results?.length ?? 0) + brands.length;
  // Nothing anywhere, once every search asked has answered.
  const nothing = results !== null && count === 0 && !brandsPending;
  const nothingText = brandAnswer?.foods ? 'No matches.' : 'No USDA matches.';
  // Results land a moment after typing stops: VoiceOver says how many.
  useAnnounce(
    failure ??
      (nothing
        ? nothingText
        : count > 0 && !brandsPending && !searching
          ? `${count} result${count === 1 ? '' : 's'}`
          : null),
  );

  const [shortQuery, setShortQuery] = useState<string | null>(null);
  useEffect(() => {
    if (trimmed.length !== 1) return;
    const timer = setTimeout(() => setShortQuery(trimmed), 450);
    return () => clearTimeout(timer);
  }, [trimmed]);

  useEffect(() => {
    if (trimmed.length < 2 || listed) return;
    let current = true;
    const ask = () => {
      searchUsda(trimmed)
        .then((foods) => {
          if (current) setFound({ query: trimmed, foods });
        })
        .catch((error: unknown) => {
          if (current) setFound({ query: trimmed, foods: null, failure: foodLookupFailure(error) });
        });
    };
    // Kept foods show with the kept brands below them, so none slide in above a row being tapped.
    const timer = keptSearch('usda', trimmed) ? (ask(), undefined) : setTimeout(ask, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmed, attempt, listed]);

  useEffect(() => {
    if (brandsOff || trimmed.length < BRANDS_MIN_LETTERS) return;
    let current = true;
    const ask = () => {
      void searchBrands(trimmed).then((foods) => {
        if (!current) return;
        if (foods === null && brandsAreOff()) setBrandsOff(true);
        setBrandsFound({ query: trimmed, foods });
      });
    };
    // Words answered before need no pause for typing to stop.
    const timer = keptSearch('fatsecret', trimmed) ? (ask(), undefined) : setTimeout(ask, 350);
    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmed, attempt, brandsOff]);

  // Your own saved meals that match come first, found as you type; USDA's follow.
  const saved = trimmed.length >= 2 ? filterSavedMeals(savedMeals ?? [], trimmed) : [];
  const openSaved = useCallback(
    (meal: Food) => {
      pendingPortion.current += 1;
      setOpening(null);
      if (purpose === 'log' && decodeMealComposition(meal.description)) composeMeal(meal);
      else chooseFood(meal);
    },
    [purpose, composeMeal, chooseFood],
  );

  const open = useCallback(
    async (food: Food) => {
      if (opening) return;
      // A food from the app's list, or a brand result, carries its serving already: nothing to read first.
      if (listed || food.source === 'fatsecret') {
        chooseFood(food);
        return;
      }
      const request = ++pendingPortion.current;
      setOpening(food.fdc_id || food.id);
      // without its portion, the food opens as listed
      const full = await usdaWithPortion(food).catch(() => food);
      if (request !== pendingPortion.current) return;
      chooseFood(full);
      setOpening(null);
    },
    [opening, listed, chooseFood],
  );
  const add = useCallback((key: string, food: Food) => void quickAdd(key, food), [quickAdd]);
  const takeOut = useCallback((key: string) => void quickTakeOut(key), [quickTakeOut]);

  // Named only while more than one kind shows, so a list of one kind carries no heading.
  const foodsShown = Boolean(results && results.length > 0);
  const both = Number(saved.length > 0) + Number(foodsShown) + Number(brands.length > 0) > 1;
  const canShowMore = more !== trimmed && ((listed && local.length > SEARCH_FIRST) || allBrands.length > BRANDS_FIRST);
  return (
    <View>
      {saved.length > 0 ? (
        <>
          {both ? <GroupCaption>Saved</GroupCaption> : null}
          <Label style={{ marginTop: 6, overflow: 'hidden' }}>
            {saved.map((meal, index) => (
              <SearchSavedRow
                key={meal.id}
                meal={meal}
                divided={index > 0}
                purpose={purpose}
                destinationPrefix={destinationPrefix}
                quickAdd={enabled}
                onOpen={openSaved}
                onAdd={add}
                onTakeOut={takeOut}
              />
            ))}
          </Label>
        </>
      ) : null}
      {both && foodsShown ? <GroupCaption>Foods</GroupCaption> : null}
      {results && results.length > 0 ? (
        // 14 points under the field, past the sheet header's own 8.
        <Label style={{ marginTop: 6, overflow: 'hidden' }}>
          {results.map((food, index) => {
            const key = food.fdc_id || food.id;
            return (
              <SearchRow
                key={key}
                food={food}
                rowKey={key}
                divided={index > 0}
                purpose={purpose}
                destinationPrefix={destinationPrefix}
                opening={opening === key}
                dimmed={Boolean(opening) && opening !== key}
                quickAdd={enabled}
                onOpen={open}
                onAdd={add}
                onTakeOut={takeOut}
              />
            );
          })}
        </Label>
      ) : null}
      {brands.length > 0 ? (
        <>
          {both ? <GroupCaption>Brands</GroupCaption> : null}
          <Label style={{ marginTop: 6, overflow: 'hidden' }}>
            {brands.map((food, index) => (
              <SearchRow
                key={food.id}
                food={food}
                rowKey={food.id}
                divided={index > 0}
                purpose={purpose}
                destinationPrefix={destinationPrefix}
                opening={false}
                dimmed={Boolean(opening)}
                quickAdd={enabled}
                onOpen={open}
                onAdd={add}
                onTakeOut={takeOut}
              />
            ))}
          </Label>
          {/* FatSecret's credit, where its results show (docs/fatsecret.md). */}
          <BlancText
            variant="footnote"
            tone="graphite"
            accessibilityRole="link"
            onPress={() => void Linking.openURL('https://platform.fatsecret.com')}
            style={{ marginTop: 8, marginHorizontal: 20 }}>
            Powered by fatsecret Platform API
          </BlancText>
        </>
      ) : null}
      {canShowMore ? (
        <Capsule title="Show more" variant="quiet" onPress={() => setMore(trimmed)} style={{ alignSelf: 'center', marginTop: 14 }} />
      ) : null}
      {searching || (brandsPending && count === 0 && saved.length === 0) ? <ActivityIndicator style={{ marginTop: 32 }} /> : null}
      {trimmed.length === 1 && shortQuery === trimmed ? <Empty text="Type at least 2 characters." /> : null}
      {nothing && saved.length === 0 ? (
        <>
          <Empty text={nothingText} />
          {/* Not a dead end: the food can still go in by hand, with its name already typed. */}
          {purpose === 'log' && enterManually ? (
            <Capsule title="Enter it manually" variant="quiet" onPress={() => enterManually(trimmed)} style={{ alignSelf: 'center', marginTop: 14 }} />
          ) : null}
        </>
      ) : null}
      {failure ? (
        <View style={{ alignItems: 'center', gap: 14, marginTop: 32 }}>
          <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', marginHorizontal: 20 }}>
            {failure}
          </BlancText>
          <View style={{ flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: 10 }}>
            <Capsule
              title="Retry"
              variant="quiet"
              onPress={() => {
                // the spinner, not the failure, while it tries again
                setFound(null);
                setAttempt((value) => value + 1);
              }}
            />
            {/* Whatever stopped the search, typing it in is the way on. */}
            {purpose === 'log' && enterManually ? (
              <Capsule title="Enter it manually" variant="quiet" onPress={() => enterManually(trimmed)} />
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

/** The small heading over saved matches and USDA's, in the sheet's column-label style. */
function GroupCaption({ children }: { children: string }) {
  return (
    <BlancText variant="footnote" tone="graphite" accessibilityRole="header" style={{ marginTop: 14, marginHorizontal: 20 }}>
      {children}
    </BlancText>
  );
}

/** One saved meal match inside Search; subscribes only to its own quick-add state. */
const SearchSavedRow = memo(function SearchSavedRow({ meal, divided, purpose, destinationPrefix, quickAdd, onOpen, onAdd, onTakeOut }: {
  meal: Food;
  divided: boolean;
  purpose: 'log' | 'ingredients';
  destinationPrefix: string;
  quickAdd: boolean;
  onOpen: (meal: Food) => void;
  onAdd: (key: string, food: Food) => void;
  onTakeOut: (key: string) => void;
}) {
  const state = useQuickAddRowState(purpose, destinationPrefix, meal.id);
  const composed = Boolean(decodeMealComposition(meal.description));
  return (
    <View>
      {divided ? <Hairline /> : null}
      <PickerFoodRow
        food={meal}
        composed={composed}
        state={state}
        onOpen={() => onOpen(meal)}
        onAdd={quickAdd && !composed ? () => onAdd(meal.id, meal) : undefined}
        onTakeOut={() => onTakeOut(meal.id)}
      />
    </View>
  );
});

/** One USDA or brand result; drawn again only when its own quick-add state changes or another opens. */
const SearchRow = memo(function SearchRow({ food, rowKey, divided, purpose, destinationPrefix, opening, dimmed, quickAdd, onOpen, onAdd, onTakeOut }: {
  food: Food;
  rowKey: string;
  divided: boolean;
  purpose: 'log' | 'ingredients';
  destinationPrefix: string;
  opening: boolean;
  /** Another result is opening. */
  dimmed: boolean;
  quickAdd: boolean;
  onOpen: (food: Food) => Promise<void>;
  onAdd: (key: string, food: Food) => void;
  onTakeOut: (key: string) => void;
}) {
  const state = useQuickAddRowState(purpose, destinationPrefix, rowKey);
  return (
    <View style={{ opacity: dimmed ? 0.5 : 1 }}>
      {divided ? <Hairline /> : null}
      <PickerFoodRow
        food={food}
        state={state}
        opening={opening}
        showBasis
        onOpen={() => void onOpen(food)}
        onAdd={quickAdd ? () => onAdd(rowKey, food) : undefined}
        onTakeOut={() => onTakeOut(rowKey)}
      />
    </View>
  );
});

export function Empty({ text }: { text: string }) {
  return (
    <BlancText variant="secondary" tone="graphite" style={{ textAlign: 'center', marginTop: 32, marginHorizontal: 32 }}>
      {text}
    </BlancText>
  );
}
