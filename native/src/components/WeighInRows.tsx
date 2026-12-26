import { format } from 'date-fns';
import type { ReactNode } from 'react';
import { Alert, View } from 'react-native';
import Animated from 'react-native-reanimated';

import type { BodyWeightMeasurement } from '@/lib/healthWeights';
import { formatWeight, type WeightUnit } from '@/lib/weightDisplayCore';
import { announce, speak, useLargeText } from '~/lib/accessibility';
import { dayKey } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { rowEnter, rowExit, rowLayout } from '~/lib/motion';
import { deleteWeighIn } from '~/lib/you';

import { BlancText } from './BlancText';
import type { MenuAction } from './HoldMenu';
import { Label } from './Label';
import { Hairline, Row } from './Row';
import { SwipeRow } from './SwipeRow';

/**
 * "Today, 8:00 AM", "Oct 4, 8:00 AM", "Nov 6, 2025, 8:00 AM" before this year,
 * with the app it came from when it wasn't typed here.
 */
export function measuredLabel(entry: BodyWeightMeasurement, todayKey: string): string {
  const date = new Date(entry.measured_at);
  const key = dayKey(date);
  const day = key === todayKey ? 'Today' : format(date, key.slice(0, 4) === todayKey.slice(0, 4) ? 'MMM d' : 'MMM d, yyyy');
  const when = `${day}, ${format(date, 'h:mm a')}`;
  return entry.source === 'manual' ? when : `${when} · ${entry.source_name}`;
}

/**
 * Deletes a typed weigh-in as its row in Recent or All weigh-ins does, with
 * no question first: it leaves at once (the figure moves to the one before),
 * and comes back with an alert if the delete fails.
 */
export function removeWeighIn(entry: BodyWeightMeasurement) {
  void deleteWeighIn(entry).then((deleted) => {
    if (deleted) {
      haptics.success();
      // The reading changes under VoiceOver's focus.
      announce('Weigh-in deleted');
    } else {
      haptics.error();
      Alert.alert('Not deleted', 'Check your connection and try again.');
    }
  });
}

/**
 * Weigh-ins in one card, newest first, one line each as Health's own data
 * lists read: when, in graphite, and the weight at the right in ink, its
 * digits lined up for comparing down the column. At the accessibility text
 * sizes each row stacks the weight over when. A typed one swipes to delete,
 * or holds for the same; Apple Health's stay in Health.
 * `footer` ends the card (Body weight's All weigh-ins row).
 */
export function WeighInRows({
  entries,
  unit,
  todayKey,
  footer,
}: {
  entries: BodyWeightMeasurement[];
  unit: WeightUnit;
  /** Handed down, so "Today" moves on at midnight. */
  todayKey: string;
  footer?: ReactNode;
}) {
  const large = useLargeText();
  return (
    <Label style={{ overflow: 'hidden' }} layout={rowLayout}>
      {entries.map((entry, index) => (
        <Animated.View key={entry.id} entering={rowEnter} exiting={rowExit} layout={rowLayout}>
          {index > 0 ? <Hairline /> : null}
          <WeighInRow entry={entry} todayKey={todayKey} unit={unit} large={large} />
        </Animated.View>
      ))}
      {footer ? (
        <Animated.View layout={rowLayout}>
          {entries.length > 0 ? <Hairline /> : null}
          {footer}
        </Animated.View>
      ) : null}
    </Label>
  );
}

export function WeighInRow({ entry, todayKey, unit, large }: {
  entry: BodyWeightMeasurement;
  todayKey: string;
  unit: WeightUnit;
  large: boolean;
}) {
  const title = `${formatWeight(Number(entry.kilograms), unit)} ${unit}`;
  const when = measuredLabel(entry, todayKey);
  const remove = () => removeWeighIn(entry);
  // A plain tap does nothing. Only a swipe or hold can delete a manual reading.
  const menu: MenuAction[] | undefined = entry.source === 'manual'
    ? [{ title: 'Delete weigh-in', symbol: 'trash', destructive: true, removes: true, run: remove }]
    : undefined;
  const row = large
    ? <Row title={title} detail={when} menu={menu} />
    : <WeighInLine title={title} when={when} menu={menu} />;
  return menu ? (
    <SwipeRow name={title} actions={[{ label: 'Delete', destructive: true, onPress: remove }]}>
      <View>{row}</View>
    </SwipeRow>
  ) : row;
}

/**
 * One weigh-in on one 52 pt line. A typed one is a button (Row speaks it as
 * one stop); one from Apple Health is grouped here, since the weight beside
 * Row's text would otherwise be a second stop.
 */
function WeighInLine({ title, when, menu }: { title: string; when: string; menu?: MenuAction[] }) {
  const label = `${title}, ${when}`;
  const row = (
    <Row
      title={when}
      quiet
      accessibilityLabel={label}
      trailing={
        // The measurement leads the line; its date recedes in graphite.
        <BlancText variant="bodyStrong" style={{ fontVariant: ['tabular-nums'] }}>
          {title}
        </BlancText>
      }
      menu={menu}
    />
  );
  // A typed weigh-in's row speaks for itself with its hold actions; one from Apple Health is grouped here.
  return menu ? row : (
    <View accessible accessibilityLabel={speak(label)}>
      {row}
    </View>
  );
}
