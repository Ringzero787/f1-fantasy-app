import React, { useState } from 'react';
import { View, Text, Pressable } from 'react-native';
import { useTranslation } from 'react-i18next';
import { router } from 'expo-router';
import { useAuth } from '../../src/hooks/useAuth';
import { useSimpleTheme } from '../../src/simple/hooks/useSimpleTheme';
import { AuthShell, AuthError, GridField, GridSocialButtons } from '../../src/simple/grid/GridAuthBits';
import { MonoLabel, PillButton } from '../../src/simple/grid/GridBits';
import { amazonWebSignIn } from '../../src/utils/amazonSignIn';
import { TESTER_REVEAL_MS, testerSignInProblem, testerSignInFailure } from '../../src/utils/testerSignIn';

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

  // TEMP dev-only: ?demo=1 on web enters demo mode for headless UI verification
  React.useEffect(() => {
    if (__DEV__ && typeof window !== 'undefined' && window.location?.search?.includes('demo=1')) {
      enterDemoMode();
      router.replace('/');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const handleGoogleSignIn = async (idToken: string) => {
    clearError();
    try { await signInWithGoogle(idToken); router.replace('/'); } catch { /* store holds the error */ }
  };
  const handleAppleSignIn = async (identityToken: string, nonce: string, displayName?: string | null) => {
    clearError();
    try { await signInWithApple(identityToken, nonce, displayName ?? undefined); router.replace('/'); } catch { /* store holds the error */ }
  };
  const handleAmazonSignIn = async () => {
    clearError();
    try {
      // One flow: the code stays on the server (F-091), and the pill is hidden on a build that
      // cannot run it rather than falling back to the original exchange, which handed the code to
      // whatever app claimed the scheme (F-094).
      const { customToken, displayName, email } = await amazonWebSignIn();
      await signInWithAmazon(customToken, { displayName, email });
      router.replace('/');
    } catch (err) {
      if (err instanceof Error && err.message === 'Sign in cancelled') throw err;
    }
  };

  const handleTesterSignIn = async () => {
    clearError();
    const problem = testerSignInProblem(email, password);
    if (problem) { setTesterError(t(problem === 'email' ? 'auth.errors.emailInvalid' : 'auth.signIn.tester.passwordRequired')); return; }
    setTesterError(null);
    try {
      await signIn(email.trim(), password);
      router.replace('/');
    } catch (err) {
      // The store keeps the provider's own message, which names the failure. Show ours instead.
      clearError();
      setPassword('');
      setTesterError(t(`auth.signIn.tester.${testerSignInFailure(err)}`));
    }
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
        <AuthError messages={[...(testerError ? [testerError] : []), ...(error ? [error] : [])]} />
        <GridSocialButtons
          onGoogleSignIn={handleGoogleSignIn}
          onAppleSignIn={handleAppleSignIn}
          /* Wired on every platform; whether the pill is actually shown is providerOrder's call —
             Android and Amazon yes, iOS no, by decision rather than capability (F-091). */
          onAmazonSignIn={handleAmazonSignIn}
          disabled={isLoading}
        />
        <Pressable onLongPress={() => setTesterOpen(true)} delayLongPress={TESTER_REVEAL_MS} accessible={false}>
          <Text style={[mono(10, 'medium'), { color: colors.text.muted, textAlign: 'center', marginTop: 8 }]}>{t('auth.signIn.noPasswords')}</Text>
        </Pressable>
        {testerOpen && (
          <View style={{ gap: 14, marginTop: 8 }}>
            <MonoLabel style={{ textAlign: 'center' }}>{t('auth.signIn.tester.caption')}</MonoLabel>
            <GridField label={t('auth.register.emailLabel')} value={email} onChangeText={setEmail} keyboardType="email-address" autoCapitalize="none" autoCorrect={false} autoComplete="email" mono />
            <GridField label={t('auth.register.passwordLabel')} value={password} onChangeText={setPassword} secureTextEntry autoCapitalize="none" autoCorrect={false} autoComplete="current-password" onSubmitEditing={handleTesterSignIn} mono />
            <PillButton label={isLoading ? t('auth.signIn.tester.submitting') : t('auth.signIn.tester.submit')} variant="primary" disabled={isLoading} onPress={handleTesterSignIn} />
          </View>
        )}
      </View>
    </AuthShell>
  );
}
