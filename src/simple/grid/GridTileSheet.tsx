import React, { useEffect, useMemo, useState } from 'react';
import { View, Text, Modal, Pressable, ScrollView, ActivityIndicator, StyleSheet } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useSimpleTheme } from '../hooks/useSimpleTheme';
import { teamAccent } from '../theme/simpleTheme';
import { usePitWallStore } from '../../store/pitwall.store';
import { GridPitWallBlock } from './GridPitWallBlock';
import { useRaceScoresStore } from '../../store/raceScores.store';
import { useRemoteConfigStore } from '../../store/remoteConfig.store';
import { useAdminStore } from '../../store/admin.store';
import { PRICING_CONFIG } from '../../config/pricing.config';
import { useAceMaxPrice } from '../../utils/aceLine';
import { ColorBar, MonoLabel, PillButton } from './GridBits';
import { constructorShortName } from './entityNames';
import { tileDetail, type DetailEntry } from './tileDetail';
import type { AceVerdict } from '../../pitwall/aceAdvice';
import { UNDERCUT_GLYPH, copyText, statusLabel, type Availability, type MoonshotCall, type MoonshotClientConfig } from './moonshot';

/** F-108: what the sheet shows about Moonshot for this driver; omitted when the feature is off. */
export interface SheetMoonshot {
  availability: Exclude<Availability, 'off'>;
  cfg: MoonshotClientConfig;
  /** the team's tokens left this season, when known */
  tokensLeft: number | null;
  /** the call already made on the current race, if any */
  current: MoonshotCall | null;
  onOpen: (t: SheetTarget) => void;
}

export interface SheetTarget {
  kind: 'driver' | 'constructor';
  entry: DetailEntry;
  constructorId: string;
  teamLabel: string;      // constructor short name (driver) or "CONSTRUCTOR"
  number?: string;        // car number
  isAce: boolean;
  /** F-229: the season `entry.pointsScored` belongs to, when it is not this one (market view) */
  pointsSeason?: string;
}

interface Props {
  target: SheetTarget | null;
  onClose: () => void;
  /** omit all three for a read-only (member) view */
  locked?: boolean;
  aceLocked?: boolean;
  /** resolve false when the action failed (the sheet then stays open) */
  onToggleAce?: (t: SheetTarget) => Promise<boolean | void> | boolean | void;
  onRemove?: (t: SheetTarget) => Promise<boolean | void> | boolean | void;
  /** F-108: the Moonshot row (drivers only) */
  moonshot?: SheetMoonshot;
  /** F-119: what Pit Wall says about acing this driver; the owner's view only */
  aceVerdict?: AceVerdict | null;
  /** F-142: opened from the market, not a roster: season figures, no contract or purchase price */
  marketView?: boolean;
  /** F-142: one line on why the row cannot be picked right now (market view) */
  note?: string | null;
}

