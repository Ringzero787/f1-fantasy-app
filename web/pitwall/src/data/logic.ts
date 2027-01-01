/**
 * Per-user views, computed in the browser from a page payload and the user's lineup
 * (ARCHITECTURE section 5). Ported from the approved prototype: recs, briefRecs, cmp,
 * rivalMove and the Lineup Lab swap pool. Pure, so every rule is unit-tested.
 */
import { isCtor, type Constructor, type Driver, type Entity, type Lineup, type Payload, type Rival } from './types';
import { aceMax } from './team';
import { confidenceOf, edgeOf } from './confidence';
import { coverage } from './coverage';
// The app's own advice rules (F-222): one copy, so the picker and this portal cannot disagree.
import { DEFAULT_STRATEGY, noteTaken, planBlock, planLineupAdvice, teamHasRoom, worthOf, type PlanBlock, type PlanInput, type StrategyPlan } from '../../../../src/pitwall/strategies';

/** a points delta with its sign, so a negative never reads as "+-21" */
export const signed = (n: number): string => `${n < 0 ? '−' : '+'}${Math.abs(n)} PTS`;
export const money = (n: number): string => `$${Math.round(n).toLocaleString('en-US')}`;

export function entity(p: Payload, id: string): Entity | undefined {
  return p.drivers.find((d) => d.id === id) ?? p.constructors.find((c) => c.id === id);
}
const must = (p: Payload, id: string): Entity => {
  const e = entity(p, id);
  if (!e) throw new Error(`unknown entity ${id}`);
  return e;
};

/**
 * What a lineup projects, and how much of it is actually known.
 *
 * Two things make a member unknown, and neither may be treated as a zero. A real team can hold
 * someone the payload leaves out — a driver dropped from the active grid, say — and the free look
 * publishes a median of zero for everyone outside the top ten. Adding those up as zeros produces a
 * total that is simply wrong, which is worse than showing nothing, so the count comes back with
 * the points and the caller shows a dash when anything is missing.
 */
/**
 * `missing` is a pick the payload cannot project (an id it does not carry, or a median withheld
 * from the free look): adding the rest up would be wrong, so there is no total. `open` is a slot
 * with nothing in it: an open slot scores nothing, so the total of what is held is right and is
 * shown, with the open slots said out loud. The two used to be one number, and a team with an
 * empty constructor slot read as "1 of your picks is not projected" (2026-09-26).
 */
export interface LineupProjection { points: number; missing: number; open: number; complete: boolean }

export const LINEUP_DRIVER_SLOTS = 5;

export function projectedLineup(p: Payload, l: Lineup): LineupProjection {
  let points = 0, missing = 0;
  const held = l.drivers.filter((id) => id);
  for (const id of held) {
    const e = entity(p, id);
    if (!e || e.med <= 0) { missing += 1; continue; }
    points += e.med * (id === l.ace ? 2 : 1);
  }
  let open = Math.max(0, LINEUP_DRIVER_SLOTS - held.length);
  if (!l.ctor) open += 1;
  else {
    const c = entity(p, l.ctor);
    if (!c || c.med <= 0) missing += 1;
    else points += c.med;
  }
  return { points, missing, open, complete: missing === 0 };
}

export const projected = (p: Payload, l: Lineup): number => projectedLineup(p, l).points;

/** Prices are published for everyone, but an entity the payload omits still counts as nothing. */
export function spent(p: Payload, l: Lineup): number {
  return l.drivers.reduce((s, id) => s + (entity(p, id)?.price ?? 0), 0) + (entity(p, l.ctor)?.price ?? 0);
}
/**
 * Display names for the real team, whose documents hold full names ("Pierre Gasly", "Aston Martin
 * Aramco Formula One Team"). The payload already carries short ones; these apply the same rules to
 * the team document so a tile sized for a surname is not handed a full name.
 */
/** The surname as shown; a generational suffix is not a name ("Carlos Sainz Jr." is Sainz). */
export const shortName = (name: string): string => {
  const words = name.trim().split(/\s+/).filter((w) => !/^(jr|sr|ii|iii|iv)\.?$/i.test(w));
  return words[words.length - 1] ?? name;
};

