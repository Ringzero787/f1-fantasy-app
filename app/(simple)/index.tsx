import React, { useState, useEffect, useCallback, useRef, useSyncExternalStore } from 'react';
import { View, StatusBar, Animated, useWindowDimensions } from 'react-native';
import { SafeAreaView, useSafeAreaInsets } from 'react-native-safe-area-context';
import { router, useLocalSearchParams } from 'expo-router';
import { GridTeamPanel } from '../../src/simple/grid/GridTeamPanel';
import { SegmentPill } from '../../src/simple/grid/GridBits';
import { GridWeekendRecap } from '../../src/simple/grid/GridWeekendRecap';
import { GridLeaguePanel } from '../../src/simple/grid/GridLeaguePanel';
import { useSimpleTeam } from '../../src/simple/hooks/useSimpleTeam';
import { useSimpleTheme } from '../../src/simple/hooks/useSimpleTheme';
import { useAdminStore } from '../../src/store/admin.store';
import { useRaceScoresStore } from '../../src/store/raceScores.store';
import { usePitWallStore } from '../../src/store/pitwall.store';
import { useAuthStore } from '../../src/store/auth.store';
import { useLeagueStore } from '../../src/store/league.store';
import { useConnectionStore } from '../../src/store/connection.store';
import { useLineupDraftStore } from '../../src/store/lineupDraft.store';
import { heldInvite, onInvite, takeInvite } from '../../src/utils/inviteLink';
import { useSecondTeamStore } from '../../src/store/secondTeam.store';
import { useRemoteConfigStore } from '../../src/store/remoteConfig.store';

type Tab = 'team' | 'league';
const FADE_MS = 150;

