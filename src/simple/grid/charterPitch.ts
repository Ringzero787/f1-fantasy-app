/**
 * F-225: why a league founder should buy a Charter, and when the app may ask — the pure parts.
 * Every reason is something the server does today (docs/design/charter/BUILD.md); add none that is not.
 */

import { FREE_CHARTER_MEMBERS } from './charter';

/**
 * What a tap may lead to: a purchase, the page with the button off (not on sale yet, or more players
 * than a Charter covers), or nothing shown at all.
 */
export type CharterPitchMode = 'buy' | 'preview' | 'tooLarge' | 'hidden';

/** Players a Charter covers: the free 22 and every place paid for. The server refuses a larger league, after the store has charged. */
export function charterCover(paidSlots: unknown): number {
  return FREE_CHARTER_MEMBERS + (typeof paidSlots === 'number' && paidSlots > 0 ? paidSlots : 0);
}

/**
 * Who sees the nudge. The league's owner, when the store can sell it (`offerVisible`, which is off
 * until the sale opens). Before that an admin on Android sees the page but cannot buy. Never on iOS:
 * Apple rejects a build whose reviewer can find a purchase that is not on sale.
 */
export function charterPitchMode(o: { isOwner: boolean; pending: boolean; chartered: boolean; demo: boolean; amazon: boolean; offerVisible: boolean; os: string; admin: boolean; players: number; cover: number }): CharterPitchMode {
  if (!o.isOwner || o.pending || o.chartered || o.demo || o.amazon) return 'hidden';
  if (o.offerVisible) return o.players > o.cover ? 'tooLarge' : 'buy';
  return o.os === 'android' && o.admin ? 'preview' : 'hidden';
}

/** How long NOT NOW hides the nudge on the LEAGUE tab. The league's own pages keep the offer. */
export const NUDGE_REST_MS = 7 * 86400000;

export function nudgeResting(hiddenUntil: number | undefined, now: number): boolean {
  // a date further off than NOT NOW can set means the phone's clock was wrong then
  return typeof hiddenUntil === 'number' && hiddenUntil > now && hiddenUntil <= now + NUDGE_REST_MS;
}

/** "$39.99" → 39.99. Only plain dollar prices are compared; other currencies get no sums. */
function dollars(price: string | null | undefined): number | null {
  const m = /^\$(\d+(?:\.\d{1,2})?)$/.exec((price ?? '').trim());
  return m ? Number(m[1]) : null;
}

/** What the Charter costs each player beside the pass each would buy alone, or from how many players it is less. */
export function perPlayerLine(players: number, charterPrice?: string | null, passPrice?: string | null): CharterReason | null {
  const charter = dollars(charterPrice);
  const pass = dollars(passPrice);
  if (charter === null || pass === null || charter <= 0 || pass <= 0) return null;
  const each = players > 0 ? Math.ceil((charter / players) * 100) / 100 : Infinity;
  if (each < pass) return { title: 'Cheaper than a pass each', text: `For your ${players} players that is $${each.toFixed(2)} each. A pass is ${passPrice} each.` };
  const from = Math.floor(charter / pass) + 1;
  return { title: `Cheaper from ${from} players`, text: `With ${from} or more it costs less than a ${passPrice} pass each.` };
}

export interface CharterReason { title: string; text: string }

export function charterReasons(o: { players: number; charterPrice?: string | null; passPrice?: string | null; slotPrice?: string | null; charterSlotPrice?: string | null }): CharterReason[] {
  const sum = perPlayerLine(o.players, o.charterPrice, o.passPrice);
  const slots = dollars(o.slotPrice);
  const charterSlots = dollars(o.charterSlotPrice);
  return [
    { title: 'Pit Wall for every player', text: 'Projections, recommendations and the lineup lab for everyone you approve, now or later in the season.' },
    ...(sum ? [sum] : []),
    { title: 'Better races, all season', text: 'Everyone picks with the same numbers, so it comes down to who reads them best.' },
    { title: 'Top of league search', text: 'Your league becomes public and is listed above every league without a Charter, until the Charter ends.' },
    { title: 'You choose who gets in', text: 'Every new player asks first. Nobody joins until you approve them.' },
    { title: 'Rank Ups', text: 'Each player gives one a week. They lift your league in search and change nobody\'s points.' },
    ...(slots !== null && charterSlots !== null && charterSlots < slots
      ? [{ title: 'Cheaper extra places', text: `Three more places cost ${o.charterSlotPrice} instead of ${o.slotPrice}, and those players get Pit Wall too.` }] : []),
    { title: 'Your name on it', text: 'The league sees that you paid for it.' },
  ];
}