/**
 * Short constructor names, by id, matching `src/simple/grid/entityNames.ts` in the app so a team
 * reads the same in both. The sponsor-stripping fallback below is only for an id we do not know:
 * it cannot be trusted on its own, because "Racing Bulls" comes out of it as "Bulls".
 */
const TEAM_NAMES: Record<string, string> = {
  mclaren: 'McLaren', ferrari: 'Ferrari', mercedes: 'Mercedes', red_bull: 'Red Bull',
  williams: 'Williams', haas: 'Haas', aston_martin: 'Aston Martin', alpine: 'Alpine',
  rb: 'RB', racing_bulls: 'RB', audi: 'Audi', cadillac: 'Cadillac',
};

export function shortTeamName(name: string, id?: string): string {
  if (id && TEAM_NAMES[id]) return TEAM_NAMES[id];
  const stripped = name.replace(/\b(F1|Formula\s*(?:1|One)|Team|Scuderia|Petronas|Oracle|Aramco|MoneyGram|BWT|AMG|Motorsport)\b/gi, ' ').replace(/[-]/g, ' ').replace(/\s+/g, ' ').trim();
  // "Racing" only ever goes from the end: "Oracle Red Bull Racing" is Red Bull, and "Racing Bulls"
  // is not "Bulls".
  const words = stripped.replace(/\s+Racing$/i, '').trim();
  return words || name;
}

export const bank = (p: Payload, l: Lineup): number => p.budget - spent(p, l);

/**
 * What the reader can actually spend, and who they cannot buy right now.
 *
 * A real team's bank is the cash the game holds for it — not the budget minus today's prices.
 * The two are never the same number: drivers were bought at their purchase price, prices have
 * moved since, and a sale returns cash net of its fee. Deriving it from the payload gave the
 * owner's team $2 of room against a real bank of $433, so every swap list offered only drivers
 * within a few dollars of the one being replaced, while the save would have allowed a $441
 * driver perfectly happily (2026-09-28).
 *
 * `unavailable` is the game's own rule: a driver sold recently cannot be bought back until the
 * next race is scored, so offering them is offering something the server will refuse.
 */
export interface Purse {
  room: number; unavailable: ReadonlySet<string>;
  /** picks made here that the advice must not second-guess: pending in the lab, or a call just taken */
  picked?: ReadonlySet<string>;
  /** picks taken from the open-seat plan, so still part of it (strategies.ts `noteTaken`) */
  advised?: ReadonlySet<string>;
  /** what buying or selling each pick moves the bank by (team.ts `bankValues`); its price without a real team */
  values?: Readonly<Record<string, number>>;
  /** the held picks whose sale pays an early-sale fee */
  fees?: ReadonlySet<string>;
  /** the round the team plays next, when known */
  nextRound?: number | null;
}
/** Selling `e` pays an early-sale fee: said beside a cost, which would not add up from the two prices. */
const feeNote = (purse: Purse, e: Entity): string => (purse.fees?.has(e.id) ? ' after the early-sale fee' : '');
const valueTo = (purse: Purse, e: Entity | undefined): number => (e ? purse.values?.[e.id] ?? e.price : 0);
const NOBODY: ReadonlySet<string> = new Set<string>();
/** The purse for the example set, where the budget really is the payload's and nobody is locked out. */
export const purseOf = (p: Payload, l: Lineup): Purse => ({ room: bank(p, l), unavailable: NOBODY });
export const rateMyTeam = (p: Payload, l: Lineup): number => Math.min(99, Math.round(projected(p, l) / 3.6));
export const sameLineup = (a: Lineup, b: Lineup): boolean => a.ctor === b.ctor && a.ace === b.ace && a.drivers.join('|') === b.drivers.join('|');

/**
 * The team changed on the server (a sale or buy in the app) while a plan was pending here. Replays
 * the reader's own edits — what they took out and put in relative to the lineup the plan started
 * from — on top of the server's lineup, so their work survives and nothing the app just did is
 * silently undone. A driver they swapped out that the app already sold frees its partner to fill a
 * seat if there is one; anything that no longer fits is dropped.
 */
