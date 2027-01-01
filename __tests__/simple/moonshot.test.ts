import {
  undercutGlyph, UNDERCUT_GLYPH, bandLabel,
  MOONSHOT_COPY, FORBIDDEN_TERMS, callOpen, callSummary, callableMessage, chancePct, copyText, liveState, moonshotAvailability, moonshotColumn, multiplierLabel,
  outcomeLine, parseMoonshotConfig, predictionLabel, predictionSentence, quoteFresh, sameTerms, settledLine, signed, stakeOptions, statusLabel, toCall, usesForbiddenTerm, type MoonshotCall,
  activityLine, declarationLine, latestPositions, liveChip, raceWindow, sessionForRace, toLiveDoc, toMenu, safeLabel, chasedMultiplier, toChaser,
  tokenSpent, tokensLeftOf, counterLines,
} from '../../src/simple/grid/moonshot';
import { rankStandings } from '../../src/simple/grid/standings';
import { raceResultRows } from '../../src/simple/grid/raceLeaderboard';

const call = (over: Partial<MoonshotCall> = {}): MoonshotCall => ({
  id: 'm1', teamId: 'tA', raceId: 'austin_2026', roundNumber: 19, driverId: 'hadjar', predictionType: 'PODIUM', predictionTarget: null, stakeCurrency: 'POINTS', stakeAmount: 200,
  modelProbability: 0.11, rewardBand: 'MOONSHOT', multiplier: 5, potentialReward: 1000, ownsDriver: false, status: 'CONFIRMED', lockAtMs: 2_000, result: null, officialDriverFinish: null, adjustmentAmount: null, ...over,
});

describe('config and availability', () => {
  it('is off without a block, locked before the unlock round, open from it', () => {
    expect(moonshotAvailability(parseMoonshotConfig(undefined), 19)).toBe('off');
    const cfg = parseMoonshotConfig({ enabled: true, unlockRound: 13 });
    expect(moonshotAvailability(cfg, 12)).toBe('locked');
    expect(moonshotAvailability(cfg, 13)).toBe('open');
    expect(moonshotAvailability(cfg, null)).toBe('locked');
  });
  it('mirrors the server defaults and drops bad values', () => {
    const cfg = parseMoonshotConfig({ enabled: true, tokensPerTeam: 'three', pointsStakeLevels: [25, 50], predictionTypesEnabled: ['WIN', 'nonsense'], copy: { callTitle: 'TAKE THE SHOT', bad: 1 } });
    expect(cfg.tokensPerTeam).toBe(3);
    expect(cfg.pointsStakeLevels).toEqual([25, 50]);
    expect(cfg.predictionTypesEnabled).toEqual(['WIN']);
    expect(cfg.copy).toEqual({ callTitle: 'TAKE THE SHOT' });
    expect([cfg.liveTiming, cfg.maxMultiplier]).toEqual([false, 8]);   // live timing is off until switched on; the cap is the pricing block's
    expect(parseMoonshotConfig({ liveTiming: true, pricing: { maxMultiplier: 6 } }).maxMultiplier).toBe(6);
    expect(copyText(cfg, 'callTitle')).toBe('TAKE THE SHOT');   // the server's words win
    expect(copyText(cfg, 'tokensLeft', { n: 2, s: 'S' })).toBe('YOU HAVE 2 UNDERCUTS');
    // an override that uses a forbidden word is ignored in favour of the default
    expect(copyText(parseMoonshotConfig({ copy: { callTitle: 'PLACE YOUR BET' } }), 'callTitle')).toBe('CALL AN UNDERCUT');
  });
});

