import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Pressable, ScrollView, Platform, RefreshControl } from 'react-native';
import { router } from 'expo-router';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useAuthStore } from '../../store/auth.store';
import { useLeagueStore } from '../../store/league.store';
import { MonoLabel, ScreenHeader } from './GridBits';
import { raceOptions, shortRaceName } from './raceLeaderboard';
import { GridMoonshotFeed } from './GridMoonshotFeed';
import { moonshotFeedInputs } from './moonshotSeason';
import { useMoonshotStore } from '../../store/moonshot.store';
import { useLockoutStatus } from '../../hooks/useLockoutStatus';
import { moonshotAvailability } from './moonshot';
import { useMoonshotConfig } from '../hooks/useMoonshotConfig';
import { GridRoundReportSheet } from './GridRoundReport';
import { clearRoundReportCache } from '../hooks/useRoundReport';
import { SHOWCASE_RESULT_ROUND } from './showcaseData';
import { useRemoteConfigStore } from '../../store/remoteConfig.store';
import { usePurchaseStore } from '../../store/purchase.store';
import { PRODUCT_IDS } from '../../config/products';
import { PITWALL_CONTENT_OPEN } from '../../pitwall/gates';
import { isAmazonBuild } from '../../utils/storeDetection';
import { charterFlagOn, charterOfferVisible, charterTester, isChartered } from './charter';
import { CharterMemberLine, CharterOfferCard, CharterOnCard, shareCharter } from './GridCharter';
import { summaryRowLabel } from './leagueSummary';

/**
 * The league's SUMMARY page (owner request 2026-11-30). The LEAGUE tab keeps only the standings and
 * one SUMMARY row; everything else about the league lives here: the latest round report, the season's
 * Moonshots, the Charter cards, and MANAGE LEAGUE for the owner.
 */
