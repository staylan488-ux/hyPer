import { SymbolView } from 'expo-symbols';
import { Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { RollingText } from '~/components/RollingText';
import { useLargeText } from '~/lib/accessibility';
import { formatWhole } from '~/lib/format';
import { haptics } from '~/lib/haptics';
import { rowEnter, rowLayout } from '~/lib/motion';
import { useBlanc } from '~/theme/blanc';

import { MealPlates } from './MealPlates';
import { useLoggerBusy, useLoggerSaving } from './quickAddStore';

export function MealBuilder({ count, calories, pending, start, review, cancel }: {
  count: number | null;
  calories: number | null;
  pending: boolean;
  start: () => void;
  review: () => void;
  cancel: () => void;
}) {
  const c = useBlanc();
  const large = useLargeText();
  const busy = useLoggerBusy();
  const saving = useLoggerSaving();
  const disabled = busy || saving;
  const open = count !== null;
  const ready = open && count > 0;
  const title = pending ? 'Resume meal' : !open ? 'Build a meal' : !ready ? 'Choose foods' : count + (count === 1 ? ' ingredient' : ' ingredients');
  const detail = pending ? 'Continue where you left off' : !open ? 'Combine foods into one entry' : !ready ? 'Tap + to add ingredients' : calories === null ? 'Nutrition unavailable' : formatWhole(calories) + ' kcal';
  const action = !open ? start : ready ? review : cancel;
  const label = !open ? title : ready ? 'Review meal' : 'Cancel building';
  return (
    <View style={{ marginHorizontal: 16, borderBottomColor: c.track, borderBottomWidth: 0.5 }}>
      <View style={{ flexDirection: 'row', alignItems: 'center', minHeight: 142, gap: 10, paddingVertical: 14, flexWrap: large ? 'wrap' : 'nowrap' }}>
        <Pressable
          disabled={disabled}
          accessibilityRole="button"
          accessibilityLabel={ready ? title + ', ' + detail + '. Review meal' : label}
          accessibilityHint={ready ? undefined : detail}
          onPress={() => { haptics.select(); action(); }}
          style={({ pressed }) => ({
            flexDirection: 'row', alignItems: 'center', gap: open ? 10 : 14, flex: large ? undefined : 1,
            width: large ? '100%' : undefined, minHeight: 90, opacity: pressed || disabled ? 0.64 : 1,
            transform: [{ scale: pressed ? 0.98 : 1 }],
          })}>
          {!large ? <MealPlates open={open} count={count ?? 0} small={open} /> : null}
          <Animated.View key={open ? 'building' : 'idle'} entering={rowEnter} layout={rowLayout} style={{ flex: 1, gap: 5 }}>
            <BlancText variant="headline" size={open ? 18 : 20}>{title}</BlancText>
            {ready && !large
              ? <RollingText variant="secondary" tone="graphite">{detail}</RollingText>
              : <BlancText variant="secondary" size={14} tone="graphite">{detail}</BlancText>}
          </Animated.View>
          {!ready ? <SymbolView name={open ? 'xmark' : 'chevron.right'} size={open ? 17 : 14} weight="medium" tintColor={c.graphite} /> : null}
        </Pressable>
        {ready ? <Animated.View entering={rowEnter}><Capsule title="Review" disabled={disabled} onPress={review} /></Animated.View> : null}
      </View>
    </View>
  );
}