describe('the words', () => {
  it('no default copy uses a forbidden word', () => {
    for (const [key, text] of Object.entries(MOONSHOT_COPY)) expect({ key, term: usesForbiddenTerm(text) }).toEqual({ key, term: null });
  });
  it('the check catches the forbidden words whole, not inside other words', () => {
    expect(usesForbiddenTerm('Place your bet')).toBe('bet');
    expect(usesForbiddenTerm('The odds are long')).toBe('odds');
    expect(usesForbiddenTerm('Alphabet soup is better')).toBeNull();
    expect(FORBIDDEN_TERMS).toContain('sportsbook');
  });
  it('the formatted lines stay inside the vocabulary too', () => {
    const lines = [callSummary(call(), 'Hadjar'), settledLine(call({ result: 'HIT', officialDriverFinish: 3, adjustmentAmount: 1000, status: 'HIT' }), 'Hadjar'), outcomeLine(200, 1000), predictionSentence('TOP_5', 'Hadjar')];
    for (const l of lines) expect(usesForbiddenTerm(l)).toBeNull();
  });
});

describe('formatting', () => {
  it('labels, chances, multipliers and signed numbers', () => {
    expect(predictionLabel('TOP_5')).toBe('TOP 5');
    expect(predictionLabel('EXACT_FINISH', 7)).toBe('FINISH P7');
    expect(chancePct(0.1149)).toBe('11%');
    expect(multiplierLabel(5)).toBe('5×'); expect(multiplierLabel(1.25)).toBe('1.25×'); expect(multiplierLabel(0.5)).toBe('0.5×');
    expect(signed(1000)).toBe('+1,000'); expect(signed(-200)).toBe('−200'); expect(signed(0)).toBe('0');
    expect(outcomeLine(200, 1000)).toBe('HIT +1,000 · MISS −200');
  });
  it('the design’s summary line and the settled line', () => {
    expect(callSummary(call(), 'Hadjar')).toBe('HADJAR — PODIUM · 200 POINTS AT RISK · 5× · HIT +1,000 · MISS −200');
    expect(settledLine(call({ result: 'HIT', officialDriverFinish: 3, adjustmentAmount: 1000 }), 'Hadjar')).toBe('UNDERCUT HIT · HADJAR — PODIUM · Finished P3 · POINTS +1,000');
    expect(settledLine(call({ result: 'MISSED', officialDriverFinish: 4, adjustmentAmount: -200 }), 'Hadjar')).toBe('UNDERCUT MISSED · HADJAR — PODIUM · Finished P4 · POINTS −200');
    expect(settledLine(call({ result: 'VOID', adjustmentAmount: 0 }), 'Hadjar')).toBe('UNDERCUT VOID · TOKEN RETURNED · HADJAR — PODIUM · Not classified');
  });
  it('three stakes get the three labels; more get none', () => {
    expect(stakeOptions([50, 100, 200]).map((s) => s.label)).toEqual(['CAUTIOUS', 'BOLD', 'ALL-IN']);
    expect(stakeOptions([25, 50, 100, 200]).every((s) => s.label === '')).toBe(true);
  });
});

describe('time', () => {
  it('a quote is fresh until its expiry; a call is open until its lock', () => {
    expect(quoteFresh({ expiresAt: 2_000 }, 1_000)).toBe(true);
    expect(quoteFresh({ expiresAt: 2_000 }, 2_000)).toBe(false);
    expect(quoteFresh(null, 0)).toBe(false);
    expect(callOpen(call(), 1_000)).toBe(true);
    expect(callOpen(call(), 2_000)).toBe(false);
    expect(callOpen(call({ status: 'LOCKED' }), 1_000)).toBe(false);
    expect(callOpen(call({ lockAtMs: null }), 1_000)).toBe(true);   // no lock known: the server decides
  });
});