// Tap a tile → stats, Ace and Remove without leaving the Team screen.
export function GridTileSheet({ target, onClose, locked, aceLocked, onToggleAce, onRemove, moonshot, aceVerdict, marketView, note }: Props) {
  const { colors, family, spacing, scaled, mono } = useSimpleTheme();
  const insets = useSafeAreaInsets();
  const lastRaceScores = useRaceScoresStore((s) => s.lastRaceScores);
  // Null until the store has loaded them (every signed-in user since F-124; the store and the
  // rules decide who may read), so this needs no gate of its own.
  const pw = usePitWallStore((st) => st.projections);
  const prevRaceScores = useRaceScoresStore((s) => s.prevRaceScores);
  const entityHistory = useRaceScoresStore((s) => s.entityHistory);
  const fetchEntityHistory = useRaceScoresStore((s) => s.fetchEntityHistory);
  const driverPrices = useAdminStore((s) => s.driverPrices);
  const constructorPrices = useAdminStore((s) => s.constructorPrices);
  const [confirming, setConfirming] = useState(false);
  const [busy, setBusy] = useState<'ace' | 'remove' | null>(null);
  const id = target?.entry.id ?? null;

  useEffect(() => { setConfirming(false); setBusy(null); }, [id]);
  // Fetch on open when there is nothing cached — including an empty result,
  // which is also what a transient failure leaves behind.
  useEffect(() => {
    const rs = useRaceScoresStore.getState();
    // F-157: refetch when the cached history was read for another season (e.g. before config loaded)
    const staleSeason = rs.entityHistorySeason !== null && rs.entityHistorySeason !== useRemoteConfigStore.getState().getCurrentSeasonId();
    if (id && (staleSeason || !(rs.entityHistory[id]?.length))) fetchEntityHistory(id);
  }, [id, fetchEntityHistory]);

  const aceLine = useAceMaxPrice();
  const d = useMemo(() => {
    if (!target) return null;
    const market = (target.kind === 'driver' ? driverPrices : constructorPrices)[target.entry.id]?.currentPrice;
    return tileDetail(target.entry, {
      marketPrice: market,
      last: lastRaceScores[target.entry.id] ?? null,
      prev: prevRaceScores[target.entry.id] ?? null,
      history: entityHistory[target.entry.id],
      defaultContract: PRICING_CONFIG.CONTRACT_LENGTH,
      aceMaxPrice: aceLine,
    });
  }, [target, driverPrices, constructorPrices, lastRaceScores, prevRaceScores, entityHistory, aceLine]);

  if (!target || !d) return null;

  const readOnly = !onRemove && !onToggleAce;
  // the ace action moves up into the call block when the call is to ace this driver; the bottom
  // pill stays for every other state (clear, locked, over the cap)
  const aceInCall = !!(aceVerdict?.pick && !target.isAce && onToggleAce && !aceLocked && d.aceEligible && !confirming);
  const trendColor = d.trend.trend === 'up' ? colors.positive : d.trend.trend === 'down' ? colors.primary : colors.text.muted;
  const historyLoading = !entityHistory[target.entry.id];
  const maxForm = Math.max(1, ...d.form.map((f) => Math.abs(f.points)));

  const stat = (label: string, value: string, sub?: string, subColor?: string) => (
    <View style={{ flex: 1, backgroundColor: colors.card, borderRadius: 14, padding: 14, paddingHorizontal: 12, gap: 6, minWidth: scaled(96) }}>
      <MonoLabel size={10} style={{ letterSpacing: scaled(10) * 0.14 }}>{label}</MonoLabel>
      <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontFamily: family.ui.black, fontSize: scaled(20), lineHeight: scaled(22), letterSpacing: -scaled(20) * 0.04, color: colors.text.primary }}>{value}</Text>
      {sub ? <Text style={[mono(10), { color: subColor ?? colors.text.muted }]}>{sub}</Text> : null}
    </View>
  );

  const run = async (kind: 'ace' | 'remove', fn?: (t: SheetTarget) => Promise<boolean | void> | boolean | void) => {
    if (!fn || busy) return;
    setBusy(kind);
    try {
      const ok = (await fn(target)) !== false;
      if (kind === 'remove' && ok) onClose();   // a failed remove keeps the sheet (and its alert) in context
    } finally { setBusy(null); setConfirming(false); }
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={onClose}>
      {/* The scrim sits behind the sheet, not around it. Wrapped in two Pressables the sheet did
          not scroll at all on iOS (Android was fine), and since the Pit Wall block it is taller
          than the screen — reproduced and fixed on the simulator (F-119). */}
      <View style={{ flex: 1, justifyContent: 'flex-end' }}>
        <Pressable style={[StyleSheet.absoluteFill, { backgroundColor: colors.scrim }]} onPress={onClose} accessibilityRole="button" accessibilityLabel="Close" />
        <View style={{ maxHeight: '88%', backgroundColor: colors.surface, borderTopLeftRadius: 18, borderTopRightRadius: 18, borderWidth: 1, borderColor: colors.border }}>
          <ScrollView contentContainerStyle={{ padding: spacing.xl, paddingBottom: Math.max(insets.bottom, 12) + 22, gap: 14 }} showsVerticalScrollIndicator={false}>
            {/* identity */}
            <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' }}>
              {target.kind === 'constructor' || !target.number
                ? <MonoLabel color={target.kind === 'constructor' ? colors.primary : undefined}>{target.kind === 'constructor' ? 'TEAM' : 'DRIVER'}</MonoLabel>
                : <Text accessibilityLabel={`Car number ${target.number}`} style={[mono(24, 'bold'), { color: teamAccent(target.constructorId) }]}>{target.number}</Text>}
              <Pressable onPress={onClose} hitSlop={12} accessibilityRole="button" accessibilityLabel="Close"><MonoLabel color={colors.text.muted}>CLOSE</MonoLabel></Pressable>
            </View>
            <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.6} style={{ fontFamily: family.ui.black, fontSize: scaled(26), lineHeight: scaled(28), letterSpacing: -scaled(26) * 0.03, textTransform: 'uppercase', color: colors.text.primary }}>{target.entry.name}</Text>
            <View style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
              <ColorBar color={teamAccent(target.constructorId)} width={scaled(28)} />
              <Text style={[mono(11), { color: colors.text.muted, textTransform: 'uppercase' }]}>{target.teamLabel}</Text>
              {target.isAce ? <MonoLabel size={10} color={colors.primary}>· ACE 2×</MonoLabel> : null}
              {target.entry.isReservePick ? <MonoLabel size={10} color={colors.primary}>· AUTO-FILLED</MonoLabel> : null}
            </View>
            {note ? <Text style={[mono(11, 'medium'), { color: colors.text.muted }]}>{note}</Text> : null}

            {/* F-119: the call is what the sheet is opened to answer, so it comes before everything
                else — it used to sit inside the Pit Wall block, under the heading, where the owner
                read past it. When the call is to ace this driver, the action is here as well rather
                than two screens down. */}
            {aceVerdict ? (
              <View
                style={{ borderWidth: 1, borderColor: aceVerdict.pick ? colors.gold : colors.borderStrong, backgroundColor: aceVerdict.pick ? colors.card : undefined, borderRadius: 14, padding: 14, gap: 8 }}
              >
                <MonoLabel size={10} color={colors.gold} style={{ letterSpacing: scaled(10) * 0.14 }}>PIT WALL · ACE CALL</MonoLabel>
                <Text style={{ fontFamily: family.ui.black, fontSize: scaled(14), lineHeight: scaled(19), letterSpacing: -scaled(14) * 0.02, color: colors.text.primary }}>{aceVerdict.text}</Text>
                {aceInCall ? (
                  <PillButton label={busy === 'ace' ? 'SAVING…' : 'MAKE ACE · 2× POINTS'} variant="inverse" disabled={!!busy} onPress={() => run('ace', onToggleAce)} style={{ marginTop: 4 }} />
                ) : null}
              </View>
            ) : null}

            {/* the figures behind the call, above the roster figures */}
            {pw ? <GridPitWallBlock projection={pw.byId[target.entry.id] ?? null} rounds={pw.rounds} round={pw.round} /> : null}

            {/* F-108: Moonshot — a teaser before midseason, the call to make (or the one made) after */}
            {moonshot && target.kind === 'driver' ? (
              moonshot.availability === 'locked' ? (
                <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 4 }}>
                  <MonoLabel color={colors.text.muted}>{UNDERCUT_GLYPH} {copyText(moonshot.cfg, 'lockedTitle')}</MonoLabel>
                  <Text style={[mono(11, 'medium'), { color: colors.text.muted }]}>{copyText(moonshot.cfg, 'lockedBody', { round: moonshot.cfg.unlockRound })}</Text>
                </View>
              ) : (
                <Pressable onPress={() => moonshot.onOpen(target)} accessibilityRole="button" accessibilityLabel={copyText(moonshot.cfg, moonshot.current ? 'alreadyCalled' : 'callTitle')}
                  style={({ pressed }) => ({ borderWidth: 1, borderColor: colors.primary, borderRadius: 14, padding: 14, flexDirection: 'row', alignItems: 'center', gap: 10, opacity: pressed ? 0.75 : 1 })}>
                  <View style={{ flex: 1, gap: 4 }}>
                    <Text style={{ fontFamily: family.ui.black, fontSize: scaled(12), letterSpacing: scaled(12) * 0.04, color: colors.primary }}>{UNDERCUT_GLYPH} {moonshot.current ? copyText(moonshot.cfg, 'alreadyCalled') : copyText(moonshot.cfg, 'callTitle')}</Text>
                    <Text style={[mono(11, 'medium'), { color: colors.text.muted }]}>
                      {moonshot.current
                        ? `${moonshot.current.driverId === target.entry.id ? target.entry.name.toUpperCase() : moonshot.current.driverId.toUpperCase()} · ${statusLabel(moonshot.current.status, moonshot.cfg)}`
                        : moonshot.tokensLeft == null ? 'DRIVER · PREDICTION · CHANCE · RISK · REWARD'
                        : moonshot.tokensLeft > 0 ? copyText(moonshot.cfg, 'tokensLeft', { n: moonshot.tokensLeft, s: moonshot.tokensLeft === 1 ? '' : 'S' }) : copyText(moonshot.cfg, 'tokensNone')}
                    </Text>
                  </View>
                  <MonoLabel color={colors.primary}>›</MonoLabel>
                </Pressable>
              )
            ) : null}

            {/* stats */}
            <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 10 }}>
              {marketView
                ? stat(target.pointsSeason ? `${target.pointsSeason} SEASON` : 'SEASON', target.pointsSeason && !d.seasonPoints ? '–' : String(d.seasonPoints), 'POINTS')
                : stat('FOR YOUR TEAM', String(d.seasonPoints), d.perRace != null ? `${d.perRace} / RACE` : 'NOT RACED YET')}
              {stat('LAST RACE', d.lastRace ? `${d.lastRace.total >= 0 ? '+' : ''}${d.lastRace.total}` : '—', `${d.trend.glyph} VS RACE BEFORE`, trendColor)}
              {marketView
                ? stat('PRICE', `$${d.price}`, 'MARKET')
                : stat('PRICE', `$${d.price}`, d.priceDelta === 0 ? `PAID $${d.paid}` : `${d.priceDelta > 0 ? '▲' : '▼'} $${Math.abs(d.priceDelta)} · PAID $${d.paid}`, d.priceDelta > 0 ? colors.positive : d.priceDelta < 0 ? colors.primary : undefined)}
            </View>

            {/* contract (a roster pick only) */}
            {marketView ? null : <View style={{ flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', paddingVertical: 12, borderTopWidth: 1, borderBottomWidth: 1, borderColor: colors.borderLight }}>
              <MonoLabel>CONTRACT</MonoLabel>
              <View style={{ flexDirection: 'row', alignItems: 'center', gap: 10 }}>
                <View style={{ flexDirection: 'row', gap: 4 }}>
                  {d.contract.dots.map((dot, i) => <View key={i} style={{ width: 6, height: 6, borderRadius: 3, backgroundColor: dot === 'on' ? colors.text.primary : dot === 'last' ? colors.primary : colors.borderStrong }} />)}
                </View>
                <Text style={[mono(11), { color: d.contract.critical ? colors.primary : colors.text.primary }]}>{d.contract.left} OF {d.contract.length} RACES LEFT</Text>
              </View>
            </View>}

            {/* last race breakdown */}
            {d.lastRace && d.lastRace.parts.length > 0 ? (
              <View style={{ gap: 8 }}>
                <MonoLabel>LAST RACE BREAKDOWN</MonoLabel>
                <View style={{ flexDirection: 'row', flexWrap: 'wrap', columnGap: 18, rowGap: 8 }}>
                  {d.lastRace.parts.map((p) => (
                    <View key={p.label} style={{ gap: 2 }}>
                      <MonoLabel size={10} style={{ letterSpacing: scaled(10) * 0.14 }}>{p.label}</MonoLabel>
                      <Text style={mono(14)}>{p.value}</Text>
                    </View>
                  ))}
                </View>
              </View>
            ) : null}

            {/* recent form */}
            <View style={{ gap: 8 }}>
              <MonoLabel>RECENT FORM</MonoLabel>
              {historyLoading ? <ActivityIndicator color={colors.primary} style={{ alignSelf: 'flex-start' }} /> : d.form.length === 0 ? (
                <Text style={[mono(11, 'medium'), { color: colors.text.muted }]}>NO SCORED RACES YET.</Text>
              ) : (
                <View style={{ flexDirection: 'row', alignItems: 'flex-end', gap: 8, height: scaled(64) }}>
                  {d.form.map((f) => (
                    <View key={f.round} style={{ flex: 1, alignItems: 'center', gap: 4, justifyContent: 'flex-end' }}>
                      <Text style={[mono(10), { color: f.points < 0 ? colors.primary : colors.text.primary }]}>{f.points}</Text>
                      <View style={{ width: '100%', height: Math.max(3, Math.round((Math.abs(f.points) / maxForm) * scaled(30))), borderRadius: 3, backgroundColor: f.points < 0 ? colors.primary : colors.text.primary }} />
                      <Text style={[mono(10, 'medium'), { color: colors.text.muted }]}>R{f.round}</Text>
                    </View>
                  ))}
                </View>
              )}
            </View>

            {/* actions */}
            {readOnly ? null : confirming ? (
              <View style={{ gap: 10, marginTop: 4 }}>
                <View style={{ backgroundColor: colors.card, borderRadius: 14, padding: 14, gap: 8 }}>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><MonoLabel>SALE PRICE</MonoLabel><Text style={mono(13)}>${d.sale.marketPrice}</Text></View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><MonoLabel color={d.sale.fee > 0 ? colors.primary : undefined}>EARLY TERMINATION</MonoLabel><Text style={[mono(13), { color: d.sale.fee > 0 ? colors.primary : colors.text.muted }]}>{d.sale.fee > 0 ? `−$${d.sale.fee}` : 'NO FEE'}</Text></View>
                  <View style={{ flexDirection: 'row', justifyContent: 'space-between' }}><MonoLabel color={colors.text.primary}>YOU RECEIVE</MonoLabel><Text style={[mono(15), { color: colors.positive }]}>+${d.sale.saleReturn}</Text></View>
                </View>
                <PillButton label={busy === 'remove' ? 'REMOVING…' : `CONFIRM · REMOVE ${target.entry.name.toUpperCase()}`} variant="primary" disabled={!!busy} onPress={() => run('remove', onRemove)} />
                <Pressable onPress={() => setConfirming(false)} disabled={!!busy} accessibilityRole="button" accessibilityLabel="Keep" style={{ alignItems: 'center', paddingVertical: 8 }}><MonoLabel color={colors.text.muted}>KEEP</MonoLabel></Pressable>
              </View>
            ) : (
              <View style={{ gap: 10, marginTop: 4 }}>
                {onToggleAce && !aceInCall ? (
                  <PillButton
                    label={busy === 'ace' ? 'SAVING…' : aceLocked ? 'ACE LOCKED FOR THIS ROUND' : target.isAce ? 'CLEAR ACE' : d.aceEligible ? 'MAKE ACE · 2× POINTS' : `ACE NEEDS A PRICE OF $${aceLine} OR LESS`}
                    variant={aceLocked || (!target.isAce && !d.aceEligible) ? 'muted' : 'inverse'}
                    disabled={!!busy || !!aceLocked || (!target.isAce && !d.aceEligible)}
                    onPress={() => run('ace', onToggleAce)}
                  />
                ) : null}
                {onRemove ? (
                  <PillButton label={locked ? 'LOCKED · NO CHANGES THIS WEEKEND' : 'REMOVE FROM TEAM'} variant={locked ? 'muted' : 'outline'} disabled={!!locked || !!busy} onPress={() => setConfirming(true)} />
                ) : null}
              </View>
            )}
          </ScrollView>
        </View>
      </View>
    </Modal>
  );
}

/** Build a sheet target from a roster entry. */
export function sheetTargetFor(
  kind: 'driver' | 'constructor',
  e: { driverId?: string; constructorId: string; name: string; purchasePrice: number; currentPrice: number; pointsScored?: number; racesHeld?: number; contractLength?: number; isReservePick?: boolean },
  opts: { number?: string; isAce: boolean },
): SheetTarget {
  const id = kind === 'driver' ? (e.driverId as string) : e.constructorId;
  return {
    kind,
    entry: { id, name: kind === 'constructor' ? constructorShortName(e.constructorId, e.name) : e.name, purchasePrice: e.purchasePrice, currentPrice: e.currentPrice, pointsScored: e.pointsScored, racesHeld: e.racesHeld, contractLength: e.contractLength, isReservePick: e.isReservePick },
    constructorId: e.constructorId,
    teamLabel: kind === 'constructor' ? 'CONSTRUCTOR' : constructorShortName(e.constructorId),
    number: opts.number,
    isAce: opts.isAce,
  };
}
