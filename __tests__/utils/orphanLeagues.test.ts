import { confirmGoneLeagues, suspectLeagueIds } from '../../src/utils/orphanLeagues';

describe('suspectLeagueIds (F-185)', () => {
  it('lists linked leagues the local list does not know, once each, including the current team', () => {
    const known = new Set(['a']);
    expect(suspectLeagueIds([{ leagueId: 'a' }, { leagueId: 'b' }, { leagueId: 'b' }, { leagueId: null }, {}, null, { leagueId: 'c' }], known))
      .toEqual(['b', 'c']);
  });
  it('is empty when every link is known', () => {
    expect(suspectLeagueIds([{ leagueId: 'a' }], new Set(['a']))).toEqual([]);
  });
});

describe('confirmGoneLeagues (F-185)', () => {
  it('keeps a league missing from the local list whose document still exists', async () => {
    expect([...(await confirmGoneLeagues(['live'], async () => true))]).toEqual([]);
  });
  it('clears only a league the server says does not exist', async () => {
    const gone = await confirmGoneLeagues(['live', 'deleted'], async (id) => id === 'live');
    expect([...gone]).toEqual(['deleted']);
  });
  it('keeps the link when the read throws (offline, refused, timeout)', async () => {
    const gone = await confirmGoneLeagues(['x', 'deleted'], async (id) => {
      if (id === 'x') throw new Error('unavailable');
      return false;
    });
    expect([...gone]).toEqual(['deleted']);
  });
});
