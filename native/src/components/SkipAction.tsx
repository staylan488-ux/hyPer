import { Pressable } from 'react-native';

import { speak, useLargeText } from '~/lib/accessibility';
import { skipLabel } from '~/lib/format';
import type { Movement } from '~/lib/session';

import { BlancText } from './BlancText';
import { tap } from './DailyPage';

/**
 * Leaves the movement up now, or what is left of it, for this workout only.
 * Logged sets stay, and the words say what goes: "Skip movement", "Skip last
 * 2 sets". A quiet word in reach on both the set and the rest after it: a
 * machine can be taken, or something hurt, at either.
 */
export function SkipAction({ movement, onSkip, trailing }: {
  movement: Movement;
  onSkip: (movement: Movement) => void;
  /** On the page's trailing edge, in place of beside other quiet words. */
  trailing?: boolean;
}) {
  const large = useLargeText();
  const label = skipLabel(movement.done, movement.sets.length);
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityLabel={speak(movement.done > 0
        ? `${label} of ${movement.name}, keeping ${movement.done} of ${movement.sets.length}`
        : `Skip ${movement.name}`)}
      accessibilityHint="For this workout only. Undo brings it back."
      onPress={() => tap(() => onSkip(movement))}
      style={({ pressed }) => ({
        minHeight: 44, justifyContent: 'center', paddingHorizontal: trailing ? 0 : 10,
        alignItems: trailing && !large ? 'flex-end' : undefined, opacity: pressed ? 0.6 : 1,
      })}>
      <BlancText variant="secondary" tone="graphite">{label}</BlancText>
    </Pressable>
  );
}
