import { format } from 'date-fns';
import { router, Stack } from 'expo-router';
import { SymbolView } from 'expo-symbols';
import { useEffect, useMemo, useState } from 'react';
import { Pressable, View } from 'react-native';
import Animated from 'react-native-reanimated';

import { connectionsSummaryLabel } from '@/lib/agentGrants';
import { formatWeight } from '@/lib/weightDisplayCore';
import { DEFAULT_WEIGHT_RANGE, weightLatestRunDays, weightRange } from '@/lib/weightHistory';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { ActionLine, DailyLink, MainAction, Masthead, pageInset, row, tap } from '~/components/DailyPage';
import { adaptive } from '~/lib/adaptive';
import { BlancText } from '~/components/BlancText';
import { MenuRow } from '~/components/Form';
import { FuelReminderSetting } from '~/components/FuelReminderSetting';
import { Label } from '~/components/Label';
import { RollingText } from '~/components/RollingText';
import { Hairline, Row } from '~/components/Row';
import { Section } from '~/components/Section';
import { TabScroll } from '~/components/TabScroll';
import { WeightChart } from '~/components/WeightChart';
import { WeightHero } from '~/components/WeightHero';
import { speak, useLargeText } from '~/lib/accessibility';
import { useCurrentDayKey } from '~/lib/accountData';
import { useAiConsentStore } from '~/lib/aiConsent';
import { formatWhole } from '~/lib/format';
import { dayKey } from '~/lib/fuel';
import { haptics } from '~/lib/haptics';
import { useEarlyAccess } from '~/lib/earlyAccess';
import { chooseEffortScale, EFFORT_SCALE_LABELS, useEffortScaleStore } from '~/lib/setEntry';
import { blockExit, figureLayout, rowEnter, rowLayout } from '~/lib/motion';
import { useCurrentTargets } from '~/lib/targetEdits';
import {
  APPEARANCE_LABELS,
  chooseAppearance,
  allWeighInsRead,
  loadYou,
  olderWeighInsMissing,
  useAgentGrantsStore,
  useAnalysisModeStore,
  useAppearanceStore,
  useHealthStore,
  usePullRefresh,
  useAllWeighIns,
  useTargetsStore,
  useWeightStore,
} from '~/lib/you';
import { bodyWeightLine, weightRangeSummary } from '~/lib/weightRate';
import { figureLead, restingFigure, useBlanc } from '~/theme/blanc';

import { HyperTrendView } from '../../../../modules/hyper-glass-field';

/**
 * You: who is signed in, body weight with Log, and the settings that shape
 * the rest of the app. Each row says where it stands in a word or two.
 */
