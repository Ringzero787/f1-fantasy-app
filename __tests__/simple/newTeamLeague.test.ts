/**
 * F-187: a new team joins a league. The simple UI used to create every team with no league and
 * drop the LEAGUE CODE field, so a player who made a league before their team was never in it.
 */
import fs from 'fs';
import path from 'path';
import { leagueForNewTeam, normaliseLeagueCode } from '../../src/simple/grid/newTeamLeague';

describe('leagueForNewTeam', () => {
  it('picks the one league the player is in that none of their teams plays in', () => {
    expect(leagueForNewTeam(['L1'], [], [])).toBe('L1');
    expect(leagueForNewTeam(['L1', 'L2'], [], ['L1'])).toBe('L2');
    expect(leagueForNewTeam(['L1', 'L1'], [], [null])).toBe('L1');
  });

  it('guesses nothing: no league, two open leagues, every league taken, or only a pending one', () => {
    expect(leagueForNewTeam([], [], [])).toBeNull();
    expect(leagueForNewTeam(['L1', 'L2'], [], [])).toBeNull();
    expect(leagueForNewTeam(['L1'], [], ['L1'])).toBeNull();
    expect(leagueForNewTeam(['L1'], ['L1'], [])).toBeNull();
    expect(leagueForNewTeam(['L1', 'L2'], ['L2'], [])).toBe('L1');
  });

  it('normalises the typed code, and an empty field is no code', () => {
    expect(normaliseLeagueCode(' abc-1234 ')).toBe('ABC-1234');
    expect(normaliseLeagueCode('   ')).toBeNull();
    expect(normaliseLeagueCode(undefined)).toBeNull();
  });
});

describe('createTeam wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src/simple/hooks/useSimpleTeam.ts'), 'utf8');

  it('creates the team in the chosen league, never with a hard-coded null', () => {
    expect(src).not.toMatch(/createTeamStore\(user\.id, null,/);
    expect(src).toContain('await createTeamStore(user.id, leagueId, name);');
  });

  it('uses the code when given (joining first) and the fresh league list otherwise', () => {
    expect(src).toContain('const code = normaliseLeagueCode(leagueCode);');
    expect(src).toContain('await leagues.joinLeagueByCode(code, user.id,');
    expect(src).toContain('await leagues.loadUserLeagues(user.id)');
    expect(src).toMatch(/leagueId = leagueForNewTeam\(fresh\.leagues\.map/);
    // joining comes before the team exists, so a wrong code creates nothing
    expect(src.indexOf('joinLeagueByCode(')).toBeLessThan(src.indexOf('await createTeamStore('));
  });
});