export function rebaseLineup(base: Lineup, mine: Lineup, theirs: Lineup, seats = 5): Lineup {
  if (sameLineup(mine, base)) return theirs;
  const b = base.drivers.filter(Boolean), m = mine.drivers.filter(Boolean);
  const removed = b.filter((id) => !m.includes(id));
  const added = m.filter((id) => !b.includes(id));
  const drivers = [...theirs.drivers];
  const free: string[] = [];
  removed.forEach((r, i) => {
    const a = added[i];
    const at = drivers.indexOf(r);
    if (at >= 0) { if (a && !drivers.includes(a)) drivers[at] = a; else drivers.splice(at, 1); }
    else if (a) free.push(a);
  });
  for (const a of [...free, ...added.slice(removed.length)]) if (drivers.filter(Boolean).length < seats && !drivers.includes(a)) drivers.push(a);
  const ctor = mine.ctor !== base.ctor ? mine.ctor : theirs.ctor;
  const wantAce = mine.ace !== base.ace ? mine.ace : theirs.ace;
  const ace = wantAce === '' || drivers.includes(wantAce) ? wantAce : (drivers.includes(theirs.ace) ? theirs.ace : '');
  return { drivers, ctor, ace };
}

const worth = (p: Payload, e: Entity): number => worthOf(e, p.basis?.races);
const teamsOf = (p: Payload, l: Lineup): string[] => [...l.drivers, l.ctor].filter(Boolean).map((id) => entity(p, id)?.team ?? id);

/** The cheapest way to fill what `l` leaves open; null when the grid cannot fill it at any price. */
function cheapestFinish(p: Payload, l: Lineup, purse: Purse): number | null {
  const open = Math.max(0, LINEUP_DRIVER_SLOTS - l.drivers.filter(Boolean).length);
  const cheapest = (list: Entity[], n: number): number | null => {
    const prices = list.map((e) => valueTo(purse, e)).filter((x) => x > 0).sort((a, b) => a - b).slice(0, n);
    return prices.length < n ? null : prices.reduce((s, x) => s + x, 0);
  };
  const drivers = cheapest(p.drivers.filter((d) => !l.drivers.includes(d.id) && !purse.unavailable.has(d.id)), open);
  const ctor = l.ctor ? 0 : cheapest(p.constructors, 1);
  return drivers === null || ctor === null ? null : drivers + ctor;
}

/**
 * Whether the advice may put this swap forward (F-222): it fits the bank with enough left to fill
 * any open seat, brings no team above two picks, and does not replace a pick just made here. The
 * swap lists stay complete: a reader may still stack a team by hand.
 */
export function advisable(p: Payload, l: Lineup, act: string, purse: Purse): boolean {
  const [out, inn] = act.split(':');
  const next = entity(p, inn), cur = entity(p, out === 'CTOR' ? l.ctor : out);
  if (!next || (cur && purse.picked?.has(cur.id))) return false;
  const rest: Lineup = out === 'CTOR' ? { ...l, ctor: '' } : { ...l, drivers: l.drivers.filter((x) => x !== out) };
  if (!teamHasRoom(teamsOf(p, rest), next.team)) return false;
  return valueTo(purse, next) - valueTo(purse, cur) + (cheapestFinish(p, applySwap(l, act), purse) ?? 0) <= purse.room;
}

function planInput(p: Payload, l: Lineup, purse: Purse): PlanInput {
  const priced = (e: Entity) => ({ id: e.id, price: valueTo(purse, e), team: e.team });
  const entry = (id: string) => { const e = entity(p, id); return { ...(e ? priced(e) : { id, price: 0, team: id }), advised: purse.advised?.has(id) }; };
  const drivers = l.drivers.filter(Boolean);
  return {
    strategy: DEFAULT_STRATEGY,
    drivers: p.drivers.filter((d) => !drivers.includes(d.id) && !purse.unavailable.has(d.id)).map(priced),
    constructors: p.constructors.map(priced),
    held: { drivers: drivers.map(entry), constructor: l.ctor ? entry(l.ctor) : null },
    seats: Math.max(0, LINEUP_DRIVER_SLOTS - drivers.length), bank: purse.room,
    byId: Object.fromEntries([...p.drivers, ...p.constructors].map((e) => [e.id, e])),
    marketPrices: p.drivers.map((d) => d.price), ownRaces: p.basis?.races,
    round: p.round.number, nextRound: purse.nextRound,
  };
}

