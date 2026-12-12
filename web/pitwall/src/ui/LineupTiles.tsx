import { LINEUP_DRIVER_SLOTS, entity, money, shortName, shortTeamName } from '../data/logic';
import { isCtor } from '../data/types';
import { useStore } from '../state';
import { Arrow, Pill, TeamBar, UndercutGlyph } from './bits';
import { useMoonshot } from '../lib/moonshotStore';

/**
 * The lineup as six tiles beside the wire (F-097 stage 4), mirroring the app's Team screen:
 * number, projected points, name, team bar and the predicted price move. Read-only here; a tile
 * opens the pick's detail, and the edit link goes to the Lineup Lab, which owns the swaps.
 *
 * Desktop only: on a phone the lineup is one tap away in the Lab and the Briefing has no room for
 * it inside the scroll budget.
 */
export function LineupTiles() {
  const { payload: p, ui, has, real, purse, open, go } = useStore();
  const ms = useMoonshot();
  const moonshotDriver = ms?.current?.driverId ?? null;
  const seats = [...ui.lineup.drivers];
  while (seats.length < LINEUP_DRIVER_SLOTS) seats.push('');
  // F-194: two or more open seats are one tile with the bank to fill them, not a row of identical
  // OPEN SEAT tiles; a single open seat keeps its own tile
  const openSeats = seats.filter((s) => !s).length;
  const ids = [...(openSeats >= 2 ? seats.filter(Boolean) : seats), ...(ui.lineup.ctor ? [ui.lineup.ctor] : [])];
  const ace = ui.lineup.ace ? entity(p, ui.lineup.ace) : undefined;
  return (
    <section className="tile only-wide" aria-label="Your lineup">
      <div className="th">
        <h2 className="h2 calls-h">Lineup</h2>
        <span className="srow">
          {real?.team.isLocked ? <span className="lbl">Locked</span> : null}
          <button type="button" className="linkish lbl gold" onClick={() => go('LINEUP LAB')}>Edit →</button>
        </span>
      </div>
      <div className="ltiles">
        {openSeats >= 2 ? <button type="button" className="ltile open many" onClick={() => go('LINEUP LAB')} aria-label={`${openSeats} open seats, ${money(purse.room)} in the bank. Fill them in the Lineup Lab`}><span className="mut">{openSeats} OPEN SEATS</span><span><span className="num gold">{money(purse.room)}</span> <span className="mut">bank</span></span><span className="mut">Fill them in the Lab →</span></button> : null}
        {ids.map((id, i) => {
          if (!id) return <button key={`open-${i}`} type="button" className="ltile open" onClick={() => go('LINEUP LAB')} aria-label="Open seat. Fill it in the Lineup Lab"><span className="mut">OPEN SEAT</span><span className="mut">Fill it in the Lab →</span></button>;
          const e = entity(p, id);
          if (!e) return <div key={id} className="ltile mut">{id}</div>;
          const ctor = isCtor(e);
          return (
            <button key={id} type="button" className={`ltile ${ctor ? 'ctor' : ''}`} onClick={() => open(id)} aria-label={`${e.name}, projected ${e.med} points. Open detail`}>
              <span className="ltile-top">
                <span className={`num ${ctor ? 'gold' : 'mut'}`}>{ctor ? 'TEAM' : e.num}{!ctor && id === ui.lineup.ace ? <> <Pill gold>Ace</Pill></> : null}{ui.done.some((d) => d.in === id) ? <> <Pill gold>In</Pill></> : null}{!ctor && id === moonshotDriver ? <> <Pill gold><UndercutGlyph /></Pill></> : null}</span>
                <span className="num"><b>{e.med}</b></span>
              </span>
              <span className={`ltile-name ${ui.done.some((d) => d.in === id) ? 'gold' : ''}`}>{ctor ? shortTeamName(e.name, e.id) : shortName(e.name)}</span>
              <span className="ltile-foot"><TeamBar p={p} team={e.team} />{has.priceModel && !ctor ? <span className="num"><Arrow n={e.dprice} /></span> : <span className="mut">—</span>}</span>
            </button>
          );
        })}
      </div>
      {ace ? <div className="srow"><Pill gold>Ace</Pill><span className="ltile-ace">{ace.name} · 2× points</span></div> : null}
      <span className="mut" style={{ fontSize: 11 }}>Projected points this round; the arrow is the predicted price move.</span>
    </section>
  );
}
