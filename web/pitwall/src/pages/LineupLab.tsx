import { useEffect } from 'react';
import { OPEN_SEAT, entity, money, openPlan, openPlanBlock, projectedLineup, swapPool, swapRecs, topPickRec } from '../data/logic';
import { loadHindsight } from '../lib/hindsightApi';
import type { HindsightRow } from '../data/hindsight';
import { isCtor, type Entity } from '../data/types';
import { useState } from 'react';
import { useStore } from '../state';
import { aceMax, aceChange } from '../data/team';
import { RealRoster, SavePreview } from '../ui/RealLineup';
import { warmSave } from '../lib/teamApi';
import { Empty, Arrow, AsTable, FitCell, Pill, TeamBar, Tile, Tr, UndercutGlyph, scroller } from '../ui/bits';
import { Compare } from '../ui/Compare';
import { Locked } from '../ui/Locked';
import { can } from '../data/access';
import { PassBar } from '../ui/PassBar';
import { MoonshotTile, useMoonshotEntry } from '../ui/Moonshot';
import { LeagueTile } from '../ui/LeagueTile';

const NO_PLAN: Record<ReturnType<typeof openPlanBlock>, string> = {
  round: 'These projections are for a race already run, so there are no top picks yet.',
  projection: 'Some options have no projection yet, and no full lineup fits without them.',
  team: 'Only a third pick of one team fits, so there are no top picks.',
  bank: 'No full lineup fits your bank, so there are no top picks.',
};

