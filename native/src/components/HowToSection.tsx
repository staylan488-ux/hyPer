import { SymbolView, type SFSymbol } from 'expo-symbols';
import { useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import type { DemoSlug } from '@/lib/exerciseDemos';
import type { HowTo } from '@/lib/movementHowTo';
import { announce, speak, useLargeText } from '~/lib/accessibility';
import { DEMO_MEDIA } from '~/lib/demoMedia';
import { space, useBlanc, useBlancTheme } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { drawsLive, LiveLift } from './LiveLift';
import { MovementDemo } from './MovementDemo';
import { Section } from './Section';

/** What the demo is doing. Every stop but its own end goes back to `still`, and nothing starts again by itself. */
type Phase = 'still' | 'playing' | 'paused' | 'ended' | 'failed';

const CONTROLS: Record<Phase, { title: string; symbol: SFSymbol; spoken: string }> = {
  still: { title: 'Play', symbol: 'play.fill', spoken: 'Play one rep' },
  playing: { title: 'Pause', symbol: 'pause.fill', spoken: 'Pause' },
  paused: { title: 'Resume', symbol: 'play.fill', spoken: 'Resume' },
  ended: { title: 'Replay', symbol: 'arrow.counterclockwise', spoken: 'Replay one rep' },
  failed: { title: 'Retry', symbol: 'arrow.counterclockwise', spoken: 'Try the animation again' },
};

/**
 * "How to do it": the movement's lines and, for the lifts that have one, a
 * rep of it to play. The picture is the rep's first frame until Play is
 * tapped; one tap is one rep. Folded, neither the picture nor the movie loads.
 */
export function HowToSection({ how, name, demo, fold }: {
  how: HowTo;
  /** The movement as the screen calls it, for VoiceOver. */
  name: string;
  demo: { slug: DemoSlug } | null;
  fold: { open: boolean; toggle: () => void };
}) {
  const { dark } = useBlancTheme();
  const [run, setRun] = useState<{ phase: Phase; dark: boolean }>({ phase: 'still', dark });
  // The light and the dark rep are two movies: a change of appearance goes back to the still.
  const phase = run.dark === dark ? run.phase : 'still';
  const setPhase = (next: Phase) => setRun({ phase: next, dark });
  const control = CONTROLS[phase];
  const live = demo !== null && phase !== 'failed' && drawsLive(demo.slug);
  const failed = () => {
    setPhase('failed');
    announce('The animation did not play. The steps are below it.');
  };

  return (
    <Section
      title="How to do it"
      fold={{
        open: fold.open,
        onToggle: () => {
          setPhase('still');
          fold.toggle();
        },
      }}
      accessory={
        demo && fold.open ? (
          <Capsule
            title={control.title}
            size="small"
            variant="quiet"
            icon={<ControlMark name={control.symbol} />}
            accessibilityLabel={speak(phase === 'playing' || phase === 'paused' ? control.spoken : `${control.spoken}, ${name}`)}
            onPress={() => setPhase(phase !== 'playing' ? 'playing' : live ? 'still' : 'paused')}
          />
        ) : undefined
      }
      style={{ marginTop: 14 }}>
      {fold.open ? (
        <Animated.View entering={FadeIn.duration(180)} style={{ marginHorizontal: space.gutter, gap: 10 }}>
          {demo && live ? (
            <LiveLift
              slug={demo.slug}
              name={name}
              playing={phase === 'playing'}
              onToggle={() => setPhase(phase === 'playing' ? 'still' : 'playing')}
              onEnd={() => setPhase('ended')}
              onStop={() => setPhase('still')}
              onFail={failed}
            />
          ) : demo ? (
            <MovementDemo
              media={DEMO_MEDIA[demo.slug][dark ? 'dark' : 'light']}
              state={phase === 'playing' || phase === 'paused' ? phase : 'still'}
              onEnd={() => setPhase('ended')}
              onStop={() => setPhase('still')}
              onFail={failed}
            />
          ) : null}
          <HowLine label="Setup" text={how.setup} />
          <HowLine label="Each rep" text={how.rep} />
          <HowLine label="Why" text={how.why} quiet />
        </Animated.View>
      ) : null}
    </Section>
  );
}

function ControlMark({ name }: { name: SFSymbol }) {
  const c = useBlanc();
  return <SymbolView name={name} size={13} weight="semibold" tintColor={c.ink} />;
}

/**
 * One line of "How to do it": a small mono label beside its words. At the
 * accessibility text sizes the label sits over them. Read as one stop.
 */
function HowLine({ label, text, quiet }: { label: string; text: string; quiet?: boolean }) {
  const large = useLargeText();
  return (
    <View accessible accessibilityLabel={speak(`${label}. ${text}`)} style={large ? { gap: 2 } : { flexDirection: 'row', gap: 12 }}>
      <BlancText variant="meta" tone="graphite" style={large ? undefined : { width: 68, paddingTop: 3 }}>
        {label.toLowerCase()}
      </BlancText>
      <BlancText variant="secondary" tone={quiet ? 'graphite' : 'ink'} style={large ? undefined : { flex: 1 }}>
        {text}
      </BlancText>
    </View>
  );
}
