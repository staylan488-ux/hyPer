import type { ReactNode } from 'react';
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
 * the action. `after` (a hairline in a group) shows only with the row.
 */
export function ActionNoticeRow({
  title,
  line,
  action,
  after,
}: {
  title: string;
  line: string;
  action?: ActionNoticeAction | null;
  after?: ReactNode;
}) {
  const large = useLargeText();
  return (
    <View>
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
      {after}
    </View>
  );
}