describe('the counter (F-126)', () => {
  it('a token is spent when its call locks, not when it is made; cancelled and void gave theirs back', () => {
    expect(tokenSpent(call(), 1_000)).toBe(false);                               // open: still cancellable, in play
    expect(tokenSpent(call(), 2_000)).toBe(true);                                // the lock has passed
    expect(tokenSpent(call({ status: 'LOCKED' }), 1_000)).toBe(true);
    expect(tokenSpent(call({ status: 'HIT', result: 'HIT' }), 1_000)).toBe(true);
    expect(tokenSpent(call({ status: 'MISSED', result: 'MISSED' }), 1_000)).toBe(true);
    expect(tokenSpent(call({ status: 'CANCELLED' }), 9_000)).toBe(false);
    expect(tokenSpent(call({ status: 'VOID', result: 'VOID' }), 9_000)).toBe(false);
    expect(tokenSpent(call({ lockAtMs: null }), 9_000)).toBe(false);             // no lock known: the server decides, so not counted yet
  });
  it('3/3 → 2/3 → 1/3 as the weekends lock, never below zero', () => {
    const season = [call({ id: 'a', raceId: 'r17', lockAtMs: 1_000 }), call({ id: 'b', raceId: 'r18', lockAtMs: 2_000 }), call({ id: 'c', raceId: 'r19', lockAtMs: 3_000 })];
    expect(tokensLeftOf(3, season, 500)).toBe(3);
    expect(tokensLeftOf(3, season, 1_000)).toBe(2);
    expect(tokensLeftOf(3, season, 2_500)).toBe(1);
    expect(tokensLeftOf(3, season, 3_000)).toBe(0);
    expect(tokensLeftOf(3, [...season, call({ id: 'd', raceId: 'r20', lockAtMs: 3_500 })], 9_000)).toBe(0);
    expect(tokensLeftOf(3, [], 0)).toBe(3);
  });
  it('the Team screen line: in play before lock, "one used" right after it, silent otherwise, and the season-out line at zero', () => {
    const open = call({ lockAtMs: 2_000 });
    expect(counterLines(null, 3, [open], open, 1_000)).toEqual({ main: 'UNDERCUTS 3/3', note: 'ONE IN PLAY · COUNTS WHEN SELECTIONS LOCK' });
    expect(counterLines(null, 3, [open], open, 2_000)).toEqual({ main: 'UNDERCUTS 2/3', note: 'ONE USED THIS WEEKEND' });
    const settled = call({ status: 'HIT', result: 'HIT' });
    expect(counterLines(null, 3, [settled], settled, 9_000)).toEqual({ main: 'UNDERCUTS 2/3', note: null });
    expect(counterLines(null, 3, [settled], null, 9_000)).toEqual({ main: 'UNDERCUTS 2/3', note: null });
    expect(counterLines(null, 3, [], null, 0)).toEqual({ main: 'UNDERCUTS 3/3', note: null });
    const three = [call({ id: 'a', raceId: 'r17', status: 'HIT', result: 'HIT' }), call({ id: 'b', raceId: 'r18', status: 'MISSED', result: 'MISSED' }), call({ id: 'c', raceId: 'r19', status: 'HIT', result: 'HIT' })];
    expect(counterLines(null, 3, three, null, 9_000)).toEqual({ main: 'UNDERCUTS 0/3', note: 'NO UNDERCUTS LEFT THIS SEASON' });
    // a void gives the token back, so it is not the one used this weekend
    const voided = call({ status: 'VOID', result: 'VOID' });
    expect(counterLines(null, 3, [voided], voided, 9_000)).toEqual({ main: 'UNDERCUTS 3/3', note: null });
    // precedence: the weekend's own "one used" beats the season-out line while the call is unsettled; a cancelled current call is no call
    const lastLocked = call({ id: 'c', raceId: 'r19', lockAtMs: 1_000 });
    const twoDone = [call({ id: 'a', raceId: 'r17', status: 'HIT', result: 'HIT' }), call({ id: 'b', raceId: 'r18', status: 'MISSED', result: 'MISSED' })];
    expect(counterLines(null, 3, [...twoDone, lastLocked], lastLocked, 2_000)).toEqual({ main: 'UNDERCUTS 0/3', note: 'ONE USED THIS WEEKEND' });
    const cancelled = call({ status: 'CANCELLED' });
    expect(counterLines(null, 3, [cancelled], cancelled, 9_000)).toEqual({ main: 'UNDERCUTS 3/3', note: null });
    // the server's words win here too
    expect(counterLines(parseMoonshotConfig({ copy: { counter: 'SHOTS {left} OF {total}' } }), 3, [], null, 0).main).toBe('SHOTS 3 OF 3');
    for (const l of [counterLines(null, 3, [open], open, 1_000), counterLines(null, 3, [open], open, 2_000)]) expect(usesForbiddenTerm(`${l.main} ${l.note}`)).toBeNull();
  });
});

