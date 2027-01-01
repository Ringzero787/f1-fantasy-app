// F-219: the one-tap starter team.
import { starterTeams, STARTER_BAND, STARTER_MIN_CHANGES, STARTER_OPTIONS } from '../../src/simple/grid/starterTeam';
const grid = [334, 318, 296, 280, 262, 241, 226, 210, 196, 181, 168, 155, 146, 139, 128, 117, 104, 92, 81, 70, 58, 45].map((price, i) => ({ id: `d${i}`, price, team: `c${Math.floor(i / 2)}` }));
const works = [326, 288, 252, 218, 189, 162, 142, 122, 98, 75, 52].map((price, i) => ({ id: `c${i}`, price, team: `c${i}` }));
const priceOf = (id: string) => [...grid, ...works].find((e) => e.id === id)!.price;

describe('starterTeams', () => {
  const teams = starterTeams(grid, works, 1000, 149);
  it('fills every seat within the bank, with no throwaway seat and no runaway star', () => {
    expect(teams).toHaveLength(STARTER_OPTIONS);
    for (const t of teams) {
      expect(new Set(t.driverIds).size).toBe(5);
      expect(t.cost).toBe([...t.driverIds, t.constructorId].reduce((s, id) => s + priceOf(id), 0));
      expect(t.cost).toBeLessThanOrEqual(1000);
      for (const id of [...t.driverIds, t.constructorId]) {
        expect(priceOf(id)).toBeGreaterThanOrEqual((1000 / 6) * STARTER_BAND.min);
        expect(priceOf(id)).toBeLessThanOrEqual((1000 / 6) * STARTER_BAND.max);
      }
    }
  });
  it('puts the bank to work and leaves a pick that can be Ace', () => {
    expect(teams[0].cost).toBeGreaterThan(950);
    expect([...teams[0].driverIds, teams[0].constructorId].some((id) => priceOf(id) <= 149)).toBe(true);
  });
  it('puts at most two picks on one team, constructor included', () => {
    const teamOf = (id: string) => [...grid, ...works].find((e) => e.id === id)!.team;
    for (const t of teams) {
      const held = [...t.driverIds, t.constructorId].map(teamOf);
      for (const x of held) expect(held.filter((y) => y === x).length).toBeLessThanOrEqual(2);
    }
  });
  it('each suggestion differs from every other', () => {
    for (const a of teams) for (const b of teams) if (a !== b) {
      const changed = a.driverIds.filter((id) => !b.driverIds.includes(id)).length + (a.constructorId === b.constructorId ? 0 : 1);
      expect(changed).toBeGreaterThanOrEqual(STARTER_MIN_CHANGES);
    }
  });
  it('gives the same answer every time, whatever order the market arrives in', () => {
    expect(starterTeams([...grid].reverse(), [...works].reverse(), 1000, 149)).toEqual(teams);
  });
  it('is quick enough for a tap', () => {
    const t0 = Date.now(); starterTeams(grid, works, 1000, 149); expect(Date.now() - t0).toBeLessThan(500);
  });
  it('offers nothing when nothing fits or prices are missing', () => {
    expect(starterTeams([], works, 1000, 149)).toEqual([]);
    expect(starterTeams(grid, [], 1000, 149)).toEqual([]);
    expect(starterTeams(grid, works, 0, 149)).toEqual([]);
    expect(starterTeams(grid.map((g) => ({ ...g, price: NaN })), works, 1000, 149)).toEqual([]);
  });
});
