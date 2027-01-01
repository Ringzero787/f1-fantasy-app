/**
 * LEAGUE (F-191): the player's league, read-only. Standings and the round report are free (it is
 * the player's own league); the season progression, rivals' lineups, league ownership and the
 * league's Undercut board come with the pass (a league Charter reaches the portal as the same
 * claim). Managing a league stays in the app.
 *
 * Every number comes from a document the app already reads (lib/leagueTabApi.ts); the logic is
 * ported from the app into data/ so both say the same thing. Lazy: this page and its chart are
 * their own chunks, outside the first-load budget.
 *
 * States: the example payload (preview, no sign-in) shows the EXAMPLE league; a signed-in reader
 * with no team or no league gets a pointer to the app; a league with no scored round yet shows the
 * table and says the report comes after round 1. On a phone one section shows at a time.
 */
import { lazy, Suspense, useEffect, useMemo, useState, type ReactNode } from 'react';
import { useStore } from '../state';
import { auth } from '../lib/firebase';
import { hasFirebaseConfig, PREVIEW } from '../lib/env';
import { Locked } from '../ui/Locked';
import { Empty, Lbl, Pill, Tabs, UndercutGlyph, scroller } from '../ui/bits';
import { moveLabel, visibleRows, type StandingRow } from '../data/leagueStandings';
import { leagueOptions, pickLeague, sortStandings, defaultRival, progression, coverageLine, tileSource, type LeagueOption, type StandingsSort } from '../data/leagueTab';
import type { Feature } from '../data/access';
import { previousResult, raceLabel, seasonResults, shortRaceName, type ActivityEntry, type LeagueRaceResultDoc } from '../data/leagueResults';
import { buildRoundReport, calloutNames, headlineOf, signedPoints, sublineOf, type ReportCallout, type RoundReport } from '../data/roundReport';
import { currentLineup, lineupFromSnapshot, ownershipCells, type EntityNames, type LeagueTeam, type RaceSnapshot } from '../data/leagueRivals';
import { activityRow, boardRow, raceHeading, raceSummaryLine, seasonUndercuts, type UndercutRow } from '../data/leagueUndercut';
import { chancePct, multiplierLabel, predictionLabel } from '../data/moonshot';
import { leagueExample, type LeagueExample } from '../data/leagueExample';
import { cacheOwner, readBoard, readLeagueResults, readLeagueView, readOwnership, readRaceActivity, readSeasonActivity, readSnapshot, type LeagueBoard } from '../lib/leagueTabApi';
import type { LeagueView } from '../lib/leagueApi';
import type { LeagueDoc } from '../data/league';
import { useNarrow } from '../lib/useNarrow';
import { CopyButton } from '../ui/CopyButton';
import { leagueCopyText } from '../data/leagueCopy';

const ProgressionChart = lazy(() => import('../ui/ProgressionChart'));

const SECTIONS = ['TABLE', 'ROUND', 'CHART', 'RIVALS', 'UNDERCUT'] as const;
type Section = (typeof SECTIONS)[number];
const STORE_KEY = 'pw.league';
/** standings rows before Show all: phone, wide screen */
const PHONE_ROWS = 5, WIDE_ROWS = 12;
const remembered = (): string | null => { try { return window.localStorage.getItem(STORE_KEY); } catch { return null; } };
const remember = (id: string) => { try { window.localStorage.setItem(STORE_KEY, id); } catch { /* storage off: the first league stays the default */ } };

type Loadable<T> = T | 'loading' | null;

/** The league the page shows, whatever it came from: the example, or the signed-in reader's reads. */
interface Ctx {
  example: boolean;
  uid: string | null;
  leagueId: string;
  view: LeagueView;
  /** this season's stored results, newest first ('loading' while read, null when refused) */
  results: Loadable<LeagueRaceResultDoc[]>;
  names: EntityNames;
  ex: LeagueExample | null;
  /** example data standing in under a locked frame (F-191 security review): no read, no real data, no header figures */
  sample: boolean;
}

