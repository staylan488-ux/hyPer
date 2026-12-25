import Constants from 'expo-constants';
import { DarkTheme, DefaultTheme, Stack, ThemeProvider, useNavigationContainerRef, type NativeStackNavigationOptions } from 'expo-router';
import * as SplashScreen from 'expo-splash-screen';
import { useEffect, useState } from 'react';
import { AppState } from 'react-native';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import { KeyboardProvider } from 'react-native-keyboard-controller';
import { ReducedMotionConfig, ReduceMotion, useReducedMotion } from 'react-native-reanimated';

import { useAuthStore } from '@/stores/authStore';
import { BrandIntro } from '~/components/BrandIntro';
import { DevLaunchRunner, DevScreenFollower } from '~/components/DevLaunchRunner';
import { adaptive } from '~/lib/adaptive';
import { EditorPage, isEditorPage } from '~/components/EditorPage';
import { GlassDemo } from '~/components/GlassDemo';
import { useGlassPressWave } from '~/components/GlassField';
import { dismissOpenSwipeRow } from '~/components/SwipeRow';
import { useReduceMotionOverride } from '~/lib/accessibility';
import { followAppConfig } from '~/lib/appConfig';
import { useAuthScreen } from '~/lib/auth';
import { introPlayed } from '~/lib/brand';
import { startCrashReporting } from '~/lib/crashReporting';
import { followReminderTaps } from '~/lib/fuelReminder';
import { endFoodAnalysisActivity } from '~/lib/foodAnalysisActivity';
import { canOpenOnCopy, installLaunchCache } from '~/lib/launchCache';
import { backendOf } from '~/lib/launchSnapshot';
import { launchWaiting, takeNativeLaunch, useLaunchActions } from '~/lib/launch';
import { pendingLaunchLink } from '~/lib/launchLink';
import { followEarlyAccess, restoreAppearance } from '~/lib/you';
import { readDevLaunch } from '~/platform/devLaunch';
import { isPreviewActive } from '~/platform/previewFlag';
import { BlancThemeProvider, useBlancTheme } from '~/theme/blanc';

// Crash reports (off without a DSN in the build), before anything else can fail.
startCrashReporting();
// Light or Dark chosen in You applies before anything draws.
restoreAppearance();
// Preview mode: fill the shared stores with the sample account before the
// first screen renders. Lazy-required so production boots never load preview modules.
if (isPreviewActive()) {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  (require('@/preview/previewSeed') as typeof import('@/preview/previewSeed')).maybeSeedPreview();
}
// The phone's copy of the last program, targets and today's food fills the
// screens the moment sign-in is restored; the account load then refreshes it. Never in preview.
installLaunchCache({
  preview: isPreviewActive(),
  backend: backendOf(process.env.EXPO_PUBLIC_SUPABASE_URL),
  build: `${Constants.expoConfig?.version ?? ''}+${Constants.expoConfig?.ios?.buildNumber ?? ''}`,
  // Saved as the app leaves the screen, the app switcher (where it can be closed) included.
  onLeave: (save) => {
    AppState.addEventListener('change', (state) => {
      if (state !== 'active') save();
    });
  },
});
// A press of Snap a meal, Log food or Train that launched the app (lib/launch.ts).
takeNativeLaunch();
// Clear any transient meal-analysis Live Activity left behind by a killed prior process.
endFoodAnalysisActivity();
// A tap on the Fuel reminder, or its Snap a meal button, becomes the same press
// the moment it lands, at launch or later (lib/fuelReminder.ts).
followReminderTaps();
// Otherwise restore the saved session (Keychain) and follow auth changes. One
// that must be refreshed first opens the app on the phone's copy meanwhile.
if (!isPreviewActive()) void useAuthStore.getState().initialize({ canOpenEarly: canOpenOnCopy });
// The server's switches: food analysis on or off, and the oldest build allowed.
followAppConfig();
// The early features (WHOOP, the Mac worker) follow the account's answer.
followEarlyAccess();
// Keep the launch screen up until the intro takes over, or without the intro
// until it is known whether someone is signed in.
void SplashScreen.preventAutoHideAsync().catch(() => {});

type SheetDetents = NativeStackNavigationOptions['sheetAllowedDetents'];