export default function SimpleMainScreen() {
  const { colors, isDark, spacing } = useSimpleTheme();
  const insets = useSafeAreaInsets();
  const params = useLocalSearchParams<{ tab?: string; at?: string }>();
  const [tab, setTab] = useState<Tab>('team');
  const [refreshing, setRefreshing] = useState(false);
  const { team, loadUserTeams } = useSimpleTeam();
  const syncCompletedRaces = useAdminStore((s) => s.syncCompletedRaces);
  const loadMarketCache = useAdminStore((s) => s.loadMarketCache);
  const fetchLastRaceScores = useRaceScoresStore((s) => s.fetchLastRaceScores);
  const refreshPitWall = usePitWallStore((s) => s.refresh);
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const loadUserLeagues = useLeagueStore((s) => s.loadUserLeagues);

  useEffect(() => {
    loadUserTeams();
    syncCompletedRaces();
    loadMarketCache();
    // The pass claim and, for holders, this round's projections.
    refreshPitWall();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- initial load only
  }, []);

  // F-217: a lineup saved on this phone and not sent yet
  const isDemoMode = useAuthStore((s) => s.isDemoMode);
  useEffect(() => { if (userId && !isDemoMode) void useLineupDraftStore.getState().resume(userId); }, [userId, isDemoMode]);

  // F-216: the signal is back. The config store's retry is what notices; bring the rest up to date.
  const offline = useConnectionStore((s) => s.offline);
  const wasOffline = useRef(false);
  useEffect(() => {
    if (wasOffline.current && !offline) { loadUserTeams(); syncCompletedRaces(); loadMarketCache(); fetchLastRaceScores(true); refreshPitWall(); if (userId) loadUserLeagues(userId); }
    wasOffline.current = offline;
    // eslint-disable-next-line react-hooks/exhaustive-deps -- on the change only
  }, [offline]);

  // F-216: the saved season can be last year's until the server answers
  const seasonId = useRemoteConfigStore((s) => s.getCurrentSeasonId());
  useEffect(() => { fetchLastRaceScores(true); }, [seasonId, fetchLastRaceScores]);

  // F-227: an invite link, tapped now or while signed out, opens the join form with its code
  const invite = useSyncExternalStore(onInvite, heldInvite, heldInvite);
  useEffect(() => {
    const code = invite ? takeInvite() : null;
    if (!code) return;
    setTab('league');
    router.push({ pathname: '/(simple)/league-manager', params: { step: 'join', code } } as never);
  }, [invite]);

  // F-228: a second team started on the profile page is named on the Team tab
  const secondTeamAsked = useSecondTeamStore((s) => s.asked);
  useEffect(() => { if (useSecondTeamStore.getState().creating) setTab('team'); }, [secondTeamAsked]);

  // F-223: a tapped league notification; `at` makes a second tap count
  useEffect(() => { if (params.tab === 'league') setTab('league'); }, [params.tab, params.at]);

  const onRefresh = useCallback(async () => {
    setRefreshing(true);
    useLineupDraftStore.getState().flush();
    // A pull to refresh forces the auth token, which is what picks up a pass bought on the web.
    await Promise.all([useRemoteConfigStore.getState().refresh(), loadUserTeams(), syncCompletedRaces(), loadMarketCache(), fetchLastRaceScores(true), refreshPitWall(true)]);
    setRefreshing(false);
  }, [loadUserTeams, syncCompletedRaces, loadMarketCache, fetchLastRaceScores, refreshPitWall]);

  // Both panels stay mounted; switching is a 150 ms cross-fade.
  const teamOpacity = useRef(new Animated.Value(tab === 'team' ? 1 : 0)).current;
  useEffect(() => {
    Animated.timing(teamOpacity, { toValue: tab === 'team' ? 1 : 0, duration: FADE_MS, useNativeDriver: true }).start();
  }, [tab, teamOpacity]);
  const leagueOpacity = teamOpacity.interpolate({ inputRange: [0, 1], outputRange: [1, 0] });

  const { width } = useWindowDimensions();
  const isTablet = width >= 600;
  const contentMaxWidth = isTablet ? 640 : undefined;
  const hasLeague = !!team?.leagueId;

  return (
    <SafeAreaView style={{ flex: 1, backgroundColor: colors.surface }} edges={['top']}>
      <StatusBar barStyle={isDark ? 'light-content' : 'dark-content'} />
      <View style={[{ flex: 1 }, isTablet && { alignItems: 'center' }]}>
        <View style={[{ flex: 1, width: '100%' }, contentMaxWidth ? { maxWidth: contentMaxWidth } : null]}>
          <Animated.View
            style={{ ...absoluteFill, opacity: teamOpacity, paddingTop: 12, zIndex: tab === 'team' ? 2 : 1, pointerEvents: tab === 'team' ? 'auto' : 'none' }}
          >
            <GridTeamPanel refreshing={refreshing} onRefresh={onRefresh} />
          </Animated.View>
          <Animated.View
            style={{ ...absoluteFill, opacity: leagueOpacity, paddingTop: 12, zIndex: tab === 'league' ? 2 : 1, pointerEvents: tab === 'league' ? 'auto' : 'none' }}
          >
            <GridLeaguePanel />
          </Animated.View>
        </View>
      </View>

      {/* TEAM / LEAGUE tab pill */}
      <View style={[{ paddingHorizontal: spacing.xl, paddingTop: 10, paddingBottom: Math.max(insets.bottom, 12) + 22, backgroundColor: colors.surface, width: '100%' }, isTablet && { maxWidth: contentMaxWidth, alignSelf: 'center' }]}>
        <SegmentPill<Tab>
          value={tab}
          onChange={setTab}
          segments={[
            { key: 'team', label: 'TEAM' },
            { key: 'league', label: 'LEAGUE', badge: !hasLeague },
          ]}
        />
      </View>

      {/* Self-gating: shows once per completed race the team was scored for */}
      <GridWeekendRecap />
    </SafeAreaView>
  );
}

const absoluteFill = { position: 'absolute' as const, left: 0, right: 0, top: 0, bottom: 0 };
