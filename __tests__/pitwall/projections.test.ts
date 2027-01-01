import { passFromClaims, NO_PASS } from '../../src/pitwall/pass';
import { toProjectionSet } from '../../src/pitwall/projections';

describe('passFromClaims', () => {
  const now = Date.UTC(2026, 8, 24);

  it('reads the same claim the rules read', () => {
    expect(passFromClaims({ pw: Math.floor((now + 86400000) / 1000) }, now)).toEqual({ active: true, expiresAt: expect.any(Number) });
  });

  it('treats an expired or absent claim as no pass', () => {
    expect(passFromClaims({ pw: Math.floor((now - 1000) / 1000) }, now)).toEqual(NO_PASS);
    expect(passFromClaims({}, now)).toEqual(NO_PASS);
    expect(passFromClaims(undefined, now)).toEqual(NO_PASS);
    expect(passFromClaims({ pw: 'soon' } as never, now)).toEqual(NO_PASS);
  });
});

describe('toProjectionSet', () => {
  it('keeps drivers and constructors together and records the round', () => {
    const set = toProjectionSet({
      asOf: '2026-09-24T19:00:00.000Z',
      round: { number: 17 },
      drivers: [{ id: 'stone', med: 58, floor: 46, ceil: 73, dnf: 13, ptsRise: 5 }],
      constructors: [{ id: 'car_a', med: 106, floor: 67, ceil: 130 }],
    });
    expect(set?.round).toBe(17);
    expect(set?.byId.stone.med).toBe(58);
    expect(set?.byId.car_a.med).toBe(106);
  });

  it('says how many races of its own the season has, and null when the document does not', () => {
    const d = { drivers: [{ id: 'stone', med: 58 }] };
    expect(toProjectionSet({ ...d, basis: { season: '2027', races: 0, carriedSeason: '2026' } })?.ownRaces).toBe(0);
    expect(toProjectionSet(d)?.ownRaces).toBeNull();
    expect(toProjectionSet({ ...d, basis: null })?.ownRaces).toBeNull();
  });

  it('returns nothing for a document with no usable projection, such as the free look', () => {
    expect(toProjectionSet({ drivers: [{ id: 'a', med: 0 }] })).toBeNull();
    expect(toProjectionSet({})).toBeNull();
    expect(toProjectionSet(null)).toBeNull();
  });
});

describe('handoffUrl', () => {
  const { handoffUrl, PORTAL_URL } = require('../../src/pitwall/openPortal');

  it('puts the code in the fragment, where a browser never sends it to a server', () => {
    const url = handoffUrl('a'.repeat(43), 'profile');
    expect(url).toBe(`${PORTAL_URL}/h#${'a'.repeat(43)}&src=profile`);
    expect(url.split('#')[0]).not.toContain('a'.repeat(43));
  });
});

describe('what the payload carries through', () => {
  // The app was already downloading the whole published document and keeping six fields of it, so
  // someone who had paid got one number on a picker row here and a full driver panel on the web.
  // These assert the fields survive the parse, because the gap was never a fetch.
  const raw = {
    round: { number: 17 },
    asOf: '2026-10-02T06:00:00.000Z',
    rounds: [{ name: 'SINGAPORE' }, { name: 'AUSTIN' }, { name: 'MEXICO' }],
    drivers: [{
      id: 'nor', med: 58, floor: 41, ceil: 77, dnf: 9,
      win: 22, pod: 54, t10: 91, val: 19.4, price: 29.8, dprice: 0.4,
      ptsRise: 46, ptsHold: 31, pRise: 61, pFall: 12, own: 73,
      form: [41, 52, 18, 63], fit: [4, 5, 3, 2, 4, 1],
      mix: { race: 180, quali: 44, sprint: 12, fl: 3 },
      splits: [{ cls: 'street-high', label: 'Street · high speed', n: 4, avg: 46.5 }],
    }],
    constructors: [],
  };

  it('keeps the numbers a driver panel is made of', () => {
    const set = toProjectionSet(raw)!;
    const d = set.byId.nor;
    expect(d.floor).toBe(41);
    expect(d.ceil).toBe(77);
    expect([d.win, d.pod, d.t10]).toEqual([22, 54, 91]);
    expect([d.val, d.price, d.dprice]).toEqual([19.4, 29.8, 0.4]);
    expect([d.ptsRise, d.ptsHold, d.pRise, d.pFall]).toEqual([46, 31, 61, 12]);
    expect(d.own).toBe(73);
    expect(d.form).toEqual([41, 52, 18, 63]);
    expect(d.fit).toEqual([4, 5, 3, 2, 4, 1]);
    expect(d.mix).toEqual({ race: 180, quali: 44, sprint: 12, fl: 3 });
    expect(d.splits).toEqual([{ cls: 'street-high', label: 'Street · high speed', n: 4, avg: 46.5 }]);
  });

  it('keeps the round names, so a fit score can say which round it is for', () => {
    expect(toProjectionSet(raw)!.rounds).toEqual(['SINGAPORE', 'AUSTIN', 'MEXICO']);
  });

  it('treats an all-zero mix as nothing published rather than a driver who scored nothing', () => {
    const set = toProjectionSet({ ...raw, drivers: [{ ...raw.drivers[0], mix: { race: 0, quali: 0, sprint: 0, fl: 0 } }] })!;
    expect(set.byId.nor.mix).toBeNull();
  });

  it('drops a split with no label or no races behind it', () => {
    const splits = [{ cls: 'a', label: '', n: 4, avg: 1 }, { cls: 'b', label: 'Permanent', n: 0, avg: 2 }, { cls: 'c', label: 'Street', n: 3, avg: 9 }];
    const set = toProjectionSet({ ...raw, drivers: [{ ...raw.drivers[0], splits }] })!;
    expect(set.byId.nor.splits.map((s) => s.label)).toEqual(['Street']);
  });

  it('survives a document missing every optional field', () => {
    const set = toProjectionSet({ round: { number: 1 }, drivers: [{ id: 'x', med: 10 }], constructors: [] })!;
    const d = set.byId.x;
    expect(d.form).toEqual([]);
    expect(d.fit).toEqual([]);
    expect(d.mix).toBeNull();
    expect(d.splits).toEqual([]);
    expect(d.win).toBe(0);
    expect(set.rounds).toEqual([]);
  });
});
