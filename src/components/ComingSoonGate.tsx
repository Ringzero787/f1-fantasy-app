import React, { useState } from 'react';
import { View, Text, Modal } from 'react-native';
import { useTranslation } from 'react-i18next';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../store/auth.store';
import { useRemoteConfigStore } from '../store/remoteConfig.store';
import { usePitWallStore } from '../store/pitwall.store';
import { useSimpleTheme } from '../simple/hooks/useSimpleTheme';
import { MonoLabel, PillButton } from '../simple/grid/GridBits';
import { comingSoonVisible } from '../utils/comingSoon';

/**
 * F-207: the "coming soon" screen, over the whole app, while `config/app.comingSoon.enabled` is
 * true and the signed-in account is neither an admin nor a demo account. The rules are in
 * src/utils/comingSoon.ts. Renders nothing in every other case.
 *
 * The one thing a gated player can do is sign out, which is also how a tester gets to the login
 * screen to use a demo account.
 */
export function ComingSoonGate() {
  const { t } = useTranslation();
  const { colors, family, scaled, spacing } = useSimpleTheme();
  const block = useRemoteConfigStore((s) => s.appConfig.comingSoon);
  const isAuthenticated = useAuthStore((s) => s.isAuthenticated);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  const isAdmin = useAuthStore((s) => s.isAdmin);
  const testAccount = useAuthStore((s) => s.user?.testAccount);
  const signOut = useAuthStore((s) => s.signOut);
  const clearPitWall = usePitWallStore((s) => s.clear);
  const [leaving, setLeaving] = useState(false);

  if (!comingSoonVisible({ block, isAuthenticated, isDemoMode, isAdmin, testAccount })) return null;

  const leave = async () => {
    if (leaving) return;
    setLeaving(true);
    // as the profile screen's sign-out: the login screen follows whether or not the call succeeded
    try { await signOut(); } catch { /* signed out locally either way */ } finally {
      clearPitWall();
      router.replace('/(auth)/login');
      setLeaving(false);
    }
  };

  return (
    // onRequestClose does nothing on purpose: Android's back button must not dismiss the gate
    <Modal visible animationType="fade" onRequestClose={() => {}}>
      <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface }}>
        <View style={{ flex: 1, paddingHorizontal: spacing.xl, paddingTop: 24, paddingBottom: 34 }}>
          <MonoLabel>{t('comingSoon.caption')}</MonoLabel>
          <View style={{ flex: 1, justifyContent: 'center' }}>
            <Text accessibilityRole="header" style={{ fontFamily: family.ui.black, fontSize: scaled(34), lineHeight: scaled(36), letterSpacing: -1, textTransform: 'uppercase', color: colors.text.primary }}>
              {t('comingSoon.title')}
            </Text>
            <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(16), lineHeight: scaled(23), color: colors.text.secondary, marginTop: 14 }}>
              {t('comingSoon.body')}
            </Text>
          </View>
          <PillButton label={t(leaving ? 'comingSoon.signingOut' : 'comingSoon.signOut')} variant="outline" disabled={leaving} onPress={leave} />
        </View>
      </SafeAreaView>
    </Modal>
  );
}
