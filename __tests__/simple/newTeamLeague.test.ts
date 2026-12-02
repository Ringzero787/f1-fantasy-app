/**
 * F-187: a new team joins a league. The simple UI used to create every team with no league and
 * drop the LEAGUE CODE field, so a player who made a league before their team was never in it.
 */
import fs from 'fs';
import path from 'path';
import { chooseNewTeamLeague, leagueForNewTeam, normaliseLeagueCode, type ChooseDeps } from '../../src/simple/grid/newTeamLeague';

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

describe('chooseNewTeamLeague', () => {
  const deps = (over: Partial<ChooseDeps> = {}): ChooseDeps => ({
    code: undefined,
    demo: false,
    teamLeagueIds: [],
    loadLeagues: async () => ({ ok: true, leagues: [{ id: 'L1', inviteCode: 'AAA-0001' }], pendingLeagueIds: [] }),
    joinByCode: jest.fn(async () => 'J1'),
    findByCode: jest.fn(async () => null),
    ...over,
  });

  it('without a code: the one open league from a fresh read; nothing when the read failed', async () => {
    expect(await chooseNewTeamLeague(deps())).toBe('L1');
    expect(await chooseNewTeamLeague(deps({ loadLeagues: async () => ({ ok: false, leagues: [{ id: 'L1' }], pendingLeagueIds: [] }) }))).toBeNull();
    expect(await chooseNewTeamLeague(deps({ teamLeagueIds: ['L1'] }))).toBeNull(); // second team, league taken
  });

  it('demo mode links nothing, with or without a code, and joins nothing', async () => {
    const d = deps({ demo: true, code: 'ZZZ-9999' });
    expect(await chooseNewTeamLeague(d)).toBeNull();
    expect(d.joinByCode).not.toHaveBeenCalled();
  });

  it('a code for a league already in the fresh list is used without joining', async () => {
    const d = deps({ code: 'aaa-0001' });
    expect(await chooseNewTeamLeague(d)).toBe('L1');
    expect(d.joinByCode).not.toHaveBeenCalled();
  });

  it('any other code is joined first, and the joined league (even pending approval) is used', async () => {
    const d = deps({ code: 'BBB-0002' });
    expect(await chooseNewTeamLeague(d)).toBe('J1');
    expect(d.joinByCode).toHaveBeenCalledWith('BBB-0002');
  });

  it('a code with a failed league read still joins, and never links from the stale list', async () => {
    const d = deps({ code: 'AAA-0001', loadLeagues: async () => ({ ok: false, leagues: [], pendingLeagueIds: [] }) });
    expect(await chooseNewTeamLeague(d)).toBe('J1');
    expect(d.joinByCode).toHaveBeenCalledWith('AAA-0001');
  });

  it('the fallback matches the wording the join actually throws', async () => {
    const svc = fs.readFileSync(path.join(__dirname, '..', '..', 'src/services/league.service.ts'), 'utf8');
    const thrown = svc.match(/throw new Error\('(Already a member[^']*)'\)/);
    expect(thrown).not.toBeNull();
    const d = deps({ code: 'CCC-0003', joinByCode: async () => { throw new Error(thrown![1]); }, findByCode: async () => ({ id: 'C1' }) });
    expect(await chooseNewTeamLeague(d)).toBe('C1');
  });

  it('a wrong code throws before any team exists', async () => {
    await expect(chooseNewTeamLeague(deps({ code: 'BAD-0000', joinByCode: async () => { throw new Error('Invalid invite code'); } }))).rejects.toThrow('Invalid invite code');
  });

  it('"already a member" on a stale list falls back to the league the code belongs to', async () => {
    const d = deps({ code: 'CCC-0003', joinByCode: async () => { throw new Error('Already a member of this league'); }, findByCode: async () => ({ id: 'C1' }) });
    expect(await chooseNewTeamLeague(d)).toBe('C1');
  });

  it('a code for a league one of their teams already plays in is refused', async () => {
    await expect(chooseNewTeamLeague(deps({ code: 'AAA-0001', teamLeagueIds: ['L1'] }))).rejects.toThrow('You already have a team in that league');
  });
});

describe('createTeam wiring', () => {
  const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src/simple/hooks/useSimpleTeam.ts'), 'utf8');
  it('creates the team in the chosen league, never with a hard-coded null', () => {
    expect(src).not.toMatch(/createTeamStore\(user\.id, null,/);
    expect(src).toContain('const leagueId = await chooseNewTeamLeague({');
    expect(src).toContain('await createTeamStore(user.id, leagueId, name);');
    expect(src).toContain('return { ok: !s.error, leagues: s.leagues, pendingLeagueIds: s.pendingLeagueIds };');
  });
});
