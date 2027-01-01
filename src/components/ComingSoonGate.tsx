import React, { useEffect, useState } from 'react';
import { View, Text, StyleSheet } from 'react-native';
import { useTranslation } from 'react-i18next';
import { router } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { useAuthStore } from '../store/auth.store';
import { useRemoteConfigStore } from '../store/remoteConfig.store';
import { usePitWallStore } from '../store/pitwall.store';
import { usePrefsStore } from '../store/prefs.store';
import { useSimpleTheme } from '../simple/hooks/useSimpleTheme';
import { MonoLabel, PillButton } from '../simple/grid/GridBits';
import { comingSoonVisible, COMING_SOON_RECHECK_MS } from '../utils/comingSoon';

/**
 * F-207: the "coming soon" screen, over the whole app, while `config/app.comingSoon.enabled` is
 * true and the signed-in account is neither an admin nor a demo account. The rules are in
 * src/utils/comingSoon.ts. Renders nothing in every other case.
 *
 * A covering view, not a Modal: the version gate is a Modal, and two native modals at once do not
 * stack reliably on iOS. As a view it sits under that gate, so a required update shows over it.
 * Nothing is dismissed by the Android back button because there is nothing to dismiss; the button
 * acts on the screens underneath, unseen, and in the end leaves the app.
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

  const visible = comingSoonVisible({ block, isAuthenticated, isDemoMode, isAdmin, testAccount });

  // While the screen is up, ask the server again every few minutes: a player looking at it on the
  // day the season opens must not have to restart the app. A failed read keeps the last copy.
  useEffect(() => {
    if (!visible) return undefined;
    const timer = setInterval(() => { void useRemoteConfigStore.getState().initialize(); }, COMING_SOON_RECHECK_MS);
    return () => clearInterval(timer);
  }, [visible]);

  if (!visible) return null;

  const leave = async () => {
    if (leaving) return;
    setLeaving(true);
    try {
      await signOut();
    } catch {
      // the store keeps the session when the server call fails, which would leave this screen up
      // with no way out: drop the session on this device regardless
      useAuthStore.getState().setUser(null);
      usePrefsStore.getState().setSignInWith(null);
    } finally {
      clearPitWall();
      router.replace('/(auth)/login');
      setLeaving(false);
    }
  };

  return (
    <View style={[StyleSheet.absoluteFill, styles.cover, { backgroundColor: colors.surface }]} accessibilityViewIsModal importantForAccessibility="yes">
      <SafeAreaView style={{ flex: 1 }}>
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
    </View>
  );
}

const styles = StyleSheet.create({
  // above every screen; the launch reveal (zIndex 9999) still plays over it
  cover: { zIndex: 9000, elevation: 9000 },
});
