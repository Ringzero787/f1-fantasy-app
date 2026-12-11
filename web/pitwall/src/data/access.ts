/**
 * What a signed-in user can see (F-068). The rules are the real gate; this decides what the UI
 * shows so a locked frame can render its true layout with the offer over it, rather than vanishing.
 *
 * Free for everyone signed in: the projection for every driver and constructor, Briefing
 * headlines, Wire headlines, the lineup with manual editing, Rate My Team, and every
 * timing-derived frame (Pace Lab and the circuit history), which is never sold (ADR-001).
 *
 * The pass buys what is built on the projection: the recommendations and the reasoning, the
 * ranges, the probabilities, form, the price model, rivals, and the deep dives.
 */
export type Access = 'free' | 'pass';

export interface PassState {
  access: Access;
  /** epoch ms the pass ends, when there is one */
  expiresAt: number | null;
  /** a 7-day trial rather than a bought pass */
  trial: boolean;
}
export const NO_PASS: PassState = { access: 'free', expiresAt: null, trial: false };

/** Read the pass out of the auth token's claims, the same value the rules read. */
export function passFromClaims(claims: Record<string, unknown> | undefined, now: number): PassState {
  const pw = claims?.pw;
  if (typeof pw !== 'number' || pw * 1000 <= now) return NO_PASS;
  return { access: 'pass', expiresAt: pw * 1000, trial: false };
}

export type Feature =
  | 'briefing.headlines' | 'briefing.recommendations' | 'briefing.rivals'
  | 'board.top10' | 'board.full' | 'board.probabilities' | 'board.movement'
  | 'circuit' | 'circuit.fit' | 'pace'
  | 'market' | 'season'
  | 'lineup.edit' | 'lineup.rateMyTeam' | 'lineup.topPick' | 'lineup.whatIf'
  | 'entity.present' | 'entity.past' | 'entity.outlook'
  | 'entity.moonshot' | 'entity.moonshotModel'
  | 'league.standings' | 'league.report' | 'league.progression' | 'league.rivals' | 'league.ownership' | 'league.undercut'
  | 'wire.headlines' | 'wire.full';

const FREE: ReadonlySet<Feature> = new Set<Feature>([
  'briefing.headlines', 'board.top10', 'circuit', 'pace',
  'lineup.edit', 'lineup.rateMyTeam', 'wire.headlines', 'entity.present',
  // F-109: the Moonshot price is visible to everyone — a call is placed on it, so it is never behind the pass
  'entity.moonshot',
  // F-114: the player's own league table — their membership, never behind the pass
  'league.standings',
  // F-191: the round report is the league's own results, so it is free like the table
  'league.report',
]);

/**
 * Paid frames are free until 50+ store ratings (F-124). Flip together with
 * `src/pitwall/gates.ts` and restore `allow read: if hasPass()` on the paid collections.
 */
export const PITWALL_CONTENT_OPEN = true;

export const can = (state: PassState, feature: Feature, contentOpen = PITWALL_CONTENT_OPEN): boolean =>
  contentOpen || state.access === 'pass' || FREE.has(feature);

/** One line of copy per locked frame: what the user would get, in their terms. */
export const LOCKED_COPY: Partial<Record<Feature, string>> = {
  'briefing.recommendations': 'See which swaps the data backs, with the reason and the points behind each one.',
  'briefing.rivals': "See the move each rival is most likely to make, and whether it threatens you.",
  'circuit.fit': 'See which cars suit this kind of circuit, from their results at circuits like it.',
  'board.full': 'See every driver and constructor with ranges, value, form and price movement.',
  'board.probabilities': 'See win, podium, top ten and retirement chances for the whole grid.',
  'board.movement': 'Follow how each projection moves through the weekend.',
  'market': 'See what each price move needs, and who is over or under owned in your league.',
  'season': 'See where the season is heading for every driver: points so far plus the projection for each remaining round.',
  'lineup.topPick': 'See the best replacement for any pick, compared side by side.',
  'lineup.whatIf': 'Try a lineup and see the projection, bank and fees before you save.',
  'entity.past': 'See a full season of form, splits by circuit type and a percentile profile.',
  'entity.outlook': 'Read the outlook for the rounds ahead, built from the model and tagged news.',
  'entity.moonshotModel': 'See the finishing-position distribution behind each Undercut multiplier: every position\u2019s chance, the predicted finish and the likely range.',
  'wire.full': 'Read every story cluster with its sources and who it affects.',
  // F-191: the League tab's deeper frames; a league Charter reaches the portal as the same pass
  'league.progression': 'See how the whole league\u2019s season has moved, round by round, with your line picked out.',
  'league.rivals': 'See any rival\u2019s lineup for each scored round, pick by pick, and what they hold now.',
  'league.ownership': 'See who in your league holds each driver and constructor, and where you stand apart.',
  'league.undercut': 'See every Undercut your league has called this season: who, on which driver, and how it ended.',
};

/**
 * The payload to render, given what was last fetched and what the viewer is entitled to now.
 *
 * A payload is tagged with the access it was fetched for. When a pass lapses, is revoked, or the
 * viewer signs out, the next read is not instant, and showing the paid payload in the meantime
 * would hand out what the rules have already stopped granting. So a mismatch renders nothing and
 * the example set stands in for the moment it takes.
 */
export function payloadForAccess<T>(held: { access: Access; payload: T } | null | undefined, access: Access, contentOpen = PITWALL_CONTENT_OPEN): T | null {
  if (contentOpen) return held?.payload ?? null;
  return held && held.access === access ? held.payload : null;
}
