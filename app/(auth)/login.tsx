import React, { useRef, useState } from 'react';
import { View, Text, Pressable, Platform } from 'react-native';
import { useTranslation } from 'react-i18next';
import { router } from 'expo-router';
import { useAuth } from '../../src/hooks/useAuth';
import { usePrefsStore } from '../../src/store/prefs.store';
import { useSimpleTheme } from '../../src/simple/hooks/useSimpleTheme';
import { AuthShell, AuthError, GridField, GridSocialButtons } from '../../src/simple/grid/GridAuthBits';
import { MonoLabel, PillButton } from '../../src/simple/grid/GridBits';
import { amazonWebSignIn } from '../../src/utils/amazonSignIn';
import { TESTER_REVEAL_MS, attemptTesterSignIn } from '../../src/utils/testerSignIn';

export default function LoginScreen() {
  const { t } = useTranslation();
  const { colors, family, scaled, mono, title } = useSimpleTheme();
  const { signIn, signInWithGoogle, signInWithApple, signInWithAmazon, enterDemoMode, isLoading, error, clearError } = useAuth();
  // F-205: the email form for demo and tester accounts. Nothing on screen points to it; holding
  // the footnote opens it. It signs in only: there is no way to make an account from here.
  const [testerOpen, setTesterOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [testerError, setTesterError] = useState<string | null>(null);
  // While a tester sign-in runs the store's error is not shown: on a failure it holds the
  // provider's own text for a moment before this screen replaces it.
  const [testerBusy, setTesterBusy] = useState(false);
  const testerInFlight = useRef(false);
  // F-226: one button, then the providers. The one this phone last used is offered alone until the
  // player logs out; anyone signed in never sees this page at all.
  const remembered = usePrefsStore((s) => s.signInWith);
  const [choosing, setChoosing] = useState(false);

  // TEMP dev-only: ?demo=1 on web enters demo mode for headless UI verification
  React.useEffect(() => {
    if (__DEV__ && typeof window !== 'undefined' && window.location?.search?.includes('demo=1')) {
      enterDemoMode();
      router.replace('/');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGoogleSignIn = async (idToken: string) => {
    clearError(); setTesterError(null);
    try { await signInWithGoogle(idToken); router.replace('/'); } catch { /* store holds the error */ }
  };
  const handleAppleSignIn = async (identityToken: string, nonce: string) => {
    clearError(); setTesterError(null);
    try { await signInWithApple(identityToken, nonce); router.replace('/'); } catch { /* store holds the error */ }
  };
  const handleAmazonSignIn = async () => {
    clearError(); setTesterError(null);
    try {
      // One flow: the code stays on the server (F-091), and the pill is hidden on a build that
      // cannot run it rather than falling back to the original exchange, which handed the code to
      // whatever app claimed the scheme (F-094).
      const { customToken, email } = await amazonWebSignIn();
      await signInWithAmazon(customToken, { email });
      router.replace('/');
    } catch (err) {
      if (err instanceof Error && err.message === 'Sign in cancelled') throw err;
    }
  };

  const handleTesterSignIn = async () => {
    // The return key can fire again while a sign-in is running; the button alone is disabled.
    if (testerInFlight.current || isLoading) return;
    testerInFlight.current = true;
    clearError();
    setTesterError(null);
    setTesterBusy(true);
    const result = await attemptTesterSignIn(email, password, signIn);
    testerInFlight.current = false;
    if (result.ok) { router.replace('/'); return; }
    // The store keeps the provider's own message, which names the failure. Show ours instead.
    clearError();
    setTesterBusy(false);
    if (result.clearPassword) setPassword('');
    setTesterError(t(result.reason === 'email' ? 'auth.errors.emailInvalid' : `auth.signIn.tester.${result.reason === 'password' ? 'passwordRequired' : result.reason}`));
  };

  return (
    <AuthShell onWordmarkLongPress={() => { enterDemoMode(); router.replace('/'); }}>
      <View style={{ gap: 18 }}>
        <View style={{ gap: 8 }}>
          <Text style={title}>{t('auth.signIn.title')}</Text>
          <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(12), lineHeight: scaled(18), color: colors.text.muted }}>
            {t('auth.signIn.subtitle')}
          </Text>
        </View>
        <AuthError messages={[...(testerError ? [testerError] : []), ...(error && !testerBusy ? [error] : [])]} />
        {!remembered && !choosing ? (
          <PillButton label={t('auth.signIn.start')} variant="primary" disabled={isLoading} onPress={() => { clearError(); setChoosing(true); }} />
        ) : <GridSocialButtons
          only={choosing ? null : remembered}
          onGoogleSignIn={handleGoogleSignIn}
          onAppleSignIn={handleAppleSignIn}
          /* Wired on every platform; whether the pill is actually shown is providerOrder's call —
             Android and Amazon yes, iOS no, by decision rather than capability (F-091). */
          onAmazonSignIn={handleAmazonSignIn}
          disabled={isLoading}
        />}
        {remembered && !choosing ? (
          <Pressable onPress={() => setChoosing(true)} disabled={isLoading} hitSlop={12} accessibilityRole="button" style={{ alignItems: 'center' }}>
            <MonoLabel>{t('auth.signIn.another')}</MonoLabel>
          </Pressable>
        ) : null}
        <Pressable onLongPress={() => setTesterOpen(true)} delayLongPress={TESTER_REVEAL_MS} accessible={false} style={Platform.OS === 'web' ? ({ cursor: 'auto', userSelect: 'none' } as object) : undefined}>
          <Text style={[mono(10, 'medium'), { color: colors.text.muted, textAlign: 'center', marginTop: 8 }]}>{t('auth.signIn.noPasswords')}</Text>
        </Pressable>
        {testerOpen && (
          <View style={{ gap: 14, marginTop: 8 }}>
            <MonoLabel style={{ textAlign: 'center' }}>{t('auth.signIn.tester.caption')}</MonoLabel>
            <GridField label={t('auth.register.emailLabel')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" returnKeyType="next" mono />
            <GridField label={t('auth.register.passwordLabel')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="current-password" returnKeyType="go" onSubmitEditing={handleTesterSignIn} mono />
            <PillButton label={isLoading ? t('auth.signIn.tester.submitting') : t('auth.signIn.tester.submit')} variant="primary" disabled={isLoading} onPress={handleTesterSignIn} />
          </View>
        )}
      </View>
    </AuthShell>
  );
}
