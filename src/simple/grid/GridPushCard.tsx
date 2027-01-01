import React from 'react';
import { View, Text, Platform } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useAuthStore } from '../../store/auth.store';
import { useNotificationStore } from '../../store/notification.store';
import { isAmazonBuild } from '../../utils/storeDetection';
import { PillButton } from './GridBits';
import { offerPush } from './pushOffer';

/** F-223: says what the notifications are for before the phone asks. Shown to players in a league. */
export function GridPushCard() {
  const { colors, family, scaled } = useSimpleTheme();
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const demo = useAuthStore((s) => s.isDemoMode);
  const permission = useNotificationStore((s) => s.pushPermission);
  const declined = useNotificationStore((s) => s.pushDeclined);
  const turnOn = useNotificationStore((s) => s.turnOnPush);
  const decline = useNotificationStore((s) => s.declinePush);
  if (!userId || !offerPush({ permission, declined, demo, amazon: isAmazonBuild, web: Platform.OS === 'web' })) return null;
  return (
    <View style={{ marginTop: 12, borderWidth: 1, borderColor: colors.borderStrong, backgroundColor: colors.card, borderRadius: 14, padding: scaled(14), gap: 8 }}>
      <Text accessibilityRole="header" style={{ fontFamily: family.ui.black, fontSize: scaled(15), lineHeight: scaled(20), color: colors.text.primary }}>Get league news on your phone</Text>
      <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(13), lineHeight: scaled(19), color: colors.text.secondary }}>
        We’ll tell you when the league owner posts, when results are in, and when your team has empty seats.
      </Text>
      <View style={{ flexDirection: 'row', gap: 8, marginTop: 4 }}>
        <PillButton label="TURN ON" variant="primary" onPress={() => { void turnOn(userId).catch(() => undefined); }} style={{ flex: 1 }} />
        <PillButton label="NOT NOW" variant="outline" onPress={decline} style={{ flex: 1 }} />
      </View>
    </View>
  );
}