/** The plan for the seats `l` leaves open, the same one the app's picker marks; null when none is open or none fits. */
export const openPlan = (p: Payload, l: Lineup, purse: Purse = purseOf(p, l)): StrategyPlan | null => planLineupAdvice(planInput(p, l, purse));
/** Why a lineup with an open seat has no plan. */
export const openPlanBlock = (p: Payload, l: Lineup, purse: Purse = purseOf(p, l)): PlanBlock => planBlock(planInput(p, l, purse));

/** `purse.advised` once `act` is made: as in the app, a swap opens the seat first and then takes the pick. */
export function advisedAfter(p: Payload, l: Lineup, act: string, purse: Purse): ReadonlySet<string> {
  const [out, inn] = act.split(':');
  const cur = entity(p, out === 'CTOR' ? l.ctor : out);
  const rest: Lineup = out === 'CTOR' ? { ...l, ctor: '' } : { ...l, drivers: l.drivers.filter((x) => x !== out) };
  return noteTaken(purse.advised ?? NOBODY, inn, openPlan(p, rest, { ...purse, room: purse.room + valueTo(purse, cur) }));
}

export interface SwapRec {
  out: string; in: string; gain: number; cost: number;
  /** the gain discounted by how reliably the incoming pick delivers it — what the order is by */
  edge: number;
}

/** The three best affordable driver swaps; an Ace slot counts double. */
export function swapRecs(p: Payload, l: Lineup, purse: Purse = purseOf(p, l)): SwapRec[] {
  const { room, unavailable } = purse;
  const out: SwapRec[] = [];
  for (const o of l.drivers) {
    const od = entity(p, o);
    if (!od) continue;
    for (const n of p.drivers) {
      if (l.drivers.includes(n.id) || unavailable.has(n.id)) continue;
      const cost = valueTo(purse, n) - valueTo(purse, od);
      if (cost > room) continue;
      const k = o === l.ace ? 2 : 1;
      const gain = (n.med - od.med) * k, sure = (worth(p, n) - worth(p, od)) * k;
      if (gain > 2 && sure > 2 && advisable(p, l, `${o}:${n.id}`, purse)) out.push({ out: o, in: n.id, gain, cost, edge: edgeOf(sure, n) });
    }
  }
  // Ordered by edge rather than raw gain: three points bought from a driver whose band is as wide
  // as their median are not three points, and offering them above a steadier two was how this list
  // came to recommend its way down the grid.
  return out.sort((a, b) => b.edge - a.edge).slice(0, 3);
}

export type RecKind = 'SWAP' | 'ACE' | 'HOLD' | 'RISK' | 'TEAM' | 'TOP PICK' | 'BEST ALTERNATIVE';
export interface Rec {
  kind: RecKind; a: string; b: string; title: string; tag: string; why: string;
  good?: boolean; bad?: boolean;
  /** "OUT:IN" or "CTOR:IN": carry this swap into the Lineup Lab */
  act?: string;
  /** set the Ace on this driver */
  ace?: string;
}

/**
 * The nearest-priced alternative to a driver. It feeds recommendations that carry a one-click
 * "try this swap", so it owes the reader the same rules the swap lists follow: never someone
 * already in the lineup, and never someone the game is holding back.
 */
function nearest(p: Payload, l: Lineup, d: Driver, purse: Purse, keep: (x: Driver) => boolean = () => true): Driver | undefined {
  return p.drivers.filter((x) => !l.drivers.includes(x.id) && !purse.unavailable.has(x.id) && keep(x)).sort((a, b) => Math.abs(a.price - d.price) - Math.abs(b.price - d.price))[0];
}

