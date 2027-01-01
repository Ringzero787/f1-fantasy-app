import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { View, Text, ScrollView, Pressable, TextInput, RefreshControl, Alert, useWindowDimensions } from 'react-native';
import { router } from 'expo-router';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useSimpleTeam } from '../hooks/useSimpleTeam';
import { useLockoutStatus } from '../../hooks/useLockoutStatus';
import { useAuthStore } from '../../store/auth.store';
import { useLeagueStore } from '../../store/league.store';
import { useRemoteConfigStore } from '../../store/remoteConfig.store';
import { useCurrentSeasonId } from '../../hooks/useCurrentSeason';
import { useRaceScoresStore } from '../../store/raceScores.store';
import { useAdminStore } from '../../store/admin.store';
import { TEAM_SIZE } from '../../config/constants';
import { PRICING_CONFIG } from '../../config/pricing.config';
import { useAceMaxPrice } from '../../utils/aceLine';
import { maybeRequestReview } from '../../utils/reviewPrompt';
import { GridCreateTeam } from './GridCreateTeam';
import { constructorShortName, driverNumber } from './entityNames';
import { GridAvatar, MonoLabel, ScreenHeader } from './GridBits';
import { useProfileNameAsked } from './GridProfileNamePrompt';
import { GridTile } from './GridTile';
import { GridTileSheet, sheetTargetFor, type SheetTarget, type SheetMoonshot } from './GridTileSheet';
import { GridMoonshotSheet, type MoonshotTarget } from './GridMoonshotSheet';
import { GridMoonshotCard } from './GridMoonshotCard';
import { GridMoonshotLive } from './GridMoonshotLive';
import { useAceCallPrompt, aceCallWorthOpening } from './aceCallPrompt';
import { useIsFocused } from '@react-navigation/native';
import { GridMoonshotCoach } from './GridMoonshotCoach';
import { GridNoticeBanner } from './GridNoticeBanner';
import { GridFreshness } from './GridFreshness';
import { GridDraftBanner } from './GridDraftBanner';
import { isOnItsWay, teamWithDraft } from './lineupDraft';
import { useLineupDraftStore } from '../../store/lineupDraft.store';
import { useNotice } from '../hooks/useNotice';
import { useMoonshotStore } from '../../store/moonshot.store';
import { useMoonshotLive } from '../hooks/useMoonshotLive';
import { track } from '../../services/analytics.service';
import { UNDERCUT_GLYPH, counterLines, moonshotAvailability, raceWindow, tokensLeftOf } from './moonshot';
import { useMoonshotConfig } from '../hooks/useMoonshotConfig';
import { useTeamStore } from '../../store/team.store';
import { runStoreAction } from './storeAction';
import { teamText } from './shareTeam';
import { shareText } from './shareText';
import { computeTiles, lineupStatus, openSlotCount, rosterRacePoints, rosterConstructor, type GridTile as Tile } from './tileState';
import { rosterLiveScore, signedScore, tileLiveScore } from './liveScore';
import { formatLockStatus, formatRoundStatus, seasonProgress, seasonRoundTotal } from './lockStatus';
import { serverAceLocked } from '../../utils/lockout';
import { serverRosterLock } from '../../utils/lockout'; // own line: aceGateShape.test pins the one above
import { rosterLocked, unlockConfirmText, unlockLimit, unlockOffer, unlockOpenUntil } from '../../utils/lineupUnlock';
import { usePitWallStore } from '../../store/pitwall.store';
import { aceAdvice, aceAdviceLine, aceVerdictFor, projectionsAreForRound } from '../../pitwall/aceAdvice';
import { SHOWCASE_ENABLED } from './showcaseData';
import { usePrefsStore } from '../../store/prefs.store';
import { teamSeasonPoints } from './seasonPoints';

interface Props {
  refreshing: boolean;
  onRefresh: () => void;
}