describe('race-day state', () => {
  it('IN inside the prediction, CLOSE one place outside, OUT beyond, PENDING without a position', () => {
    const podium = call();
    expect(liveState(podium, 3)).toBe('IN'); expect(liveState(podium, 4)).toBe('CLOSE'); expect(liveState(podium, 5)).toBe('OUT'); expect(liveState(podium, null)).toBe('PENDING');
    expect(liveState(call({ predictionType: 'WIN' }), 2)).toBe('CLOSE');
    expect(liveState(call({ predictionType: 'TOP_5' }), 6)).toBe('CLOSE');
    const exact = call({ predictionType: 'EXACT_FINISH', predictionTarget: 7 });
    expect(liveState(exact, 7)).toBe('IN'); expect(liveState(exact, 6)).toBe('CLOSE'); expect(liveState(exact, 9)).toBe('OUT');
  });
});

describe('the wire', () => {
  it('a moonshots document becomes a call whatever the date shape; missing numbers read as 0', () => {
    const base = { teamId: 'tA', raceId: 'r', driverId: 'hadjar', predictionType: 'WIN', stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 5, potentialReward: 500, status: 'CONFIRMED' };
    expect(toCall('m', { ...base, lockAt: { toMillis: () => 5_000 } }).lockAtMs).toBe(5_000);          // a Firestore Timestamp
    expect(toCall('m', { ...base, lockAt: { _seconds: 7, _nanoseconds: 0 } }).lockAtMs).toBe(7_000);  // through onCall's JSON
    expect(toCall('m', { ...base, lockAtMs: 9_000 }).lockAtMs).toBe(9_000);
    const c = toCall('m', { teamId: 'tA', predictionType: 'PODIUM', status: 'HIT', result: 'HIT', officialDriverFinish: 2, adjustmentAmount: 500 });
    expect([c.stakeAmount, c.modelProbability, c.lockAtMs, c.result, c.stakeCurrency, c.teamId]).toEqual([0, 0, null, 'HIT', 'POINTS', 'tA']);
    expect(toCall('m', { ...base, result: 'nonsense' }).result).toBeNull();
  });
  it('server refusals are shown as written; transport trouble gets a plain sentence', () => {
    expect(callableMessage({ code: 'functions/failed-precondition', message: 'Selections are locked for this race.' })).toBe('Selections are locked for this race.');
    expect(callableMessage({ code: 'functions/unavailable', message: 'INTERNAL' })).toBe('The server is not answering right now. Try again in a moment.');
    expect(callableMessage({ code: 'functions/internal', message: 'INTERNAL' })).toMatch(/not answering/);
    expect(callableMessage({ code: 'functions/unauthenticated' })).toMatch(/Sign in again/);
    expect(callableMessage(new Error(''))).toBe('Something went wrong. Try again.');
  });
  it('statuses read as the player\u2019s words, and a re-fetched quote with new numbers is not the same terms', () => {
    expect(statusLabel('CONFIRMED')).toBe('TAP TO VIEW'); expect(statusLabel('LOCKED')).toBe('LOCKED'); expect(statusLabel('VOID')).toBe('VOID');
    const q = { multiplier: 5, potentialReward: 500, rewardBand: 'MOONSHOT' };
    expect(sameTerms(q, { ...q })).toBe(true);
    expect(sameTerms(q, { ...q, multiplier: 2.5, potentialReward: 250 })).toBe(false);
  });
});

