/** F-217: the saved-but-unconfirmed lineup, worked out without the server. */
import { draftNotice, hasMoves, holdsLineup, isOnItsWay, landedBefore, makeDraft, rebaseDraft, samePending, teamWithDraft, type DraftEntry } from '../../src/simple/grid/lineupDraft';
import type { FantasyTeam } from '../../src/types';

const options = { teamSize: 5, defaultContract: 3, defaultBudget: 1000 };
const e = (id: string, price: number): DraftEntry => ({ id, name: id.toUpperCase(), fullName: `Full ${id}`, shortName: id, constructorId: 'x', price });
const market = { drivers: { a: e('a', 100), b: e('b', 200), c: e('c', 300) }, constructors: { m: e('m', 150), f: e('f', 120) } };
const held = (id: string, price: number) => ({ driverId: id, name: id, shortName: id, constructorId: 'x', purchasePrice: price, currentPrice: price, pointsScored: 7, racesHeld: 0, contractLength: 3 });
const team = (o: Record<string, unknown> = {}) => ({ id: 't', userId: 'u', budget: 500, drivers: [held('a', 100)], constructor: { ...held('m', 150), constructorId: 'm' }, aceDriverId: 'a', ...o }) as unknown as FantasyTeam;
const pending = (driverIds: string[], constructorId: string | null, contracts = {}) => ({ driverIds, constructorId, contracts });
const make = (p = pending(['b'], 'f', { b: 2 }), t = team(), previous: ReturnType<typeof makeDraft> | null = null, saveId = 'save-1') =>
  makeDraft({ uid: 'u', team: t, pending: p, market, before: 1000, saveId, now: 1, previous, options });

it('turns the wish into moves, what was expected, and a team to show', () => {
  const d = make();
  expect(d.plan).toEqual({ sellDrivers: ['a'], sellConstructor: false, buyConstructor: { id: 'f', contractLength: 3 }, buyDrivers: [{ id: 'b', contractLength: 2 }] });
  expect(d.expect).toEqual({ roster: ['a', 'm'], prices: { a: 100, m: 150, b: 200, f: 120 }, before: 1000 });
  expect(Object.keys(d.market.drivers)).toEqual(['a', 'b']);
  const shown = teamWithDraft(team(), d, 0)!;
  expect(shown.drivers.map((x) => [x.driverId, x.name])).toEqual([['b', 'Full b']]);
  expect(shown.constructor).toMatchObject({ constructorId: 'f' });
  expect(shown.budget).toBe(500 + 100 + 150 - 200 - 120);
  expect(shown.aceDriverId).toBeUndefined();
});
it('kept picks keep their points; selling only the constructor says so', () => {
  const d = make(pending(['a'], null));
  expect(d.plan).toEqual({ sellDrivers: [], sellConstructor: true, buyConstructor: null, buyDrivers: [] });
  expect(teamWithDraft(team(), d, 0)!.drivers[0].pointsScored).toBe(7);
  expect(teamWithDraft(team(), d, 0)!.aceDriverId).toBe('a');
});
it('the server\'s team shows once the lock has passed, the draft needs a look, or it is another team', () => {
  const t = team(); const d = make();
  expect(teamWithDraft(t, d, 1000)).toBe(t);
  expect(teamWithDraft(t, { ...d, state: 'prices' }, 0)).toBe(t);
  expect(teamWithDraft(t, { ...d, teamId: 'other' }, 0)).toBe(t);
  expect(isOnItsWay({ ...d, expect: { ...d.expect, before: null } }, 9e15)).toBe(true);
});
it('a second save made before the first was confirmed is worked out again when the first lands', () => {
  const first = make(pending(['a', 'b'], 'm'), team(), null, 'save-1');
  const second = make(pending(['a', 'c'], 'm'), team(), first, 'save-2');
  expect(second.after).toEqual(['save-1']);
  const landed = team({ drivers: [held('a', 100), held('b', 200)], budget: 300, lastSaveId: 'save-1' });
  expect(landedBefore(second, landed)).toBe(true);
  expect(landedBefore(second, team())).toBe(false);
  const d = rebaseDraft(second, landed, options);
  expect(d.plan).toMatchObject({ sellDrivers: ['b'], buyDrivers: [{ id: 'c' }] });
  expect(d.expect).toMatchObject({ roster: ['a', 'b', 'm'], prices: { b: 200, c: 300 }, before: 1000 });
  expect(holdsLineup(first, landed)).toBe(true);
  expect(holdsLineup(second, landed)).toBe(false);
});
it('going back to the server\'s lineup leaves no moves', () => {
  expect(hasMoves(make(pending(['a'], 'm')).plan)).toBe(false);
});
it('compares lineups by picks and chosen contracts, not order', () => {
  expect(samePending(pending(['a', 'b'], 'm'), pending(['b', 'a'], 'm'))).toBe(true);
  expect(samePending(pending(['a'], 'm', { a: 2 }), pending(['a'], 'm', { a: 3 }))).toBe(false);
  expect(samePending(pending(['a'], 'm'), pending(['a'], null))).toBe(false);
});
it('says what happened and offers only what can be done', () => {
  const d = make();
  expect(draftNotice(d, 0)).toMatchObject({ busy: true, actions: [] });
  expect(draftNotice({ ...d, state: 'waiting' }, 0)).toMatchObject({ title: 'Saved on this phone', actions: ['retry', 'discard'] });
  expect(draftNotice({ ...d, state: 'waiting' }, 1000).title).toBe('Not confirmed before the lock');
  expect(draftNotice({ ...d, state: 'prices', newPrices: { b: 215 } }, 0)).toMatchObject({ body: 'B $200 → $215.', actions: ['send', 'edit', 'discard'] });
  expect(draftNotice({ ...d, state: 'failed', message: 'Team is locked' }, 2000)).toMatchObject({ body: 'Team is locked', actions: ['discard'] });
});