/** The Briefing's recommendation list: swaps first, then Ace, best-value hold, biggest risk, constructor. */
export function briefRecs(p: Payload, l: Lineup, purse: Purse = purseOf(p, l)): Rec[] {
  const out: Rec[] = [];
  // A real team can hold someone the payload leaves out, and there is nothing to say about them.
  // Recommending around the rest is still useful, so they are skipped rather than thrown on.
  const mine = l.drivers.map((id) => entity(p, id)).filter((e): e is Driver => !!e && !isCtor(e));
  const room = purse.room;
  const swaps = swapRecs(p, l, purse);
  for (const x of swaps) {
    const n = must(p, x.in), o = must(p, x.out);
    out.push({ kind: 'SWAP', a: x.out, b: x.in, title: `${o.name} → ${n.name}`, tag: `+${x.gain.toFixed(0)} PTS`, good: true, act: `${x.out}:${x.in}`,
      // The range clause only appears when there is a range. Without the pass the band is published
      // as zero, and "their range is narrow (0 points)" would assert certainty from missing data.
      why: `${n.name} projects ${n.med - o.med} points higher for ${x.cost >= 0 ? `${money(x.cost)} more` : `${money(-x.cost)} less`}${feeNote(purse, o)}, inside your ${money(room)} bank.${confidenceOf(n).published ? ` Their range is ${confidenceOf(n).rangeLabel} — ${confidenceOf(n).spread} points between floor and ceiling — so the gain is worth about ${x.edge.toFixed(0)} once that is priced in.` : ''}` });
  }
  // Only a pick inside the ace cap can carry it. The save path and the scoring both enforce this
  // (team.ts aceMax(), and calculatePoints strips the multiplier above it), and the Lineup Lab
  // already greys out the rest — but this list did not, so it kept recommending the most expensive
  // driver in the lineup, which is the one most likely to be over the cap. "Move ace to Hamilton,
  // +4 PTS" for a $535 driver is advice the rules forbid and a gain that could never be paid.
  const best = [...mine].filter((d) => d.price <= aceMax()).sort((a, b) => b.med - a.med);
  const ace = entity(p, l.ace) ?? null;
  if (ace && best.length > 0 && best[0].id !== ace.id) {
    out.push({ kind: 'ACE', a: ace.id, b: best[0].id, title: `Move ace to ${best[0].name}`, tag: signed(best[0].med - ace.med), good: true, ace: best[0].id,
      // "highest in your lineup" stopped being true the moment the cap filtered anyone out, and a
      // reader looking at a dearer driver projecting higher would rightly call it wrong.
      why: `The ace doubles points. ${best[0].name} has the highest projection of your picks at $${aceMax()} or under, which is the ace cap.` });
  } else if (ace && best.length > 1) {
    out.push({ kind: 'ACE', a: ace.id, b: best[1].id, title: `Keep ace on ${ace.name}`, tag: 'HOLD',
      why: `${ace.name} out-projects your next best driver by ${ace.med - best[1].med} points, doubled.` });
  } else if (ace && best.length === 1 && best[0].id === ace.id) {
    // One eligible pick, already carrying it. The branch above cannot phrase this — it compares
    // against a next-best that does not exist — and before the cap filter the case could not arise,
    // because `best` was the whole lineup. Saying nothing would be the odd one out: every other row
    // in this list speaks when it has something to reason about.
    out.push({ kind: 'ACE', a: ace.id, b: ace.id, title: `Keep ace on ${ace.name}`, tag: 'HOLD',
      why: `${ace.name} is your only pick at $${aceMax()} or under, so the ace has nowhere else to go.` });
  }
  const v = [...mine].sort((a, b) => b.val - a.val)[0];
  const va = v && nearest(p, l, v, purse);
  if (v && va) out.push({ kind: 'HOLD', a: v.id, b: va.id, title: `Hold ${v.name}`, tag: 'HOLD',
    why: `Best value in your lineup. The closest alternative at this price (${va.name}) returns ${va.val} points per $100 against ${v.val}.` });
  const r = [...mine].sort((a, b) => b.dnf - a.dnf)[0];
  const ra = r && (nearest(p, l, r, purse, (x) => x.dnf < r.dnf && valueTo(purse, x) - valueTo(purse, r) <= room) ?? nearest(p, l, r, purse));
  if (r && ra) {
    // `nearest` picks on price and retirement risk and knows nothing about points, so the swap it
    // finds can cost a great deal of projection. It used to be offered as a one-click anyway, with
    // copy claiming "a safer floor" that the code never checked — it filters on dnf. A reader took
    // two of these and lost 34 points of weekend potential.
    //
    // The card still earns its place: knowing your riskiest driver is useful on its own. What it
    // may not do is hand over a downgrade in one click. The numbers are always stated, and the
    // button appears only when the alternative costs nothing in points.
    const cost = r.med - ra.med;
    const safer = r.dnf - ra.dnf;
    // The fallback `nearest` has no filter at all, so the alternative can be riskier than the driver
    // it replaces and outside the bank. The one-click has to clear every bar the card implies:
    // cheaper in risk, no worse in points, and affordable.
    const offer = cost <= 0 && safer > 0 && advisable(p, l, `${r.id}:${ra.id}`, purse);
    const risk = safer > 0 ? `retires ${safer} points of a percent less often`
      : safer === 0 ? 'retires just as often'
      : `retires ${-safer} points of a percent MORE often`;
    const pts = cost > 0 ? `projects ${cost} points lower` : cost === 0 ? 'projects the same' : `projects ${-cost} points higher`;
    out.push({ kind: 'RISK', a: r.id, b: ra.id, title: `Watch ${r.name}`, tag: `${r.dnf}% DNF`, bad: true,
      ...(offer ? { act: `${r.id}:${ra.id}` } : {}),
      why: `Highest retirement risk in your lineup. The nearest-priced alternative, ${ra.name}, ${risk} and ${pts}${offer ? '.' : ' — not a trade this card will make for you.'}` });
  }
  const c = entity(p, l.ctor) as Constructor | undefined;
  if (!c) return out;
  // The constructor is part of the same plan as the first swap, so both can be taken.
  const after = swaps[0] ? applySwap(l, `${swaps[0].out}:${swaps[0].in}`) : l;
  const purseAfter = { ...purse, room: room - Math.max(0, swaps[0]?.cost ?? 0) };
  const cb = p.constructors.filter((x) => x.id !== c.id && advisable(p, l, `CTOR:${x.id}`, purse) && advisable(p, after, `CTOR:${x.id}`, purseAfter)).sort((a, b) => worth(p, b) - worth(p, a))[0];
  if (cb && cb.med > c.med && worth(p, cb) > worth(p, c)) out.push({ kind: 'TEAM', a: c.id, b: cb.id, title: `${c.name} → ${cb.name}`, tag: signed(cb.med - c.med), good: true, act: `CTOR:${cb.id}`, why: `${cb.name} projects higher and fits your bank.` });
  else if (cb) out.push({ kind: 'TEAM', a: c.id, b: cb.id, title: `Keep ${c.name}`, tag: 'HOLD', why: cb.med > c.med ? `${cb.name} projects higher (${cb.med} against ${c.med}), but not on the low end of its range, which is what counts this early in the season.` : `No constructor that fits this lineup projects above ${c.name} (${c.med}). Best alternative: ${cb.name} at ${cb.med}.` });
  return out;
}

