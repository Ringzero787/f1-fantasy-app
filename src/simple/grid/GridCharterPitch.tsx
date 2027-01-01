/**
 * F-225: the nudge to charter a league, and the page that says why. Shown to the league's founder
 * on the LEAGUE tab (a line that NOT NOW rests for a week), the SUMMARY page (the offer card) and
 * the manager (a row beside LEAGUE SIZE). All three open the same page; only that page can buy.
 */
import React, { useCallback, useState } from 'react';
import { Platform, Pressable, ScrollView, Text, useWindowDimensions, View } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { MonoLabel } from './GridBits';
import { CHARTER_RED, charterFlagOn, charterOfferVisible, charterTester, isChartered } from './charter';
import { NUDGE_REST_MS, charterCover, charterPitchMode, charterReasons, nudgeResting } from './charterPitch';
import { CharterButton, CharterOfferCard, Sheet, SheetTitle } from './GridCharter';
import { PITWALL_CONTENT_OPEN } from '../../pitwall/gates';
import { PRODUCT_IDS } from '../../config/products';
import { isAmazonBuild } from '../../utils/storeDetection';
import { track } from '../../services/analytics.service';
import { useCurrentSeasonId } from '../../hooks/useCurrentSeason';
import { useAuthStore } from '../../store/auth.store';
import { usePrefsStore } from '../../store/prefs.store';
import { usePurchaseStore } from '../../store/purchase.store';
import { useRemoteConfigStore } from '../../store/remoteConfig.store';
import type { League } from '../../types';

type Place = 'tab' | 'summary' | 'manager';

