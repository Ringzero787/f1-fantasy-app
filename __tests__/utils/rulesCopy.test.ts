// F-201: the rules guide's 2027 wording. The server decides the rules; these pin the wording to
// the numbers the server uses, so a changed rule fails here instead of leaving the guide wrong.
import { autoAceLines, GUIDE_RACE_POINTS, lockoutBlocks, LOYALTY_BY_RACE, loyaltyBlocks, priceBlocks, scoringBlocks, type RulesBlock } from '../../src/utils/rulesCopy';
import { UNLOCKS_PER_SEASON_DEFAULT, UNLOCK_CLOSE_LEAD_MS, unlockLimit } from '../../src/utils/lineupUnlock';
import { calculateDriverPoints, calculateLockBonus, calculateQualifyingPoints, constructorRacePoints, SPRINT_POINTS } from '../../functions/src/scoring/scoringCore';

const text = (blocks: RulesBlock[]): string =>
  blocks.map((b) => (b.type === 'bullets' ? b.items.join('\n') : b.type === 'table' ? b.rows.flat().join('\n') : b.text)).join('\n');

describe('the Lockout section (F-201)', () => {
  it('names the sessions that lock a weekend, and no longer says FP3', () => {
    const t = text(lockoutBlocks(3));
    expect(t).toContain('Normal weekend: locks at Qualifying start');
    expect(t).toContain('Sprint weekend: locks at Sprint Qualifying start');
    expect(t).not.toMatch(/FP3/);
  });

  it('describes the unlock with the limit as the app reads it and the app\'s own close lead', () => {
    const t = text(lockoutBlocks(unlockLimit({})));
    expect(UNLOCKS_PER_SEASON_DEFAULT).toBe(3);
    expect(t).toContain('Up to 3 times a season you can reopen a locked lineup after qualifying');
    expect(UNLOCK_CLOSE_LEAD_MS).toBe(60 * 60 * 1000);
    expect(t).toContain('Closes 1 hour before the race starts');
    expect(t).toContain('once the sprint has been scored too');
    expect(text(lockoutBlocks(1))).toContain('Once a season you can reopen');
    expect(text(lockoutBlocks(5))).toContain('Up to 5 times a season');
  });

  it('says nothing about the unlock when the server has switched it off', () => {
    const off = lockoutBlocks(unlockLimit({ lineupUnlocksPerSeason: 0 }));
    expect(text(off)).not.toMatch(/Lineup Unlock|reopen a locked/i);
    expect(off.map((b) => (b.type === 'heading' ? b.text : null)).filter(Boolean)).toEqual(['Team Lockout', 'Driver Lockout']);
    expect(lockoutBlocks(3).map((b) => (b.type === 'heading' ? b.text : null)).filter(Boolean)).toEqual(['Team Lockout', 'Lineup Unlock', 'Driver Lockout']);
  });
});

describe('the Prices section (F-201)', () => {
  const t = text(priceBlocks());

  it('describes the expected-points board, not the 2026 tiers', () => {
    expect(t).toContain('last 9 races and last 8 qualifying sessions');
    expect(t).toContain('A constructor is priced from the average of its two drivers');
    expect(t).toContain('0.5% per round');
    expect(t).toContain('Minimum price: $10');
    expect(t).not.toMatch(/Tier|\$700|\$240|dampened/);
    expect(priceBlocks().some((b) => b.type === 'table')).toBe(false);
  });

  it('keeps to the words the app may use', () => {
    const all = `${t}\n${text(lockoutBlocks(3))}`;
    expect(all).not.toMatch(/\b(bet|wager|odds|parlay|sportsbook|moonshot)\b/i);
  });
});

describe('the scoring and loyalty sections match the scoring code (F-219)', () => {
  const table = (heading: string): string[][] => {
    const blocks = scoringBlocks();
    const at = blocks.findIndex((b) => b.type === 'heading' && b.text.startsWith(heading));
    const t = blocks.slice(at).find((b) => b.type === 'table');
    return t && t.type === 'table' ? t.rows : [];
  };
  const race = (position: number, over: Record<string, unknown> = {}) => calculateDriverPoints(
    { position, driverId: 'a', constructorId: 'b', gridPosition: position, status: 'finished', fastestLap: false, laps: 57, ...over } as Parameters<typeof calculateDriverPoints>[0],
    null, 0, false, { totalLaps: 57, round: 1, seasonId: '2027' });

  it('race points, for all 22 places', () => {
    const rows = table('Race Points');
    expect(rows).toHaveLength(22);
    rows.forEach((r, i) => {
      expect(Number(r[3])).toBe(race(i + 1));
      expect(Number(r[1]) + Number(r[2])).toBe(Number(r[3]));
      expect(constructorRacePoints(i + 1)).toBe(GUIDE_RACE_POINTS[i] + 22 - i);
    });
  });
  it('qualifying points, for all 22 places', () => {
    for (let p = 1; p <= 22; p++) {
      const row = table('Qualifying Points').find(([label]) => {
        const [a, b] = (label.match(/\d+/g) ?? []).map(Number);
        return p >= a && (label.includes('below') || p <= (b ?? a));
      });
      expect(Number(row?.[1])).toBe(calculateQualifyingPoints(p));
    }
  });
  it('sprint points', () => {
    const rows = table('Sprint Points');
    const shown = [...rows.map((r) => Number(r[1])), ...rows.map((r) => Number(r[3]))];
    expect(shown).toEqual([...SPRINT_POINTS]);
  });
  it('bonuses and penalties', () => {
    const rows = new Map(table('Bonuses').map(([k, v]) => [k, Number(v.replace('−', '-').replace('+', ''))]));
    const dnf = (laps: number) => race(0, { status: 'dnf', gridPosition: 5, laps });
    expect(rows.get('DNF on the first lap')).toBe(dnf(0));
    expect(rows.get('DNF on the last lap')).toBe(dnf(57));
    expect(rows.get('DSQ (Disqualified)')).toBe(race(0, { status: 'dsq' }));
    expect(rows.get('Did not start')).toBe(race(0, { status: 'dns' }));
    expect(rows.get('Per position gained')).toBe(race(5, { gridPosition: 6 }) - race(5));
    expect(rows.get('Per position lost')).toBe(race(5, { gridPosition: 4 }) - race(5));
    expect(rows.get('Fastest Lap (top 10 only)')).toBe(race(10, { fastestLap: true }) - race(10));
    expect(race(11, { fastestLap: true })).toBe(race(11));
  });
  it('loyalty, race by race, and no bonus that does not exist', () => {
    LOYALTY_BY_RACE.forEach((b, held) => expect(b).toBe(calculateLockBonus(held)));
    expect(text(loyaltyBlocks())).toContain('earns 18 bonus points');
    expect(text([...loyaltyBlocks(), ...scoringBlocks()])).not.toMatch(/\+100|full season|hot hand|value capture/i);
  });
  it('mentions the automatic Ace only while it is on', () => {
    expect(autoAceLines({})).toEqual([]);
    expect(autoAceLines({ autoAce: 'yes' })).toEqual([]);
    expect(autoAceLines({ autoAce: true })).toHaveLength(1);
  });
});