export function League() {
  const { payload: p, real, noTeam, pass } = useStore();
  const example = p.example || !hasFirebaseConfig || PREVIEW;
  const uid = example ? 'ex-me' : auth().currentUser?.uid ?? null;
  // before any section's effect can read: whatever is cached belongs to this account (idempotent)
  if (!example) cacheOwner(uid);
  // the preview's `?big=1` is a full 22-team league, so the scroll budget measures the longest table too
  const big = PREVIEW && new URLSearchParams(window.location.search).has('big');
  const ex = useMemo(() => (example ? leagueExample({ drivers: p.drivers.map((d) => d.id), constructors: p.constructors.map((c) => c.id) }, big ? 22 : 10) : null), [example, p, big]);
  const options: LeagueOption[] = useMemo(() => (ex ? [{ leagueId: 'example', teamId: 'ex-me', teamName: 'Late Brakers' }] : leagueOptions(real?.teams ?? [])), [ex, real?.teams]);
  const [chosenId, setChosenId] = useState<string | null>(() => remembered());
  const chosen = pickLeague(options, chosenId);
  const leagueId = chosen?.leagueId ?? null;
  const [sec, setSec] = useState<Section>('TABLE');
  const [rival, setRival] = useState<{ leagueId: string; teamId: string } | null>(null);
  const narrow = useNarrow();
  const names: EntityNames = useMemo(() => ({
    driver: (id) => p.drivers.find((d) => d.id === id)?.name ?? id,
    constructor: (id) => p.constructors.find((c) => c.id === id)?.name ?? id,
  }), [p]);

  // The data carries the league it was read for. Just after a switch it still holds the old league's
  // until the effect runs; anything not for the chosen league reads as loading, so no section ever
  // pairs the new league with the old one's rounds (a cross-league read, a wrongly keyed cache entry).
  const [loaded, setLoaded] = useState<{ leagueId: string | null; view: Loadable<LeagueView>; results: Loadable<LeagueRaceResultDoc[]> }>({ leagueId: null, view: 'loading', results: 'loading' });
  useEffect(() => {
    let live = true;
    if (ex) { setLoaded({ leagueId, view: { standings: ex.standings, resultIds: null, teams: ex.teams }, results: ex.results }); return; }
    if (!leagueId || !uid) { setLoaded({ leagueId, view: null, results: null }); return; }
    void readLeagueView(leagueId, uid).then((v) => {
      if (!live) return;
      setLoaded({ leagueId, view: v, results: v ? 'loading' : null });
      if (!v) return;
      void readLeagueResults(leagueId, v.resultIds).then((all) => {
        if (live) setLoaded((cur) => (cur.leagueId === leagueId ? { ...cur, results: all ? seasonResults(all, v.resultIds) : null } : cur));
      });
    });
    return () => { live = false; };
  }, [ex, leagueId, uid]);
  const mine = loaded.leagueId === leagueId;
  const view: Loadable<LeagueView> = mine ? loaded.view : 'loading';
  const results: Loadable<LeagueRaceResultDoc[]> = mine ? loaded.results : 'loading';
  // the example league, always at hand: it stands in under any locked frame
  const sampleEx = useMemo(() => ex ?? leagueExample({ drivers: p.drivers.map((d) => d.id), constructors: p.constructors.map((c) => c.id) }), [ex, p]);

  if (!example && !real && !noTeam) return <div className="page"><section className="tile c12"><span className="mut" role="status">Loading your teams…</span></section></div>;
  if (!chosen) {
    return (
      <div className="page">
        <section className="tile c12" aria-label="League">
          <div className="th"><Lbl>League</Lbl></div>
          <Empty>{noTeam || !real ? 'You have no team yet. Create one in the Undercut app, then join or create a league there: its table, round reports and rivals appear here.' : `${real.teams.length > 1 ? 'None of your teams is' : `${real.team.name} is not`} in a league yet. Join or create one in the Undercut app, and the league appears here.`}</Empty>
        </section>
      </div>
    );
  }
  if (view === 'loading') return <div className="page"><Header options={options} chosen={chosen} onPick={(id) => { setChosenId(id); remember(id); }} view={null} example={example} sec={sec} setSec={setSec} /><section className="tile c12"><span className="mut" role="status">Loading the league…</span></section></div>;
  if (!view) return <div className="page"><Header options={options} chosen={chosen} onPick={(id) => { setChosenId(id); remember(id); }} view={null} example={example} sec={sec} setSec={setSec} /><section className="tile c12"><Empty>The league could not be read. If your request to join is still waiting for the owner, it appears once you are approved; otherwise open the league in the app to check your membership.</Empty></section></div>;

  const ctx: Ctx = { example, uid, leagueId: chosen.leagueId, view, results, names, ex, sample: false };
  // F-192: the free part of the page as text for a group chat, built when the button is pressed;
  // the latest round's report without its activity read (the calls list is the paid board's)
  const copy = Array.isArray(results) || results === null ? () => {
    const list = Array.isArray(results) ? results : [];
    const latest = list[0] ?? null;
    const report = latest ? buildRoundReport(latest, previousResult(list, latest.raceId), uid) : null;
    return leagueCopyText({ leagueName: view.standings.name, rows: sortStandings(view.standings.rows, 'season'), report, roundLabel: latest && report ? raceLabel(latest) : null, resultsRead: results !== null });
  } : null;
  // A paid frame the reader cannot open is drawn on the example league: its reads are never issued
  // and no real league data sits under the veil. While content is open every frame is the real one.
  const sample: Ctx = { example: true, uid: 'ex-me', leagueId: 'example', view: { standings: sampleEx.standings, resultIds: null, teams: sampleEx.teams }, results: sampleEx.results, names, ex: sampleEx, sample: !example };
  const ctxFor = (f: Feature): Ctx => (tileSource(pass, f, example) === 'real' ? ctx : sample);
  const on = (s: Section) => (sec === s ? '' : 'only-wide');
  // the rival is chosen once for the page: Rivals shows their lineup, Ownership outlines their picks
  const rivalIdFor = (c: Ctx) => (rival && rival.leagueId === c.leagueId ? rival.teamId : defaultRival(c.view.standings.rows)?.teamId ?? null);
  const rivalCtx = ctxFor('league.rivals'), ownCtx = ctxFor('league.ownership'), chartCtx = ctxFor('league.progression'), boardCtx = ctxFor('league.undercut');
  const pickRival = (teamId: string) => setRival({ leagueId: rivalCtx.leagueId, teamId });
  const ownership = <OwnershipTile key={ownCtx.leagueId} ctx={ownCtx} rivalId={rivalIdFor(ownCtx)} />;
  const col = { display: 'flex', flexDirection: 'column', gap: 10 } as const;
  return (
    <div className="page">
      <Header options={options} chosen={chosen} onPick={(id) => { setChosenId(id); remember(id); }} view={view} example={example} sec={sec} setSec={setSec} copy={copy} />
      {/* wide: ownership sits under the standings so the two columns balance beside the tall report;
          phone: it belongs to the RIVALS section, after the lineups */}
      <div className={`c6 ${on('TABLE')}`} style={col}><StandingsTile ctx={ctx} />{narrow ? null : ownership}</div>
      <div className={`c6 ${on('ROUND')}`}><ReportTile key={ctx.leagueId} ctx={ctx} /></div>
      <div className={`c12 ${on('CHART')}`}><ProgressionTile key={chartCtx.leagueId} ctx={chartCtx} /></div>
      <div className={`c6 ${on('RIVALS')}`} style={col}><RivalsTile key={rivalCtx.leagueId} ctx={rivalCtx} teamId={rivalIdFor(rivalCtx)} onTeam={pickRival} />{narrow ? ownership : null}</div>
      <div className={`c6 ${on('UNDERCUT')}`}><UndercutTile key={boardCtx.leagueId} ctx={boardCtx} /></div>
    </div>
  );
}