export interface CmpRow { label: string; a: string; b: string; winner: 'a' | 'b' | null }

/** Side-by-side rows; the better value per row is marked. dir 1 = higher is better, -1 = lower, 0 = neutral. */
export function compareRows(p: Payload, aId: string, bId: string): CmpRow[] {
  const a = must(p, aId), b = must(p, bId);
  const metric: Array<[string, (e: Entity) => number | null, 1 | -1 | 0, boolean?]> = [
    ['Projection', (e) => e.med, 1], ['Floor', (e) => e.floor, 1], ['Ceiling', (e) => e.ceil, 1],
    // Floor and ceiling were already here and were decoration: two numbers nobody subtracts. The
    // spread between them is the one that decides whether a projection is worth trusting, and a
    // narrower one wins — which is why this row's direction is -1 (F-096).
    ['Range width', (e) => Math.max(0, e.ceil - e.floor), -1],
    ['Pts per $100', (e) => e.val, 1],
    ['Next price', (e) => (isCtor(e) ? null : e.dprice), 1],
    ['DNF risk %', (e) => (isCtor(e) ? null : e.dnf), -1], ['Price', (e) => e.price, -1, true],
  ];
  // A row nobody has published would compare two identical placeholders and mark neither, which
  // reads as "too close to call" rather than "not measured". Leave it out instead.
  const has = coverage(p);
  if (has.fit) metric.splice(4, 0, [`${p.round.name} fit /5`, (e) => (isCtor(e) ? null : e.fit[0] ?? null), 1]);
  if (has.ownership) metric.push(['League owned %', (e) => (isCtor(e) ? null : e.own), 0]);
  const rows: CmpRow[] = [];
  for (const [label, get, dir, isMoney] of metric) {
    const va = get(a), vb = get(b);
    if (va === null && vb === null) continue;
    const show = (v: number | null) => (v === null ? '—' : isMoney ? money(v) : String(v));
    const winner = dir !== 0 && va !== null && vb !== null && va !== vb ? ((va - vb) * dir > 0 ? 'a' : 'b') : null;
    rows.push({ label, a: show(va), b: show(vb), winner });
  }
  return rows;
}

