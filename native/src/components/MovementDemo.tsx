import { useEventListener } from 'expo';
import { Image } from 'expo-image';
import { useIsFocused } from 'expo-router';
import { useVideoPlayer, VideoView, type VideoPlayer } from 'expo-video';
import { useEffect, useEffectEvent, useRef, useState, type ComponentRef } from 'react';
import { AppState, StyleSheet, useWindowDimensions, View } from 'react-native';

import { useReduceMotion } from '~/lib/accessibility';
import type { DemoMedia } from '~/lib/demoMedia';

/** The files are 720 × 540, drawn pixel for pixel on a 3x screen. */
const SIZE = { width: 240, height: 180 };

type Ends = {
  /** The rep finished. */
  onEnd: () => void;
  /** Something else took the screen: it goes back to the still, and does not start again on its own. */
  onStop: () => void;
  onFail: () => void;
};

/**
 * One rep of a movement: a still, and over it the movie while it plays. The
 * movie opens and closes on the still's own frame, so neither handover shows,
 * and there is a player only while there is a rep to play.
 */
export function MovementDemo({ media, state, ...ends }: { media: DemoMedia; state: 'still' | 'playing' | 'paused' } & Ends) {
  return (
    // The lines under it say all it shows, so VoiceOver goes from Play to them.
    <View accessible={false} accessibilityElementsHidden pointerEvents="none" style={{ ...SIZE, alignSelf: 'center' }}>
      <Image accessible={false} source={media.still} style={StyleSheet.absoluteFill} contentFit="contain" transition={0} />
      {state === 'still' ? null : <Rep movie={media.movie} paused={state === 'paused'} {...ends} />}
    </View>
  );
}

function prepare(player: VideoPlayer) {
  player.loop = false;
  // Silent, beside whatever is playing: music goes on, and so do the rest timer's sounds.
  player.muted = true;
  player.audioMixingMode = 'mixWithOthers';
  player.showNowPlayingNotification = false;
  player.allowsExternalPlayback = false;
  player.staysActiveInBackground = false;
  player.keepScreenOnWhilePlaying = false;
  player.timeUpdateEventInterval = 0.2;
}

function Rep({ movie, paused, onEnd, onStop, onFail }: { movie: number; paused: boolean } & Ends) {
  const player = useVideoPlayer(movie, prepare);
  const view = useRef<ComponentRef<typeof View>>(null);
  const [drawn, setDrawn] = useState(false);
  const focused = useIsFocused();
  const reduceMotion = useReduceMotion();
  const { height } = useWindowDimensions();

  useEffect(() => {
    if (paused) player.pause();
    else player.play();
  }, [player, paused]);

  useEventListener(player, 'playToEnd', onEnd);
  useEventListener(player, 'statusChange', ({ status }) => {
    if (status === 'error') onFail();
  });
  // Scrolled out of sight.
  useEventListener(player, 'timeUpdate', () => {
    const box = view.current?.getBoundingClientRect();
    if (box && (box.bottom <= 0 || box.top >= height)) onStop();
  });

  const stop = useEffectEvent(onStop);
  // Another screen over it, the phone locked or the app left.
  useEffect(() => {
    if (!focused) stop();
  }, [focused]);
  useEffect(() => {
    const leaving = AppState.addEventListener('change', (next) => {
      if (next !== 'active') stop();
    });
    return () => leaving.remove();
  }, []);
  // Reduce Motion turned on mid-rep. Already on, a rep someone asked for still plays.
  const [reducedAtStart] = useState(reduceMotion);
  useEffect(() => {
    if (reduceMotion && !reducedAtStart) stop();
  }, [reduceMotion, reducedAtStart]);

  return (
    <View ref={view} style={[StyleSheet.absoluteFill, { opacity: drawn ? 1 : 0 }]}>
      <VideoView
        player={player}
        style={StyleSheet.absoluteFill}
        contentFit="contain"
        nativeControls={false}
        allowsPictureInPicture={false}
        allowsVideoFrameAnalysis={false}
        // Until its first frame is up a player is black: the still stays until then.
        onFirstFrameRender={() => setDrawn(true)}
      />
    </View>
  );
}