describe('standings column', () => {
  it('shows the Moonshot share in the season table only, and never a zero', () => {
    expect(moonshotColumn(500)).toBe('+500'); expect(moonshotColumn(-100)).toBe('−100'); expect(moonshotColumn(0)).toBeNull(); expect(moonshotColumn(undefined)).toBeNull();
    const members = [
      { userId: 'a', displayName: 'A', totalPoints: 1500, lastRacePoints: 100, moonshotPoints: 500 },
      { userId: 'b', displayName: 'B', totalPoints: 1400, lastRacePoints: 120 },
    ];
    expect(rankStandings(members, 'season', 'a').map((r) => [r.rank, r.moonshot])).toEqual([[1, '+500'], [2, null]]);
    expect(rankStandings(members, 'last', 'a').map((r) => r.moonshot)).toEqual([null, null]);
  });
  it('a race leaderboard carries the weekend’s Moonshot beside race points, ranked on race points', () => {
    const rows = raceResultRows({ raceId: 'r', entries: [{ userId: 'a', points: 187, rank: 2, racePoints: 187, moonshotPoints: 500, raceTotal: 687 }, { userId: 'b', points: 190, rank: 1 }], winners: ['b'] }, 'a');
    expect(rows.map((r) => [r.rank, r.shown, r.moonshot, r.isLeader])).toEqual([[2, '+187', '+500', false], [1, '+190', null, true]]);
  });
});

describe('the league and the race weekend', () => {
  it('the declaration and the history lines read as the design wrote them, in the vocabulary', () => {
    const d = declarationLine(call(), 'Hadjar', 'Nathan');
    expect(d).toBe('🛞 NATHAN CALLED AN UNDERCUT · HADJAR — PODIUM · 200 POINTS AT RISK · MODEL CHANCE 11% · REWARD 5× · HIT +1,000');
    const hit = activityLine({ id: 'a', type: 'MOONSHOT_HIT', userId: 'u', driverId: 'hadjar', predictionType: 'PODIUM', predictionTarget: null, officialDriverFinish: 3, stakeCurrency: 'POINTS', stakeAmount: 200, multiplier: 5, modelProbability: 0.11, adjustmentAmount: 1000, raceId: 'r', roundNumber: 19, createdAtMs: null }, 'Hadjar', 'Nathan');
    expect(hit).toBe('🔥 UNDERCUT HIT · Nathan called Hadjar Podium. Hadjar finished P3. +1,000 Points');
    const miss = activityLine({ id: 'b', type: 'MOONSHOT_MISSED', userId: 'u', driverId: 'norris', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 2, stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 2.5, modelProbability: 0.22, adjustmentAmount: -100, raceId: 'r', roundNumber: 19, createdAtMs: null }, 'Norris', 'Mike');
    expect(miss).toBe('💥 UNDERCUT MISSED · Mike called Norris Win. Norris finished P2. \u2212100 Points');
    const voided = activityLine({ id: 'c', type: 'MOONSHOT_VOID', userId: 'u', driverId: 'norris', predictionType: 'TOP_5', predictionTarget: null, officialDriverFinish: null, stakeCurrency: 'CASH', stakeAmount: 50, multiplier: 0.5, modelProbability: 0.8, adjustmentAmount: 0, raceId: 'r', roundNumber: 19, createdAtMs: null }, 'Norris', 'Sam');
    expect(voided).toBe('↩ UNDERCUT VOID · TOKEN RETURNED · Sam called Norris Top 5. Norris was not classified.');
    for (const l of [d, hit, miss, voided]) expect(usesForbiddenTerm(l)).toBeNull();
    expect(activityLine({ id: 'x', type: 'MOONSHOT_SOMETHING_NEW', userId: 'u', driverId: 'norris', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 1, stakeCurrency: 'POINTS', stakeAmount: 50, multiplier: 5, modelProbability: 0.1, adjustmentAmount: 250, raceId: 'r', roundNumber: 20, createdAtMs: null }, 'Norris', 'Sam')).toMatch(/^🛞 UNDERCUT · Sam called Norris Win\./);
  });
  it('the race window opens at the start and closes three hours after, or on completion', () => {
    const start = Date.UTC(2026, 9, 11, 12, 0, 0);
    const race = { status: 'upcoming', schedule: { race: new Date(start) } };
    expect(raceWindow(race, start - 31 * 60 * 1000)).toBe('before');
    expect(raceWindow(race, start)).toBe('live');
    expect(raceWindow(race, start + 3 * 60 * 60 * 1000)).toBe('live');
    expect(raceWindow(race, start + 3 * 60 * 60 * 1000 + 1)).toBe('after');
    expect(raceWindow({ ...race, status: 'in_progress' }, start - 1)).toBe('live');     // half an hour before the start the window opens
    expect(raceWindow(race, start - 29 * 60 * 1000)).toBe('live');
    expect(raceWindow({ ...race, status: 'in_progress' }, start - 31 * 60 * 1000)).toBe('before');   // Friday's lock sets in_progress; that alone never opens it
    expect(raceWindow({ ...race, status: 'completed' }, start + 1)).toBe('after');
    expect(raceWindow({ ...race, status: 'cancelled' }, start + 1)).toBe('after');
    expect(raceWindow({ ...race, status: 'in_progress' }, start + 5 * 60 * 60 * 1000)).toBe('live');       // the server still says it is on
    expect(raceWindow({ ...race, status: 'in_progress' }, start + 6 * 60 * 60 * 1000 + 1)).toBe('after');  // but not forever
    expect(raceWindow(null, start)).toBe('before');
  });
  it('the latest position per car wins; the race session is the one on the race day', () => {
    const rows = [
      { driver_number: 6, position: 5, date: '2026-10-11T12:05:00Z' }, { driver_number: 6, position: 4, date: '2026-10-11T12:40:00Z' }, { driver_number: 6, position: 6, date: '2026-10-11T12:20:00Z' },
      { driver_number: 1, position: 1, date: '2026-10-11T12:40:00Z' },
    ];
    expect([...latestPositions(rows)]).toEqual([[6, 4], [1, 1]]);
    expect([...latestPositions([{ driver_number: 6, position: 9, date: 'garbage' }, { driver_number: 6, position: 2, date: '2026-10-11T12:40:00Z' }])]).toEqual([[6, 2]]);   // a row without a time is never "latest"
    const sessions = [
      { session_key: 1, session_name: 'Race', date_start: '2026-10-04T13:00:00+00:00' },
      { session_key: 9, session_name: 'Sprint', date_start: '2026-10-10T07:00:00+00:00' },
      { session_key: 2, session_name: 'Race', date_start: '2026-10-11T20:00:00+08:00' },   // 12:00 UTC: the offset is honoured
    ];
    expect(sessionForRace(sessions, new Date(Date.UTC(2026, 9, 11, 12)))?.session_key).toBe(2);
    expect(sessionForRace(sessions, new Date(Date.UTC(2026, 9, 10, 7)))).toBeNull();   // a sprint is not the race
    expect(sessionForRace(sessions, null)).toBeNull();
    expect(liveChip('CLOSE')).toBe('ONE POSITION AWAY'); expect(liveChip('PENDING')).toBe('PENDING');
  });
});

