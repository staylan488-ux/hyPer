import { router } from 'expo-router';
import { type ReactNode } from 'react';
import { View } from 'react-native';

import { useLargeText } from '~/lib/accessibility';

import { BlancText } from './BlancText';
import { GlassButton } from './GlassButton';

/**
 * A form sheet's top bar: a close button on the left, a centred title (and
 * optional quiet subtitle) in the middle, and a matching 44 pt spacer or
 * trailing control on the right.
 */
export function SheetHeader({
  title,
  subtitle,
  accessibilityLabel,
  onClose = () => router.back(),
  trailing,
}: {
  title: string;
  subtitle?: string | null;
  /** Combines title and subtitle as one VoiceOver header stop when provided. */
  accessibilityLabel?: string;
  onClose?: () => void;
  trailing?: ReactNode;
}) {
  const large = useLargeText();
  const grouped = Boolean(accessibilityLabel);
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16 }}>
      <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={onClose} />
      <View
        style={{ flex: 1, alignItems: 'center' }}
        accessible={grouped || undefined}
        accessibilityRole={grouped ? 'header' : undefined}
        accessibilityLabel={accessibilityLabel}>
        <BlancText
          variant="headline"
          accessibilityRole={grouped ? undefined : 'header'}
          numberOfLines={large ? undefined : 1}
          style={{ textAlign: 'center' }}>
          {title}
        </BlancText>
        {subtitle ? (
          <BlancText variant="footnote" tone="graphite" numberOfLines={large ? undefined : 1} style={large ? { textAlign: 'center' } : undefined}>
            {subtitle}
          </BlancText>
        ) : null}
      </View>
      {trailing ?? <View style={{ width: 44 }} />}
    </View>
  );
}