export interface RivalMove { name: string; rank: number; gap: number; bank: number; activity: number; out: Driver; in: Driver; gain: number; likely: number; tag: 'COPIES YOU' | 'THREAT' | 'LOW RISK' }

/** Best affordable swap per rival; likelihood scales with how often that manager edits their lineup. */
export function rivalMove(p: Payload, mine: Lineup, r: Rival): RivalMove | null {
  let best: { out: Driver; in: Driver; gain: number } | null = null;
  for (const o of r.lineup) {
    const od = entity(p, o) as Driver | undefined;
    if (!od) continue;
    for (const n of p.drivers) {
      if (r.lineup.includes(n.id) || n.price - od.price > r.bank) continue;
      const gain = n.med - od.med;
      if (!best || gain > best.gain) best = { out: od, in: n, gain };
    }
  }
  if (!best) return null;
  const likely = Math.round(r.activity * Math.min(1, Math.max(0, best.gain) / 8) * 100);
  return { name: r.name, rank: r.rank, gap: r.gap, bank: r.bank, activity: r.activity, ...best, likely,
    tag: mine.drivers.includes(best.in.id) ? 'COPIES YOU' : likely >= 40 ? 'THREAT' : 'LOW RISK' };
}

export interface PoolOption { e: Entity; gain: number }

/** Lineup Lab: every affordable replacement for one slot ("CTOR" or a driver id), best first. */
/** The slot key for an empty driver seat. A constructor seat is 'CTOR' whether or not it is filled. */
export const OPEN_SEAT = 'OPEN';

/**
 * What could go in a slot within the bank. For a filled slot the gain is against the current
 * pick and the price against its sale; for an empty seat (a driver seat 'OPEN', or 'CTOR' with no
 * constructor) the whole price has to fit and the gain is the pick's own projection. An empty
 * seat used to be dead: the roster said "add from the app", which is not what a lineup lab is for.
 */
/**
 * Who could go in a slot, and in what order.
 *
 * The list itself is free: a reader has to see the grid and its prices to edit a lineup at all,
 * and every median is free by the 2026-09-25 decision. What the pass buys is the **ordering** —
 * ranked by what the swap gains, with the ace counted double, which is the recommendation itself
 * wearing a table's clothes. Without one the list comes back in projection order, which is
 * shopping, not advice.
 */
export function swapPool(p: Payload, l: Lineup, slot: string, purse: Purse = purseOf(p, l), limit = 8, curated = true): PoolOption[] {
  const isC = slot === 'CTOR';
  const cur = slot === OPEN_SEAT ? undefined : entity(p, isC ? l.ctor : slot);
  if (!cur && slot !== OPEN_SEAT && !isC) return [];
  const { room, unavailable } = purse;
  const list: Entity[] = isC ? p.constructors : p.drivers;
  const curMed = cur?.med ?? 0;
  const plan = curated && !cur ? openPlan(p, l, purse) : null;
  const inPlan = (id: string) => Number(!!plan && (plan.ids.includes(id) || plan.constructorId === id));
  return list
    // for a filled slot the filter is what it always was; an empty seat also skips a pick with no projection
    .filter((x) => x.id !== cur?.id && !l.drivers.includes(x.id) && !unavailable.has(x.id) && (cur || (x.id !== l.ctor && x.med > 0)) && valueTo(purse, x) - valueTo(purse, cur) <= room)
    .map((x) => ({ e: x, gain: (x.med - curMed) * (cur && slot === l.ace ? 2 : 1) }))
    .sort((a, b) => inPlan(b.e.id) - inPlan(a.e.id) || (curated ? b.gain - a.gain : b.e.med - a.e.med))
    .slice(0, limit);
}

/** Apply "OUT:IN", "CTOR:IN" or "OPEN:IN" (fill an empty seat); the Ace follows a swapped driver. */
export function applySwap(l: Lineup, act: string): Lineup {
  const [o, n] = act.split(':');
  if (!o || !n) return l;
  if (o === 'CTOR') return { ...l, ctor: n };
  if (o === OPEN_SEAT) {
    const held = l.drivers.filter(Boolean);
    return held.length >= 5 || held.includes(n) ? l : { ...l, drivers: [...held, n] };
  }
  return { drivers: l.drivers.map((x) => (x === o ? n : x)), ctor: l.ctor, ace: l.ace === o ? n : l.ace };
}

