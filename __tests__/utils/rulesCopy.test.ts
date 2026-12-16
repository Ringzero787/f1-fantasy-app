// F-201: the rules guide's 2027 wording. The server decides the rules; these pin the wording to
// the numbers the server uses, so a changed rule fails here instead of leaving the guide wrong.
import { lockoutBlocks, priceBlocks, type RulesBlock } from '../../src/utils/rulesCopy';
import { UNLOCKS_PER_SEASON_DEFAULT, UNLOCK_CLOSE_LEAD_MS, unlockLimit } from '../../src/utils/lineupUnlock';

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
