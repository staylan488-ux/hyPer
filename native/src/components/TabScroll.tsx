import { SymbolView } from 'expo-symbols';
import { createContext, useCallback, useEffect, useRef, useState, type ComponentRef, type ReactNode, type Ref, type RefObject } from 'react';
import { Platform, RefreshControl, ScrollView, Settings, View, type ScrollViewProps } from 'react-native';
import Animated, {
  useAnimatedScrollHandler,
  useAnimatedStyle,
  type SharedValue,
  useSharedValue,
} from 'react-native-reanimated';
import { initialWindowMetrics } from 'react-native-safe-area-context';
import { scheduleOnRN } from 'react-native-worklets';

import { useScreenReader } from '~/lib/accessibility';
import { useBlanc } from '~/theme/blanc';
import { scrollRoomExtra } from '~/lib/scrollRoom';
import { useTabBarExpand, useWorkoutBarShown } from '~/lib/workoutBar';

import { DemoScrollTarget, glassDemoOn } from './GlassDemo';
import { glassStir } from './GlassField';
import { dismissOpenSwipeRow } from './SwipeRow';

export const TabRefreshing = createContext(false);
const PULL_DISTANCE = 84;
const END_SPACE = 48;
// What iOS 26 covers beyond the window's safe area on a tab page, measured
// from scroll offsets on iPhone 17 Pro. The safe-area hooks can't be used:
// inside a tab they report different values depending on which tab is showing.
const NAV_BAR_WITH_LARGE_TITLE = 106;
const TAB_BAR = 49;
const WORKOUT_ACCESSORY = 56;
const windowInsets = initialWindowMetrics?.insets ?? { top: 59, bottom: 34 };
const REST_SCROLL_OFFSET = windowInsets.top + NAV_BAR_WITH_LARGE_TITLE;

/** How far a tab page has scrolled from rest, under a large title. */
export function scrolledFromRest(offsetY: number): number {
  'worklet';
  return offsetY + REST_SCROLL_OFFSET;
}

/** How much of a tab page the tab bar (and the workout bar above it) covers at the foot. */
export function tabBarCover(accessory: boolean): number {
  return windowInsets.bottom + TAB_BAR + (accessory ? WORKOUT_ACCESSORY : 0);
}

// Debug builds log the sizing with the launch argument `-hyperTrace 1`.
const trace = __DEV__ && Settings.get('hyperTrace') === '1';

type TabScrollProps = Omit<ScrollViewProps, 'contentContainerStyle' | 'onScroll'> & {
  /** The page supplies its own title, with no large native title to fold. */
  masthead?: boolean;
  refresh?: { refreshing: boolean; refresh: () => void };
  ref?: Ref<ComponentRef<typeof ScrollView>>;
  onScrollY?: (y: number) => void;
  /** A short page underneath may have no room to scroll the tabs back out. */
  restoreTabsOnExit?: boolean;
  children: ReactNode;
};

function assignRef<T>(target: Ref<T> | undefined, value: T | null) {
  if (typeof target === 'function') target(value);
  else if (target) (target as RefObject<T | null>).current = value;
}

/**
 * Native large titles need room to fold. A page with its own heading scrolls
 * just as far as its content, with no artificial travel on a short day.
 */
export function TabScroll(props: TabScrollProps) {
  if (__DEV__ && glassDemoOn) return <DemoTabScroll {...props} />;
  return <TabScrollBase {...props} />;
}

function DemoTabScroll({ ref, ...props }: TabScrollProps) {
  const own = useRef<ComponentRef<typeof ScrollView> | null>(null);
  const merged = useCallback(
    (node: ComponentRef<typeof ScrollView> | null) => {
      own.current = node;
      assignRef(ref, node);
    },
    [ref],
  );
  return (
    <>
      <TabScrollBase {...props} ref={merged} scrollToOverflowEnabled />
      <DemoScrollTarget targetRef={own} />
    </>
  );
}

// UIRefreshControl reserves a strip above the scroll view until the request
// ends. On a short page iOS 26 can leave that strip open even after a fast
// refresh. Keep the native bounce independent of the request on those pages.
function PullIndicator({ distance }: { distance: SharedValue<number> }) {
  const c = useBlanc();
  const style = useAnimatedStyle(() => {
    const fraction = Math.min(1, distance.get() / PULL_DISTANCE);
    return {
      opacity: fraction * fraction,
      transform: [{ rotate: String(Math.round(-210 * (1 - fraction))) + 'deg' }],
    };
  });
  return (
    <Animated.View pointerEvents="none" accessibilityElementsHidden style={[
      { position: 'absolute', top: -54, alignSelf: 'center' }, style,
    ]}>
      <SymbolView name="arrow.clockwise" size={18} tintColor={c.graphite} />
    </Animated.View>
  );
}