/** A choice asked for over a full-screen page (lib/choices). */
const openedOver = (params: unknown) => Boolean((params as { over?: string } | undefined)?.over);

export default function RootLayout() {
  return (
    <BlancThemeProvider>
      <RootShell />
    </BlancThemeProvider>
  );
}

function RootShell() {
  const { c: p, dark } = useBlancTheme();
  const base = dark ? DarkTheme : DefaultTheme;
  const theme = {
    ...base,
    // Clear: each tab paints its own ground with the molten-glass field over it (TabStack), and
    // every sheet and full-screen page below sets its own ground.
    colors: { ...base.colors, primary: p.ink, background: 'transparent', card: 'transparent', text: p.ink, border: p.hairline },
  };
  const sheet = (detents: SheetDetents, extra?: NativeStackNavigationOptions): NativeStackNavigationOptions => ({
    presentation: 'formSheet',
    sheetAllowedDetents: detents,
    sheetGrabberVisible: true,
    contentStyle: { backgroundColor: p.ground },
    ...extra,
  });
  const screen = useAuthScreen();
  // A workout press sends the warm wave through the glass behind the app.
  useGlassPressWave();
  // Cold launch only, and never under Reduce Motion, a scripted dev check or a launch from a press.
  const reducedMotion = useReducedMotion();
  const editor = (name: string, detents: SheetDetents): NativeStackNavigationOptions => isEditorPage(name)
    ? { presentation: 'card', animation: reducedMotion ? 'fade' : 'default', contentStyle: { backgroundColor: p.ground } }
    : sheet(detents);
  const [introDone, setIntroDone] = useState(() => reducedMotion || introPlayed() || Boolean(readDevLaunch().skipIntro) || launchWaiting());
  // A press from outside the app goes straight to its screen; one that arrives during the intro hurries it.
  const hurryIntro = useLaunchActions(screen, introDone);
  // A widget or card that launched the app opens a screen with no P to land on.
  const [launchedToScreen] = useState(() => pendingLaunchLink() !== null);

  useEffect(() => {
    if (introDone && screen !== 'boot') void SplashScreen.hideAsync().catch(() => {});
  }, [introDone, screen]);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <KeyboardProvider>
      <ThemeProvider value={theme}>
        {/* Signing in or out flips these guards; iOS then leaves the screens
            that are no longer allowed and index sends you to the right one. */}
        <Stack
          screenOptions={{ headerShown: false }}
          screenLayout={({ children, route }) => isEditorPage(route.name) ? <EditorPage over={openedOver(route.params)}>{children}</EditorPage> : children}>
          <Stack.Screen name="index" />
          <Stack.Protected guard={adaptive}>
            <Stack.Screen
              name="choices"
              options={({ route }) => ({
                ...editor('choices', [1]),
                ...(openedOver(route.params) ? { presentation: 'fullScreenModal' } : null),
              })}
            />
          </Stack.Protected>
          <Stack.Protected guard={screen === 'app'}>
            <Stack.Screen name="(tabs)" options={{ contentStyle: { backgroundColor: 'transparent' } }} />
            <Stack.Screen
              name="session-done"
              // The workout's glass is on both pages: it stays put while one fades into the other.
              options={{ presentation: 'fullScreenModal', gestureEnabled: false, animation: adaptive ? 'fade' : 'default', contentStyle: { backgroundColor: p.ground } }}
            />
            {/* A GPS run: set up, then live with no way out but finishing, then save. */}
            <Stack.Screen
              name="run"
              options={{ presentation: 'fullScreenModal', gestureEnabled: false, contentStyle: { backgroundColor: p.ground } }}
            />
            {/* Log food's camera, over the sheet: black and full screen, as iOS's cameras are. */}
            <Stack.Screen
              name="food-camera"
              options={{
                presentation: 'fullScreenModal',
                gestureEnabled: false,
                animation: reducedMotion ? 'fade' : 'default',
                contentStyle: { backgroundColor: '#000000' },
              }}
            />
            <Stack.Screen name="log-food" options={editor('log-food', [1])} />
            <Stack.Screen name="close-gap" options={editor('close-gap', 'fitToContents')} />
            <Stack.Screen name="fuel-month" options={editor('fuel-month', 'fitToContents')} />
            {/* Expanding a partial sheet as the keyboard scrolls an edited set
                moved the set twice, under its own header. */}
            <Stack.Screen name="movement" options={editor('movement', [1])} />
            <Stack.Screen name="rest" options={editor('rest', 'fitToContents')} />
            <Stack.Screen name="warm-up" options={editor('warm-up', 'fitToContents')} />
            <Stack.Screen name="schedule" options={editor('schedule', [1])} />
            <Stack.Screen name="past-set" options={editor('past-set', 'fitToContents')} />
            <Stack.Screen name="activity" options={editor('activity', [1])} />
            {/* The program editor: its own stack (program, then a day) on the root stack. */}
            <Stack.Screen name="program-edit" options={{ presentation: adaptive ? 'card' : 'modal', contentStyle: { backgroundColor: p.ground } }} />
            <Stack.Screen name="program-exercise" options={editor('program-exercise', 'fitToContents')} />
            <Stack.Screen name="program-reorder" options={editor('program-reorder', [0.72, 1])} />
            <Stack.Screen name="log-weight" options={editor('log-weight', 'fitToContents')} />
            <Stack.Screen name="targets-edit" options={editor('targets-edit', [1])} />
            <Stack.Screen name="targets-calculate" options={editor('targets-calculate', [1])} />
            <Stack.Screen name="targets-coach" options={editor('targets-coach', [1])} />
            <Stack.Screen name="saved-meal" options={editor('saved-meal', 'fitToContents')} />
            <Stack.Screen name="swap" options={editor('swap', [1])} />
          </Stack.Protected>
          <Stack.Protected guard={screen === 'sign-in'}>
            <Stack.Screen name="sign-in" options={{ contentStyle: { backgroundColor: p.ground } }} />
          </Stack.Protected>
          {/* A password reset link signed in: the new password comes first. */}
          <Stack.Protected guard={screen === 'new-password'}>
            <Stack.Screen name="new-password" options={{ contentStyle: { backgroundColor: p.ground } }} />
          </Stack.Protected>
          {/* Signed in, but the server says the account isn't approved (invite-only). */}
          <Stack.Protected guard={screen === 'not-approved'}>
            <Stack.Screen name="not-approved" options={{ contentStyle: { backgroundColor: p.ground } }} />
          </Stack.Protected>
          {/* The server no longer allows this build: it asks to be updated, signed in or not. */}
          <Stack.Protected guard={screen === 'update'}>
            <Stack.Screen name="update" options={{ contentStyle: { backgroundColor: p.ground } }} />
          </Stack.Protected>
          <Stack.Protected guard={screen === 'offline'}>
            <Stack.Screen name="offline" options={{ contentStyle: { backgroundColor: p.ground } }} />
          </Stack.Protected>
        </Stack>
        {introDone ? null : (
          <BrandIntro ready={screen !== 'boot'} hurry={hurryIntro} markless={launchedToScreen} onDone={() => setIntroDone(true)} />
        )}
        <ReduceMotionSync />
        <SwipeRowDismissSync />
        {__DEV__ ? <DevLaunchRunner /> : null}
        {__DEV__ ? <DevScreenFollower ready={introDone && screen !== 'boot'} /> : null}
        {__DEV__ ? <GlassDemo /> : null}
      </ThemeProvider>
      </KeyboardProvider>
    </GestureHandlerRootView>
  );
}

/** Closes any open swipe row on navigation so it never takes the first tap on the next screen. */
function SwipeRowDismissSync() {
  const nav = useNavigationContainerRef();
  useEffect(() => nav.addListener('state', () => dismissOpenSwipeRow()), [nav]);
  return null;
}

/**
 * Reanimated reads Reduce Motion once, at launch, and every animation that
 * does not say otherwise follows it. Once the setting changes while the app
 * runs, this holds Reanimated to the new value, so a change applies at once
 * instead of at the next launch.
 */
function ReduceMotionSync() {
  const override = useReduceMotionOverride();
  return override === null ? null : <ReducedMotionConfig mode={override ? ReduceMotion.Always : ReduceMotion.Never} />;
}
