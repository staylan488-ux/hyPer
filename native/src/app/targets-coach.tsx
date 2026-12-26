import { router } from 'expo-router';
import { useState } from 'react';
import { Keyboard, ScrollView, TextInput, View } from 'react-native';

import { captureAccountScope } from '@/lib/accountScope';
import { getBodyWeightHistorySince } from '@/lib/healthWeights';
import {
  buildCoachContext,
  coachSource,
  coachTrendKgPerWeek,
  requestTargetSuggestion,
  type CoachRecommendation,
} from '@/lib/nutritionCoach';
import { COACH_GOALS_KEY } from '@/lib/photoAnalysis';
import { noSignInMessage } from '@/lib/sessionUser';
import { supabase } from '@/lib/supabase';
import { buildWeightTrend } from '@/lib/weightTrend';
import { useAppStore } from '@/stores/appStore';
import { useAuthStore } from '@/stores/authStore';
import { BlancText } from '~/components/BlancText';
import { Capsule } from '~/components/Capsule';
import { FieldArea, FormNote, ToggleRow } from '~/components/Form';
import { GlassButton } from '~/components/GlassButton';
import { Label } from '~/components/Label';
import { Row } from '~/components/Row';
import { TargetsEditor } from '~/components/TargetsEditor';
import { askAiConsent } from '~/lib/aiConsent';
import { haptics } from '~/lib/haptics';
import { useLeaveGuard } from '~/lib/leaveGuard';
import { pendingTargets } from '~/lib/targetEdits';
import { isPreviewActive } from '~/platform/previewFlag';
import { loadWeights, useLatestWeighIn } from '~/lib/you';
import { space, type as typeScale, useBlanc } from '~/theme/blanc';

import TargetsCalculateSheet from './targets-calculate';

const PREVIEW_SUGGESTION: CoachRecommendation = {
  calories: 2400,
  protein: 170,
  carbs: 268,
  fat: 72,
  rationale:
    'Sample suggestion: this example keeps protein steady and adjusts the daily calorie target. With your account, the coach explains suggestions from your profile and what you choose to share.',
  cautions: 'Sample numbers for trying the screen; not personalized.',
  confidence: 0.7,
  provider: 'preview',
  reconciled: false,
};

/**
 * Suggest targets: describe the goal in your words and the coach proposes
 * numbers, which open in the edit sheet to review. The coach is whichever AI
 * Food analysis names: Gemini (hosted) or the Mac worker.
 */