function TabScrollBase({ children, masthead, refresh, onLayout, onScrollY, restoreTabsOnExit, ref, ...props }: TabScrollProps) {
  const screenReader = useScreenReader();
  const pull = useSharedValue(0);
  const inlineRefresh = !!(masthead && refresh && !screenReader && Platform.OS === 'ios');
  const dragged = useRef(false);
  useEffect(() => () => {
    if (restoreTabsOnExit && dragged.current) useTabBarExpand.getState().expand();
  }, [restoreTabsOnExit]);

  // Scrolling stirs the glass behind the page a little (one tracker per scroll view).
  const lastOffset = useSharedValue<{ x: number; y: number } | null>(null);
  const scrollHandler = useAnimatedScrollHandler({
    onScroll: (event) => {
      const { x, y } = event.contentOffset;
      if (inlineRefresh && (y < 0 || pull.get() !== 0)) pull.set(Math.max(0, -y));
      const prev = lastOffset.get();
      if (prev) {
        const dx = x - prev.x;
        const dy = y - prev.y;
        if (dx !== 0 || dy !== 0) scheduleOnRN(glassStir, dx, dy);
      }
      lastOffset.set({ x, y });
      if (onScrollY) onScrollY(y);
    },
  });

  // The workout bar's height counts only while it is showing (it steps aside on Today and Train).
  const accessory = useWorkoutBarShown((state) => state.shown);
  const viewportRef = useRef(0);
  const contentRef = useRef(0);
  const [extra, setExtra] = useState(0);

  const syncExtra = useCallback((withAccessory: boolean) => {
    const next =
      !masthead && Platform.OS === 'ios'
        ? scrollRoomExtra({
            viewport: viewportRef.current,
            content: contentRef.current,
            endSpace: END_SPACE,
            insetTop: REST_SCROLL_OFFSET,
            insetBottom: tabBarCover(withAccessory),
          })
        : 0;
    if (trace) console.log(`[room] viewport=${viewportRef.current} content=${contentRef.current} accessory=${withAccessory} extra=${next}`);
    setExtra((prev) => (prev === next ? prev : next));
  }, [masthead]);

  useEffect(() => {
    syncExtra(accessory);
  }, [accessory, syncExtra]);

  return (
    <Animated.ScrollView
      contentInsetAdjustmentBehavior="automatic"
      scrollEventThrottle={16}
      // No scroll bar: on a page with no cards it reads as a web page's (the large title and the
      // tab bar already answer a scroll). A page that needs one can ask for it.
      showsVerticalScrollIndicator={false}
      {...props}
      // Keep the first row clear of the clock, including when iOS changes
      // its insets after a scroll has collapsed the native tab bar.
      style={masthead ? [{ marginTop: windowInsets.top }, props.style] : props.style}
      ref={ref}
      onScroll={scrollHandler}
      refreshControl={refresh && !inlineRefresh
        ? <RefreshControl refreshing={refresh.refreshing} onRefresh={refresh.refresh} />
        : props.refreshControl}
      onScrollEndDrag={(event) => {
        if (inlineRefresh && refresh && !refresh.refreshing && event.nativeEvent.contentOffset.y <= -PULL_DISTANCE) {
          if (trace) console.log('[room] pull refresh');
          refresh.refresh();
        }
        props.onScrollEndDrag?.(event);
      }}
      // Scrolling closes a row left swiped open, as iOS lists do.
      onScrollBeginDrag={(event) => {
        dragged.current = true;
        dismissOpenSwipeRow();
        props.onScrollBeginDrag?.(event);
      }}
      onLayout={(event) => {
        viewportRef.current = event.nativeEvent.layout.height;
        syncExtra(accessory);
        onLayout?.(event);
      }}
      contentContainerStyle={{ paddingBottom: (masthead ? 12 : END_SPACE) + extra }}>
      <View
        onLayout={(event) => {
          contentRef.current = event.nativeEvent.layout.height;
          syncExtra(accessory);
        }}>
        {inlineRefresh ? <PullIndicator distance={pull} /> : null}
        <TabRefreshing value={inlineRefresh && !!refresh?.refreshing}>{children}</TabRefreshing>
      </View>
    </Animated.ScrollView>
  );
}