// Header + stat row + lineup label + 2-column tile grid (TRANSITION.md §4).
export const GridTeamPanel = React.memo(function GridTeamPanel({ refreshing, onRefresh }: Props) {
  const { colors, family, spacing, scaled, title, mono } = useSimpleTheme();
  const { width } = useWindowDimensions();
  const stackStats = usePrefsStore((s) => s.displayScale) > 1.15;
  const {
    team: serverTeam, hasTeam, createTeam, setAce, setAceConstructor, clearAce, updateTeamName, removeDriver, removeConstructor,
    teamCount, activeTeamIndex, canCreateSecondTeam, switchTeam,
  } = useSimpleTeam();
  const lockoutInfo = useLockoutStatus();
  const user = useAuthStore((s) => s.user);
  const races = useRemoteConfigStore((s) => s.races);
  const remoteDrivers = useRemoteConfigStore((s) => s.drivers);
  const aceLine = useAceMaxPrice();
  const leagueMembers = useLeagueStore((s) => s.members);
  const loadLeagueMembers = useLeagueStore((s) => s.loadLeagueMembers);
  const driverPrices = useAdminStore((s) => s.driverPrices);
  const constructorPrices = useAdminStore((s) => s.constructorPrices);
  const lastRaceScores = useRaceScoresStore((s) => s.lastRaceScores);
  const prevRaceScores = useRaceScoresStore((s) => s.prevRaceScores);
  const fetchLastRaceScores = useRaceScoresStore((s) => s.fetchLastRaceScores);

  const [editingName, setEditingName] = useState(false);
  const [newName, setNewName] = useState('');
  const [creatingSecondTeam, setCreatingSecondTeam] = useState(false);
  const [now, setNow] = useState(() => new Date());
  const [sheetId, setSheetId] = useState<string | null>(null);
  // F-217: the lineup as the player saved it, while the server has not confirmed it yet
  const draft = useLineupDraftStore((s) => (serverTeam ? s.drafts[serverTeam.id] : undefined));
  const saving = isOnItsWay(draft, now.getTime());
  const team = useMemo(() => teamWithDraft(serverTeam, draft, now.getTime()), [serverTeam, draft, now]);
  const teamConstructor = team ? rosterConstructor(team) : null;
  const waitForSave = () => { if (saving) Alert.alert('Lineup not confirmed yet', 'You can change this once your lineup has reached the server.'); return saving; };
  // F-108: Moonshot — config from config/app, the season's calls from the store
  const moonshotCfg = useMoonshotConfig();
  const nextRace = lockoutInfo.nextRace;
  const moonshotAvail = moonshotAvailability(moonshotCfg, nextRace?.round);
  const moonshotCalls = useMoonshotStore((s) => s.calls);
  const loadMoonshotCalls = useMoonshotStore((s) => s.loadCalls);
  const [moonshotTarget, setMoonshotTarget] = useState<MoonshotTarget | null>(null);
  const moonshotSeason = nextRace?.seasonId ?? null;
  const teamId = team?.id ?? null;
  useEffect(() => {
    if (moonshotAvail === 'open' && user?.id && teamId && moonshotSeason) loadMoonshotCalls(user.id, teamId, moonshotSeason);
  }, [moonshotAvail, user?.id, teamId, moonshotSeason, loadMoonshotCalls]);
  // tokens are per team: a player's second team has its own three, so only this team's calls count
  const teamCalls = useMemo(() => moonshotCalls.filter((c) => c.teamId === teamId), [moonshotCalls, teamId]);
  const currentCall = useMemo(() => (nextRace ? teamCalls.find((c) => c.raceId === nextRace.id && c.status !== 'CANCELLED') ?? null : null), [teamCalls, nextRace]);
  // F-126: a token counts as spent when its call locks, not when it is made (an open call can still be cancelled)
  const tokensLeft = moonshotAvail === 'open' ? tokensLeftOf(moonshotCfg.tokensPerTeam, teamCalls, now.getTime()) : null;
  const counter = moonshotAvail === 'open' && team ? counterLines(moonshotCfg, moonshotCfg.tokensPerTeam, teamCalls, currentCall, now.getTime()) : null;
  const sheetMoonshot = useMemo<SheetMoonshot | undefined>(() => (moonshotAvail === 'off' || !team || !nextRace ? undefined : {
    availability: moonshotAvail, cfg: moonshotCfg, tokensLeft, current: currentCall,
    onOpen: (t) => { setSheetId(null); track('moonshot_driver_selected', { driverId: t.entry.id, from: 'tile' }); setMoonshotTarget({ teamId: team.id, raceId: nextRace.id, raceName: nextRace.name, driverId: t.entry.id, driverName: t.entry.name }); },
  }), [moonshotAvail, team, nextRace, moonshotCfg, tokensLeft, currentCall]);
  const reloadMoonshots = useCallback(() => { if (user?.id && teamId && moonshotSeason) loadMoonshotCalls(user.id, teamId, moonshotSeason, true); }, [user?.id, teamId, moonshotSeason, loadMoonshotCalls]);
  // race day (SPEC §17): the live card from the race start until three hours after, with the league's locked calls
  const raceWin = raceWindow(nextRace, now.getTime());
  // F-129: the listener runs for the tiles' running score whatever the Moonshot availability; the card below still checks it
  const live = useMoonshotLive(nextRace, raceWin, moonshotCfg.liveTiming);
  const board = useMoonshotStore((s) => s.board);
  const loadBoard = useMoonshotStore((s) => s.loadBoard);
  const boardTick = Math.floor(now.getTime() / (5 * 60 * 1000));   // while live, the league's board is re-read every five minutes, not every render
  const nextRaceId = nextRace?.id ?? null;
  useEffect(() => {
    if (moonshotAvail === 'open' && team?.leagueId && nextRaceId && raceWin !== 'before') loadBoard(team.leagueId, nextRaceId, raceWin === 'live');
  }, [moonshotAvail, team?.leagueId, nextRaceId, raceWin, loadBoard, boardTick]);
  useEffect(() => { if (raceWin === 'live' && currentCall) track('moonshot_live_viewed', { raceId: currentCall.raceId }); }, [raceWin, currentCall?.id]); // eslint-disable-line react-hooks/exhaustive-deps
  // coach marks (SPEC §20): once per account when the feature is first available; the sheet's info icon reopens them
  const tutorialSeen = useMoonshotStore((s) => s.tutorialSeen);
  const nameAsked = useProfileNameAsked(); // F-221: the intro waits for it
  const tutorialOpen = useMoonshotStore((s) => s.tutorialOpen);
  const checkTutorial = useMoonshotStore((s) => s.checkTutorial);
  const openTutorial = useMoonshotStore((s) => s.openTutorial);
  const finishTutorial = useMoonshotStore((s) => s.finishTutorial);
  useEffect(() => { if (moonshotAvail === 'open' && moonshotCfg.tutorialEnabled && user?.id) checkTutorial(user.id); }, [moonshotAvail, moonshotCfg.tutorialEnabled, user?.id, checkTutorial]);
  useEffect(() => { if (moonshotAvail === 'open' && moonshotCfg.tutorialEnabled && !nameAsked && tutorialSeen === false && !tutorialOpen) { openTutorial(); track('moonshot_tutorial_viewed', { from: 'unlock' }); } }, [moonshotAvail, moonshotCfg.tutorialEnabled, tutorialSeen, nameAsked]); // eslint-disable-line react-hooks/exhaustive-deps
  const driverNameOf = useCallback((id: string) => remoteDrivers.find((d) => d.id === id)?.name ?? id, [remoteDrivers]);
  // F-142: the race-day Moonshot list names teams, like the league feed
  const memberNameOf = useCallback((uid: string) => { const m = leagueMembers.find((x) => x.userId === uid); return m?.teamName || m?.displayName || 'Player'; }, [leagueMembers]);

  // F-174: the server notice (config/app.notice), re-checked against its window as `now` ticks
  const { notice, dismiss: dismissNotice } = useNotice(now.getTime());

  useEffect(() => { fetchLastRaceScores(); }, [fetchLastRaceScores]);
  useEffect(() => {
    const id = setInterval(() => setNow(new Date()), 60 * 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    if (team?.leagueId) loadLeagueMembers(team.leagueId);
  }, [team?.leagueId, loadLeagueMembers]);

  // F-199: an open unlock overrides the calendar's lock; the server's hold on the team never is
  const locked = rosterLocked(lockoutInfo.isLocked, team, now);
  const unlockedUntil = unlockOpenUntil(team, now);
  const gameRules = useRemoteConfigStore((s) => s.config);
  const offer = unlockOffer(team, useRemoteConfigStore.getState().getCurrentSeasonId(), unlockLimit(gameRules), now);
  const [unlocking, setUnlocking] = useState(false);
  // F-095: the server's stamped deadline as well as the one worked out from the calendar.
  // They are the same moment during the weekend; afterwards the local one reopens (it has
  // already moved on to the next round) while the team is still locked and the rules still
  // refuse the write. Offering an ace that cannot be saved is the bug, so take either.
  const aceLocked = lockoutInfo.aceLocked || serverAceLocked(team, now);

  // Review prompt once the lineup is complete (kept from Race Day).
  const tiles = useMemo<Tile[]>(() => {
    if (!team) return [];
    const numbers: Record<string, number | undefined> = {};
    for (const d of remoteDrivers) numbers[d.id] = d.number;
    for (const d of team.drivers ?? []) if (numbers[d.driverId] == null) numbers[d.driverId] = driverNumber(d.driverId) ?? undefined;
    const last: Record<string, number> = {};
    for (const [id, s] of Object.entries(lastRaceScores)) last[id] = s.totalPoints;
    const prev: Record<string, number> = {};
    for (const [id, s] of Object.entries(prevRaceScores)) prev[id] = s.totalPoints;
    const prices: Record<string, number | undefined> = {};
    for (const [id, p] of Object.entries(driverPrices)) prices[id] = p?.currentPrice;
    for (const [id, p] of Object.entries(constructorPrices)) prices[id] = p?.currentPrice;
    const constructorNames: Record<string, string> = {};
    const c = rosterConstructor(team);
    if (c) constructorNames[c.constructorId] = constructorShortName(c.constructorId, c.name);
    return computeTiles(team, {
      teamSize: TEAM_SIZE,
      defaultContract: PRICING_CONFIG.CONTRACT_LENGTH,
      lastRace: last,
      prevRace: prev,
      numbers,
      showCarNumbers: true,
      constructorNames,
      prices,
      aceMaxPrice: aceLine,
    });
  }, [team, remoteDrivers, lastRaceScores, prevRaceScores, driverPrices, constructorPrices, aceLine]);


  const open = openSlotCount(tiles);
  const filledCount = tiles.length - open;
  // F-129: the roster's running race score while the race is live; null before the sweep has written one, so the stat row keeps LAST RACE
  const liveTotal = useMemo(() => (raceWin === 'live' ? rosterLiveScore(tiles, live.running) : null), [raceWin, tiles, live.running]);
  const aceTile = tiles.find((t) => t.kind !== 'empty' && t.ace);
  const aceName = aceTile && aceTile.kind !== 'empty' ? aceTile.name : null;
  // F-219: the lock set this Ace because the player had not; they can still change it until it locks
  const aceAuto = !!aceTile && aceTile.kind !== 'empty' && team?.autoAce?.id === aceTile.id && team.autoAce.kind === aceTile.kind;
  // No Ace chosen yet, it can still be chosen this round, and at least one pick is allowed to be Ace.
  const anyAceEligible = tiles.some((t) => t.kind !== 'empty' && t.aceEligible);
  const aceNeeded = hasTeam && anyAceEligible && !aceTile && !aceLocked;
  // F-119: who Pit Wall would ace. Null without a pass (no projections), once the ace is locked —
  // advice the player cannot act on is noise — and while the projections are still last round's.
  // The showcase's fixed round is exempt; it exists to be looked at.
  const pwProjections = usePitWallStore((s) => s.projections);
  const pwRound = lockoutInfo.nextRace?.round ?? null;
  const pwAce = useMemo(() => {
    if (!pwProjections || !team || aceLocked) return null;
    if (!SHOWCASE_ENABLED && !projectionsAreForRound(pwProjections.round, pwRound)) return null;
    const drivers = tiles.flatMap((t) => (t.kind === 'driver' ? [{ id: t.id, name: t.name, eligible: t.aceEligible }] : []));
    const holder = tiles.find((t) => t.kind !== 'empty' && t.ace);
    const ace = holder && holder.kind !== 'empty' ? { id: holder.id, eligible: holder.aceEligible } : null;
    return aceAdvice(drivers, ace, pwProjections.byId);
  }, [pwProjections, pwRound, team, tiles, aceLocked]);
  // F-143: a lineup just confirmed in the picker → open Pit Wall's ace call on it, once. This screen
  // stays mounted under the picker, so it waits until it is in front again (the picker has closed)
  // and for the advice (projections, the new roster) rather than dropping the request; it lapses
  // on its own. Opens only on a driver the roster holds, so the sheet has something to show.
  const focused = useIsFocused();
  const aceCallRequestedAt = useAceCallPrompt((s) => s.requestedAt);
  useEffect(() => {
    if (aceCallRequestedAt == null || !focused || !pwAce) return;
    if (!useAceCallPrompt.getState().consume() || !aceCallWorthOpening(pwAce)) return;
    if (!(team?.drivers ?? []).some((d) => d.driverId === pwAce.id)) return;
    track('pitwall_ace_call_after_save', { kind: pwAce.kind });
    setSheetId(pwAce.id);
  }, [aceCallRequestedAt, focused, pwAce, team?.drivers]);
  const isFull = hasTeam && open === 0;
  const reviewed = React.useRef(false);
  useEffect(() => {
    if (isFull && !reviewed.current) { reviewed.current = true; maybeRequestReview(); }
  }, [isFull]);

  // One season only: the races collection is ordered by round, not filtered. F-157: with no next
  // race, the current season (pinned, else the calendar), not the season of the highest round on file.
  const currentSeasonId = useCurrentSeasonId();
  const seasonId = lockoutInfo.nextRace?.seasonId ?? currentSeasonId;
  const seasonLength = seasonRoundTotal(races, seasonId);
  const nextRound = lockoutInfo.nextRace?.round ?? null;
  const completedRounds = nextRound ? nextRound - 1 : seasonLength;
  const roundStatus = formatRoundStatus(nextRound, seasonLength, lockoutInfo.nextRace?.city || lockoutInfo.nextRace?.country, seasonId);
  const lockStatus = formatLockStatus({
    isLocked: lockoutInfo.isLocked,
    lockTime: lockoutInfo.lockTime,
    qualifyingTime: lockoutInfo.nextRace ? new Date(lockoutInfo.nextRace.schedule.qualifying) : null,
    raceStartTime: lockoutInfo.raceStartTime,
    hasNextRace: !!lockoutInfo.nextRace,
    now,
    // F-136: after results the calendar has moved on while the server still holds the team
    ...serverRosterLock(team, now),
    unlockedUntil,
  });

  const lastPoints = useMemo(() => {
    if (!team) return null;
    const scores: Record<string, number> = {};
    for (const [id, s] of Object.entries(lastRaceScores)) scores[id] = s.totalPoints;
    return rosterRacePoints(team, scores);
  }, [team, lastRaceScores]);

  const myMember = team ? leagueMembers.find((m) => m.userId === team.userId && m.leagueId === team.leagueId) : undefined;
  const leagueSize = team ? leagueMembers.filter((m) => m.leagueId === team.leagueId).length : 0;

  /**
   * Hand the lineup to whatever the player shares with. Text, like the league share and for the
   * same reasons, and it shares what the screen is showing: the same round, the same ace.
   */
  const onShareTeam = useCallback(async () => {
    if (!team) return;
    const message = teamText({
      teamName: team.name || 'My team',
      caption: roundStatus,
      seasonPoints: teamSeasonPoints(team),
      lastRace: lastPoints ?? null,
      rank: myMember?.rank ?? null,
      leagueSize,
      drivers: tiles
        .filter((t) => t.kind === 'driver' || t.kind === 'constructor')
        .map((t) => ({ name: t.name, pts: t.pts, ace: t.ace })),
    });
    await shareText(message, `${team.name || 'My team'} lineup`, 'team');
  }, [team, roundStatus, lastPoints, myMember?.rank, leagueSize, tiles]);

  const goPicker = useCallback((slot?: 'driver' | 'constructor') => {
    router.push({ pathname: '/(simple)/picker', params: slot ? { tab: slot } : {} } as never);
  }, []);
  const goProfile = useCallback(() => router.push('/(simple)/profile' as never), []);

  const handleNameCommit = async () => {
    setEditingName(false);
    const trimmed = newName.trim();
    if (!team || trimmed === team.name) return;
    if (trimmed.length < 2) { Alert.alert('Invalid', 'Team name must be at least 2 characters.'); return; }
    try { await updateTeamName(trimmed); } catch { Alert.alert('Error', 'Failed to update team name.'); }
  };

  const handleToggleAce = async (tile: Tile) => {
    if (!team || aceLocked || tile.kind === 'empty' || waitForSave()) return;
    try {
      if (tile.ace) await clearAce();
      else if (tile.kind === 'driver') await setAce(tile.id);
      else await setAceConstructor(tile.id);
    } catch (e) {
      Alert.alert('Ace', e instanceof Error ? e.message : 'Could not change your ace.');
    }
  };

  // Tile detail sheet: derived from the live roster so Ace changes show at once.
  const sheetTarget: SheetTarget | null = (() => {
    if (!team || !sheetId) return null;
    const d = (team.drivers ?? []).find((x) => x.driverId === sheetId);
    if (d) {
      const tile = tiles.find((t) => t.kind === 'driver' && t.id === sheetId);
      return sheetTargetFor('driver', d, { number: tile && tile.kind === 'driver' ? tile.tag : undefined, isAce: team.aceDriverId === sheetId });
    }
    if (teamConstructor && teamConstructor.constructorId === sheetId) {
      return sheetTargetFor('constructor', teamConstructor, { isAce: team.aceConstructorId === sheetId });
    }
    return null;
  })();

  // F-199: confirm, then spend one unlock. The server's refusal is shown as it arrives.
  const askUnlock = () => {
    if (!offer || unlocking) return;
    const closes = offer.closesAt.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
    const text = unlockConfirmText(offer, closes);
    Alert.alert(text.title, text.body, [
      { text: 'Cancel', style: 'cancel' },
      {
        text: text.confirm,
        onPress: async () => {
          setUnlocking(true);
          try {
            await useTeamStore.getState().unlockLineup();
          } catch (e) {
            Alert.alert('Unlock', e instanceof Error ? e.message : 'Could not unlock your lineup.');
          } finally {
            setUnlocking(false);
          }
        },
      },
    ]);
  };

  // Resolves true on success; on failure alerts the store's message and resolves false.
  const storeStep = async (fn: () => Promise<void>, title: string): Promise<boolean> => {
    const err = await runStoreAction(fn, {
      clear: () => useTeamStore.setState({ error: null }),
      read: () => useTeamStore.getState().error,
    });
    if (err) Alert.alert(title, err);
    return !err;
  };
  const sheetToggleAce = async (t: SheetTarget) => !waitForSave() && storeStep(
    () => (t.isAce ? clearAce() : t.kind === 'driver' ? setAce(t.entry.id) : setAceConstructor(t.entry.id)),
    'Ace',
  );
  const sheetRemove = async (t: SheetTarget) => !waitForSave() && storeStep(
    () => (t.kind === 'driver' ? removeDriver(t.entry.id) : removeConstructor()),
    'Could not remove',
  );

  if (!hasTeam) {
    return <GridCreateTeam onCreate={async (name, joinCode) => { await createTeam(name, joinCode); }} />;
  }

  const status = lineupStatus(open, locked);
  const editColor = locked ? colors.text.muted : open > 0 ? colors.primary : colors.text.primary;
  const gutter = spacing.xl;
  const isTablet = width >= 600;
  // Floored: at fractional widths (533.33dp) two exact halves plus the gap overflowed the row by a
  // sub-pixel and the grid wrapped to a single column.
  const tileWidth = isTablet ? undefined : Math.floor((width - gutter * 2 - 10) / 2);

  return (
    <ScrollView
      style={{ flex: 1 }}
      contentContainerStyle={{ paddingBottom: spacing.md }}
      showsVerticalScrollIndicator={false}
      keyboardShouldPersistTaps="handled"
      refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.primary} />}
    >
      <ScreenHeader
        statusLeft={roundStatus}
        statusRight={lockStatus}
        titleNode={
          <View style={{ flex: 1, minWidth: 0 }}>
            <TextInput
              // remounts when the display size changes: iOS keeps the old height otherwise and hides the second line until the app restarts
              key={`team-name-${scaled(100)}`}
              style={[title, { width: '100%', paddingVertical: 0, borderBottomWidth: 1, borderBottomColor: editingName ? colors.primary : 'transparent' }]}
              value={editingName ? newName : team!.name}
              onChangeText={(v) => setNewName(v.replace(/\s*\n\s*/g, ' '))}
              onFocus={() => { setNewName(team!.name); setEditingName(true); }}
              // the one place the name is saved: return blurs the field (submitBehavior below), so saving on submit as well wrote it twice
              onBlur={handleNameCommit}
              maxLength={30}
              returnKeyType="done"
              // multiline so a name too wide for one line wraps instead of being cut at a word (a long name, or any name at the larger display sizes); return still commits
              multiline
              scrollEnabled={false}
              submitBehavior="blurAndSubmit"
              // a multiline field keeps iOS's red spelling dots on screen after editing ends, and team names are not prose
              spellCheck={false}
              autoCorrect={false}
              accessibilityLabel="Team name, tap to edit"
            />
          </View>
        }
        right={<View style={{ flexShrink: 0 }}><GridAvatar name={user?.displayName} imageUrl={user?.photoURL} onPress={goProfile} /></View>}
      >
        {/* 3px season progress bar */}
        <View style={{ height: 3, backgroundColor: colors.card, borderRadius: 2, marginTop: 8, overflow: 'hidden' }}>
          <View style={{ width: `${Math.round(seasonProgress(completedRounds, seasonLength) * 100)}%`, height: '100%', backgroundColor: colors.text.primary }} />
        </View>
      </ScreenHeader>

      {/* F-174: the server notice, when there is a valid, undismissed one; nothing at all otherwise */}
      {notice ? <GridNoticeBanner notice={notice} onDismiss={dismissNotice} style={{ marginHorizontal: gutter, marginTop: 14 }} /> : null}
      <GridFreshness style={{ paddingHorizontal: gutter, marginTop: 8 }} />
      {draft ? <GridDraftBanner draft={draft} nowMs={now.getTime()} onEdit={() => goPicker()} style={{ marginHorizontal: gutter, marginTop: 10 }} /> : null}

      {/* Team switcher on the left (only when there is, or can be, a second team) and MARKET → on the
          right. F-125: the market used to be reachable only through EDIT, which the lock disables, so
          for a whole race weekend nobody could look at prices, points or projections. This entry
          stays live through the lock; the picker itself refuses changes. */}
      <View style={{ flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 16, paddingHorizontal: gutter, marginTop: 10 }}>
        {(teamCount > 1 || canCreateSecondTeam || creatingSecondTeam) && (
          Array.from({ length: creatingSecondTeam ? 2 : teamCount }, (_, i) => {
            const active = creatingSecondTeam ? i === 1 : i === activeTeamIndex;
            return (
              <Pressable key={i} hitSlop={8} accessibilityRole="button" accessibilityLabel={`Team ${i + 1}`} accessibilityState={{ selected: active }} onPress={() => { if (creatingSecondTeam && i === 0) setCreatingSecondTeam(false); else if (!creatingSecondTeam) switchTeam(i); }}>
                <MonoLabel color={active ? colors.text.primary : colors.text.muted}>{active ? '● ' : '○ '}TEAM {i + 1}</MonoLabel>
              </Pressable>
            );
          })
        )}
        {canCreateSecondTeam && !creatingSecondTeam && (
          <Pressable hitSlop={8} accessibilityRole="button" accessibilityLabel="New team" onPress={() => Alert.alert('Create a second team?', 'You can have up to 2 teams — one for each league or solo play.', [
            { text: 'Not now', style: 'cancel' },
            { text: 'Create', onPress: () => setCreatingSecondTeam(true) },
          ])}>
            <MonoLabel color={colors.primary}>+ NEW TEAM</MonoLabel>
          </Pressable>
        )}
        {!creatingSecondTeam ? (
          <Pressable
            onPress={() => goPicker()}
            hitSlop={{ top: 12, bottom: 12, left: 14, right: 14 }}
            accessibilityRole="button"
            accessibilityLabel="Open the market"
            accessibilityHint={locked ? 'Browse drivers and constructors. Your lineup is locked for this race.' : 'Browse drivers and constructors and change your lineup.'}
            style={({ pressed }) => ({ marginLeft: 'auto', borderBottomWidth: 1, borderBottomColor: colors.primary, paddingBottom: 2, opacity: pressed ? 0.6 : 1 })}
          >
            <MonoLabel color={colors.primary}>MARKET →</MonoLabel>
          </Pressable>
        ) : null}
      </View>

      {creatingSecondTeam ? (
        <GridCreateTeam
          isSecondTeam
          onCreate={async (name, joinCode) => { await createTeam(name, joinCode); setCreatingSecondTeam(false); }}
          onCancel={() => setCreatingSecondTeam(false)}
        />
      ) : (
        <>
          {/* Stat row: SEASON PTS · LAST RACE · RANK. At large display sizes the two smaller stats go
              under the total: side by side they squeezed it until its tight tracking overlapped the digits. */}
          <View style={[{ marginHorizontal: gutter, marginTop: 22, paddingBottom: 18, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 12 }, stackStats ? { flexDirection: 'column', alignItems: 'flex-start' } : { flexDirection: 'row', alignItems: 'flex-end', justifyContent: 'space-between' }]}>
            <View style={{ gap: 2, flexShrink: 1 }}>
              <MonoLabel>SEASON PTS</MonoLabel>
              <Text
                numberOfLines={1}
                adjustsFontSizeToFit
                style={{ fontFamily: family.ui.black, fontSize: scaled(56), lineHeight: scaled(56) * 0.95, letterSpacing: -scaled(56) * 0.05, color: colors.text.primary, includeFontPadding: false }}
              >
                {teamSeasonPoints(team!).toLocaleString()}
              </Text>
            </View>
            <View style={{ flexDirection: 'row', gap: 18, alignItems: 'flex-end' }}>
              <View style={{ alignItems: stackStats ? 'flex-start' : 'flex-end', gap: 2 }}>
                {/* F-129: while the race is live and the sweep has a running score, this stat is the race so far, not last race */}
                {liveTotal != null ? (
                  <>
                    <MonoLabel color={colors.primary}>LIVE · SO FAR</MonoLabel>
                    <Text accessibilityLabel={`Live, ${signedScore(liveTotal)} this race so far, running score`} style={{ fontFamily: family.ui.bold, fontSize: scaled(22), lineHeight: scaled(24), letterSpacing: -scaled(22) * 0.02, color: liveTotal < 0 ? colors.negative : colors.primary }}>
                      {signedScore(liveTotal)}
                    </Text>
                  </>
                ) : (
                  <>
                    <MonoLabel>LAST RACE</MonoLabel>
                    <Text style={{ fontFamily: family.ui.bold, fontSize: scaled(22), lineHeight: scaled(24), letterSpacing: -scaled(22) * 0.02, color: lastPoints != null && lastPoints < 0 ? colors.negative : colors.primary }}>
                      {lastPoints == null ? '—' : signedScore(lastPoints)}
                    </Text>
                  </>
                )}
              </View>
              <View style={{ alignItems: stackStats ? 'flex-start' : 'flex-end', gap: 2 }}>
                <MonoLabel>RANK</MonoLabel>
                <Text style={{ fontFamily: family.ui.bold, fontSize: scaled(22), lineHeight: scaled(24), letterSpacing: -scaled(22) * 0.02, color: colors.text.primary }}>
                  {myMember?.rank ? myMember.rank : '—'}
                  {myMember?.rank ? <Text style={{ fontSize: scaled(13), color: colors.text.muted }}>/{leagueSize}</Text> : null}
                </Text>
              </View>
            </View>
          </View>

          {/* Lineup label + SHARE + EDIT → */}
          <View style={{ marginHorizontal: gutter, marginTop: 14, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 12 }}>
            <MonoLabel color={status.accent ? colors.primary : colors.text.muted}>LINEUP · {status.text}</MonoLabel>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 16, flexShrink: 1, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {/* Underlined, like EDIT beside it. On the League tab SHARE is the last thing on its
                row with nothing competing, so it reads as a control on its own; here it sits next
                to the primary action and was being read as a caption — reported as "I don't see
                the share option like on league" when it was right there. EDIT keeps the right
                edge, because going to the picker is what this screen is for. */}
            {tiles.some((t) => t.kind !== 'empty') ? (
              <Pressable
                onPress={onShareTeam}
                hitSlop={{ top: 18, bottom: 18, left: 14, right: 14 }}
                accessibilityRole="button"
                accessibilityLabel="Share your team"
                accessibilityHint="Shares your lineup and points as text"
                style={({ pressed }) => ({ borderBottomWidth: 1, borderBottomColor: colors.primary, paddingBottom: 2, opacity: pressed ? 0.6 : 1 })}
              >
                <MonoLabel color={colors.primary}>SHARE</MonoLabel>
              </Pressable>
            ) : null}
            <Pressable
              onPress={locked ? undefined : () => goPicker()}
              disabled={locked}
              hitSlop={10}
              accessibilityRole="button"
              accessibilityLabel={locked ? 'Lineup locked' : 'Edit lineup'}
              style={({ pressed }) => ({ borderBottomWidth: 1, borderBottomColor: editColor, paddingBottom: 2, opacity: pressed ? 0.6 : 1 })}
            >
              <MonoLabel color={editColor}>{locked ? 'LOCKED' : 'EDIT →'}</MonoLabel>
            </Pressable>
            {locked && offer ? (
              <Pressable
                onPress={askUnlock}
                disabled={unlocking}
                hitSlop={10}
                testID="unlock-lineup"
                accessibilityRole="button"
                accessibilityLabel={`Unlock lineup, ${offer.left} of ${offer.limit} left this season`}
                style={({ pressed }) => ({ borderBottomWidth: 1, borderBottomColor: colors.primary, paddingBottom: 2, opacity: pressed || unlocking ? 0.6 : 1 })}
              >
                <MonoLabel color={colors.primary}>{unlocking ? 'UNLOCKING…' : `UNLOCK · ${offer.left} LEFT`}</MonoLabel>
              </Pressable>
            ) : null}
            </View>
          </View>

          {/* 2-column tile grid */}
          <View style={{ paddingHorizontal: gutter, paddingTop: 10, flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
            {tiles.map((tile, i) => (
              <View key={tile.kind === 'empty' ? `empty-${i}` : tile.id} style={isTablet ? { width: '31%', flexGrow: 1 } : { width: tileWidth }}>
                <GridTile
                  tile={tile}
                  locked={locked}
                  aceLocked={aceLocked}
                  onOpenSlot={goPicker}
                  onToggleAce={handleToggleAce}
                  onOpen={(t) => { if (t.kind !== 'empty') setSheetId(t.id); }}
                  aceNeeded={aceNeeded}
                  live={liveTotal != null ? tileLiveScore(tile, live.running) : null}
                />
              </View>
            ))}
          </View>
          {/* Ace status: a red call-out until one is chosen */}
          {filledCount > 0 ? (
            aceNeeded ? (
              <View accessibilityRole="alert" style={{ marginHorizontal: gutter, marginTop: 14, borderWidth: 1, borderColor: colors.primary, borderRadius: 14, paddingVertical: scaled(12), paddingHorizontal: scaled(14), flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ borderRadius: 999, backgroundColor: colors.primary, paddingHorizontal: 8, paddingVertical: 3 }}>
                  <Text style={{ fontFamily: family.mono.bold, fontSize: scaled(10), letterSpacing: scaled(10) * 0.12, color: '#F2F2F2' }}>ACE</Text>
                </View>
                <Text style={{ flex: 1, fontFamily: family.ui.black, fontSize: scaled(12), lineHeight: scaled(16), letterSpacing: scaled(12) * 0.04, textTransform: 'uppercase', color: colors.primary }}>
                  No ace set · tap a red ACE to pick your 2× scorer
                </Text>
              </View>
            ) : aceName ? (
              <View style={{ marginHorizontal: gutter, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ borderRadius: 999, backgroundColor: colors.primary, paddingHorizontal: 8, paddingVertical: 3 }}>
                  <Text style={{ fontFamily: family.mono.bold, fontSize: scaled(10), letterSpacing: scaled(10) * 0.12, color: '#F2F2F2' }}>ACE</Text>
                </View>
                <Text numberOfLines={1} style={{ flex: 1, fontFamily: family.ui.black, fontSize: scaled(12), letterSpacing: scaled(12) * 0.04, textTransform: 'uppercase', color: colors.text.primary }}>
                  {aceName} · 2× points{aceAuto ? ' · set automatically' : ''}{aceLocked ? ' · locked' : ''}
                </Text>
              </View>
            ) : null
          ) : null}
          {/* F-119: the ace Pit Wall would choose, said where the ace is decided */}
          {filledCount > 0 && pwAce ? (
            <View accessibilityLabel={`Pit Wall: ${aceAdviceLine(pwAce)}`} style={{ marginHorizontal: gutter, marginTop: 10, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <MonoLabel size={10} color={colors.gold}>PIT WALL</MonoLabel>
              <Text style={[mono(11, 'medium'), { flex: 1, color: colors.text.primary }]}>{aceAdviceLine(pwAce)}</Text>
            </View>
          ) : null}
          {/* F-126: the season's shots as a count that moves when a call locks, so a player sees the one they just used */}
          {counter ? (
            <View accessible accessibilityLabel={`${counter.main}${counter.note ? `. ${counter.note}` : ''}`} style={{ marginHorizontal: gutter, marginTop: 14, flexDirection: 'row', alignItems: 'center', gap: 10 }}>
              <MonoLabel size={10} color={colors.primary}>{UNDERCUT_GLYPH} {counter.main}</MonoLabel>
              {counter.note ? <Text style={[mono(11, 'medium'), { flex: 1, color: colors.text.muted }]}>{counter.note}</Text> : null}
            </View>
          ) : null}
          {/* F-108: race day — the live card with the league's calls; otherwise this race's Moonshot with Cancel before lock */}
          {moonshotAvail === 'open' && nextRace && team && raceWin !== 'before' ? (
            <GridMoonshotLive call={currentCall} board={board} positions={live.positions} cfg={moonshotCfg} driverName={driverNameOf} nameOf={memberNameOf} updatedAt={live.updatedAt}
              onOpen={currentCall ? () => setMoonshotTarget({ teamId: team.id, raceId: nextRace.id, raceName: nextRace.name, driverId: currentCall.driverId, driverName: driverNameOf(currentCall.driverId) }) : undefined}
              style={{ marginHorizontal: gutter, marginTop: 14 }} />
          ) : moonshotAvail === 'open' && currentCall && nextRace && team ? (
            <GridMoonshotCard
              call={currentCall}
              cfg={moonshotCfg}
              driverName={remoteDrivers.find((d) => d.id === currentCall.driverId)?.name ?? currentCall.driverId}
              onOpen={() => setMoonshotTarget({ teamId: team.id, raceId: nextRace.id, raceName: nextRace.name, driverId: currentCall.driverId, driverName: remoteDrivers.find((d) => d.id === currentCall.driverId)?.name ?? currentCall.driverId })}
              style={{ marginHorizontal: gutter, marginTop: 14 }}
            />
          ) : null}
          <Text style={{ fontFamily: family.mono.bold, fontSize: scaled(13), letterSpacing: scaled(13) * 0.1, color: colors.text.secondary, paddingHorizontal: gutter, marginTop: 14 }}>
            TAP A TILE FOR STATS{aceLocked ? '' : ', ACE'}{locked ? '' : ' OR REMOVE'}{moonshotAvail === 'open' ? ` · ${UNDERCUT_GLYPH} THE UNDERCUT` : ''}
          </Text>
        </>
      )}
      <GridTileSheet target={sheetTarget} onClose={() => setSheetId(null)} locked={locked} aceLocked={aceLocked} onToggleAce={sheetToggleAce} onRemove={sheetRemove} moonshot={sheetMoonshot}
        aceVerdict={sheetTarget && sheetTarget.kind === 'driver' && pwProjections ? aceVerdictFor(sheetTarget.entry.id, tiles.some((t) => t.kind === 'driver' && t.id === sheetTarget.entry.id && t.aceEligible), pwAce, pwProjections.byId) : null} />
      <GridMoonshotSheet target={moonshotTarget} cfg={moonshotCfg} onClose={() => setMoonshotTarget(null)} onChanged={reloadMoonshots} />
      <GridMoonshotCoach visible={tutorialOpen} cfg={moonshotCfg} tokens={moonshotCfg.tokensPerTeam} onDone={() => { if (user?.id) finishTutorial(user.id); }} />
    </ScrollView>
  );
});