export default function TargetsCoachSheet() {
  const c = useBlanc();
  const profile = useAppStore((state) => state.nutritionProfile);
  const { latest, loading, failed } = useLatestWeighIn();
  const [goals, setGoals] = useState(() => globalThis.localStorage?.getItem(COACH_GOALS_KEY) ?? '');
  const [share, setShare] = useState(true);
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<CoachRecommendation | null>(null);
  const [calculating, setCalculating] = useState(false);
  const [weighInFailed, setWeighInFailed] = useState(false);
  // The coach can take minutes; a failure shows above the button, whose note announces it.

  // Closing while the coach works would drop its answer; ask first.
  useLeaveGuard(asking, { title: 'Stop waiting for suggestions?', message: 'The goal you wrote is kept.' });

  // Return to the same goal and sharing choice. Saving the profile neither
  // sends the goal nor accepts calculated targets on the person's behalf.
  if (calculating) return (
    <TargetsCalculateSheet onProfileSaved={(failed) => {
      setWeighInFailed(failed);
      setCalculating(false);
    }} />
  );
  if (result) {
    const { calories, protein, carbs, fat } = result;
    return <TargetsEditor review={{ draft: { calories, protein, carbs, fat, source: 'manual' }, coach: result }} />;
  }

  const ask = async () => {
    if (!profile || asking || loading) return;
    const isCurrent = captureAccountScope();
    const requestProfile = profile;
    const requestLatestKg = latest ? Number(latest.kilograms) : null;
    Keyboard.dismiss();
    // Gemini gets the goal and body details: only once allowed (the Mac worker is the account's own).
    if (coachSource() === 'gemini' && !(await askAiConsent())) return;
    if (!isCurrent()) return;
    setAsking(true);
    setError(null);
    try {
      if (isPreviewActive()) {
        setResult(PREVIEW_SUGGESTION);
        haptics.success();
        return;
      }
      const { data, error: signInError } = await supabase.auth.getSession();
      const accessToken = data.session?.access_token;
      const userId = data.session?.user?.id;
      if (!isCurrent()) return;
      const signedInId = useAuthStore.getState().user?.id;
      if (!accessToken || !userId || (signedInId && signedInId !== userId)) {
        throw new Error(noSignInMessage(signInError, 'Your session expired. Sign out and back in.'));
      }
      const sameAccount = () => {
        const activeId = useAuthStore.getState().user?.id;
        return isCurrent() && (!activeId || activeId === userId);
      };
      let trendKgPerWeek: number | null = null;
      if (share) {
        try {
          trendKgPerWeek = coachTrendKgPerWeek(
            buildWeightTrend(await getBodyWeightHistorySince(userId, 21), { windowDays: 21 }),
          );
        } catch {
          // A missing trend does not stop a suggestion from the basic stats.
        }
      }
      if (!sameAccount()) return;
      // The targets as Targets shows them, with a change there that is not saved yet.
      const current = pendingTargets() ?? useAppStore.getState().macroTarget;
      const suggestion = await requestTargetSuggestion({
        goals,
        context: buildCoachContext(requestProfile, requestLatestKg, current, { trendKgPerWeek, shareMeasured: share }),
        accessToken,
      });
      if (!sameAccount()) return;
      haptics.success();
      setResult(suggestion);
    } catch (caught) {
      if (!isCurrent()) return;
      haptics.error();
      setError(caught instanceof Error ? caught.message : 'The coach is unavailable right now.');
    } finally {
      setAsking(false);
    }
  };

  return (
    <ScrollView showsVerticalScrollIndicator={false}
      style={{ backgroundColor: c.ground }}
      contentContainerStyle={{ paddingBottom: 40 }}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      automaticallyAdjustKeyboardInsets>
      <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, paddingHorizontal: 16, paddingTop: 16 }}>
        <GlassButton symbol="xmark" accessibilityLabel="Close" onPress={() => router.back()} />
        <View style={{ flex: 1, alignItems: 'center' }}>
          <BlancText variant="headline" accessibilityRole="header">
            Suggest targets
          </BlancText>
        </View>
        <View style={{ width: 44 }} />
      </View>

      {!profile ? (
        <>
          <Label style={{ marginTop: 20 }}>
            <Row title="Set up your profile" detail="The coach needs your basic stats" chevron onPress={() => {
              Keyboard.dismiss();
              setCalculating(true);
            }} />
          </Label>
          <FormNote>Your goal text stays here while you set up your profile.</FormNote>
        </>
      ) : null}

      {weighInFailed ? <FormNote alert>Your profile is saved, but the weigh-in failed. Log it again in Body weight.</FormNote> : null}
      {profile && !latest && failed && !loading && !asking ? (
        <>
          <FormNote alert>Your last weigh-in didn’t load. You can still ask the coach without it.</FormNote>
          <Label><Row title="Retry weigh-in" onPress={() => void loadWeights({ all: true })} /></Label>
        </>
      ) : null}
      <FieldArea style={{ marginHorizontal: space.gutter, marginTop: 20, paddingHorizontal: 10, paddingVertical: 8 }}>
        <TextInput
          selectionColor={c.ink}
          value={goals}
          onChangeText={(text) => {
            setError(null);
            setGoals(text);
            // Kept as typed, so closing the sheet never loses it.
            globalThis.localStorage?.setItem(COACH_GOALS_KEY, text);
          }}
          editable={!asking}
          multiline
          maxLength={2000}
          placeholder="For example: keep my weight while getting stronger. I lift four times a week."
          placeholderTextColor={c.upcoming}
          accessibilityLabel="Your goal"
          style={[typeScale.fieldLines, { color: c.ink, minHeight: 120, textAlignVertical: 'top', padding: 4, opacity: asking ? 0.5 : 1 }]}
        />
      </FieldArea>

      <Label style={{ marginTop: 16 }}>
        <ToggleRow label="Share daily burn and weight trend" value={share} disabled={asking} onChange={setShare} />
      </Label>
      {isPreviewActive() ? (
        <FormNote>Preview uses a sample suggestion. Nothing is sent or counted toward your limit.</FormNote>
      ) : (
        <FormNote>
          Your profile, current targets and goal are sent either way.{' '}
          {coachSource() === 'gemini' ? 'Gemini answers, and it counts toward the daily analysis limit.' : 'Your Mac worker answers.'}
        </FormNote>
      )}

      {error ? <FormNote alert>{error}</FormNote> : null}
      <View style={{ marginHorizontal: 16, marginTop: 24 }}>
        <Capsule
          title={asking ? 'Asking the coach' : 'Get suggestions'}
          size="large"
          fill
          busy={asking}
          disabled={!profile || loading || goals.trim().length < 5}
          onPress={() => void ask()}
        />
      </View>
      {asking ? <FormNote>This can take a minute or two.</FormNote> : null}
    </ScrollView>
  );
}