function Header({ options, chosen, onPick, view, example, sec, setSec, copy = null }: { options: LeagueOption[]; chosen: LeagueOption; onPick: (id: string) => void; view: LeagueView | null; example: boolean; sec: Section; setSec: (s: Section) => void; copy?: (() => string) | null }) {
  const st = view?.standings ?? null;
  const me = st?.me ?? null;
  return (
    <section className="tile open c12" aria-label={`League: ${st?.name ?? 'loading'}`}>
      <div className="th">
        <span className="srow">
          <span className="h2">{st?.name ?? 'League'}</span>
          {example ? <Pill gold>Example</Pill> : null}
        </span>
        <span className="srow">
          {me ? <Pill gold={me.rank === 1}>{`P${me.rank} of ${st!.size}`}{me.move != null ? ` · ${moveLabel(me.move)}` : ''}</Pill> : null}
          {st ? <span className="mut">{st.size} team{st.size === 1 ? '' : 's'}{st.max ? ` of ${st.max}` : ''} · {chosen.teamName}</span> : null}
          {copy ? <CopyButton text={copy} title="Copy the standings and the latest round report, to paste in a group chat" /> : null}
        </span>
      </div>
      {options.length > 1 ? (
        <div className="srow" role="group" aria-label="Your leagues">
          <span className="mut">Your leagues</span>
          {options.map((o) => <button key={o.leagueId} type="button" className="chip" aria-pressed={o.leagueId === chosen.leagueId} onClick={() => onPick(o.leagueId)}>{o.leagueId === chosen.leagueId && st ? st.name : o.teamName}</button>)}
        </div>
      ) : null}
      {example ? <span className="mut">An example league with invented teams, so the page can be seen before you sign in. Signed in, this is your own league.</span> : null}
      {view ? <div className="only-narrow lsec"><Tabs label="League sections" value={sec} options={SECTIONS} labels={{ UNDERCUT: 'CALLS' }} onChange={setSec} /></div> : null}
    </section>
  );
}

// ── standings (free) ──────────────────────────────────────────────────────