describe('the live document', () => {
  it('keeps only usable positions and reads the stamp', () => {
    const d = toLiveDoc({ raceId: 'r', sessionKey: 2, byDriver: { hadjar: 4, norris: 1, bad: 'x', zero: 0 }, at: { toMillis: () => 5_000 } });
    expect(d).toEqual({ raceId: 'r', sessionKey: 2, byDriver: { hadjar: 4, norris: 1 }, atMs: 5_000, running: null });   // a document from before F-129 has no running score
    expect(toLiveDoc(undefined)).toBeNull();
    expect(toLiveDoc({})?.byDriver).toEqual({});
    // F-129: the running score keeps negatives (places lost) and drops anything that is not a finite number
    const r = toLiveDoc({ raceId: 'r', running: { drivers: { hadjar: -3, norris: 69, bad: 'x', nan: NaN }, constructors: { mclaren: 125 } } })?.running;
    expect(r).toEqual({ drivers: { hadjar: -3, norris: 69 }, constructors: { mclaren: 125 } });
    expect(toLiveDoc({ raceId: 'r', running: 'soon' })?.running).toBeNull();
  });
});

describe('the menu on the wire', () => {
  it('a partial or odd answer becomes a menu that cannot throw in a render, and server labels keep the vocabulary', () => {
    const m = toMenu({ availability: 'open', tokensLeft: 2, predictions: [{ type: 'WIN', probability: 0.16, band: 'MOONSHOT', multiplier: 5 }, { type: 'nonsense' }, { type: 'PODIUM', probability: 0.43, band: 'Best odds', multiplier: 1.25 }], stakes: { POINTS: [50, 'x', 200] }, balances: { POINTS: 1284 }, current: { id: 'm1', teamId: 'tA', predictionType: 'WIN', status: 'CONFIRMED' } });
    expect(m.predictions.map((p) => [p.type, p.band])).toEqual([['WIN', 'MOONSHOT'], ['PODIUM', 'REWARD']]);   // a label with a forbidden word is replaced
    expect(m.stakes).toEqual({ POINTS: [50, 200], CASH: [] }); expect(m.balances).toEqual({ POINTS: 1284, CASH: 0 });
    expect(m.current?.id).toBe('m1'); expect(m.model).toBeNull(); expect(m.maxMultiplier).toBe(8);
    expect(toMenu({}).availability).toBe('off');
    expect(safeLabel('LONGSHOT')).toBe('LONGSHOT'); expect(safeLabel('house pick', 'REWARD')).toBe('REWARD');
  });
});

