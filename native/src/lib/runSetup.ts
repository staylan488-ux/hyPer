import { useMemo, useState } from 'react';
import { Alert } from 'react-native';

import { createSimulatedSource, type PositionSource, type useRunTracker } from '@/hooks/useRunTracker';
import { gpsScenarios } from '@/lib/gpsScenarios';
import { NativeRun } from '@/lib/nativeBridge';
import { DEFAULT_AUTO_LAP, DEFAULT_CUSTOM_AUTO_LAP_M, autoLapDistanceM, isAutoLapValid, runLocationBlock, type AutoLapChoice } from '@/lib/runDisplay';
import type { RunMode } from '@/lib/runTracker';
import { isPreviewActive } from '~/platform/previewFlag';

import { useAnnounce } from './accessibility';
import { haptics } from './haptics';

export type RunTracker = ReturnType<typeof useRunTracker>;
export type RunSetup = ReturnType<typeof useRunSetup>;
export type SourceChoice = 'gps' | (typeof gpsScenarios)[number]['id'];
const SIMULATOR_TIME_SCALE = 10;

/** What a run is set up with, and starting it: the same for either layout of the run screen. */
export function useRunSetup(tracker: RunTracker) {
  const preview = isPreviewActive();
  const [mode, setMode] = useState<RunMode>('free');
  const [autoLap, setAutoLap] = useState<AutoLapChoice>(DEFAULT_AUTO_LAP);
  const [customMetres, setCustomMetres] = useState(DEFAULT_CUSTOM_AUTO_LAP_M);
  const [source, setSource] = useState<SourceChoice>(preview ? gpsScenarios[0].id : 'gps');
  const [locationBlocked, setLocationBlocked] = useState<'off' | 'approximate' | null>(null);
  const [starting, setStarting] = useState(false);
  const valid = mode === 'free' || isAutoLapValid(autoLap, customMetres);

  const sourceOptions = useMemo(
    () => [
      { value: 'gps' as SourceChoice, label: 'Real GPS' },
      ...gpsScenarios.map((scenario) => ({ value: scenario.id as SourceChoice, label: `Simulated ${scenario.label.toLowerCase()} (${SIMULATOR_TIME_SCALE}×)` })),
    ],
    [],
  );

  const simulated = (): PositionSource | undefined => {
    const scenario = gpsScenarios.find((candidate) => candidate.id === source);
    return scenario ? createSimulatedSource(scenario.build(), SIMULATOR_TIME_SCALE) : undefined;
  };

  const start = async () => {
    if (tracker.resumable || !valid || starting) return;
    const positions = simulated();
    if (!positions) {
      // Ask for location here, so a refusal shows on this screen with a way
      // to Settings instead of on the live run.
      setStarting(true);
      const permission = await NativeRun.requestPermissions().catch(() => null);
      setStarting(false);
      const blocked = runLocationBlock(permission);
      if (blocked) {
        haptics.error();
        setLocationBlocked(blocked);
        return;
      }
    }
    setLocationBlocked(null);
    tracker.start(mode, mode === 'intervals' ? autoLapDistanceM(autoLap, customMetres) : null, positions);
  };

  const discardInterrupted = () =>
    Alert.alert('Discard the interrupted run?', 'Its distance and splits are deleted.', [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Discard', style: 'destructive', onPress: () => tracker.discard() },
    ]);

  const locationMessage = `Location is ${locationBlocked === 'approximate' ? 'approximate' : 'off'} for hyPer. Allow it, with Precise Location, to track runs.`;
  useAnnounce(locationBlocked && locationMessage);

  return { preview, mode, setMode, autoLap, setAutoLap, customMetres, setCustomMetres, source, setSource, sourceOptions, valid, locationBlocked, locationMessage, starting, start, discardInterrupted };
}