export function LineupLab() {
  const { payload: p, has, pass, ui, purse, plan, toggleSlot, swapInSlot, applyAct, setAce, save, reset, dirty, real, saving, selectTeam, noTeam: noTeamYet } = useStore();
  // F-183/F-189: the save function's instance starts while the reader is still choosing, as in the app
  useEffect(() => { if (real) warmSave(); }, [real?.team.id]); // eslint-disable-line react-hooks/exhaustive-deps -- once per team, not per roster echo
  // F-189: signed in with no team yet — the example lineup is a what-if, never "your" numbers
  const noTeam = !real && noTeamYet;
  const [confirming, setConfirming] = useState(false);
  const moonshotOn = useMoonshotEntry();   // F-109: the Lab is where drivers are studied, so a call starts here too
  // With a real team the roster, bank and lock come from the server's documents; projections stay example data.
  const ace = real ? aceChange(real.team, ui.lineup, real.market) : null;
  const blocked = plan?.blocked ?? ace?.blocked ?? null;
  const l = ui.lineup, room = purse.room, slot = ui.slot, isC = slot === 'CTOR';
  const cur = slot ? entity(p, isC ? l.ctor : slot) : undefined;
  // The pass buys the curation: the ranking by gain, the mark on the best, and the comparison.
  // Everyone gets the list, the prices and the projections — that is how a lineup gets edited.
  const curated = can(pass, 'lineup.topPick');
  const pool = slot ? swapPool(p, l, slot, purse, 8, curated) : [];
  const proj = projectedLineup(p, l);
  const hindsight = [78, 64, 91, 55, 83];
  // Real hindsight from the team's snapshots, loaded when the lab opens; the example set keeps its bars.
  const [rows, setRows] = useState<HindsightRow[] | null>(null);
  useEffect(() => { let live = true; setRows(null); if (real) void loadHindsight(real.team.id).then((r) => { if (live) setRows(r); }); return () => { live = false; }; }, [real?.team.id]);

  const tile = (e: Entity, ctor: boolean) => {
    const key = ctor ? 'CTOR' : e.id, ace = !ctor && e.id === l.ace;
    return (
      <button key={key} type="button" className={`dt ${ctor ? 'ctor' : ''}`} aria-pressed={slot === key} aria-label={`${e.name}, ${money(e.price)}, projected ${e.med * (ace ? 2 : 1)}${ace ? ', ace' : ''}. Show swaps`} onClick={() => toggleSlot(key)}>
        <span style={{ display: 'flex', justifyContent: 'space-between' }} className="mut">
          <span>{ctor ? <span className="gold">TEAM</span> : isCtor(e) ? '' : e.num}{ace ? <> <Pill gold>ACE 2×</Pill></> : null}</span><span className="num">{money(e.price)}</span>
        </span>
        <span><span className="nm">{e.name}</span>
          <span style={{ display: 'flex', justifyContent: 'space-between', marginTop: 6 }}><span><TeamBar p={p} team={e.team} /></span><span className="num">{e.med * (ace ? 2 : 1)} proj</span></span></span>
      </button>
    );
  };
  const stat = (x: Entity) => isCtor(x)
    ? <><td>{money(x.price)}</td><td><b>{x.med}</b></td><td>{x.val}</td></>
    : <><td>{money(x.price)}</td><td><b>{x.med}</b></td><td>{x.val}</td>{has.fit ? <td><FitCell v={x.fit[0]} label={p.rounds[0]} /></td> : null}<td>{x.dnf}%</td><td><Arrow n={x.dprice} /></td></>;
  const top = slot && curated ? topPickRec(p, l, slot, purse) : null;
  const open = slot && curated && !cur ? openPlan(p, l, purse) : null;
  const isTop = (id: string) => (cur ? top?.kind === 'TOP PICK' && top.b === id : !!open && (open.ids.includes(id) || open.constructorId === id));

  return (
    <div className="page">
      <PassBar feature="briefing.recommendations" what="Swap recommendations, the comparison behind each one, and every rival's likely move come with the pass." />
      <div className="c6" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <section className="tile open">
          <div className="th">
            <span className="lbl">
              {real && real.teams.length > 1 ? (
                <span className="srow">Lineup ·
                  {real.teams.map((t) => (
                    <button key={t.id} type="button" className="chip" aria-pressed={t.id === real.team.id} disabled={!!saving} onClick={() => selectTeam(t.id)}>{t.name}</button>
                  ))}
                </span>
              ) : <>Lineup · {real ? real.team.name : noTeam ? 'example (you have no team yet)' : 'example'}</>}
              {' · '}{real?.team.isLocked ? <span className="gold">locked this weekend</span> : dirty ? <span className="warn">unsaved changes</span> : 'saved'}
            </span>
            <span className="mut">Tap a tile to see swaps</span>
          </div>
          <div style={{ display: 'flex', gap: 24, flexWrap: 'wrap', alignItems: 'flex-end' }}>
            <div>{proj.complete ? <div className="big num">{proj.points}</div> : null}<span className="mut">{proj.complete ? 'Projected pts' : `No total: ${proj.missing} pick${proj.missing === 1 ? ' is' : 's are'} not projected here`}</span></div>
            <div><div className="h2 num">{money(plan ? plan.bankAfter : room)}</div><span className="mut">{plan && plan.changed ? 'Bank after this save' : 'Bank'}{real ? '' : ` of ${money(p.budget)}`}</span></div>
            {real || noTeam || !proj.complete ? null : <div><div className="h2 num">{Math.min(99, Math.round(18 + proj.points / 9))}%</div><span className="mut">League win chance</span></div>}
          </div>
          {/* an example id the published payload does not carry is skipped, not a crash */}
          {real ? <RealRoster /> : <div className="lineup">{l.drivers.map((id) => entity(p, id)).filter((e): e is Entity => !!e).map((e) => tile(e, false))}{entity(p, l.ctor) ? tile(entity(p, l.ctor)!, true) : null}</div>}
          {blocked && dirty ? <p className="err" role="alert" style={{ margin: 0 }}>{blocked}</p> : null}
          <div className="th">
            {real ? (
              <button type="button" className="cta" disabled={!dirty || !!blocked || !!saving} onClick={() => setConfirming(true)}>{saving ?? (dirty ? 'Save lineup' : 'No changes')}</button>
            ) : (
              <button type="button" className="cta" disabled={!dirty} onClick={() => void save()}>{dirty ? 'Keep this what-if' : 'No changes'}</button>
            )}
            <button type="button" className="ghost" onClick={reset} disabled={!!saving}>Reset</button>
            <span className="mut">{real ? 'Saves in one step through the same server rules as the app: budget, fees, contracts and locks are checked there, and a refused save changes nothing.' : noTeam ? 'Create your team in the Undercut app; it shows up here to edit.' : 'Sign in to edit your real team here.'}</span>
          </div>
          {confirming && plan ? <SavePreview plan={plan} aceTo={ace?.to ?? null} onCancel={() => setConfirming(false)} onConfirm={async () => { setConfirming(false); await save(); }} /> : null}
        </section>
        <Tile label="Hindsight · last 5 rounds" right={<span className="mut only-wide">What you scored against the best the same money could buy</span>}>
          {real ? (
            rows === null ? <span className="mut">Working out the best lineup for each round…</span>
            : rows.length === 0 ? <Empty>No scored round on record for this team yet. Hindsight starts with the first weekend scored after round 17, when the roster snapshots began.</Empty>
            : <>
              <div className="bars" style={{ height: 56 }}>{rows.map((r) => <span key={r.raceId} className="hit" style={{ height: `${r.share}%` }} data-tip={`RD ${r.round}: you scored ${r.actual} of a possible ${r.best} (${r.share}%)\nBest for ${money(r.spend)}: ${r.bestLineup.drivers.map((id) => entity(p, id)?.name ?? id).join(', ')} + ${entity(p, r.bestLineup.ctor)?.name ?? r.bestLineup.ctor}${r.bestLineup.ace ? ` · ace ${entity(p, r.bestLineup.ace)?.name ?? r.bestLineup.ace}` : ''}`} />)}</div>
              <span className="mut">{rows.length === 1 ? `Round ${rows[0].round}: ${rows[0].actual} of a possible ${rows[0].best} points, ${rows[0].share}%.` : `Your score as a share of the best lineup the same money could have bought, per round.`} Hover a bar for that lineup.</span>
              <AsTable caption="Share of the best affordable lineup scored per round" head={['Round', 'You', 'Best possible', 'Share', 'Best lineup']} rows={rows.map((r) => [`RD ${r.round}`, r.actual, r.best, `${r.share}%`, `${r.bestLineup.drivers.map((id) => entity(p, id)?.name ?? id).join(', ')} + ${entity(p, r.bestLineup.ctor)?.name ?? r.bestLineup.ctor}`])} />
            </>
          ) : !has.mock ? <Empty>Hindsight needs a signed-in team: what your lineup scored against the best the same money could have bought.</Empty> : <>
          <div className="bars" style={{ height: 56 }}>{hindsight.map((v, i) => <span key={i} className="hit" style={{ height: `${v}%` }} data-tip={`You scored ${v}% of the optimal lineup`} />)}</div>
          <span className="mut">Your score as a share of the best possible lineup. Ace calls cost you most: 2 of 5 correct.</span>
          <AsTable caption="Share of the optimal lineup scored per round" head={['Round', 'Share of optimal']} rows={hindsight.map((v, i) => [`RD ${p.round.number - 5 + i}`, `${v}%`])} />
          </>}
        </Tile>
      </div>
      <div className="c6" style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        <LeagueTile />
        <MoonshotTile />
        {slot && (cur || slot === OPEN_SEAT || isC) ? (
          <>
            {cur ? (
              <Tile label={`Replace ${cur.name} · top pick`} right={<span className="mut only-wide">Which swap the data backs</span>}>
                <Locked feature="lineup.topPick">
                  {top ? <Compare rec={top} /> : <span className="mut">Nothing affordable. Free budget elsewhere first.</span>}
                </Locked>
                {!isC ? (cur.price > aceMax()
                  ? <span className="mut">Only a pick at {money(aceMax())} or under can be the ace; {cur.name} is {money(cur.price)}.</span>
                  : <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={() => setAce(cur.id)} disabled={l.ace === cur.id}>{l.ace === cur.id ? 'Ace is on this driver' : `Make ${cur.name} the ace`}</button>) : null}
                {!isC && moonshotOn ? <button type="button" className="ghost" style={{ alignSelf: 'flex-start' }} onClick={() => moonshotOn(cur.id)}><UndercutGlyph /> Undercut on {cur.name}</button> : null}
              </Tile>
            ) : (
              <Tile label={isC ? 'Empty constructor seat' : 'Open driver seat'}>
                <span className="mut">{pool.length ? `${pool.length} option${pool.length === 1 ? '' : 's'} fit in the ${money(room)} bank. ${open ? 'The top picks fill every open seat within your bank.' : curated ? NO_PLAN[openPlanBlock(p, l, purse)] : 'The best projection leads.'}` : `Nothing fits in the ${money(room)} bank. Sell something first, or wait for prices to move.`}</span>
              </Tile>
            )}
            <Tile label={`All options within ${money(room)} bank · tap to ${cur ? 'swap' : 'fill the seat'}`} right={<span className="mut only-wide">{curated ? 'Best gain first' : 'Highest projection first'}</span>}>
              <div {...scroller('Table')}><table>
                <thead><tr><th scope="col">{isC ? 'Team' : 'Driver'}</th>{curated ? <th scope="col">Gain</th> : null}<th scope="col">Price</th><th scope="col">Proj</th><th scope="col">Pts/$100</th>{isC ? null : <>{has.fit ? <th scope="col">Fit</th> : null}<th scope="col">DNF</th><th scope="col">Next $</th></>}{!isC && moonshotOn ? <th scope="col"><span className="visually-hidden">The Undercut</span><span aria-hidden="true"><UndercutGlyph /></span></th> : null}</tr></thead>
                <tbody>
                  {cur ? <tr className="me"><td><TeamBar p={p} team={cur.team} /><b>{cur.name}</b> <span className="mut">now</span></td>{curated ? <td className="mut">—</td> : null}{stat(cur)}{!isC && moonshotOn ? <td /> : null}</tr> : null}
                  {pool.map(({ e, gain }) => (
                    <Tr key={e.id} onClick={() => swapInSlot(e.id)} label={`Swap in ${e.name}, ${gain > 0 ? 'plus' : 'minus'} ${Math.abs(gain).toFixed(0)} points`}>
                      <td><TeamBar p={p} team={e.team} /><b>{e.name}</b>{isTop(e.id) ? <> <Pill gold>TOP</Pill></> : null}</td>
                      {curated ? <td className={gain > 0 ? 'pos' : 'neg'}><b>{gain > 0 ? '+' : ''}{gain.toFixed(0)}</b></td> : null}{stat(e)}
                      {/* a call on this driver, without swapping him in: the row's own click is the swap, so this stops the event */}
                      {!isC && moonshotOn ? <td><button type="button" className="ghost" style={{ padding: '4px 8px' }} aria-label={`Undercut on ${e.name}`} onClick={(ev) => { ev.stopPropagation(); moonshotOn(e.id); }} onKeyDown={(ev) => ev.stopPropagation()}><span aria-hidden="true"><UndercutGlyph /></span></button></td> : null}
                    </Tr>
                  ))}
                </tbody>
              </table></div>
              {purse.unavailable.size ? <span className="mut">{purse.unavailable.size} driver{purse.unavailable.size === 1 ? '' : 's'} {purse.unavailable.size === 1 ? 'is' : 'are'} not listed: a driver whose contract ran out, or who has been on your team six races in a row, sits out until the next race has been scored.</span> : null}
            </Tile>
          </>
        ) : (
          <Tile label="Recommended moves">
           <Locked feature="lineup.topPick">
            {swapRecs(p, l, purse).length === 0 ? <span className="mut">No swap to suggest for this lineup.</span> : swapRecs(p, l, purse).map((x) => { const o = entity(p, x.out)!, n = entity(p, x.in)!; return (
              <div key={`${x.out}${x.in}`} className="row" style={{ gridTemplateColumns: '1fr auto auto' }}>
                <span><span className="mut">{o.name} →</span> <b>{n.name}</b><br /><span className="mut">{x.cost >= 0 ? `Costs ${money(x.cost)}` : `Frees ${money(-x.cost)}`}{!isCtor(n) ? `${has.fit ? ` · circuit fit ${n.fit[0]}/5` : ''} · ${n.dprice > 0 ? 'price rising' : 'price flat'}` : ''}</span></span>
                <span className="pos num">+{x.gain.toFixed(0)}</span><button type="button" className="ghost" onClick={() => applyAct(`${x.out}:${x.in}`)}>Try</button>
              </div>
            ); })}
            {/* The same swapRecs the Briefing uses, so this list is ordered by gain discounted for
                range too. It shows the raw gain, which means the column can read 8, 10, 6 — the
                order is not the number. Said here rather than left for someone to notice (F-096). */}
            <p className="mut" style={{ margin: '8px 0 0', fontSize: 12 }}>
              Ordered by gain discounted for how wide each projection's range is, so the figures
              shown are not always descending. The discount comes from the published floor-to-ceiling
              band, not a calibrated variance model.
            </p>
           </Locked>
          </Tile>
        )}
      </div>
    </div>
  );
}
