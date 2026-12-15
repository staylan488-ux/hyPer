import { Stack } from 'expo-router';
import { useMemo, type ReactNode } from 'react';
import { Animated, View } from 'react-native';
import { useTransitionProgress } from 'react-native-screens';

import { useBlanc } from '~/theme/blanc';

import { GlassField, glassTouchHandlers } from './GlassField';

/** One fixed field behind the stack, following touches on every page. */
export function TabStack() {
  const c = useBlanc();
  return (
    <View style={{ flex: 1, backgroundColor: c.ground }} {...glassTouchHandlers}>
      <GlassField />
      <Stack
        screenLayout={({ children }) => <Page ground={c.ground}>{children}</Page>}
        screenOptions={{
          headerLargeTitleEnabled: true,
          headerLargeTitleShadowVisible: false,
          headerShadowVisible: false,
          headerLargeTitleStyle: { fontWeight: '600', color: c.ink },
          headerTitleStyle: { fontWeight: '600', color: c.ink },
          headerTintColor: c.ink,
          headerBackButtonDisplayMode: 'minimal',
          contentStyle: { backgroundColor: 'transparent' },
        }}
      />
    </View>
  );
}

/**
 * During a native slide or swipe, keep both pages readable side by side.
 * Put the ground behind the moving text, then let the shared glass show
 * through again at rest. A cancelled swipe returns to progress 0.
 */
function Page({ children, ground }: { children: ReactNode; ground: string }) {
  const { progress } = useTransitionProgress();
  const backgroundColor = useMemo(() => {
    // Fade only the alpha. Interpolating from transparent black dims light pages.
    const clear = `${ground}00`;
    return progress.interpolate({
      inputRange: [0, 0.001, 0.99, 1],
      outputRange: [clear, ground, ground, clear],
      extrapolate: 'clamp',
    });
  }, [progress, ground]);
  return <Animated.View style={{ flex: 1, backgroundColor }}>{children}</Animated.View>;
}