/** The act that reverses a recommendation's act: the driver swap the other way, or the constructor put back. */
export function undoOf(rec: Pick<Rec, 'a' | 'act'>): string {
  const [o, n] = (rec.act ?? '').split(':');
  if (!o || !n) return '';
  return o === 'CTOR' ? `CTOR:${rec.a}` : `${n}:${o}`;
}

/** Whether a committed call can still be undone: the pick it brought in is still held and the one it sent out is not. */
export function undoApplies(d: { in: string; out: string }, l: Lineup): boolean {
  const held = (id: string) => l.drivers.includes(id) || l.ctor === id;
  return held(d.in) && !held(d.out);
}

/** The Lineup Lab's "top pick" card for a slot, as a recommendation. */
export function topPickRec(p: Payload, l: Lineup, slot: string, purse: Purse = purseOf(p, l)): Rec | null {
  const cur = entity(p, slot === 'CTOR' ? l.ctor : slot);
  if (!cur) return null;
  // the list may be longer than the advice: see `advisable` (a pick just made here is still compared)
  const rules = { ...purse, picked: undefined };
  const top = swapPool(p, l, slot, purse, Infinity).filter((o) => advisable(p, l, `${slot}:${o.e.id}`, rules)).sort((a, b) => worth(p, b.e) - worth(p, a.e))[0];
  if (!top) return null;
  const cost = valueTo(purse, top.e) - valueTo(purse, cur);
  return top.gain > 0 && worth(p, top.e) > worth(p, cur)
    ? { kind: 'TOP PICK', a: cur.id, b: top.e.id, title: `${cur.name} → ${top.e.name}`, tag: `+${top.gain.toFixed(0)} PTS`, good: true, act: `${slot}:${top.e.id}`,
        why: `${top.e.name} is the top pick to replace ${cur.name}: ${top.gain.toFixed(0)} more projected points${slot === l.ace ? ' (ace doubled)' : ''} for ${cost >= 0 ? `${money(cost)} more` : `${money(-cost)} less`}${feeNote(purse, cur)}, leaving ${money(purse.room - cost)} in the bank.` }
    : { kind: 'BEST ALTERNATIVE', a: cur.id, b: top.e.id, title: `Keep ${cur.name}`, tag: 'HOLD',
        why: top.gain > 0 ? `${top.e.name} projects ${top.gain.toFixed(0)} points higher, but not on the low end of the range, which is what counts this early in the season.` : `Nothing that fits this lineup projects above ${cur.name}. ${top.e.name} is the closest, ${Math.abs(top.gain).toFixed(0)} points lower.` };
}

/**
 * Where a value sits among the field, 0..100, higher meaning better; `lowerIsBetter` for grid
 * slots and finishes. The season profile in the slide-over is built from this and the pace rows,
 * so it is a rank among this season's classifications rather than a hash of the price.
 */
export function percentileOf(value: number, field: number[], lowerIsBetter = false): number {
  const others = field.filter((v) => Number.isFinite(v));
  if (others.length < 2) return 50;
  const beaten = others.filter((v) => (lowerIsBetter ? v > value : v < value)).length;
  return Math.round((beaten / (others.length - 1)) * 100);
}

/** F-194: the rivals tile opens on threats first, then the likeliest movers; this is the order its cap keeps. */
export const orderRivals = (moves: RivalMove[]): RivalMove[] =>
  [...moves].sort((a, b) => Number(b.tag === 'THREAT') - Number(a.tag === 'THREAT') || b.likely - a.likely);

/**
 * F-194: the Briefing lineup's tiles. Two or more open seats become one tile (`openSeats`, drawn
 * first) and drop out of `ids`; a single open seat stays in place as its own '' entry.
 */
export function seatLayout(seats: string[], ctor: string | null): { openSeats: number; ids: string[] } {
  const open = seats.filter((s) => !s).length;
  const merged = open >= 2;
  return { openSeats: merged ? open : 0, ids: [...(merged ? seats.filter(Boolean) : seats), ...(ctor ? [ctor] : [])] };
}