export function GridCharterPitch({ league, players, pending, place }: { league: League; players: number; pending: boolean; place: Place }) {
  const { colors, family, mono, scaled } = useSimpleTheme();
  const { height } = useWindowDimensions();
  const user = useAuthStore((s) => s.user);
  const admin = useAuthStore((s) => s.isAdmin === true);
  const demo = useAuthStore((s) => s.isDemoMode);
  const flagOn = useRemoteConfigStore((s) => charterFlagOn(s.appConfig?.charter));
  const prices = usePurchaseStore((s) => s.storePrices);
  const busy = usePurchaseStore((s) => s.isPurchasing);
  const hiddenUntil = usePrefsStore((s) => s.charterNudgeHiddenUntil[league.id]);
  const rest = usePrefsStore((s) => s.restCharterNudge);
  const [open, setOpen] = useState(false);

  const season = useCurrentSeasonId();
  const price = prices[PRODUCT_IDS.PITWALL_CHARTER];
  const cover = charterCover(league.paidSlots);
  const now = Date.now();
  const offerVisible = charterOfferVisible({ flagOn, contentOpen: PITWALL_CONTENT_OPEN, amazon: isAmazonBuild, demo, price, tester: charterTester(Platform.OS, user?.testAccount) });
  const mode = charterPitchMode({ isOwner: !!user && league.ownerId === user.id, pending, chartered: isChartered(league, now), demo, amazon: isAmazonBuild, offerVisible, os: Platform.OS, admin, players, cover });

  const show = useCallback(() => { setOpen(true); track('charter_why_opened', { from: place }); }, [place]);
  const close = useCallback(() => setOpen(false), []);
  const notNow = useCallback(() => { setOpen(false); rest(league.id, Date.now() + NUDGE_REST_MS); }, [rest, league.id]);
  const buy = useCallback(() => {
    setOpen(false); // the store's own sheet cannot open over this one on iOS
    track('charter_buy_tapped', { from: place });
    void usePurchaseStore.getState().purchaseCharter(league.id);
  }, [league.id, place]);

  if (mode === 'hidden') return null;
  // the open page outlives its own nudge: NOT NOW closes both, nothing else may pull it away
  if (place === 'tab' && !open && nudgeResting(hiddenUntil, now)) return null;

  return (
    <>
      {place === 'summary' ? (
        <CharterOfferCard leagueName={league.name} price={price} onUnlock={show} busy={busy} />
      ) : place === 'manager' ? (
        <Pressable onPress={show} accessibilityRole="button" accessibilityLabel={`Pit Wall for everyone in ${league.name}${price ? `, ${price}` : ''}. See why`}
          style={({ pressed }) => ({ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12, paddingVertical: scaled(18), borderBottomWidth: 1, borderBottomColor: colors.borderLight, opacity: pressed ? 0.7 : 1 })}>
          <MonoLabel color={CHARTER_RED} style={{ flexShrink: 1 }}>PIT WALL FOR EVERYONE</MonoLabel>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 12 }}>
            {price ? <Text style={[mono(13), { color: colors.text.primary }]}>{price}</Text> : null}
            <Text style={{ color: colors.text.muted, fontSize: scaled(14) }}>›</Text>
          </View>
        </Pressable>
      ) : (
        <Pressable onPress={show} accessibilityRole="button" accessibilityLabel={`Charter ${league.name}: Pit Wall for everyone in it. See why`}
          style={({ pressed }) => ({ marginTop: 12, paddingVertical: scaled(13), paddingHorizontal: 14, borderRadius: 12, borderWidth: 1, borderColor: CHARTER_RED, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12, opacity: pressed ? 0.7 : 1 })}>
          <MonoLabel color={colors.text.primary} style={{ flexShrink: 1 }}>PIT WALL FOR YOUR LEAGUE</MonoLabel>
          <MonoLabel color={CHARTER_RED}>SEE WHY ›</MonoLabel>
        </Pressable>
      )}
      {open ? (
        <Sheet visible onClose={close}>
          <MonoLabel color={CHARTER_RED}>CHARTER</MonoLabel>
          <SheetTitle>{`Why charter ${league.name}?`}</SheetTitle>
          <ScrollView style={{ maxHeight: height * 0.5 }} contentContainerStyle={{ gap: 14, paddingBottom: 4 }}>
            {charterReasons({ players, charterPrice: price, passPrice: prices[PRODUCT_IDS.PITWALL_PASS], slotPrice: prices[PRODUCT_IDS.SLOT_PACK], charterSlotPrice: prices[PRODUCT_IDS.SLOT_PACK_CHARTER] }).map((r) => (
              <View key={r.title} accessible style={{ flexDirection: 'row', gap: 12 }}>
                <View style={{ width: 8, height: 8, borderRadius: 2, marginTop: scaled(6), backgroundColor: CHARTER_RED }} />
                <View style={{ flex: 1, gap: 3 }}>
                  <Text style={{ fontFamily: family.ui.bold, fontSize: scaled(14), lineHeight: scaled(19), color: colors.text.primary }}>{r.title}</Text>
                  <Text style={{ fontFamily: family.ui.regular, fontSize: scaled(13), lineHeight: scaled(19), color: colors.text.muted }}>{r.text}</Text>
                </View>
              </View>
            ))}
          </ScrollView>
          <View style={{ flexDirection: 'row' }}>
            <CharterButton label={mode === 'preview' ? 'NOT ON SALE YET' : mode === 'tooLarge' ? `COVERS ${cover} PLAYERS · YOU HAVE ${players}` : busy ? 'OPENING…' : `CHARTER THE LEAGUE · ${price}`} onPress={buy} disabled={mode !== 'buy' || busy} />
          </View>
          <MonoLabel color={colors.text.muted} style={{ textAlign: 'center' }}>{`ONE PAYMENT · ENDS 31 JAN ${Number(season) + 1}`}</MonoLabel>
          <MonoLabel color={colors.text.muted} style={{ textAlign: 'center', marginTop: -8 }}>DOES NOT RENEW</MonoLabel>
          <Pressable onPress={place === 'tab' ? notNow : close} accessibilityRole="button" style={{ alignItems: 'center', paddingVertical: 6 }}><MonoLabel>NOT NOW</MonoLabel></Pressable>
        </Sheet>
      ) : null}
    </>
  );
}