export function GridLeagueSummary({ leagueId, raceId }: { leagueId?: string; raceId?: string }) {
  const { colors, spacing, scaled } = useSimpleTheme();
  const user = useAuthStore((s) => s.user);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  const userId = user?.id ?? null;
  const leagues = useLeagueStore((s) => s.leagues);
  const members = useLeagueStore((s) => s.members);
  const league = leagueId ? leagues.find((l) => l.id === leagueId) ?? null : null;
  const loadUserLeagues = useLeagueStore((s) => s.loadUserLeagues);
  // F-175: a member still waiting for approval sees no league content (as on the tab), even here by a direct link
  const pending = useLeagueStore((s) => !!leagueId && s.pendingLeagueIds.includes(leagueId));
  // a cold start straight to this route (deep link, restored state) has no league list yet
  useEffect(() => { if (userId && !league) void loadUserLeagues(userId); }, [userId, !!league]); // eslint-disable-line react-hooks/exhaustive-deps
  const races = useRemoteConfigStore((s) => s.races);

  const goBack = useCallback(() => (router.canGoBack() ? router.back() : router.replace('/(simple)' as never)), []);
  const isOwner = !!league && !!userId && league.ownerId === userId;
  const goManager = useCallback(() => {
    if (league) router.push({ pathname: '/(simple)/league-manager', params: { leagueId: league.id } } as never);
  }, [league]);

  // The race the tab had on screen (F-120), else the latest round with a recorded leaderboard.
  const resultIds = league?.raceResultIds ?? (isDemoMode && league ? races.filter((r) => r.round === SHOWCASE_RESULT_ROUND).map((r) => r.id) : []);
  const options = useMemo(() => raceOptions(races as never, resultIds), [races, resultIds.join('|')]); // eslint-disable-line react-hooks/exhaustive-deps
  const picked = raceId ? options.find((o) => o.raceId === raceId) : undefined;
  const reportRaceId = picked?.raceId ?? options[0]?.raceId ?? null;
  const reportLabel = (picked ?? options[0])?.label ?? null;
  const [reportId, setReportId] = useState<string | null>(null);

  // Moonshots for the season (F-182), the card that used to sit above the standings.
  const moonshotCfg = useMoonshotConfig();
  const lockout = useLockoutStatus();
  const moonshotAvail = moonshotAvailability(moonshotCfg, lockout.nextRace?.round);
  const board = useMoonshotStore((s) => s.board);
  const activity = useMoonshotStore((s) => s.activity);
  const activityFor = useMoonshotStore((s) => s.activityFor);
  const loadBoard = useMoonshotStore((s) => s.loadBoard);
  const loadActivity = useMoonshotStore((s) => s.loadActivity);
  const moonshotOn = moonshotCfg.enabled;
  useEffect(() => {
    if (!moonshotOn || !league) return;
    loadActivity(league.id);
    if (moonshotAvail === 'open' && lockout.nextRace) loadBoard(league.id, lockout.nextRace.id);
  }, [moonshotOn, moonshotAvail, league?.id, lockout.nextRace?.id, loadActivity, loadBoard]); // eslint-disable-line react-hooks/exhaustive-deps
  const feedIn = moonshotFeedInputs({ enabled: moonshotOn, availability: moonshotAvail, nextRaceId: lockout.nextRace?.id ?? null, leagueId: league?.id ?? null, board, activity, activityFor });

  // Charter (F-175 slice 4), moved here from the tab.
  const now = Date.now();
  const chartered = isChartered(league, now);
  const charterFlag = useRemoteConfigStore((s) => charterFlagOn(s.appConfig?.charter));
  const charterPrice = usePurchaseStore((s) => s.storePrices[PRODUCT_IDS.PITWALL_CHARTER]);
  const charterBusy = usePurchaseStore((s) => s.isPurchasing);
  const offerVisible = charterOfferVisible({ flagOn: charterFlag, contentOpen: PITWALL_CONTENT_OPEN, amazon: isAmazonBuild, demo: isDemoMode, price: charterPrice, tester: charterTester(Platform.OS, user?.testAccount) });
  const unlock = useCallback(() => {
    if (league && isOwner && offerVisible) void usePurchaseStore.getState().purchaseCharter(league.id);
  }, [league, isOwner, offerVisible]);
  const onShareCharter = useCallback(async () => {
    if (league) await shareCharter(league, user?.displayName ?? league.ownerName);
  }, [league, user?.displayName]);

  const [refreshing, setRefreshing] = useState(false);
  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    clearRoundReportCache();
    if (moonshotOn && league) await loadActivity(league.id, true).catch(() => {});
    if (userId) await loadUserLeagues(userId);
    setRefreshing(false);
  }, [moonshotOn, league, userId, loadActivity, loadUserLeagues]);

  const managePill = isOwner && !isDemoMode && !pending ? (
    <Pressable onPress={goManager} hitSlop={12} accessibilityRole="button" accessibilityLabel={`Manage ${league?.name ?? 'league'}`} accessibilityHint="League size, invites and requests">
      <MonoLabel color={colors.primary}>MANAGE LEAGUE ›</MonoLabel>
    </Pressable>
  ) : undefined;

  return (
    <View style={{ flex: 1 }}>
      <ScreenHeader statusLeft="← BACK" onStatusLeftPress={goBack} statusRight={league ? league.name.toUpperCase() : undefined} statusRightAccent={false} title="Summary" right={managePill} />
      {!league || pending ? (
        <View style={{ paddingHorizontal: spacing.xl, paddingTop: 24 }}>
          <MonoLabel color={colors.text.muted}>{pending ? `WAITING ON ${(league?.ownerName || 'THE OWNER').toUpperCase()}` : 'LOADING LEAGUE…'}</MonoLabel>
        </View>
      ) : (
        <ScrollView contentContainerStyle={{ paddingHorizontal: spacing.xl, paddingTop: 18, paddingBottom: 32, gap: 12 }} showsVerticalScrollIndicator={false}
          refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}>
          {reportRaceId ? (
            <Pressable
              onPress={() => setReportId(reportRaceId)}
              accessibilityRole="button"
              accessibilityLabel={`Round report${reportLabel ? `, ${reportLabel}` : ''}`}
              accessibilityHint="How everyone in the league did in this race"
              style={({ pressed }) => ({ paddingVertical: scaled(12), paddingHorizontal: 14, borderRadius: 12, backgroundColor: colors.card, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', columnGap: 12, rowGap: 6, opacity: pressed ? 0.7 : 1 })}
            >
              <MonoLabel color={colors.text.primary} style={{ flexShrink: 1 }}>{summaryRowLabel('ROUND REPORT', reportLabel)}</MonoLabel>
              <MonoLabel color={colors.primary} style={{ marginLeft: 'auto' }}>HOW THE LEAGUE DID →</MonoLabel>
            </Pressable>
          ) : null}
          {chartered && !isOwner ? <CharterMemberLine ownerName={league.ownerName || 'The owner'} /> : null}
          {isOwner && chartered ? <CharterOnCard leagueName={league.name} onShare={onShareCharter} /> : null}
          {isOwner && !chartered && offerVisible && charterPrice ? <CharterOfferCard leagueName={league.name} price={charterPrice} onUnlock={unlock} busy={charterBusy} /> : null}
          {feedIn.show ? (
            <GridMoonshotFeed board={feedIn.board} activity={feedIn.activity} cfg={moonshotCfg}
              teamOf={(uid) => { const m = members.find((x) => x.userId === uid); return m?.teamName || m?.displayName || 'Team'; }}
              raceLabel={lockout.nextRace ? `RD ${lockout.nextRace.round} · ${shortRaceName(lockout.nextRace.name).toUpperCase()}` : null}
              onOpenRace={setReportId} />
          ) : null}
          {!reportRaceId && !feedIn.show ? <MonoLabel color={colors.text.muted}>NOTHING TO REPORT YET</MonoLabel> : null}
        </ScrollView>
      )}
      {reportId && league && !pending ? <GridRoundReportSheet leagueId={league.id} raceId={reportId} resultIds={league.raceResultIds} leagueName={league.name} inviteCode={league.inviteCode} onClose={() => setReportId(null)} /> : null}
    </View>
  );
}
