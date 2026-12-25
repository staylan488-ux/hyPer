import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import { BlancText } from './BlancText';
import { between, pageInset, TextAction } from './DailyPage';

/**
 * Logged sets that are not on the server, where the page shows no such mark on
 * the set itself: one still saving, or ones whose save failed after the person
 * had moved on from them. Retry saves those without leaving the set they are on.
 */
export function SetSaveNotice({ saving, failed, retry }: { saving: string | null; failed: string[]; retry: () => void }) {
  if (failed.length === 0 && !saving) return null;
  const what = failed.length > 1 ? `${failed.length} sets` : failed[0];
  return (
    <Animated.View entering={FadeIn.duration(180)} style={[pageInset, between, { minHeight: 44 }]}>
      <BlancText variant="secondary" tone={what ? 'live' : 'graphite'} style={{ flexShrink: 1 }}>
        {what ? `${what} not saved` : `Saving ${saving}`}
      </BlancText>
      {what ? <TextAction label="Retry" spoken={`Retry ${what}`} strong onPress={retry} /> : <View />}
    </Animated.View>
  );
}
