import { compareMarket, marketFigures, marketSorts, pointsBasis, pointsLabel, pointsOn, type MarketSort } from '../../src/simple/grid/marketFigures';

const last = [{ id: 'dear', price: 310, seasonPoints: 864 }, { id: 'bargain', price: 17, seasonPoints: 97 }, { id: 'mid', price: 98, seasonPoints: 386 }, { id: 'rookie', price: 60, seasonPoints: 0 }]
  .map((x) => ({ ...x, currentSeasonPoints: 0, fantasyPoints: 0 }));

const order = (list: typeof last, sort: MarketSort, proj?: Record<string, number>) => {
  const basis = pointsBasis(list);
  return list.map((x) => ({ id: x.id, f: marketFigures(x, basis, proj?.[x.id] ?? null) }))
    .sort((a, b) => compareMarket(a.f, b.f, sort, !!proj)).map((r) => r.id);
};

describe('before the first scored race', () => {
  it('uses last season, and the three sorts differ', () => {
    expect(pointsBasis(last)).toBe('last');
    expect(order(last, 'price')).toEqual(['dear', 'mid', 'rookie', 'bargain']);
    expect(order(last, 'pts')).toEqual(['dear', 'mid', 'bargain', 'rookie']);
    expect(order(last, 'pick')).toEqual(['bargain', 'mid', 'dear', 'rookie']);
  });
  it('shows no figure, not a zero, for a driver with no points last season', () => {
    expect(marketFigures(last[3], 'last', null)).toEqual({ price: 60, points: null, value: null, proj: null });
  });
  it("does not call an unsynced phone's old totals this season's", () => {
    const stale = last.map((x) => ({ ...x, currentSeasonPoints: x.seasonPoints }));
    expect(pointsBasis(stale, false)).toBe('last');
    expect(pointsBasis(stale, true)).toBe('season');
    expect(pointsBasis(stale, null)).toBe('season');
  });
  it('names the season the points come from', () => {
    expect(pointsLabel('last', '2027')).toBe("'26 POINTS");
    expect(pointsLabel('last', '2027', true)).toBe("'26 PTS");
    expect(pointsLabel('last', '2100')).toBe("'99 POINTS");
    expect(pointsLabel('season', '2027')).toBe('POINTS');
  });
});

describe('once a race is scored', () => {
  const scored = last.map((x) => (x.id === 'mid' ? { ...x, currentSeasonPoints: 40 } : x));
  it('moves every row to this season, zeros included', () => {
    expect(pointsBasis(scored)).toBe('season');
    expect(pointsOn(scored[0], 'season')).toBe(0);
    expect(order(scored, 'pts')).toEqual(['mid', 'dear', 'rookie', 'bargain']);
  });
  it('a negative total counts as scored and sorts under zero', () => {
    const neg = last.map((x) => (x.id === 'dear' ? { ...x, currentSeasonPoints: -5 } : x));
    expect(pointsBasis(neg)).toBe('season');
    expect(order(neg, 'pts')).toEqual(['mid', 'rookie', 'bargain', 'dear']);
  });
});

describe('the third sort', () => {
  it('is the projection when there is one, and a row without one goes last', () => {
    expect(order(last, 'pick', { bargain: 3, dear: 30, rookie: 12 })).toEqual(['dear', 'rookie', 'bargain', 'mid']);
  });
});

describe('the sorts on offer', () => {
  it('never more than three, and price alone when there are no points and no projections', () => {
    expect(marketSorts('season', true)).toEqual(['price', 'pts', 'pick']);
    expect(marketSorts('last', false)).toEqual(['price', 'pts', 'pick']);
    expect(marketSorts('none', true)).toEqual(['price', 'pick']);
    expect(marketSorts('none', false)).toEqual(['price']);
    expect(pointsBasis([])).toBe('none');
  });
});