function StandingsTile({ ctx }: { ctx: Ctx }) {
  const [sort, setSort] = useState<StandingsSort>('season');
  const [all, setAll] = useState(false);
  const rows = sortStandings(ctx.view.standings.rows, sort);
  // collapsed: a phone keeps the top five and your row (as the Lab's tile does); a wide screen the
  // top twelve and your row, so a full 22-team league stays inside the scroll budget
  const phone = new Set(visibleRows(rows, false, PHONE_ROWS).map((r) => r.userId));
  const wide = new Set(visibleRows(rows, false, WIDE_ROWS).map((r) => r.userId));
  const many = rows.length > PHONE_ROWS;
  const last = sort === 'last';
  return (
    <section className="tile" aria-label="Standings">
      <div className="th"><Lbl>Standings</Lbl><Tabs label="Sort the table" value={sort} options={['season', 'last'] as const} labels={{ season: 'Season', last: 'Last race' }} onChange={setSort} /></div>
      {rows.length === 0 ? <Empty>No approved members yet.</Empty> : (
        <div className={`scroll ${all && rows.length > WIDE_ROWS ? 'lst-all' : ''}`}><table id="league-standings">
          <caption className="visually-hidden">{last ? 'Last race points, ranked' : 'Season standings'}</caption>
          <thead><tr><th scope="col">#</th><th scope="col" style={{ textAlign: 'left' }}>Team</th><th scope="col" className={last ? '' : 'only-wide'}>Last</th>{last ? null : <th scope="col">Pts</th>}{last ? null : <th scope="col"><span className="visually-hidden">Undercut points</span><span aria-hidden="true"><UndercutGlyph /></span></th>}</tr></thead>
          <tbody>
            {rows.filter((r) => all || wide.has(r.userId)).map((r) => (
              <tr key={r.userId} className={`${r.me ? 'me' : ''} ${all || phone.has(r.userId) ? '' : 'only-wide'}`}>
                <td className="num">{r.rank}{r.move != null ? <span className={r.move > 0 ? 'gold' : 'mut'}> {moveLabel(r.move)}</span> : null}</td>
                <td style={{ textAlign: 'left', whiteSpace: 'normal' }}><b>{r.team}</b> <span className="mut">{[r.manager, r.wins ? `${r.wins} win${r.wins === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ')}</span>{r.me ? <span className="visually-hidden"> (you)</span> : null}</td>
                <td className={`num ${last ? '' : 'only-wide'}`}>{r.lastRace == null ? '—' : r.lastRace.toLocaleString()}</td>
                {last ? null : <td className="num"><b>{r.points.toLocaleString()}</b></td>}
                {last ? null : <td className="num">{r.moonshot ? signedPoints(r.moonshot).replace('-', '−') : ''}</td>}
              </tr>
            ))}
          </tbody>
        </table></div>
      )}
      {many ? <button type="button" className={`chip ${rows.length > WIDE_ROWS ? '' : 'only-narrow'}`} style={{ alignSelf: 'flex-start' }} aria-expanded={all} aria-controls="league-standings" onClick={() => setAll((v) => !v)}>{all ? 'Collapse' : `Show all ${rows.length}`}</button> : null}
      <span className="mut" style={{ fontSize: 11 }}>{last ? 'Ranked on the last race alone. ' : 'Season points include Undercut points, as the league table in the app counts them. Arrows are the server’s movement since the last race. '}Members awaiting approval are not listed.</span>
    </section>
  );
}

// ── round report (free) ───────────────────────────────────────────────────

function ReportTile({ ctx }: { ctx: Ctx }) {
  const list = Array.isArray(ctx.results) ? ctx.results : [];
  const [raceId, setRaceId] = useState<string | null>(null);
  const current = list.find((r) => r.raceId === raceId) ?? list[0] ?? null;
  const [activity, setActivity] = useState<Loadable<ActivityEntry[]>>('loading');
  useEffect(() => {
    let live = true;
    if (!current) return;
    if (ctx.ex) { setActivity(ctx.ex.activity); return; }
    setActivity('loading');
    void readRaceActivity(ctx.leagueId, current.raceId).then((a) => { if (live) setActivity(a); });
    return () => { live = false; };
  }, [ctx.ex, ctx.leagueId, current?.raceId]); // eslint-disable-line react-hooks/exhaustive-deps -- one read per league and race
  const report = useMemo(() => (current ? buildRoundReport(current, previousResult(list, current.raceId), ctx.uid, Array.isArray(activity) ? activity : []) : null), [current, list, ctx.uid, activity]);

  const head = (
    <div className="th">
      <Lbl>Round report</Lbl>
      {list.length > 1 ? (
        <select aria-label="Round" value={current?.raceId ?? ''} onChange={(e) => setRaceId(e.target.value)} className="ghost" style={{ background: 'var(--card)', color: 'var(--fg)' }}>
          {list.map((r) => <option key={r.raceId} value={r.raceId}>{raceLabel(r)}</option>)}
        </select>
      ) : current ? <span className="mut">{raceLabel(current)}</span> : null}
    </div>
  );
  if (ctx.results === 'loading') return <section className="tile" aria-label="Round report">{head}<span className="mut" role="status">Loading the rounds…</span></section>;
  if (ctx.results === null) return <section className="tile" aria-label="Round report">{head}<Empty>The league&rsquo;s round results could not be read. They are open to approved members; open the league in the app to check yours.</Empty></section>;
  if (!current || !report) return <section className="tile" aria-label="Round report">{head}<Empty>No round has been scored in this league yet. The first round report appears after round 1.</Empty></section>;
  return (
    <section className="tile" aria-label={`Round report, ${raceLabel(current)}`}>
      {head}
      <Locked feature="league.report"><ReportBody report={report} names={ctx.names} label={raceLabel(current)} activityRead={activity !== null} /></Locked>
    </section>
  );
}

function ReportBody({ report, names, label, activityRead }: { report: RoundReport; names: EntityNames; label: string; activityRead: boolean }) {
  const vs = report.comparedToRound != null ? `RD ${report.comparedToRound}` : 'the round before';
  const pts = (n: number) => `${Math.abs(n).toLocaleString()}`;
  const best = report.callOfTheRound;
  const hits = report.moonshots.filter((m) => m.outcome === 'HIT').length;
  const card = (key: string, title: string, c: ReportCallout | null, shown: string, tone: string, line: string) => c ? (
    <div key={key} className="cmp" style={c.includesMe ? { borderColor: 'var(--gold)' } : undefined}>
      <span className="lbl" style={{ fontSize: 9 }}>{title}</span>
      <span className={`h2 num ${tone}`}>{shown}</span>
      <b style={{ fontSize: 12, textTransform: 'uppercase' }}>{calloutNames(c)}</b>
      <span className="mut" style={{ fontSize: 10 }}>{line}</span>
    </div>
  ) : null;
  const cards = [
    card('climb', 'Biggest climb', report.climb, report.climb ? `▲ ${pts(report.climb.value)}` : '', 'pos', `More than ${vs}`),
    card('drop', 'Biggest drop', report.drop, report.drop ? `▼ ${pts(report.drop.value)}` : '', 'neg', `Fewer than ${vs}`),
    card('top', 'Top score', report.topScore, report.topScore ? signedPoints(report.topScore.value) : '', '', 'Most points this round'),
    card('low', 'Low score', report.lowScore, report.lowScore ? signedPoints(report.lowScore.value) : '', 'mut', 'Fewest points this round'),
    card('eff', 'Best value', report.mostEfficient, report.mostEfficient ? report.mostEfficient.value.toFixed(1) : '', 'pos', 'Points per $100 of roster'),
    card('ineff', 'Least value', report.leastEfficient, report.leastEfficient ? report.leastEfficient.value.toFixed(1) : '', 'mut', 'Points per $100 of roster'),
    // a result can carry settled Undercut points without the calls behind them being readable
    ...(report.moonshots.length ? [] : [
      card('hit', 'Undercut hit', report.moonshotHit, report.moonshotHit ? signedPoints(report.moonshotHit.value) : '', 'pos', 'Biggest call that landed'),
      card('miss', 'Undercut missed', report.moonshotMiss, report.moonshotMiss ? signedPoints(report.moonshotMiss.value) : '', 'neg', 'Biggest call that did not'),
    ]),
  ].filter(Boolean);
  const who = (m: { isMe: boolean; team: string; name: string }) => (m.isMe ? `${headlineOf(m)} · you` : headlineOf(m));
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
      {report.estimated ? <p className="est" style={{ margin: 0 }}><b className="warn">Estimated.</b> This round was rebuilt from race-day points only, so the figures are approximate.</p> : null}
      {report.me ? (
        <div>
          <span className="lbl">Your round</span>
          <div className="srow" style={{ alignItems: 'baseline', gap: 12 }}>
            <span className="big num">P{report.me.rank}<span className="mut" style={{ fontSize: 16 }}>/{report.me.of}</span></span>
            <span className="h2 num">{signedPoints(report.me.points)}</span>
            {report.me.change != null ? <span className={`num ${report.me.change > 0 ? 'pos' : report.me.change < 0 ? 'neg' : 'mut'}`}>{report.me.change > 0 ? '▲' : report.me.change < 0 ? '▼' : '—'} {pts(report.me.change)} vs {vs}</span> : null}
          </div>
        </div>
      ) : null}
      {report.podium.length ? (
        <div>
          <span className="lbl gold">Podium</span>
          {report.podium.map((r) => (
            <div key={r.userId} className="row" style={{ gridTemplateColumns: '34px minmax(0,1fr) auto', minHeight: 36, padding: '6px 0' }}>
              <span className={`h2 num ${r.rank === 1 ? 'gold' : ''}`}>{String(r.rank).padStart(2, '0')}</span>
              <span style={{ minWidth: 0 }}><b>{who(r)}</b>{sublineOf(r) ? <span className="mut"> {sublineOf(r)}</span> : null}</span>
              <span className="num">{signedPoints(r.points)}</span>
            </div>
          ))}
        </div>
      ) : <span className="mut">Nobody scored above zero this round, so there is no podium.</span>}
      {report.moonshots.length ? (
        <div>
          <span className="lbl gold"><UndercutGlyph /> Undercuts · {report.moonshots.length} called · {hits} hit</span>
          {report.moonshots.map((m) => (
            <div key={m.id} className="row" style={{ gridTemplateColumns: 'minmax(0,1fr) auto', minHeight: 36, padding: '6px 0', ...(m === best ? { boxShadow: 'inset 2px 0 0 var(--gold)', paddingLeft: 8 } : {}) }}>
              <span style={{ minWidth: 0 }}>
                {m === best ? <><span className="pill g">Call of the round</span>{' '}</> : null}
                <b>{who(m.who)}</b><br />
                <span className="mut" style={{ fontSize: 11 }}>{names.driver(m.driverId)} — {predictionLabel(m.predictionType, m.predictionTarget)}{m.modelProbability != null ? ` · model chance ${chancePct(m.modelProbability)}` : ''}{m.multiplier != null ? ` · ${multiplierLabel(m.multiplier)}` : ''}{m.finish ? ` · finished P${m.finish}` : ''}</span>
              </span>
              <span className={`num ${m.outcome === 'HIT' ? 'pos' : m.outcome === 'MISSED' ? 'neg' : 'mut'}`}>{m.outcome === 'VOID' ? 'Void' : `${signedPoints(m.amount)} ${m.currency === 'POINTS' ? 'pts' : 'cash'}`}</span>
            </div>
          ))}
        </div>
      ) : null}
      {cards.length ? <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit,minmax(140px,1fr))', gap: 8 }}>{cards}</div> : null}
      <span className="mut" style={{ fontSize: 11 }}>
        {report.size} manager{report.size === 1 ? '' : 's'} scored · {label}
        {report.climb || report.drop ? ` · climb and drop compare race points with ${vs}` : ''}
        {report.mostEfficient || report.leastEfficient ? ' · value is race points for each $100 the roster was worth at lock' : ''}
        {!activityRead ? ' · the round’s Undercut calls could not be read' : ''}
      </span>
    </div>
  );
}

// ── season progression (pass) ─────────────────────────────────────────────

function ProgressionTile({ ctx }: { ctx: Ctx }) {
  const list = Array.isArray(ctx.results) ? ctx.results : [];
  const data = useMemo(() => progression(list, ctx.view.standings.rows, ctx.uid), [list, ctx.view.standings.rows, ctx.uid]);
  return (
    <section className="tile" aria-label="Season progression">
      <div className="th"><Lbl>Season progression</Lbl><span className="mut">{data && !ctx.sample ? coverageLine(data) : ''}</span></div>
      <Locked feature="league.progression">
        {ctx.results === 'loading' ? <span className="mut" role="status">Loading the rounds…</span>
          : ctx.results === null ? <Empty>The league&rsquo;s round results could not be read.</Empty>
          : !data ? <Empty>The season chart starts once a round has been scored in this league: the first round report appears after round 1.</Empty>
          : <>
            <Suspense fallback={<span className="mut" role="status">Drawing the chart…</span>}><ProgressionChart data={data} /></Suspense>
            <span className="mut" style={{ fontSize: 11 }}>Cumulative race points plus settled Undercut points, from the league&rsquo;s stored round results. Results were first stored from round {data.stored[0]}{ctx.example ? '' : ' of 2026'}, so earlier rounds are not on the chart and the totals here are smaller than the season table&rsquo;s.</span>
          </>}
      </Locked>
    </section>
  );
}

// ── rivals and ownership (pass) ───────────────────────────────────────────

function RivalsTile({ ctx, teamId, onTeam: setTeamId }: { ctx: Ctx; teamId: string | null; onTeam: (teamId: string) => void }) {
  const rows = ctx.view.standings.rows.filter((r) => r.teamId);
  const list = Array.isArray(ctx.results) ? ctx.results : [];
  const [round, setRound] = useState<string>('latest');
  const raceId = round === 'now' ? null : round === 'latest' ? list[0]?.raceId ?? null : round;
  const row: StandingRow | null = rows.find((r) => r.teamId === teamId) ?? null;
  const team: LeagueTeam | null = ctx.view.teams.find((t) => t.id === teamId) ?? null;
  const [snap, setSnap] = useState<Loadable<RaceSnapshot>>('loading');
  useEffect(() => {
    let live = true;
    if (!teamId || !raceId) { setSnap(null); return; }
    if (ctx.ex) { setSnap(ctx.ex.snapshot(teamId, raceId)); return; }
    setSnap('loading');
    void readSnapshot(teamId, raceId).then((s) => { if (live) setSnap(s); });
    return () => { live = false; };
  }, [ctx.ex, teamId, raceId]);
  const roundLineup = snap && snap !== 'loading' ? lineupFromSnapshot(snap, ctx.names) : null;
  const now = team ? currentLineup(team, ctx.names) : [];
  const picks = (title: ReactNode, items: Array<{ id: string; name: string; points: number | null; isConstructor: boolean; isAce: boolean; isReserve: boolean }>, total?: ReactNode) => (
    <div {...scroller('Table')}><table>
      <caption className="visually-hidden">{title}</caption>
      <thead><tr><th scope="col">Pick</th><th scope="col" style={{ textAlign: 'left' }}>Role</th>{items.some((x) => x.points != null) ? <th scope="col">Pts</th> : null}</tr></thead>
      <tbody>
        {items.map((x) => (
          <tr key={x.id}>
            <td><b>{x.name}</b></td>
            <td style={{ textAlign: 'left' }} className="mut">{[x.isConstructor ? 'Constructor' : 'Driver', x.isReserve ? 'auto-filled' : null].filter(Boolean).join(' · ')}{x.isAce ? <> <Pill gold>Ace</Pill></> : null}</td>
            {x.points != null ? <td className="num">{x.points.toLocaleString()}</td> : null}
          </tr>
        ))}
        {total}
      </tbody>
    </table></div>
  );

  return (
    <section className="tile" aria-label="Rivals">
      <div className="th"><Lbl>Rivals</Lbl>{row && !ctx.sample ? <span className="mut">P{row.rank} · {row.points.toLocaleString()} pts</span> : null}</div>
      <Locked feature="league.rivals">
        {rows.length === 0 ? <Empty>The league&rsquo;s teams could not be read, so there is no lineup to show.</Empty> : <>
          <div className="srow">
            <select aria-label="Team" value={teamId ?? ''} onChange={(e) => setTeamId(e.target.value)} className="ghost" style={{ background: 'var(--card)', color: 'var(--fg)', maxWidth: '100%' }}>
              {rows.map((r) => <option key={r.teamId!} value={r.teamId!}>{`P${r.rank} ${r.team}${r.me ? ' (you)' : ''}`}</option>)}
            </select>
            <select aria-label="Round" value={round} onChange={(e) => setRound(e.target.value)} className="ghost" style={{ background: 'var(--card)', color: 'var(--fg)', maxWidth: '100%' }}>
              {list.length ? <option value="latest">{raceLabel(list[0])}</option> : null}
              {list.slice(1).map((r) => <option key={r.raceId} value={r.raceId}>{raceLabel(r)}</option>)}
              <option value="now">Lineup now</option>
            </select>
          </div>
          {raceId ? (
            snap === 'loading' ? <span className="mut" role="status">Loading the lineup…</span>
            : !roundLineup ? <Empty>No lineup on record for {row?.team ?? 'this team'} in {raceLabel(list.find((r) => r.raceId === raceId) ?? { raceId, round: null, raceName: null })}. Lineups were first recorded from round 17 of 2026.</Empty>
            : picks(`${row?.team ?? 'Team'} lineup, ${raceId}`, roundLineup.picks, <>
              {roundLineup.adjustment ? <tr><td>Penalty</td><td style={{ textAlign: 'left' }} className="mut">stale roster</td><td className="num neg">{roundLineup.adjustment.toLocaleString()}</td></tr> : null}
              <tr><td><b>Total</b></td><td style={{ textAlign: 'left' }} className="mut">{roundLineup.open ? `${roundLineup.open} seat${roundLineup.open === 1 ? '' : 's'} empty` : ''}</td><td className="num"><b>{roundLineup.total.toLocaleString()}</b></td></tr>
            </>)
          ) : null}
          <span className="lbl" style={{ marginTop: 4 }}>{raceId ? 'Holds now' : 'Lineup now'}</span>
          {now.length ? picks(`${row?.team ?? 'Team'} lineup now`, now) : <span className="mut">{team ? 'An empty roster right now.' : 'The current lineup could not be read.'}</span>}
        </>}
      </Locked>
    </section>
  );
}

function OwnershipTile({ ctx, rivalId }: { ctx: Ctx; rivalId: string | null }) {
  const { payload: p } = useStore();
  const [own, setOwn] = useState<Loadable<LeagueDoc>>('loading');
  useEffect(() => {
    let live = true;
    if (ctx.ex) { setOwn({ leagueId: 'example', round: p.round.number, name: '', size: ctx.ex.teams.length, ownership: ctx.ex.ownership, teams: [] }); return; }
    setOwn('loading');
    void readOwnership(ctx.leagueId, p.round.season, p.round.number).then((d) => { if (live) setOwn(d); });
    return () => { live = false; };
  }, [ctx.ex, ctx.leagueId, p.round.season, p.round.number]);
  const row = ctx.view.standings.rows.find((r) => r.teamId === rivalId) ?? null;
  const team = ctx.view.teams.find((t) => t.id === rivalId) ?? null;
  const mineTeam = ctx.view.teams.find((t) => t.userId === ctx.uid) ?? null;
  const ids = (t: LeagueTeam | null) => (t ? [...t.drivers.map((d) => d.id), ...(t.ctor ? [t.ctor.id] : [])] : []);
  const cells = own && own !== 'loading' ? ownershipCells(own.ownership, { drivers: p.drivers.map((d) => ({ id: d.id, name: d.name })), constructors: p.constructors.map((c) => ({ id: c.id, name: c.name })) }, ids(mineTeam), team && team !== mineTeam ? ids(team) : []) : [];
  return (
    <section className="tile" aria-label="League ownership">
      <div className="th"><Lbl>League ownership</Lbl>{own && own !== 'loading' && !ctx.sample ? <span className="mut">{own.size} teams · as published for RD {own.round}</span> : null}</div>
      <Locked feature="league.ownership">
        {own === 'loading' ? <span className="mut" role="status">Loading…</span>
          : !own ? <Empty>League ownership is published with each round&rsquo;s Pit Wall update; there is none for this league yet.</Empty>
          : <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill,minmax(104px,1fr))', gap: 4 }}>
              {cells.map((c) => (
                <span key={c.id} data-tip={`${c.name}: held by ${c.pct}% of the league${c.mine ? ' · on your team' : ''}${c.theirs ? ` · on ${row?.team ?? 'the rival'}` : ''}`}
                  style={{ borderRadius: 8, padding: '6px 8px', fontSize: 11, display: 'flex', justifyContent: 'space-between', gap: 6, background: `color-mix(in srgb,var(--gold) ${Math.round(c.pct * 0.7)}%,var(--bg))`, color: c.pct >= 60 ? 'var(--onGold)' : 'var(--fg)', outline: c.mine ? '2px solid var(--fg)' : c.theirs ? '1px dashed var(--fg2)' : undefined, outlineOffset: -2 }}>
                  <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{c.isConstructor ? <b>{c.name}</b> : c.name}</span><span className="num">{c.pct}%</span>
                </span>
              ))}
            </div>
            <span className="mut" style={{ fontSize: 11 }}>Share of the league&rsquo;s teams holding each pick; constructors in bold. Solid outline: on your team. Dashed: on {row && !row.me ? row.team : 'the selected rival'}.</span>
          </>}
      </Locked>
    </section>
  );
}

// ── the league's Undercut board (pass) ────────────────────────────────────

function UndercutTile({ ctx }: { ctx: Ctx }) {
  const { payload: p } = useStore();
  const [board, setBoard] = useState<Loadable<LeagueBoard>>('loading');
  const [activity, setActivity] = useState<Loadable<ActivityEntry[]>>('loading');
  const [all, setAll] = useState(false);
  useEffect(() => {
    let live = true;
    setAll(false);
    if (ctx.ex) { setBoard({ round: ctx.ex.boardRound, raceName: 'Example', calls: ctx.ex.board }); setActivity(ctx.ex.activity); return; }
    setBoard('loading'); setActivity('loading');
    void readBoard(ctx.leagueId).then((b) => { if (live) setBoard(b); });
    void readSeasonActivity(ctx.leagueId, p.round.number).then((a) => { if (live) setActivity(a); });
    return () => { live = false; };
  }, [ctx.ex, ctx.leagueId, p.round.number]);
  const byUser = new Map(ctx.view.standings.rows.map((r) => [r.userId, r.team]));
  const teamOf = (u: string) => byUser.get(u) ?? 'A league member';
  const season = useMemo(() => (Array.isArray(activity) ? seasonUndercuts(activity) : null), [activity]);
  const races = season ? (all ? season.races : season.races.slice(0, 1)) : [];
  const table = (caption: string, rows: UndercutRow[]) => (
    <div {...scroller('Table')}><table>
      <caption className="visually-hidden">{caption}</caption>
      <thead><tr><th scope="col">Team</th><th scope="col" style={{ textAlign: 'left' }}>Call</th><th scope="col" className="only-wide">At risk</th><th scope="col">Result</th></tr></thead>
      <tbody>
        {rows.map((r) => (
          <tr key={r.id} className={r.me ? 'me' : ''}>
            <td style={{ whiteSpace: 'normal' }}><b>{r.who}</b>{r.best ? <> <Pill gold>Call of the round</Pill></> : null}</td>
            <td style={{ textAlign: 'left', whiteSpace: 'normal' }}>{ctx.names.driver(r.driverId)} <span className="mut">— {r.prediction}</span><span className="only-narrow mut"> · {r.atRisk}</span></td>
            <td className="num only-wide">{r.atRisk}</td>
            <td className={`num ${r.tone}`} style={{ whiteSpace: 'normal' }}>{r.result}</td>
          </tr>
        ))}
      </tbody>
    </table></div>
  );
  return (
    <section className="tile" aria-label="The league's Undercuts">
      <div className="th"><Lbl><UndercutGlyph /> The Undercut · league</Lbl>{season && season.calls && !ctx.sample ? <span className="mut">{season.calls} called · {season.hits} hit this season</span> : null}</div>
      <Locked feature="league.undercut">
        <span className="lbl">This round{board && board !== 'loading' ? ` · RD ${board.round}${board.raceName && !ctx.example ? ` · ${shortRaceName(board.raceName).toUpperCase()}` : ''}` : ''}</span>
        {board === 'loading' ? <span className="mut" role="status">Loading…</span>
          : !board ? <span className="mut">This round&rsquo;s calls could not be read. Calls show here once they lock with race selections.</span>
          : board.calls.length === 0 ? <span className="mut">No Undercut locked for this round yet. Calls show here once they lock with race selections, never before.</span>
          : table('Undercuts locked this round', board.calls.map((c) => boardRow(c, (u) => byUser.get(u) ?? null, ctx.uid)))}
        <span className="lbl" style={{ marginTop: 6 }}>This season</span>
        {activity === 'loading' ? <span className="mut" role="status">Loading…</span>
          : !season ? <span className="mut">The league&rsquo;s Undercut history could not be read.</span>
          : season.races.length === 0 ? <span className="mut">No Undercut settled in this league yet. From midseason every team gets three a season.</span>
          : <>
            {races.map((g) => (
              <div key={g.raceId} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                <span className="srow"><b className="num">{raceHeading(g)}</b><span className="mut">{raceSummaryLine(g)}</span></span>
                {table(`Undercuts settled, ${raceHeading(g)}`, g.entries.map((e) => activityRow(e, teamOf, ctx.uid, g.bestHit)))}
              </div>
            ))}
            {season.races.length > 1 ? <button type="button" className="chip" style={{ alignSelf: 'flex-start' }} onClick={() => setAll((v) => !v)} aria-expanded={all}>{all ? 'Latest round only' : `All ${season.races.length} rounds`}</button> : null}
          </>}
      </Locked>
    </section>
  );
}