export default function YouScreen() {
  const [preferences, setPreferences] = useState(false);
  const user = useAuthStore((state) => state.user);
  const profile = useAuthStore((state) => state.profile);
  const target = useAppStore((state) => state.macroTarget);
  const targetsFailed = useTargetsStore((state) => state.status === 'error') && target === null;
  // Before the account's targets load, no "Not set": as on Today and Fuel.
  const userId = user?.id;
  const targetKnown = useAppStore((state) => Boolean(userId) && state.macroTargetLoadedForUserId === userId);
  // As Targets shows them; a change that never reached the account says so here too.
  const { targets, pending, held } = useCurrentTargets();
  const targetValue = target || pending
    ? `${formatWhole(targets.calories)} kcal${held ? ' · Not saved' : ''}`
    : targetsFailed ? 'Not loaded' : targetKnown ? 'Not set' : undefined;
  const whoop = useAppStore((state) => state.whoopConnection);
  const health = useHealthStore((state) => state.enabled);
  const agents = useAgentGrantsStore((state) => state.grants);
  const analysis = useAnalysisModeStore((state) => state.mode);
  const allowed = useAiConsentStore((state) => state.granted);
  const early = useEarlyAccess();
  const { refreshing, refresh } = usePullRefresh(() => loadYou({ force: true }));

  useEffect(() => {
    void loadYou();
  }, []);

  const name = profile?.display_name || (user?.user_metadata?.full_name as string | undefined) || user?.email || 'You';
  const initials = name
    .split(/\s+/)
    .map((part) => part.charAt(0))
    .join('')
    .slice(0, 2)
    .toUpperCase();
  // Nothing connected shows no value: a placeholder "None" says nothing the row doesn't.
  const connections = connectionsSummaryLabel({ whoop: Boolean(whoop), health, agents });

  return (
    <>
      <Stack.Screen options={{ title: 'You', headerShown: !adaptive }} />
      <TabScroll masthead={adaptive} restoreTabsOnExit={adaptive} refresh={{ refreshing, refresh }}>
        {adaptive ? (
          <Masthead title="You">
            <Pressable
              accessibilityRole="button"
              accessibilityLabel={name + ', account'}
              onPress={() => tap(() => router.push('/you/account'))}
              style={[row, { minHeight: 44, flexShrink: 1 }]}>
              <BlancText variant="secondary" tone="graphite" style={{ flexShrink: 1 }}>{name} ›</BlancText>
            </Pressable>
          </Masthead>
        ) : (
        <Label style={{ marginTop: 8 }}>
          <Row
            title={name}
            detail={user?.email && user.email !== name ? user.email : undefined}
            chevron
            accessibilityLabel={`${name}, account`}
            onPress={() => router.push('/you/account')}
            leading={<Initials text={initials} />}
          />
        </Label>

        )}
        <WeightCard />
        {adaptive ? (
          <Animated.View layout={rowLayout}>
            {/* What was done, by day or by lift. It opens in You, so Back stays here. */}
            <DailyLink title="History" onPress={() => router.push('/you/history')} />
            <DailyLink
              title="Nutrition targets"
              value={targetValue}
              onPress={() => router.push('/you/targets')}
            />
            <DailyLink title="Preferences" expanded={preferences} onPress={() => setPreferences(!preferences)} />
          </Animated.View>
        ) : null}
        {!adaptive || preferences ? (
          <Animated.View entering={adaptive ? rowEnter : undefined} exiting={adaptive ? blockExit : undefined} layout={rowLayout}>

        {/* Food: targets, saved meals, analysis and the evening reminder, one group under
            the same section header as Body weight's. Header and card move as one with the cards around them. */}
        <Animated.View layout={rowLayout}>
          <Section title="Food">
            <FuelReminderSetting
              top={0}
              rows={
                <>
                  {!adaptive ? <>
                  <Row
                    title="Targets"
                    value={targetValue}
                    chevron
                    onPress={() => router.push('/you/targets')}
                  />
                  <Hairline />
                  </> : null}
                  <Row
                    title="Saved meals"
                    chevron
                    onPress={() => router.push('/you/meals')}
                  />
                  <Hairline />
                  <Row
                    title="Food analysis"
                    value={early && analysis === 'worker' ? 'Your Mac' : allowed ? 'Gemini' : 'Ask first'}
                    chevron
                    onPress={() => router.push('/you/analysis')}
                  />
                </>
              }
            />
          </Section>
        </Animated.View>

        {/* Food, then the app itself. Adaptive scheduling is on Program, beside the training mode. */}
        <Animated.View layout={rowLayout}>
          <Section title="App">
            <Label layout={rowLayout}>
              <Row title="Connections" value={connections} chevron onPress={() => router.push('/you/connections')} />
              <Hairline />
              <AppearanceRow />
              <Hairline />
              <EffortRow />
              <Hairline />
              <Row title="Your exercises" chevron onPress={() => router.push('/you/exercises')} />
              <Hairline />
              <Row title="About" chevron onPress={() => router.push('/you/about')} />
            </Label>
          </Section>
        </Animated.View>
          </Animated.View>
        ) : null}
      </TabScroll>
    </>
  );
}

function Initials({ text }: { text: string }) {
  const c = useBlanc();
  return (
    <View style={{ width: 44, height: 44, borderRadius: 22, alignItems: 'center', justifyContent: 'center', backgroundColor: c.fill }}>
      {/* The circle doesn't grow, so the initials stop where they still fit. */}
      <BlancText variant="secondary" weight="600" maxFontSizeMultiplier={1.3}>
        {text}
      </BlancText>
    </View>
  );
}

