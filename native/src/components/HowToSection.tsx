import { SymbolView, type SFSymbol } from 'expo-symbols';
import { useState } from 'react';
import { View } from 'react-native';
import Animated, { FadeIn } from 'react-native-reanimated';

import type { DemoSlug } from '@/lib/exerciseDemos';
import type { HowTo } from '@/lib/movementHowTo';
import { announce, speak, useLargeText } from '~/lib/accessibility';
import { space, useBlanc } from '~/theme/blanc';

import { BlancText } from './BlancText';
import { Capsule } from './Capsule';
import { DRAWS_LIFTS, LiveLift } from './LiveLift';
import { Section } from './Section';

/** What the lift is doing. It stays wherever it is stopped, and nothing starts again by itself. */
type Phase = 'still' | 'playing' | 'ended' | 'failed';

const CONTROLS: Record<Phase, { title: string; symbol: SFSymbol; spoken: string }> = {
  still: { title: 'Play', symbol: 'play.fill', spoken: 'Play one rep' },
  playing: { title: 'Pause', symbol: 'pause.fill', spoken: 'Pause' },
  ended: { title: 'Replay', symbol: 'arrow.counterclockwise', spoken: 'Replay one rep' },
  failed: { title: 'Retry', symbol: 'arrow.counterclockwise', spoken: 'Try the animation again' },
};

/**
 * "How to do it": the movement's lines and, for the lifts that have one, a
 * rep of it to play and look round. One tap is one rep. Folded, none of it loads.
 */
export function HowToSection({ how, name, demo, fold }: {
  how: HowTo;
  /** The movement as the screen calls it, for VoiceOver. */
  name: string;
  demo: { slug: DemoSlug } | null;
  fold: { open: boolean; toggle: () => void };
}) {
  const [phase, setPhase] = useState<Phase>('still');
  const control = CONTROLS[phase];
  const toggle = () => setPhase(phase === 'playing' ? 'still' : 'playing');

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
        demo && DRAWS_LIFTS && fold.open ? (
          <Capsule
            title={control.title}
            size="small"
            variant="quiet"
            icon={<ControlMark name={control.symbol} />}
            accessibilityLabel={speak(phase === 'playing' ? control.spoken : `${control.spoken}, ${name}`)}
            onPress={toggle}
          />
        ) : undefined
      }
      style={{ marginTop: 14 }}>
      {fold.open ? (
        <Animated.View entering={FadeIn.duration(180)} style={{ marginHorizontal: space.gutter, gap: 10 }}>
          {demo ? (
            <LiveLift
              key={demo.slug}
              slug={demo.slug}
              name={name}
              playing={phase === 'playing'}
              failed={phase === 'failed'}
              onToggle={toggle}
              onEnd={() => setPhase('ended')}
              onStop={() => setPhase('still')}
              onFail={() => {
                setPhase('failed');
                announce('The animation did not play. The steps are below it.');
              }}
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
