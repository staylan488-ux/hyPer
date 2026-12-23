import { Pressable, View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { doneOfPlanned, plannedShare, programWeekLine, usualWeekLine, type MuscleProgressRow } from '@/lib/muscleProgress';
import { speak, useLargeText } from '~/lib/accessibility';
import { useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Disclosure } from './Disclosure';
import { Track } from './Track';

/**
 * A muscle this week: its name, done of planned, and a Track of the planned
 * sets done (ink, never red: past the plan is still done). Open, it shows the
 * program's week with its band word and, when there is one, the usual week as
 * a plain figure with no band and no comparison.
 */
export function MuscleRow({ row, program, usual, open, onToggle }: { row: MuscleProgressRow; program: number | null; usual: number | undefined; open: boolean; onToggle?: () => void }) {
  const c = useBlanc();
  const large = useLargeText();
  const figure = doneOfPlanned(row.done, row.planned);
  const share = plannedShare(row.done, row.planned);
  const details = [program !== null ? programWeekLine(row.muscle, program) : null, usualWeekLine(usual)].filter((line): line is string => Boolean(line));
  const expandable = details.length > 0 && Boolean(onToggle);
  const spoken = [`${row.label}, ${figure}`, ...(open && expandable ? details : [])].join('. ');
  const content = (
    <>
      {/* At the accessibility text sizes the figure wraps under a long name. */}
      <View style={{ flexDirection: 'row', alignItems: 'baseline', gap: 12, ...(large ? { flexWrap: 'wrap', rowGap: 0 } : null) }}>
        {/* The name with a small chevron that turns as the row opens, so the row reads as one that expands. */}
        <View style={{ flexDirection: 'row', alignItems: 'center', gap: 6, ...(large ? { flexShrink: 1 } : { flex: 1 }) }}>
          <BlancText variant="bodyStrong" style={{ flexShrink: 1 }} numberOfLines={large ? undefined : 1}>
            {row.label}
          </BlancText>
          {expandable ? <Disclosure open={open} /> : null}
        </View>
        <BlancText variant="secondary" style={{ fontVariant: ['tabular-nums'] }}>
          {figure}
        </BlancText>
      </View>
      {share !== null ? (
        <View style={{ marginTop: 9 }} importantForAccessibility="no-hide-descendants" accessibilityElementsHidden>
          <Track progress={share} warnOver={false} />
        </View>
      ) : null}
      {open && expandable ? (
        <Animated.View entering={FadeIn.duration(180)} style={{ marginTop: 8, gap: 2 }}>
          {details.map((detail) => (
            <BlancText key={detail} variant="footnote" tone="graphite">
              {detail}
            </BlancText>
          ))}
        </Animated.View>
      ) : null}
    </>
  );
  if (!expandable) {
    return (
      <View
        accessible
        accessibilityLabel={inWords(spoken)}
        style={{ paddingLeft: 18, paddingRight: 16, paddingVertical: 12 }}>
        {content}
      </View>
    );
  }
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ expanded: open }}
      accessibilityLabel={inWords(spoken)}
      onPress={onToggle}
      style={({ pressed }) => ({ paddingLeft: 18, paddingRight: 16, paddingVertical: 12, backgroundColor: pressed ? c.pressed : 'transparent' })}>
      {content}
    </Pressable>
  );
}

/**
 * Shorthand in words for VoiceOver, with the coaching lines' "~2 sets" as
 * "about 2 sets" and "5/8 sets" as "5 of 8 sets".
 */
export function inWords(text: string): string {
  return speak(text.replace(/~(?=\d)/g, 'about ').replace(/(\d)\/(\d)/g, '$1 of $2'));
}
