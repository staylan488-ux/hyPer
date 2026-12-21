import { Button, Host, Image, Menu, type ButtonProps } from '@expo/ui/swift-ui';
import { accessibilityHidden, accessibilityLabel, contentShape, font, frame, shapes, tint } from '@expo/ui/swift-ui/modifiers';
import { router } from 'expo-router';
import { Keyboard, Pressable, View } from 'react-native';

import type { RestTimerSession } from '@/lib/restTimer';
import { useLargeText } from '~/lib/accessibility';
import { useEarlyAccess } from '~/lib/earlyAccess';
import { haptics } from '~/lib/haptics';
import type { SessionModel } from '~/lib/session';
import { useBlanc } from '~/theme/blanc';

import { BrandMark, HEADER_MARK_SIZE } from './BrandMark';
import { LiveClock } from './LiveClock';
import { BackToRest } from './RestBreak';
import { BlancText } from './BlancText';
import { between, Masthead, pageInset, row, tap, TextAction } from './DailyPage';

type MenuOption = { title: string; icon: ButtonProps['systemImage']; press: () => void };

function More({ options }: { options: MenuOption[] }) {
  const c = useBlanc();
  return (
    <Host ignoreSafeArea="all" style={{ width: 44, height: 44, marginRight: -10 }}>
      <Menu
        label={
          <Image
            systemName="ellipsis"
            color={c.ink}
            modifiers={[font({ size: 18, weight: 'semibold' }), frame({ width: 44, height: 44 }), contentShape(shapes.rectangle()), accessibilityHidden(true)]}
          />
        }
        modifiers={[accessibilityLabel('Training options'), tint(c.ink)]}>
        {options.map((option) => (
          <Button key={option.title} label={option.title} systemImage={option.icon} onPress={() => tap(option.press)} />
        ))}
      </Menu>
    </Host>
  );
}

export function TrainMasthead({ scheduled }: { scheduled?: boolean }) {
  const early = useEarlyAccess();
  const options: MenuOption[] = [];
  // Program and Schedule already have direct links below a planned workout.
  if (!scheduled) options.push({ title: 'Program', icon: 'list.bullet.rectangle', press: () => router.push('/train/program') });
  if (early) options.push({ title: 'Run', icon: 'figure.run', press: () => router.push('/run') });
  return (
    <Masthead title="Train">
      <View style={row}>
        <TextAction label="History" symbol="clock.arrow.circlepath" iconOnly onPress={() => router.push('/train/history')} />
        {options.length > 1 ? <More options={options} /> : options.length === 1 ? (
          <TextAction label={options[0].title} symbol={options[0].icon} iconOnly onPress={options[0].press} />
        ) : null}
      </View>
    </Masthead>
  );
}

export function TrainingHeader({ session, finish, rename, list, rest, showList, back, skip }: {
  session: SessionModel;
  finish?: () => void;
  rename: () => void;
  list: boolean;
  rest: RestTimerSession | null;
  showList: () => void;
  back: () => void;
  skip?: () => void;
}) {
  const current = session.current;
  const large = useLargeText();
  const options: MenuOption[] = [];
  options.push({ title: 'Rest timer', icon: 'timer', press: () => router.push('/rest') });
  if (current && !list) {
    options.push({ title: 'Sets, note & swap', icon: 'square.and.pencil', press: () => router.push({ pathname: '/movement', params: { id: current.movement.exerciseId } }) });
    if (skip) {
      const movement = current.movement;
      const title = !movement.done ? 'Skip movement' : movement.sets.length - movement.done === 1 ? 'Skip last set' : 'End movement early';
      options.push({ title, icon: 'forward.end', press: skip });
    }
  }
  if (session.flexible) options.push({ title: 'Rename workout', icon: 'pencil', press: rename });
  // Drops save immediately. “Finish” here could read as finishing the reorder.
  if (list && finish) options.push({ title: 'Finish workout', icon: 'checkmark', press: finish });
  return (
    <View style={[pageInset, between, { minHeight: 60 }, large && { flexWrap: 'wrap', paddingVertical: 8 }]}>
      {list && rest ? <BackToRest rest={rest} back={back} /> : <Pressable
        accessibilityRole="button"
        accessibilityLabel={list ? 'Back to workout' : session.dayName}
        accessibilityHint={list ? 'Returns to your workout' : 'Shows movements'}
        onPress={() => {
          Keyboard.dismiss();
          haptics.tap();
          if (list) back();
          else showList();
        }}
        style={({ pressed }) => [row, { minHeight: 44, flexShrink: 1, opacity: pressed ? 0.6 : 1 }]}>
        {list ? <BlancText size={24}>‹</BlancText> : <BrandMark size={HEADER_MARK_SIZE} tight />}
        <BlancText weight="500" size={19} numberOfLines={large ? undefined : 2} style={{ flexShrink: 1 }}>{list ? 'Workout' : session.dayName}</BlancText>
      </Pressable>}
      <View style={[row, { gap: 14, flexWrap: 'wrap' }]}>
        {list && rest ? null : <LiveClock startedAt={session.startedAt} variant="secondary" />}
        {!list && finish ? <TextAction label="Finish" onPress={finish} /> : null}
        <More options={options} />
      </View>
    </View>
  );
}
