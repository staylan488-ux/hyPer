import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { space } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { GlassButton } from './GlassButton';

export function closeRun() {
  router.dismiss();
}

/**
 * The run's own top bar: Close, and a title. The screen draws it rather than
 * iOS's header, because a modal that shows and hides its header is rebuilt by
 * iOS, which would drop the run in progress.
 */
export function RunTopBar({ title, onClose = closeRun, right }: { title?: string; onClose?: () => void; right?: ReactNode }) {
  const insets = useSafeAreaInsets();
  return (
    <View style={{ flexDirection: 'row', alignItems: 'center', paddingTop: insets.top + 6, paddingHorizontal: space.inset, paddingBottom: 6 }}>
      <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={onClose} />
      {/* Without a title there is no heading for VoiceOver to stop on. */}
      <BlancText variant="headline" accessible={Boolean(title)} accessibilityRole={title ? 'header' : undefined} style={{ flex: 1, textAlign: 'center' }}>
        {title ?? ''}
      </BlancText>
      <View style={{ width: 44 }}>{right}</View>
    </View>
  );
}
