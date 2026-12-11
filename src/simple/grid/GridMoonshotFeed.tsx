import React, { useMemo, useState } from 'react';
import { View, Text, Pressable, type StyleProp, type ViewStyle } from 'react-native';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { useRemoteConfigStore } from '../../store/remoteConfig.store';
import { MonoLabel } from './GridBits';
import { UNDERCUT_GLYPH, boardShortLine, predictionLabel, signed, currencyWord, type ActivityEntry, type BoardCall, type MoonshotClientConfig } from './moonshot';
import { boardCountLine, boardSummary, boardTopLine, raceSummaryLine, seasonMoonshotSummary, type RaceMoonshots } from './moonshotSeason';

/** Older races shown before "EARLIER ROUNDS" folds the rest away. */
const OLDER_SHOWN = 3;

/**
 * The league's Moonshot feed (F-108, SPEC §16/§29) on the LEAGUE tab. F-182: summed, not listed —
 * with a full league calling every race, one line per call was a wall.
 *  - this race's locked calls (public only after lock — the server decides): the count and the
 *    biggest one, the full list behind SHOW ALL;
 *  - the season: the latest settled race open (counts, net, call of the round, SEE ALL opens its
 *    round report), each earlier race one line that opens its report.
 * Nothing here before anyone has called a shot.
 */
export function GridMoonshotFeed({ board, activity, cfg, teamOf, raceLabel, onOpenRace, style }: {
  board: BoardCall[];
  activity: ActivityEntry[];
  cfg: MoonshotClientConfig;
  /** F-142: the member's team name (the feed names teams, not players) */
  teamOf: (userId: string) => string;
  /** "RD 19 · SINGAPORE" for the declarations' heading */
  raceLabel: string | null;
  /** opens the league's round report for a race */
  onOpenRace: (raceId: string) => void;
  style?: StyleProp<ViewStyle>;
}) {
  const { colors, mono, scaled } = useSimpleTheme();
  const races = useRemoteConfigStore((s) => s.races);
  const drivers = useRemoteConfigStore((s) => s.drivers);
  const [boardOpen, setBoardOpen] = useState(false);
  const [olderOpen, setOlderOpen] = useState(false);
  const season = useMemo(() => seasonMoonshotSummary(activity, races), [activity, races]);
  const top = useMemo(() => boardSummary(board), [board]);
  if (board.length === 0 && season.races.length === 0) return null;

  const driverName = (id: string) => drivers.find((d) => d.id === id)?.name ?? id;
  const lineStyle = [mono(11, 'medium'), { color: colors.text.primary, lineHeight: scaled(16) }];
  const link = (text: string, onPress: () => void, label: string) => (
    <Pressable onPress={onPress} hitSlop={10} accessibilityRole="button" accessibilityLabel={label}>
      <MonoLabel size={10} color={colors.primary}>{text}</MonoLabel>
    </Pressable>
  );
  const [latest, ...older] = season.races;
  const olderShown = olderOpen ? older : older.slice(0, OLDER_SHOWN);
  const best = latest?.bestHit ?? null;
  const raceRow = (g: RaceMoonshots) => (
    <Pressable key={g.raceId} onPress={() => onOpenRace(g.raceId)} accessibilityRole="button" accessibilityLabel={`${raceSummaryLine(g).toLowerCase()}. Opens the round report`}
      style={({ pressed }) => ({ flexDirection: 'row', alignItems: 'center', gap: 8, paddingVertical: scaled(4), opacity: pressed ? 0.6 : 1 })}>
      <Text style={[...lineStyle, { flex: 1, color: colors.text.secondary }]}>{raceSummaryLine(g)}</Text>
      <MonoLabel size={10} color={colors.text.muted}>›</MonoLabel>
    </Pressable>
  );

  return (
    <View style={[{ gap: 12, paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.borderLight }, style]}>
      {board.length > 0 ? (
        <View style={{ gap: 6 }}>
          <MonoLabel color={colors.primary}>{`${boardCountLine(top.count)}${raceLabel ? ` · ${raceLabel}` : ''}`}</MonoLabel>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            {top.top ? <Text style={[...lineStyle, { flex: 1 }]}>{boardTopLine(top.top, top.top.teamName || teamOf(top.top.userId))}</Text> : <View style={{ flex: 1 }} />}
            {board.length > 1 ? link(boardOpen ? 'HIDE ‹' : 'SHOW ALL ›', () => setBoardOpen((o) => !o), boardOpen ? 'Hide the calls' : `Show all ${board.length} calls`) : null}
          </View>
          {boardOpen ? board.map((b) => <Text key={b.id} style={lineStyle}>{boardShortLine(b, b.teamName || teamOf(b.userId), cfg)}</Text>) : null}
        </View>
      ) : null}
      {latest ? (
        <View style={{ gap: 6 }}>
          <MonoLabel color={colors.text.muted}>{`${UNDERCUT_GLYPH} UNDERCUTS · SEASON · ${season.calls} CALLED · ${season.hits} HIT`}</MonoLabel>
          <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
            <Text style={[...lineStyle, { flex: 1 }]}>{raceSummaryLine(latest)}</Text>
            {link('SEE ALL ›', () => onOpenRace(latest.raceId), `See every call of ${raceSummaryLine(latest).split(' · ').slice(0, 2).join(' ').toLowerCase()}`)}
          </View>
          {best ? (
            <Text style={[...lineStyle, { color: colors.positive }]}>
              {`🔥 CALL OF THE ROUND · ${teamOf(best.userId).toUpperCase()} · ${driverName(best.settledOnDriverId ?? best.driverId).toUpperCase()} — ${predictionLabel(best.predictionType, best.predictionTarget)} · ${signed(best.adjustmentAmount)} ${currencyWord(best.stakeCurrency)}`}
            </Text>
          ) : null}
          {olderShown.map(raceRow)}
          {older.length > OLDER_SHOWN ? link(olderOpen ? 'FEWER ROUNDS ‹' : `EARLIER ROUNDS (${older.length - OLDER_SHOWN}) ›`, () => setOlderOpen((o) => !o), olderOpen ? 'Show fewer rounds' : 'Show earlier rounds') : null}
        </View>
      ) : null}
    </View>
  );
}
