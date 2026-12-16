/**
 * F-199: the app's mirror of the server's unlock rules (functions/src/locks/unlockRules.ts), read
 * off the team document alone.
 */
import * as fs from 'fs';
import * as path from 'path';
import {
  lockedAlertBody, openTeams, unlockedBannerText,
  rosterLocked, unlockConfirmText, unlockLimit, unlockOffer, unlockOpenUntil, unlocksLeft,
  UNLOCK_CLOSE_LEAD_MS, UNLOCKS_PER_SEASON_DEFAULT,
} from '../../src/utils/lineupUnlock';
import { formatLockStatus } from '../../src/simple/grid/lockStatus';

const RACE_ID = 'bahrain_2027';
const marker = (session: string) => `${session}_${RACE_ID}`;
const START = '2027-03-14T15:00:00Z';
const at = (iso: string) => new Date(iso);
const stamp = (over: Record<string, unknown> = {}) => ({
  canModify: false, isSeasonLocked: false, aceLockTime: at(START), aceQualiKey: marker('quali'), aceSprintKey: marker('sprint'), ...over,
});
const locked = (lock: Record<string, unknown> = {}, over: Record<string, unknown> = {}) => ({
  isLocked: true, scoredRaces: [marker('sprint'), marker('quali')], lockStatus: stamp(lock), ...over,
});
const opened = (lock: Record<string, unknown> = {}) => ({
  isLocked: false, scoredRaces: [marker('sprint'), marker('quali')],
  lockStatus: stamp({ canModify: true, unlockedRaceId: RACE_ID, unlockedUntil: at('2027-03-14T14:00:00Z'), unlocks: { season: '2027', used: 1, raceIds: [RACE_ID] }, ...lock }),
});
const SAT = at('2027-03-13T18:00:00Z');

