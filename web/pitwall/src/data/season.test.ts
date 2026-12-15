import { describe, expect, it, afterEach } from 'vitest';
import { basisLine, payloadSeason, pinnedSeason, seasonFromRaces, toBasis } from './season';
import { ACE_MAX_DEFAULT, aceChange, aceMax, setAceMax } from './team';
import { bestLineup } from './hindsight';
import { toPayload } from '../lib/payloadApi';
import { offSeason } from './offseason';

const at = (iso: string) => Date.parse(iso);

describe('the season, with no year in the build (F-158)', () => {
  const races = [
    { seasonId: '2026', status: 'completed', raceMs: at('2026-12-06T13:00:00Z') },
    { seasonId: '2027', status: 'upcoming', raceMs: at('2027-03-14T15:00:00Z') },
    { seasonId: '2027', status: 'cancelled', raceMs: at('2026-12-10T15:00:00Z') },
    { seasonId: 'soon', status: 'upcoming', raceMs: at('2026-12-11T15:00:00Z') },
    { seasonId: '2027', status: 'upcoming', raceMs: null },
  ];

  it('reads a pinned season as the server does', () => {
    expect(pinnedSeason('2027')).toBe('2027');
    expect(pinnedSeason(2027)).toBe('2027');
    for (const junk of [undefined, null, '', '27', 'next', 2027.5, {}, []]) expect(pinnedSeason(junk)).toBeNull();
  });

  it('reads the season off the calendar by the server rule when nothing is pinned', () => {
    const now = at('2026-12-15T00:00:00Z');
    expect(seasonFromRaces(races, now)).toBe('2026');                       // the last race that has started; cancelled and undated ones do not count
    expect(seasonFromRaces(races, at('2027-03-14T15:00:00Z'))).toBe('2027'); // the opener has started
    expect(seasonFromRaces([races[1]], now)).toBe('2027');                   // nothing started: the earliest to come
    expect(seasonFromRaces([], now)).toBeNull();
  });

  it('takes a payload\'s season from the payload, else from its document id', () => {
    expect(payloadSeason('2027', '2026_25')).toBe('2027');
    expect(payloadSeason(undefined, '2026_25')).toBe('2026');
    expect(payloadSeason(undefined, 'latest')).toBeNull();
    expect(toPayload({ round: { number: 25 } }, '2026_25').round.season).toBe('2026');
    expect(toPayload({ round: { season: '2027', number: 1 } }, '2027_1').round.season).toBe('2027');
    expect('season' in toPayload({ round: { number: 3 } }).round).toBe(false);
  });

  it('is off-season exactly when the server is past the payload\'s season', () => {
    expect(offSeason('2027', '2026')).toMatchObject({ ended: '2026', next: '2027' });
    expect(offSeason('2027', '2027')).toBeNull();
    expect(offSeason(null, '2026')).toBeNull();   // unreadable: the round on screen stays
  });
});

describe('what the numbers are built from (F-158)', () => {
  it('coerces the basis and refuses junk', () => {
    expect(toBasis({ season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 25, pagesIncludeCarried: true }))
      .toEqual({ season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 25, pagesIncludeCarried: true });
    expect(toBasis({ season: 2027, races: -3, carriedSeason: 'x', carriedRaces: 'many', pagesIncludeCarried: 'yes' }))
      .toEqual({ season: '2027', races: 0, carriedSeason: null, carriedRaces: 0, pagesIncludeCarried: false });
    for (const junk of [null, undefined, 'x', {}, { season: 'soon' }]) expect(toBasis(junk)).toBeNull();
    expect(toPayload({ basis: { season: '2027', races: 1, carriedSeason: '2026', carriedRaces: 25, pagesIncludeCarried: true } }).basis?.races).toBe(1);
    expect(toPayload({}).basis).toBeNull();
  });

  it('says so before round 1, says less while the pages still lean on last season, then nothing', () => {
    const b = { season: '2027', races: 0, carriedSeason: '2026', carriedRaces: 25, pagesIncludeCarried: true };
    expect(basisLine(b)).toBe('No 2027 race has been run yet: these projections are built from 2026 results, so new cars and new seats are not in them.');
    expect(basisLine({ ...b, races: 1 })).toMatch(/^1 of 2027's races has been run: form, splits and pace still include 2026 results/);
    expect(basisLine({ ...b, races: 3 })).toMatch(/^3 of 2027's races have been run/);
    expect(basisLine({ ...b, races: 5, pagesIncludeCarried: false })).toBeNull();
    expect(basisLine({ ...b, carriedSeason: null, carriedRaces: 0 })).toBeNull();
    expect(basisLine(null)).toBeNull();
    expect(basisLine(undefined)).toBeNull();
  });
});

describe('the ace line comes from the payload (F-158)', () => {
  afterEach(() => setAceMax(undefined));

  it('defaults to the line of a payload that does not name one, and follows one that does', () => {
    expect(aceMax()).toBe(ACE_MAX_DEFAULT);
    setAceMax(149);
    expect(aceMax()).toBe(149);
    for (const junk of [0, -5, NaN, '149', null, undefined]) { setAceMax(junk); expect(aceMax()).toBe(ACE_MAX_DEFAULT); }
    expect(toPayload({ aceMax: 149 }).aceMax).toBe(149);
    expect(toPayload({ aceMax: '149' }).aceMax).toBeNull();
    expect(toPayload({}).aceMax).toBeNull();
  });

  it('is what the ace rules use: a $150 pick is refused at 149 and allowed at 200', () => {
    const team = { aceDriverId: null } as never;
    const target = { drivers: ['x'], ctor: '', ace: 'x' };
    const market = { drivers: { x: { price: 150, name: 'X', isActive: true } }, constructors: {} };
    setAceMax(149);
    expect(aceChange(team, target, market)).toEqual({ to: null, blocked: 'Only picks priced at $149 or less can be your ace.' });
    setAceMax(undefined);
    expect(aceChange(team, target, market)).toEqual({ to: 'x', blocked: null });
    // hindsight's default cap is read when called, so it follows the line too
    const scored = [
      ...['a', 'b', 'c', 'd', 'e'].map((id, i) => ({ id, ctor: false, points: 50 - i, price: i === 0 ? 150 : 100 })),
      { id: 'car', ctor: true, points: 10, price: 100 },
    ];
    setAceMax(149);
    expect(bestLineup(scored, 1000)?.ace).toBe('b');
    setAceMax(undefined);
    expect(bestLineup(scored, 1000)?.ace).toBe('a');
  });
});
