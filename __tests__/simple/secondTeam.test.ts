/* eslint-disable @typescript-eslint/no-require-imports */
// F-228: a second team is started on the profile page, and car numbers are large enough to read.
const fs = require('fs');
const path = require('path');
import { useSecondTeamStore } from '../../src/store/secondTeam.store';

const read = (p: string): string => fs.readFileSync(path.join(process.cwd(), p), 'utf8');

describe('second team (F-228)', () => {
  const panel = read('src/simple/grid/GridTeamPanel.tsx');
  const profile = read('src/simple/grid/GridProfileScreen.tsx');

  it('the Team tab offers no new team, and shows the switcher only when there is something to switch', () => {
    expect(panel).not.toMatch(/NEW TEAM|canCreateSecondTeam/);
    expect(panel).toContain('{teamCount > 1 || creatingSecondTeam ? (');
  });

  it('the market stays reachable from the Team tab through the lock (F-125)', () => {
    const market = panel.match(/<Pressable\s+onPress=\{\(\) => goPicker\(\)\}[\s\S]*?<\/Pressable>/)?.[0];
    expect(market).toContain('Open the market');
    expect(market).not.toContain('disabled');
  });

  it('the profile page starts it, for a player with one team', () => {
    expect(profile).toContain('{team && canCreateSecondTeam ? <LinkRow label="SECOND TEAM" valueText="Create" onPress={startSecondTeam} /> : null}');
    expect(profile).toMatch(/startSecondTeam = \(\) => \{\s+useSecondTeamStore\.getState\(\)\.start\(\);/);
    expect(read('app/(simple)/index.tsx')).toMatch(/creating\) setTab\('team'\); \}, \[secondTeamAsked\]/);
  });

  it('is not started until asked, and is dropped when the Team tab goes', () => {
    expect(useSecondTeamStore.getState().creating).toBe(false);
    expect(panel).toContain('useEffect(() => stopSecondTeam, [stopSecondTeam]);');
  });

  it('a second tap of Create while the form is open is a new request', () => {
    const { start, stop } = useSecondTeamStore.getState();
    start();
    const first = useSecondTeamStore.getState().asked;
    start();
    expect(useSecondTeamStore.getState()).toMatchObject({ creating: true, asked: first + 1 });
    stop();
    expect(useSecondTeamStore.getState().creating).toBe(false);
  });
});

describe('car numbers (F-228)', () => {
  it('are larger than the labels on the tile, in the picker and on the detail sheet', () => {
    expect(read('src/simple/grid/GridTile.tsx')).toContain('size={isCtor ? undefined : 22}');
    expect(read('src/simple/grid/GridPickerScreen.tsx')).toContain("item.kind === 'driver' ? (compact ? 18 : 20) : 13");
    expect(read('src/simple/grid/GridTileSheet.tsx')).toContain("mono(24, 'bold')");
  });
});