describe('the unlock offer (F-199)', () => {
  it('is made to a locked team once its qualifying is scored, until an hour before the race', () => {
    expect(unlockOffer(locked(), '2027', 3, SAT)).toEqual({ left: 3, limit: 3, closesAt: at('2027-03-14T14:00:00Z') });
    expect(unlockOffer(locked(), '2027', 3, at('2027-03-14T13:59:00Z'))).not.toBeNull();
    expect(unlockOffer(locked(), '2027', 3, at('2027-03-14T14:00:00Z'))).toBeNull();
  });

  it('is not made on sprint qualifying or the sprint alone, nor to a team that did not field a lineup', () => {
    expect(unlockOffer(locked({}, { scoredRaces: [] }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({}, { scoredRaces: [marker('sprint')] }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({}, { scoredRaces: [marker('quali')] }), '2027', 3, SAT)).toBeNull();          // sprint weekend, sprint not scored
    expect(unlockOffer(locked({ aceSprintKey: null }, { scoredRaces: [marker('quali')] }), '2027', 3, SAT)).not.toBeNull();
  });

  it('is not made when the team is open, season locked, unstamped, out of unlocks, or the feature is off', () => {
    expect(unlockOffer(locked({}, { isLocked: false }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({ canModify: true }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({ isSeasonLocked: true }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({ aceLockTime: undefined }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({ aceQualiKey: undefined }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked({ unlocks: { season: '2027', used: 3 } }), '2027', 3, SAT)).toBeNull();
    expect(unlockOffer(locked(), '2027', 0, SAT)).toBeNull();
    expect(unlockOffer(locked(), null, 3, SAT)).toBeNull();
    expect(unlockOffer(null, '2027', 3, SAT)).toBeNull();
    // already used this weekend, and locked again by the server
    expect(unlockOffer(locked({ unlockedRaceId: RACE_ID, unlockedUntil: null, unlocks: { season: '2027', used: 1 } }), '2027', 3, SAT)).toBeNull();
    // a marker from an earlier weekend does not block this one
    expect(unlockOffer(locked({ unlockedRaceId: 'elsewhere_2027', unlocks: { season: '2027', used: 1 } }), '2027', 3, SAT)?.left).toBe(2);
  });

  it('counts per season and reads a count it cannot trust as none left', () => {
    expect(unlocksLeft({ lockStatus: {} }, '2027', 3)).toBe(3);
    expect(unlocksLeft({ lockStatus: { unlocks: { season: '2027', used: 2 } } }, '2027', 3)).toBe(1);
    expect(unlocksLeft({ lockStatus: { unlocks: { season: '2026', used: 3 } } }, '2027', 3)).toBe(3);
    expect(unlocksLeft({ lockStatus: { unlocks: { season: '2027', used: 9 } } }, '2027', 3)).toBe(0);
    for (const junk of [{ season: '2027', used: -1 }, { season: '2027', used: 1.5 }, { season: '2027' }, { used: 0 }, 'x']) {
      expect(unlocksLeft({ lockStatus: { unlocks: junk } }, '2027', 3)).toBe(0);
    }
  });

  it('reads the limit as the server does', () => {
    expect(unlockLimit(undefined)).toBe(3);
    expect(unlockLimit({ lineupUnlocksPerSeason: 5 })).toBe(5);
    expect(unlockLimit({ lineupUnlocksPerSeason: 0 })).toBe(0);
    for (const junk of [-1, 11, 2.5, '3', null]) expect(unlockLimit({ lineupUnlocksPerSeason: junk })).toBe(3);
    const server = fs.readFileSync(path.join(__dirname, '../../functions/src/locks/unlockRules.ts'), 'utf8');
    expect(Number(/UNLOCKS_PER_SEASON_DEFAULT = (\d+);/.exec(server)?.[1])).toBe(UNLOCKS_PER_SEASON_DEFAULT);
    expect(Number(/UNLOCKS_PER_SEASON_MAX = (\d+);/.exec(server)?.[1])).toBe(10);
    expect(/UNLOCK_CLOSE_LEAD_MS = 60 \* 60 \* 1000;/.test(server)).toBe(true);
    expect(UNLOCK_CLOSE_LEAD_MS).toBe(60 * 60 * 1000);
  });
});

describe('an unlocked lineup on screen (F-199)', () => {
  it('is open until the close, then locked again on the clock, before the server sweep', () => {
    expect(unlockOpenUntil(opened(), SAT)).toEqual(at('2027-03-14T14:00:00Z'));
    expect(rosterLocked(true, opened(), SAT)).toBe(false);
    expect(unlockOpenUntil(opened(), at('2027-03-14T14:00:00Z'))).toBeNull();
    expect(rosterLocked(true, opened(), at('2027-03-14T14:00:00Z'))).toBe(true);
    // a race start moved earlier closes it early; the stamp never extends it
    expect(unlockOpenUntil(opened({ aceLockTime: at('2027-03-14T14:30:00Z') }), at('2027-03-14T13:45:00Z'))).toBeNull();
    expect(unlockOpenUntil(opened({ unlockedUntil: at('2027-03-14T18:00:00Z') }), at('2027-03-14T14:30:00Z'))).toBeNull();
  });

  it('never overrides the server lock, and changes nothing for a team without an unlock', () => {
    expect(rosterLocked(false, opened({ canModify: false }), SAT)).toBe(true);
    expect(unlockOpenUntil({ ...opened(), isLocked: true }, SAT)).toBeNull();
    expect(rosterLocked(true, locked(), SAT)).toBe(true);
    expect(rosterLocked(true, { lockStatus: { canModify: true } }, SAT)).toBe(true);
    expect(rosterLocked(false, { lockStatus: { canModify: true } }, SAT)).toBe(false);
    expect(rosterLocked(false, null, SAT)).toBe(false);
    // last weekend's marker left on the team opens nothing this weekend
    expect(unlockOpenUntil(opened({ unlockedRaceId: 'elsewhere_2027' }), SAT)).toBeNull();
    for (const until of [undefined, null, 'soon', {}]) expect(unlockOpenUntil(opened({ unlockedUntil: until }), SAT)).toBeNull();
  });

  it('reads timestamps as they arrive from Firestore and from the persisted store', () => {
    const ms = Date.parse('2027-03-14T14:00:00Z');
    for (const until of [{ toMillis: () => ms }, { seconds: ms / 1000, nanoseconds: 0 }, '2027-03-14T14:00:00Z', ms]) {
      expect(unlockOpenUntil(opened({ unlockedUntil: until }), SAT)?.getTime()).toBe(ms);
    }
  });

  it('says so in the status line, and the confirmation states the cost', () => {
    const base = { isLocked: true, lockTime: at('2027-03-12T15:30:00Z'), qualifyingTime: at('2027-03-13T16:00:00Z'), raceStartTime: at(START), hasNextRace: true, now: SAT };
    expect(formatLockStatus({ ...base, unlockedUntil: at('2027-03-14T14:00:00Z') })).toBe('UNLOCKED · LOCKS IN 20H');
    expect(formatLockStatus({ ...base, unlockedUntil: null })).toBe('LOCKED · RACE IN 21H');
    expect(formatLockStatus({ ...base, unlockedUntil: at('2027-03-13T17:00:00Z') })).toBe('LOCKED · RACE IN 21H');
    expect(formatLockStatus({ ...base, serverLocked: true, unlockedUntil: at('2027-03-14T14:00:00Z') })).toBe('LOCKED · RACE IN 21H');
    const text = unlockConfirmText({ left: 3, limit: 3, closesAt: at('2027-03-14T14:00:00Z') }, 'Sun 2:00 PM');
    expect(text.body).toContain('until Sun 2:00 PM, one hour before the race');
    expect(text.body).toContain('uses 1 of your 3 unlocks for the season and leaves 2');
    expect(unlockConfirmText({ left: 1, limit: 3, closesAt: at(START) }, 'x').body).toContain('leaves none');
  });

  // F-202: the older My Team and Market screens
  it('the older screens follow the unlock, and say why a change is refused', () => {
    const src = (f: string) => fs.readFileSync(path.join(__dirname, '../../app/(tabs)', f), 'utf8');
    const myTeam = src('my-team/index.tsx');
    const market = src('market/index.tsx');
    // neither screen decides "may I change the lineup" from the calendar alone any more
    expect(myTeam).toContain('const canModify = !rosterLocked(lockoutInfo.isLocked, currentTeam, lockNow);');
    expect(market).not.toMatch(/if \(lockoutInfo\.isLocked\)/);
    expect(market.match(/teamLocked\(currentTeam\)/g)?.length).toBe(2);
    expect(market.match(/openTeams\(owning, userTeams, lockoutInfo\.isLocked, new Date\(\)\)/g)?.length).toBe(2);
    // a buy goes to the server through the store, never by editing the device's copy
    expect(market).not.toMatch(/setCurrentTeam|syncToFirebase/);
    expect(market).toContain('await useTeamStore.getState().addDriver(driver.id, contract,');
    expect(market).toContain('await useTeamStore.getState().setConstructor(item.id, contract,');
    expect(unlockedBannerText('Sun 2:00 PM')).toEqual({ title: 'Lineup unlocked until Sun 2:00 PM', hint: 'It locks again one hour before the race.' });
    expect(lockedAlertBody('Teams locked for Bahrain', 1)).toBe('Teams locked for Bahrain');
    expect(lockedAlertBody(null, 1)).toBe('Your team is locked right now.');
    expect(lockedAlertBody('Teams locked for Bahrain', 2)).toBe('That team is locked right now.');
  });

  it('selling offers only the teams that are open now', () => {
    const own = [{ teamId: 'a', teamName: 'A' }, { teamId: 'b', teamName: 'B' }, { teamId: 'c', teamName: 'C' }, { teamId: 'gone', teamName: 'G' }];
    const teams = [{ id: 'a', ...opened() }, { id: 'b', ...locked() }, { id: 'c', lockStatus: { canModify: true } }];
    // race weekend: only the team with an unlock open; a team the screen does not hold is locked with the calendar
    expect(openTeams(own, teams, true, SAT).map((t) => t.teamId)).toEqual(['a']);
    // calendar open: every team but the one the server still holds
    expect(openTeams(own, teams, false, SAT).map((t) => t.teamId)).toEqual(['a', 'c', 'gone']);
    // after the unlock's close the unlocked team is locked again with the rest
    expect(openTeams(own, teams, true, at(START))).toEqual([]);
  });
});