/** The most the card looks back: Body weight's default range. */
const CARD_RANGE_DAYS = weightRange(DEFAULT_WEIGHT_RANGE).days ?? 90;

/**
 * The latest weigh-in, its weekly rate over the latest run of weigh-ins (at
 * most Body weight's default range) and that run's line; Log adds one.
 */
function WeightCard() {
  const c = useBlanc();
  const history = useWeightStore((state) => state.history);
  const reading = useWeightStore((state) => state.loading);
  const recentFailed = useWeightStore((state) => state.failed);
  const olderMissing = useWeightStore(olderWeighInsMissing);
  const allRead = useWeightStore(allWeighInsRead);
  // As on Body weight: older weigh-ins may be all there is, so with none here
  // it says "none" only once every one has been read.
  const failed = recentFailed || olderMissing;
  const loading = reading || (!failed && !allRead);
  const unit = useWeightStore((state) => state.unit);
  const large = useLargeText();
  // The weigh-ins Body weight reads (every one once the full read lands), so
  // the rate and its span match its chart line: "+0.3 lb/wk since Aug 8".
  // After a break of more than four weeks the card starts where the weigh-ins
  // start again, so one weigh-in months before doesn't flatten the line.
  const everything = useAllWeighIns();
  const entries = everything ?? history;
  const { trend, line: trendLine } = useMemo(() => bodyWeightLine(entries), [entries]);
  const todayKey = useCurrentDayKey();
  const { calendar, change, since, rate } = useMemo(
    () => weightRangeSummary(trendLine, weightLatestRunDays(trendLine, CARD_RANGE_DAYS, todayKey), todayKey, unit),
    [trendLine, todayKey, unit],
  );
  const latest = entries[0] ?? null;
  const latestDate = latest ? new Date(latest.measured_at) : null;
  // Under two weeks there's no rate yet: the change says enough ("+0.8 lb since Oct 27").
  const line = rate && since
    ? `${rate} ${since}`
    : change ??
      (latestDate
        ? dayKey(latestDate) === todayKey
          ? 'Today'
          : format(latestDate, 'MMM d')
        : null);

  if (adaptive) {
    const open = () => router.push(!latest && !loading && !failed ? '/log-weight' : '/you/weight');
    if (HyperTrendView) {
      return (
        <WeightHero
          weight={latest ? formatWeight(Number(latest.kilograms), unit) : null}
          unit={unit}
          line={line}
          calendar={calendar}
          loading={loading}
          failed={failed}
          onOpen={open}
          onLog={() => router.push('/log-weight')}
        />
      );
    }
    // An older binary has no glass to draw it in.
    return (
      <View style={[pageInset, { paddingVertical: 36, gap: 24 }]}>
        <ActionLine action={<MainAction title="Log weight" onPress={() => router.push('/log-weight')} />}>
          <Pressable
            accessibilityRole="button"
            accessibilityHint={latest || failed ? 'Opens weight history' : 'Log a weigh-in'}
            onPress={() => tap(open)}
            style={({ pressed }) => ({ minHeight: 44, gap: 7, opacity: pressed ? 0.6 : 1 })}>
            <BlancText variant="secondary" tone="graphite">Body weight</BlancText>
            {latest ? (
              <View style={row}>
                <BlancText variant="title" size={29} weight="400" style={{ lineHeight: 36, letterSpacing: -0.8, flexShrink: 1 }}>
                  {formatWeight(Number(latest.kilograms), unit)} {unit}
                </BlancText>
                <SymbolView name="chevron.right" size={13} tintColor={c.graphite} />
              </View>
            ) : null}
            {line || !latest ? (
              <BlancText variant="secondary" tone="graphite">{line ?? (loading ? 'Loading…' : failed ? 'Try again' : 'No weigh-ins yet')}</BlancText>
            ) : null}
          </Pressable>
        </ActionLine>
        {trend.fittedDayCount >= 2 && calendar.series.length >= 2 ? (
          <Pressable
            accessible={false}
            onPress={() => tap(open)}
            style={({ pressed }) => ({ opacity: pressed ? 0.65 : 1 })}>
            <View pointerEvents="none" accessibilityElementsHidden>
              <WeightChart points={calendar.series} unit={unit} height={62} compact />
            </View>
          </Pressable>
        ) : null}
      </View>
    );
  }
  return (
    <Section title="Body weight"  action={{ title: 'Log', symbol: 'plus', onPress: () => router.push('/log-weight') }}>
      <Label layout={rowLayout} style={{ overflow: 'hidden' }}>
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={
            latest
              ? speak(`Body weight ${formatWeight(Number(latest.kilograms), unit)} ${unit}${line ? `, ${line.replace('/wk', ' a week')}` : ''}`)
              : loading
                ? 'Body weight'
                : failed
                  ? 'Body weight, not loaded. Open to try again.'
                  : 'Body weight, no weigh-ins yet. Log one to start your trend.'
          }
          onPress={() => {
            haptics.tap();
            // With no weigh-ins yet the card's own words ask for one: it opens Log weight, not an empty page.
            router.push(!latest && !loading && !failed ? '/log-weight' : '/you/weight');
          }}
          style={({ pressed }) => ({ padding: 18, gap: 4, backgroundColor: pressed ? c.pressed : 'transparent' })}>
          {latest ? (
            <>
              {/* The chevron says the card opens every weigh-in, as an iOS row's does. */}
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
                {/* At the accessibility text sizes the unit may wrap below the capped figure. */}
                <View style={{ flex: 1, flexDirection: 'row', alignItems: 'baseline', gap: 6, ...(large ? { flexWrap: 'wrap', rowGap: 0 } : null) }}>
                  <RollingText variant="figure" size={44} style={{ ...restingFigure, marginLeft: figureLead(formatWeight(Number(latest.kilograms), unit), 44, { tabular: false }) }}>
                    {formatWeight(Number(latest.kilograms), unit)}
                  </RollingText>
                  <Animated.View layout={figureLayout}>
                    <BlancText variant="secondary" tone="graphite">
                      {unit}
                    </BlancText>
                  </Animated.View>
                </View>
                <SymbolView name="chevron.right" size={13} weight="semibold" tintColor={c.upcoming} style={{ marginRight: -2 }} />
              </View>
              {line ? (
                <BlancText variant="secondary" tone="graphite">
                  {line}
                </BlancText>
              ) : null}
              {/* The same days the rate covers, edge to edge. */}
              {trend.fittedDayCount >= 2 && calendar.series.length >= 2 ? (
                <View style={{ marginTop: 6 }} pointerEvents="none">
                  <WeightChart points={calendar.series} unit={unit} height={32} compact />
                </View>
              ) : null}
            </>
          ) : (
            <>
              {loading ? null : (
                <View style={{ position: 'absolute', top: 0, bottom: 0, right: 16, justifyContent: 'center' }}>
                  <SymbolView name="chevron.right" size={13} weight="semibold" tintColor={c.upcoming} />
                </View>
              )}
              <BlancText variant="headline">{loading ? ' ' : failed ? 'Weight not loaded' : 'No weigh-ins yet'}</BlancText>
              <BlancText variant="secondary" tone="graphite">
                {loading ? ' ' : failed ? 'Open to try again.' : 'Log one to start your trend.'}
              </BlancText>
            </>
          )}
        </Pressable>
      </Label>
    </Section>
  );
}

const APPEARANCE_CHOICES = (['system', 'light', 'dark'] as const).map((value) => ({ value, label: APPEARANCE_LABELS[value] }));
const EFFORT_SCALES = (['rir', 'rpe'] as const).map((value) => ({ value, label: EFFORT_SCALE_LABELS[value] }));

/** Automatic, Light or Dark. */
function AppearanceRow() {
  const choice = useAppearanceStore((state) => state.choice);
  return <MenuRow settings label="Appearance" value={choice} options={APPEARANCE_CHOICES} onChange={chooseAppearance} />;
}

/** How a set is rated: reps in reserve (the default) or RPE. */
function EffortRow() {
  const scale = useEffortScaleStore((state) => state.scale);
  return <MenuRow settings label="Rate sets by" value={scale} options={EFFORT_SCALES} onChange={chooseEffortScale} />;
}
