import { View } from 'react-native';

import { speak, useLargeText } from '~/lib/accessibility';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';

export type ActionNoticeAction = {
  title: string;
  accessibilityLabel: string;
  busy?: boolean;
  onPress: () => void;
};

/**
 * One title, one quiet wrapping line and an optional small quiet capsule, laid
 * out as a list row. VoiceOver reads the title and reason as one stop, then
 * the action.
 */
export function ActionNoticeRow({
  title,
  line,
  action,
}: {
  title: string;
  line: string;
  action?: ActionNoticeAction | null;
}) {
  const large = useLargeText();
  return (
    <View
      style={{
        flexDirection: large ? 'column' : 'row',
        alignItems: large ? 'flex-start' : 'center',
        gap: 12,
        minHeight: 60,
        paddingVertical: 10,
        paddingLeft: 18,
        paddingRight: 16,
      }}>
      <View accessible accessibilityLabel={speak(`${title}. ${line}`)} style={{ flex: large ? undefined : 1, minWidth: 0, gap: 1 }}>
        <BlancText variant="bodyStrong">{title}</BlancText>
        <BlancText variant="secondary" tone="graphite">
          {line}
        </BlancText>
      </View>
      {action ? (
        <Capsule
          title={action.title}
          variant="quiet"
          size="small"
          busy={action.busy}
          accessibilityLabel={action.accessibilityLabel}
          onPress={action.onPress}
        />
      ) : null}
    </View>
  );
}