describe('the Undercut glyph', () => {
  it('is the tyre where the system draws it, and 💨 on Android 12L and older and iOS before 15.4', () => {
    expect(undercutGlyph('android', 30)).toBe('💨');
    expect(undercutGlyph('android', 32)).toBe('💨');
    expect(undercutGlyph('android', 33)).toBe('🛞');
    expect(undercutGlyph('ios', '15.0')).toBe('💨');
    expect(undercutGlyph('ios', '15.4')).toBe('🛞');
    expect(undercutGlyph('ios', '17')).toBe('🛞');
    expect(undercutGlyph('web', undefined)).toBe('🛞');
    expect(UNDERCUT_GLYPH).toBe('🛞');   // the node test runner has no react-native Platform
  });
});

describe('bandLabel (F-190)', () => {
  it('shows the old MOONSHOT tier as FULL SEND and leaves the others alone', () => {
    expect(bandLabel('MOONSHOT')).toBe('FULL SEND');
    expect(bandLabel('FULL SEND')).toBe('FULL SEND');
    expect(bandLabel('LONGSHOT')).toBe('LONGSHOT');
  });
});

describe('sameTerms across the tier rename (F-190)', () => {
  it('treats a stored MOONSHOT tier and a new FULL SEND quote as the same terms', () => {
    expect(sameTerms({ multiplier: 5, potentialReward: 500, rewardBand: 'MOONSHOT' }, { multiplier: 5, potentialReward: 500, rewardBand: 'FULL SEND' })).toBe(true);
    expect(sameTerms({ multiplier: 5, potentialReward: 500, rewardBand: 'MOONSHOT' }, { multiplier: 5, potentialReward: 500, rewardBand: 'EXTREME' })).toBe(false);
  });
});

describe('the chaser boost (F-219)', () => {
  it('reads what the server sends and drops anything else', () => {
    expect(toMenu({ chaser: { boost: 1.5, behind: 150 } }).chaser).toEqual({ boost: 1.5, behind: 150 });
    expect(toMenu({}).chaser).toBeNull();
    for (const v of [null, 2, {}, { boost: 1, behind: 9 }, { boost: '2', behind: 9 }, { boost: 2 }, { boost: Infinity, behind: 1 }]) expect(toChaser(v)).toBeNull();
  });
  it('lifts points calls only', () => {
    expect(chasedMultiplier(3.1, 'POINTS', { boost: 1.5, behind: 150 })).toBe(4.65);
    expect(chasedMultiplier(3.1, 'CASH', { boost: 1.5, behind: 150 })).toBe(3.1);
    expect(chasedMultiplier(3.1, 'POINTS', null)).toBe(3.1);
  });
  it('says it in words with no term the design keeps out', () => {
    const t = copyText({ copy: {} }, 'chaserBody', { behind: '150', boost: '1.5×' });
    expect(t).toContain('150 points behind'); expect(t).toContain('1.5×'); expect(t).not.toContain('{');
  });
});
