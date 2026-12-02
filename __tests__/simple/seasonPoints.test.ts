/**
 * SEASON PTS includes Moonshot points, as the league table does (memberSeasonTotal on the server).
 */
import fs from 'fs';
import path from 'path';
import { teamSeasonPoints } from '../../src/simple/grid/seasonPoints';

describe('teamSeasonPoints', () => {
  it('adds active, banked and Moonshot points', () => {
    expect(teamSeasonPoints({ totalPoints: 284, lockedPoints: 1867, moonshotPoints: 50 })).toBe(2201);
    expect(teamSeasonPoints({ totalPoints: 100, lockedPoints: 0, moonshotPoints: -25 })).toBe(75);
  });

  it('treats a missing or non-numeric field as 0', () => {
    expect(teamSeasonPoints({ totalPoints: 10 })).toBe(10);
    expect(teamSeasonPoints({ totalPoints: 10, moonshotPoints: Number.NaN, lockedPoints: '5' as never })).toBe(10);
  });

  it('matches the server definition', () => {
    const server = fs.readFileSync(path.join(__dirname, '..', '..', 'functions/src/scoring/standingsFields.ts'), 'utf8');
    expect(server).toMatch(/memberSeasonTotal = [^=]*=>\s*\(typeof team\.totalPoints[^;]*team\.lockedPoints[^;]*\+ moonshotShare\(team\);/);
  });

  it('every screen that shows a season total uses it', () => {
    const read = (p: string) => fs.readFileSync(path.join(__dirname, '..', '..', p), 'utf8');
    for (const p of ['src/simple/grid/GridTeamPanel.tsx', 'src/simple/grid/GridWeekendRecap.tsx', 'src/simple/grid/GridMemberTeam.tsx']) {
      const src = read(p);
      expect(src).toContain('teamSeasonPoints(');
      expect(src).not.toMatch(/totalPoints \?\? 0\) \+ \(team[!?]?\.lockedPoints/);
    }
  });

  it('the profile AVG / RACE stays race-only, like BEST beside it', () => {
    const src = fs.readFileSync(path.join(__dirname, '..', '..', 'src/simple/grid/GridProfileScreen.tsx'), 'utf8');
    expect(src).toContain('const seasonPoints = (team?.totalPoints ?? 0) + (team?.lockedPoints ?? 0);');
    expect(src).not.toContain('teamSeasonPoints');
  });
});
