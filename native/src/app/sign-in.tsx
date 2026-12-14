import { Image } from 'expo-image';
import { SymbolView } from 'expo-symbols';
import { useEffect, useRef, useState } from 'react';
import { Alert, Keyboard, StyleSheet, View } from 'react-native';
import { KeyboardAwareScrollView } from 'react-native-keyboard-controller';
import Animated from 'react-native-reanimated';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { useAuthStore } from '@/stores/authStore';
import {
  AuthField as Field,
  MIN_NEW_PASSWORD_LENGTH,
  MIN_PASSWORD_LENGTH,
  SHORT_NEW_PASSWORD_MESSAGE,
  SHORT_PASSWORD_MESSAGE,
  TextLink,
  type AuthInputRef as InputRef,
} from '~/components/AuthForm';
import { BlancText } from '~/components/BlancText';
import { BrandMark, EMBLEM_MARK_SIZE } from '~/components/BrandMark';
import { Capsule } from '~/components/Capsule';
import { Label } from '~/components/Label';
import { Hairline } from '~/components/Row';
import { useAnnounce, useLargeText } from '~/lib/accessibility';
import { useIntroRise } from '~/lib/brand';
import { clearFuelReminders } from '~/lib/fuelReminder';
import { authErrorWords } from '~/lib/auth';
import { useAuthLinkError } from '~/lib/authLink';
import { haptics } from '~/lib/haptics';
import { openPage, PRIVACY_URL, TERMS_URL } from '~/lib/links';
import { clearWidgetSnapshot } from '~/lib/widgets';
import { SIGN_IN_CANCELLED } from '~/platform/nativeAuth';
import { space, useBlanc } from '~/theme/blanc';

// The same rules and words the Capacitor app's sign-in form used.
const SIGNUP_SUCCESS_MESSAGE = 'Account created. Check your email to verify before signing in.';

const RESET_NEEDS_EMAIL = 'Enter your email above, then tap Forgot password.';

type Provider = 'apple' | 'google';

