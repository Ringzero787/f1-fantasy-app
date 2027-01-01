import { useEffect, useState, type FocusEvent, type MouseEvent } from 'react';
import { confidenceOf } from '../data/confidence';
import { entity, type Rec } from '../data/logic';
import { useStore } from '../state';
import { Compare, RecAction } from './Compare';
import { Pill, Range, TeamBar } from './bits';

/**
 * The calls strip (F-097 stage 3): one compact tile per recommendation from `briefRecs`, so the
 * swaps show while the lineup is open and the ace, hold, risk and team calls when it is locked.
 *
 * Desktop: hover or focus a tile that has a comparison to peek at it in a callout under the tile;
 * click to lock it (accent border, lock mark). The locked callout leads with the recommendation's
 * own action (RecAction), with All stats and close beside it; All stats puts the full comparison
 * in flow under the strip; Collapse goes back to the locked callout; the locked tile again, close,
 * or Escape unlocks. A tile whose two sides are the same pick only locks.
 *
 * Phone (no hover): a tap opens the comparison in the slide-over, as before, so the page never
 * grows under a floating panel it cannot fit.
 *
 * Nothing is locked at rest: the page opens readable, with no callout over the wire.
 */
export const CALLS_SHOWN = 2;

export function Calls({ recs }: { recs: Rec[] }) {
  const { payload: p, ui, set, undoCall, dismissCall, saving } = useStore();
  const [hover, setHover] = useState<number | null>(null);
  // F-194: the two highest-impact calls by default (briefRecs already orders them); the rest one
  // tap away. A locked call further down keeps the list open, so it never vanishes under the toggle.
  const [allCalls, setAllCalls] = useState(false);
  const showAll = allCalls || ui.rec >= CALLS_SHOWN;
  const hidden = Math.max(0, recs.length - CALLS_SHOWN);
  // which edge the callout hangs from: the tile's own position decides, not its index, because
  // the grid's column count changes with the viewport
  const [side, setSide] = useState<'left' | 'right'>('left');
  const [hoverable, setHoverable] = useState(true);
  const pinned = ui.rec;
  const expanded = ui.recExpanded && pinned >= 0 && pinned < recs.length;
  useEffect(() => {
    const mq = window.matchMedia('(hover: hover) and (min-width: 981px)');
    const sync = () => setHoverable(mq.matches);
    sync(); mq.addEventListener('change', sync);
    return () => mq.removeEventListener('change', sync);
  }, []);
  const comparable = (r: Rec) => r.a !== r.b;
  const enter = (i: number) => (e: MouseEvent<HTMLElement> | FocusEvent<HTMLElement>) => {
    const tile = e.currentTarget.closest('.callw') as HTMLElement | null;
    const grid = tile?.parentElement;
    if (tile && grid) setSide(tile.getBoundingClientRect().left + 440 > grid.getBoundingClientRect().right ? 'right' : 'left');
    setHover(i);
  };
  const unlock = () => { set('rec', -1); set('recExpanded', false); };
  const pin = (i: number) => {
    // a phone has no hover and no Escape: the slide-over is the whole interaction, so nothing is
    // left locked behind it when it closes
    if (!hoverable) { set('recOver', i); return; }
    if (pinned === i) unlock(); else { set('rec', i); set('recExpanded', false); if (i >= CALLS_SHOWN) setAllCalls(true); }
  };
  // Escape unlocks from anywhere on the page: the button that had focus unmounts with the callout,
  // so a listener on the strip itself would miss the key. The slide-over owns Escape while it is open.
  useEffect(() => {
    if ((pinned < 0 && hover === null) || ui.over !== null) return;
    // F-220: a preview opened by hover or keyboard focus closes too, without moving the pointer
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key !== 'Escape') return; setHover(null); if (pinned >= 0) unlock(); };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  });
  // the short line under the title: both projections for a comparison, and how wide the
  // incoming pick's band is (F-096), so the tile says what the call rests on
  const note = (r: Rec) => {
    const a = entity(p, r.a), b = entity(p, r.b);
    if (!a || !b) return r.tag;
    if (!comparable(r)) return `${a.name} projects ${a.med}`;
    const c = confidenceOf(b);
    return `${a.name} ${a.med} vs ${b.name} ${b.med}${c.published ? ` · ${c.rangeLabel} range` : ''}`;
  };
  return (
    <section className="calls c12" aria-label="The calls">
      <div className="th">
        <h2 className="h2 calls-h">The calls</h2>
        <span className="lbl only-wide">{hoverable ? 'Hover to peek · click to lock and act · all stats one step further' : 'Tap a call to compare'}</span>
      </div>
      <div className="calls-grid">
        {/* What was done this session stays in view, struck through, until it is undone or closed. */}
        {ui.done.map((d) => {
          const a = entity(p, d.out), b = entity(p, d.in);
          return (
            <div key={`done-${d.key}`} className="callw">
              <div className="call done" role="group" aria-label={`Done: ${d.title}`}>
                <span className="call-top">
                  <Pill>Done ✓</Pill>
                  <span className="call-title"><s>{d.title}</s></span>
                  <button type="button" className="ghost call-x" aria-label={`Close ${d.title}`} onClick={() => dismissCall(d.key)}>✕</button>
                </span>
                <span className="call-note fg2">{b?.name ?? d.in} is in for {a?.name ?? d.out}{d.saved ? ' · saved to your team' : ' · example data'}</span>
                <span className="srow"><button type="button" className="ghost" disabled={!!saving} onClick={() => void undoCall(d.key)}>{saving ? 'Saving…' : `Undo · ${a?.name ?? d.out} back`}</button></span>
              </div>
            </div>
          );
        })}
        {recs.map((r, i) => {
          if (!showAll && i >= CALLS_SHOWN) return null;
          const locked = pinned === i;
          // no peek while any call is locked: a second callout over the locked one, or over the
          // expanded panel, is two things open at once
          const peek = hoverable && hover === i && pinned < 0;
          const showCard = hoverable && comparable(r) && ((locked && !expanded) || peek);
          const a = entity(p, r.a), b = entity(p, r.b);
          return (
            <div key={`${r.kind}-${r.a}-${r.b}`} className="callw" onMouseEnter={enter(i)} onMouseLeave={() => setHover(null)}>
              <button type="button" className={`call ${r.kind === 'ACE' ? 'ace' : ''} ${r.bad ? 'risk' : ''}`} aria-pressed={locked} aria-expanded={locked && expanded}
                onClick={() => pin(i)} onFocus={enter(i)} onBlur={() => setHover(null)} aria-label={`${r.kind}: ${r.title}, ${r.tag}`}>
                <span className="call-top">
                  <Pill gold={r.kind === 'ACE'} neg={r.bad && r.kind !== 'ACE'}>{r.kind}</Pill>
                  <span className="call-title">{r.title}</span>
                  <span className={`call-meta num ${r.tag.startsWith('−') ? 'fg2' : r.good ? 'pos' : r.bad ? 'neg' : 'fg2'}`}>{r.tag}</span>
                  {locked ? <span className="call-lock gold" aria-hidden="true">🔒</span> : null}
                </span>
                <span className="call-note">{note(r)}</span>
              </button>
              {showCard && a && b ? (
                <div className={`peek ${side}`} role={locked ? 'dialog' : 'group'} aria-label={`${a.name} against ${b.name}`}>
                  <div className="th">
                    {locked ? (
                      <>
                        <span className="lbl gold">🔒 Locked</span>
                        <button type="button" className="ghost" aria-label="Unlock and close" onClick={unlock}>✕</button>
                      </>
                    ) : <span className="lbl">Peek · click the tile to lock</span>}
                  </div>
                  <div className="peek-names">
                    <span className="name"><TeamBar p={p} team={a.team} />{a.name}</span>
                    <span className="lbl">vs</span>
                    <span className="name mut">{b.name}<TeamBar p={p} team={b.team} /></span>
                  </div>
                  <div className="peek-cells">
                    <div className="cell3"><span className="lbl">Proj</span><span className="num"><b className="peek-big">{a.med}</b> <span className="mut">/ {b.med}</span></span>
                      <span className={`peek-sub ${a.med >= b.med ? 'pos' : 'neg'}`}>{a.med >= b.med ? '+' : ''}{a.med - b.med}{r.kind === 'ACE' ? ` · 2× = ${a.med * 2}` : ''}</span></div>
                    <div className="cell3"><span className="lbl">Range</span><Range e={a} /><Range e={b} /><span className="peek-sub fg2">{a.floor}–{a.ceil} <span className="mut">/ {b.floor}–{b.ceil}</span></span></div>
                    <div className="cell3"><span className="lbl">DNF risk</span><span className="num"><b className="peek-big">{(a as { dnf?: number }).dnf ?? '—'}{typeof (a as { dnf?: number }).dnf === 'number' ? '%' : ''}</b> <span className="mut">/ {(b as { dnf?: number }).dnf ?? '—'}{typeof (b as { dnf?: number }).dnf === 'number' ? '%' : ''}</span></span></div>
                  </div>
                  <p className="peek-why">{r.why}</p>
                  {locked ? (
                    <div className="peek-actions">
                      <RecAction rec={r} size="lg" instant />
                      <button type="button" className="ghost" onClick={() => set('recExpanded', true)}>All stats</button>
                    </div>
                  ) : null}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      <div className="srow calls-foot">
        {hidden > 0 ? <button type="button" className="chip" aria-expanded={showAll} onClick={() => { if (showAll) { setAllCalls(false); if (ui.rec >= CALLS_SHOWN) unlock(); } else setAllCalls(true); }}>{showAll ? 'Show fewer' : `Show all ${recs.length} calls`}</button> : null}
        {/* F-096: the ordering is a lean from our published band, said next to the calls it orders (F-194: one tap away) */}
        <details className="mut calls-note"><summary>How the calls are ordered</summary>Swaps come first, ordered by projected gain discounted for how wide the incoming pick's range is; then one ace, value, risk and team call. The discount is a lean from the published floor-to-ceiling band, not a calibrated model.</details>
      </div>
      {expanded && recs[pinned] && comparable(recs[pinned]) ? (
        <div className="callx">
          <div className="th">
            <span className="lbl gold">🔒 Locked · {recs[pinned].title}</span>
            <span className="srow">
              <button type="button" className="ghost" onClick={() => set('recExpanded', false)}>Collapse</button>
              <button type="button" className="ghost" aria-label="Unlock and close" onClick={unlock}>✕</button>
            </span>
          </div>
          <Compare rec={recs[pinned]} instant />
        </div>
      ) : null}
    </section>
  );
}