export default function SignIn() {
  const c = useBlanc();
  const insets = useSafeAreaInsets();
  const large = useLargeText();
  const rise = useIntroRise();
  const loading = useAuthStore((state) => state.loading);
  const signIn = useAuthStore((state) => state.signIn);
  const signUp = useAuthStore((state) => state.signUp);
  const resendSignupConfirmation = useAuthStore((state) => state.resendSignupConfirmation);
  const requestPasswordReset = useAuthStore((state) => state.requestPasswordReset);
  const signInWithGoogle = useAuthStore((state) => state.signInWithGoogle);
  const signInWithApple = useAuthStore((state) => state.signInWithApple);
  // A reset or confirmation link that couldn't sign in says so here.
  const linkError = useAuthLinkError((state) => state.message);

  // Nobody is signed in: no account's fuel reminder or widget figures stay on
  // this phone, also when a saved session could not be restored at launch (the
  // tabs, which clear the widgets on sign-out, never mounted then).
  useEffect(() => {
    void clearFuelReminders();
    clearWidgetSnapshot();
  }, []);

  const [isLogin, setIsLogin] = useState(true);
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [signupSuccess, setSignupSuccess] = useState<string | null>(null);
  const [pendingVerificationEmail, setPendingVerificationEmail] = useState<string | null>(null);
  const [showSignInPrompt, setShowSignInPrompt] = useState(false);
  const [signupButtonLocked, setSignupButtonLocked] = useState(false);
  const [resendingVerification, setResendingVerification] = useState(false);
  const [provider, setProvider] = useState<Provider | null>(null);
  const [sendingReset, setSendingReset] = useState(false);
  const [resetSentTo, setResetSentTo] = useState<string | null>(null);

  const emailRef = useRef<InputRef>(null);
  const passwordRef = useRef<InputRef>(null);

  const trimmedEmail = email.trim();
  // Sign-in takes an older account's six characters; a new password needs eight.
  const minLength = isLogin ? MIN_PASSWORD_LENGTH : MIN_NEW_PASSWORD_LENGTH;
  const shortMessage = isLogin ? SHORT_PASSWORD_MESSAGE : SHORT_NEW_PASSWORD_MESSAGE;
  const canSubmit = trimmedEmail.length > 0 && password.length >= minLength;
  const busy = loading || provider !== null;
  const resetNote = resetSentTo
    ? `If ${resetSentTo} has a hyPer account, a link to choose a new password is on its way. Open it on this iPhone.`
    : null;
  const shownError = error ?? linkError;
  // What a sighted person sees appear under the form, VoiceOver hears.
  useAnnounce(shownError);
  useAnnounce(!isLogin && signupSuccess);
  useAnnounce(isLogin && resetNote);

  const clearSignupSignals = () => {
    setSignupSuccess(null);
    setPendingVerificationEmail(null);
    setShowSignInPrompt(false);
    setSignupButtonLocked(false);
  };

  const clearMessages = () => {
    setError(null);
    setResetSentTo(null);
    useAuthLinkError.getState().clear();
  };

  const switchMode = (login: boolean) => {
    clearSignupSignals();
    setIsLogin(login);
    clearMessages();
  };

  const submit = async () => {
    if (!canSubmit || busy) return;
    Keyboard.dismiss();
    clearMessages();

    if (isLogin) {
      clearSignupSignals();
      const { error: signInError } = await signIn(trimmedEmail, password);
      if (signInError) {
        haptics.error();
        setError(authErrorWords(signInError.message));
      }
      return;
    }

    if (signupButtonLocked) return;
    const { error: signUpError, existingAccount } = await signUp(trimmedEmail, password, displayName);
    if (signUpError) {
      haptics.error();
      setError(authErrorWords(signUpError.message));
      setShowSignInPrompt(existingAccount);
      setSignupSuccess(null);
      setPendingVerificationEmail(null);
      setSignupButtonLocked(false);
      return;
    }

    haptics.success();
    setSignupSuccess(SIGNUP_SUCCESS_MESSAGE);
    setPendingVerificationEmail(trimmedEmail);
    setShowSignInPrompt(false);
    setSignupButtonLocked(true);
    setDisplayName('');
    setPassword('');
  };

  const continueWith = async (which: Provider) => {
    if (busy) return;
    clearSignupSignals();
    clearMessages();
    setProvider(which);
    const { error: providerError } = await (which === 'google' ? signInWithGoogle() : signInWithApple());
    setProvider(null);
    // Closing the sheet is a choice, not a failure.
    if (providerError && providerError.message !== SIGN_IN_CANCELLED) {
      haptics.error();
      setError(authErrorWords(providerError.message));
    }
  };

  // Go on the keyboard with the form not ready says what is missing; the
  // button stays disabled meanwhile, as before.
  const submitFromKeyboard = () => {
    if (busy) return;
    if (!trimmedEmail) {
      emailRef.current?.focus();
      return;
    }
    if (password.length < minLength) {
      haptics.error();
      setError(shortMessage);
      return;
    }
    void submit();
  };

  // Forgot password: a link to the email in the form. It opens the app on
  // this phone (the reset's PKCE verifier is kept here), signed in, at a
  // new password screen.
  const sendReset = async (target: string) => {
    setSendingReset(true);
    try {
      const { error: resetError } = await requestPasswordReset(target);
      if (resetError) {
        haptics.error();
        setError(authErrorWords(resetError.message));
        return;
      }
      haptics.success();
      setResetSentTo(target);
    } finally {
      setSendingReset(false);
    }
  };

  const forgotPassword = () => {
    if (busy || sendingReset) return;
    clearMessages();
    if (!/^\S+@\S+\.\S+$/.test(trimmedEmail)) {
      setError(RESET_NEEDS_EMAIL);
      emailRef.current?.focus();
      return;
    }
    Keyboard.dismiss();
    Alert.alert('Reset your password?', `We’ll email ${trimmedEmail} a link to choose a new password. Open it on this iPhone.`, [
      { text: 'Cancel', style: 'cancel' },
      { text: 'Send link', isPreferred: true, onPress: () => void sendReset(trimmedEmail) },
    ]);
  };

  const resendVerification = async () => {
    const targetEmail = pendingVerificationEmail || trimmedEmail;
    if (!targetEmail || resendingVerification) return;
    setResendingVerification(true);
    setError(null);
    try {
      const { error: resendError } = await resendSignupConfirmation(targetEmail);
      if (resendError) {
        haptics.error();
        setError(authErrorWords(resendError.message));
        return;
      }
      haptics.success();
      setSignupSuccess(`Verification email resent to ${targetEmail}. Check spam or promotions if it doesn't appear.`);
    } finally {
      setResendingVerification(false);
    }
  };

  return (
    <KeyboardAwareScrollView showsVerticalScrollIndicator={false}
      bottomOffset={24}
      keyboardShouldPersistTaps="handled"
      keyboardDismissMode="interactive"
      style={{ flex: 1, backgroundColor: c.ground }}
      contentContainerStyle={{ paddingTop: insets.top + 44, paddingBottom: insets.bottom + 28 }}>
      {/* The launch intro lands on the mark; the rest rises in under it.
          VoiceOver skips the mark: the title under it says hyPer. */}
      <View style={{ paddingHorizontal: space.gutter, alignItems: 'flex-start' }} accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
        <BrandMark size={EMBLEM_MARK_SIZE} anchor tight />
      </View>
      <Animated.View style={rise}>
        <View style={{ paddingHorizontal: space.gutter, gap: 10, marginTop: 18 }}>
          <BlancText variant="title" size={34} weight="700" accessibilityRole="header">
            hyPer
          </BlancText>
          <BlancText variant="secondary" tone="graphite">
            Your training and food, in one log.
          </BlancText>
        </View>

        <BlancText variant="section" accessibilityRole="header" style={{ marginHorizontal: space.gutter, marginTop: 36, marginBottom: 10 }}>
          {isLogin ? 'Sign in' : 'Create account'}
        </BlancText>

        <Label>
          {!isLogin ? (
            <>
              <Field
                value={displayName}
                onChangeText={setDisplayName}
                placeholder="Name"
                accessibilityLabel="Name"
                textContentType="name"
                autoComplete="name"
                autoCapitalize="words"
                returnKeyType="next"
                submitBehavior="submit"
                onSubmitEditing={() => emailRef.current?.focus()}
              />
              <Hairline />
            </>
          ) : null}
          <Field
            ref={emailRef}
            value={email}
            onChangeText={(next) => {
              if (error === RESET_NEEDS_EMAIL) setError(null);
              setEmail(next);
            }}
            placeholder="Email"
            accessibilityLabel="Email"
            keyboardType="email-address"
            textContentType="username"
            autoComplete="email"
            autoCapitalize="none"
            autoCorrect={false}
            // Return stays dim until there is something to send (the name is optional).
            enablesReturnKeyAutomatically
            returnKeyType="next"
            submitBehavior="submit"
            onSubmitEditing={() => passwordRef.current?.focus()}
          />
          <Hairline />
          <Field
            ref={passwordRef}
            value={password}
            onChangeText={(next) => {
              if (error === shortMessage && next.length >= minLength) setError(null);
              setPassword(next);
            }}
            placeholder={isLogin ? 'Password' : `Password (${minLength}+ characters)`}
            accessibilityLabel={isLogin ? 'Password' : `Password, at least ${minLength} characters`}
            secureTextEntry
            textContentType={isLogin ? 'password' : 'newPassword'}
            autoComplete={isLogin ? 'current-password' : 'new-password'}
            passwordRules={`minlength: ${minLength};`}
            enablesReturnKeyAutomatically
            returnKeyType="go"
            onSubmitEditing={submitFromKeyboard}
          />
        </Label>

        <View style={{ marginHorizontal: space.gutter, marginTop: 14, gap: 8 }}>
          {!isLogin && signupSuccess ? (
            <>
              <BlancText variant="secondary">{signupSuccess}</BlancText>
              <BlancText variant="footnote" tone="graphite">
                Verification emails can land in spam, junk, or promotions.
              </BlancText>
              {pendingVerificationEmail || trimmedEmail ? (
                <TextLink
                  title={resendingVerification ? 'Resending…' : 'Resend verification email'}
                  onPress={() => void resendVerification()}
                  disabled={resendingVerification}
                />
              ) : null}
            </>
          ) : null}
          {isLogin && resetNote ? <BlancText variant="secondary">{resetNote}</BlancText> : null}
          {shownError ? (
            <BlancText variant="secondary" tone="live" accessibilityRole="alert">
              {shownError}
            </BlancText>
          ) : null}
          {!isLogin && !signupSuccess && !shownError && password.length > 0 && password.length < minLength ? (
            <BlancText variant="footnote" tone="graphite">
              {`At least ${minLength} characters`}
            </BlancText>
          ) : null}
          {!isLogin && showSignInPrompt ? <TextLink title="Go to sign in" onPress={() => switchMode(true)} /> : null}
          {isLogin ? (
            <View style={{ flexDirection: 'row', marginLeft: -6 }}>
              <TextLink
                title={sendingReset ? 'Sending link…' : 'Forgot password?'}
                accessibilityHint="Emails a link to choose a new password"
                disabled={sendingReset || busy}
                onPress={forgotPassword}
              />
            </View>
          ) : null}
        </View>

        <View style={{ marginHorizontal: space.inset, marginTop: 18, gap: 12 }}>
          <Capsule
            title={isLogin ? 'Sign in' : signupButtonLocked ? 'Check your email' : 'Create account'}
            size="large"
            fill
            busy={loading && provider === null && !(signupButtonLocked && !isLogin)}
            disabled={!canSubmit || provider !== null || (!isLogin && signupButtonLocked)}
            onPress={() => void submit()}
          />

          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12, marginVertical: 6 }}>
            <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.hairline }} />
            <BlancText variant="footnote" tone="graphite">
              or
            </BlancText>
            <View style={{ flex: 1, height: StyleSheet.hairlineWidth, backgroundColor: c.hairline }} />
          </View>

          <Capsule
            title="Continue with Apple"
            variant="quiet"
            size="large"
            fill
            busy={provider === 'apple'}
            disabled={busy && provider !== 'apple'}
            icon={<SymbolView name="apple.logo" size={17} tintColor={c.ink} />}
            onPress={() => void continueWith('apple')}
          />
          <Capsule
            title="Continue with Google"
            variant="quiet"
            size="large"
            fill
            busy={provider === 'google'}
            disabled={busy && provider !== 'google'}
            icon={
              <Image
                source={require('../../assets/images/google-g.svg')}
                tintColor={c.ink}
                style={{ width: 15, height: 15 }}
                accessible={false}
              />
            }
            onPress={() => void continueWith('google')}
          />
        </View>

        <View style={{ flexDirection: 'row', justifyContent: 'center', alignItems: 'center', marginTop: 26, ...(large ? { flexWrap: 'wrap' } : null) }}>
          <BlancText variant="secondary" tone="graphite">
            {isLogin ? 'No account?' : 'Have an account?'}
          </BlancText>
          <TextLink title={isLogin ? 'Sign up' : 'Sign in'} onPress={() => switchMode(!isLogin)} />
        </View>

        {/* Apple and Google can create an account from either mode, so the terms show in both. */}
        <BlancText variant="footnote" tone="graphite" style={{ marginHorizontal: space.gutter, marginTop: 22, textAlign: 'center' }}>
          {'By continuing, you confirm you’re 18 or older and agree to the '}
          <BlancText variant="footnote" tone="graphite" accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void openPage(TERMS_URL)}>
            Terms
          </BlancText>
          {' and '}
          <BlancText variant="footnote" tone="graphite" accessibilityRole="link" style={{ textDecorationLine: 'underline' }} onPress={() => void openPage(PRIVACY_URL)}>
            Privacy Policy
          </BlancText>
          .
        </BlancText>
        {/* FatSecret asks for its credit on a screen reached without signing in (docs/fatsecret.md). */}
        <BlancText
          variant="footnote"
          tone="graphite"
          accessibilityRole="link"
          onPress={() => void openPage('https://platform.fatsecret.com')}
          style={{ marginHorizontal: space.gutter, marginTop: 10, textAlign: 'center' }}>
          Brand food data powered by fatsecret Platform API
        </BlancText>
      </Animated.View>
    </KeyboardAwareScrollView>
  );
}
