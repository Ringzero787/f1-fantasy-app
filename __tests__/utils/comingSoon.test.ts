// F-207: who sees the "coming soon" screen, and that the op script writes a switch the app reads.
import * as fs from 'fs';
import * as path from 'path';
import { comingSoonOn, comingSoonPass, comingSoonVisible, COMING_SOON_PASS_REASONS } from '../../src/utils/comingSoon';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { run, desiredProblem, DESIRED } = require('../../functions/scripts/setComingSoon.js');

const ROOT = path.join(__dirname, '..', '..');
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8');
const player = { block: { enabled: true }, isAuthenticated: true, isDemoMode: false, isAdmin: false, testAccount: undefined as unknown };

describe('the switch', () => {
  it('is on only for a literal enabled: true', () => {
    expect(comingSoonOn({ enabled: true })).toBe(true);
    for (const off of [undefined, null, {}, { enabled: false }, { enabled: 'true' }, { enabled: 1 }, true, 'on', [true], [{ enabled: true }]]) {
      expect(comingSoonOn(off)).toBe(false);
    }
  });
});

describe('who gets past', () => {
  it('a demo account does, by the server mark', () => {
    expect(comingSoonPass({ reason: 'demo', markedAt: 1, by: 'F-197' })).toBe(true);
    expect(COMING_SOON_PASS_REASONS).toEqual(['demo']);
  });

  it('a store tester, the owner test mark, a bare true and an unmarked account do not', () => {
    for (const mark of [{ reason: 'tester-farm' }, { reason: 'test-lab' }, { reason: 'store-reviewer' }, { reason: 'owner-charter-test' }, { reason: 7 }, {}, true, 'demo', null, undefined]) {
      expect(comingSoonPass(mark)).toBe(false);
    }
  });
});

describe('the screen', () => {
  it('shows to a signed-in player while the switch is on', () => {
    expect(comingSoonVisible(player)).toBe(true);
    expect(comingSoonVisible({ ...player, testAccount: { reason: 'tester-farm' } })).toBe(true);
  });

  it('does not show to an admin or a demo account', () => {
    expect(comingSoonVisible({ ...player, isAdmin: true })).toBe(false);
    expect(comingSoonVisible({ ...player, testAccount: { reason: 'demo' } })).toBe(false);
  });

  it('does not show signed out, or in the local demo of a dev build', () => {
    expect(comingSoonVisible({ ...player, isAuthenticated: false })).toBe(false);
    expect(comingSoonVisible({ ...player, isDemoMode: true })).toBe(false);
  });

  it('fails open: no block, a malformed block or enabled: false shows nothing to anybody', () => {
    for (const block of [undefined, null, {}, { enabled: false }, { enabled: 'yes' }, 'on']) {
      expect(comingSoonVisible({ ...player, block })).toBe(false);
    }
  });
});

describe('wiring', () => {
  it('the gate is mounted in the root layout and reads the rules from the util', () => {
    expect(read('app/_layout.tsx')).toMatch(/<ComingSoonGate \/>/);
    const gate = read('src/components/ComingSoonGate.tsx');
    expect(gate).toMatch(/comingSoonVisible\(\{ block, isAuthenticated, isDemoMode, isAdmin, testAccount \}\)/);
    expect(gate).toMatch(/s\.appConfig\.comingSoon/);
    // a covering view, not a second Modal beside the version gate's
    expect(gate).not.toMatch(/<Modal/);
    expect(gate).toMatch(/StyleSheet\.absoluteFill/);
    // a sign-out the server refused still ends the session on the device
    expect(gate).toMatch(/catch \{[^}]*setUser\(null\)/s);
    // and it asks the server again while it is up
    expect(gate).toMatch(/setInterval\(\(\) => \{ void useRemoteConfigStore\.getState\(\)\.initialize\(\); \}, COMING_SOON_RECHECK_MS\)/);
  });

  it('a restored session keeps its admin flag until the claim check answers', () => {
    const store = read('src/store/auth.store.ts');
    expect(store).toMatch(/isAdmin: sameAccount \? get\(\)\.isAdmin : false/);
    expect(store).toMatch(/const sameAccount = !!user && get\(\)\.user\?\.id === user\.id;/);
  });

  it('every language has the five strings, and none is left in English by mistake', () => {
    const en = JSON.parse(read('src/i18n/locales/en.json')).comingSoon;
    expect(Object.keys(en).sort()).toEqual(['body', 'caption', 'signOut', 'signingOut', 'title']);
    for (const lang of ['de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'zh']) {
      const block = JSON.parse(read(`src/i18n/locales/${lang}.json`)).comingSoon;
      expect(Object.keys(block).sort()).toEqual(Object.keys(en).sort());
      for (const k of ['body', 'title', 'caption', 'signOut', 'signingOut']) {
        expect(typeof block[k]).toBe('string');
        expect(block[k].length).toBeGreaterThan(0);
        expect(block[k]).not.toBe(en[k]);
      }
    }
  });

  it('the copy keeps to the rules: no watchlist marks, no betting words, no date it could miss', () => {
    for (const lang of ['en', 'de', 'es', 'fr', 'it', 'ja', 'nl', 'pl', 'pt', 'zh']) {
      const text = Object.values(JSON.parse(read(`src/i18n/locales/${lang}.json`)).comingSoon).join(' ');
      expect(text).not.toMatch(/\b(F1|Formula|FIA|Grand Prix|Gran Premio|Grande Prêmio|bet|wager|odds|parlay|sportsbook|Moonshot)\b/i);
      expect(text).not.toMatch(/\d/);
    }
  });
});

describe('setComingSoon.js', () => {
  const fakeDb = (data: Record<string, unknown> | undefined) => {
    const writes: unknown[] = [];
    return {
      writes,
      db: { doc: (p: string) => ({ get: async () => ({ data: () => data }), update: async (v: unknown) => { writes.push([p, v]); } }) },
    };
  };
  const quiet = async (fn: () => Promise<unknown>) => {
    const log = jest.spyOn(console, 'log').mockImplementation(() => {});
    try { return await fn(); } finally { log.mockRestore(); }
  };

  it('DESIRED is a switch the app reads', () => {
    expect(desiredProblem(DESIRED)).toBeNull();
    expect(comingSoonOn(DESIRED)).toBe(DESIRED.enabled);
  });

  it('refuses anything but { enabled: boolean }', () => {
    for (const bad of [null, [], {}, { enabled: 'true' }, { enabled: true, until: 'x' }, { enable: true }]) expect(desiredProblem(bad)).not.toBeNull();
    expect(desiredProblem({ enabled: false })).toBeNull();
  });

  it('a dry run writes nothing; an apply writes only the comingSoon key', async () => {
    const dry = fakeDb({ minVersion: '2.9.0', notice: { id: 'n' } });
    expect(await quiet(() => run(false, { db: dry.db, admin: {}, desired: { enabled: true } }))).toBe(false);
    expect(dry.writes).toEqual([]);
    const live = fakeDb({ minVersion: '2.9.0', notice: { id: 'n' } });
    expect(await quiet(() => run(true, { db: live.db, admin: {}, desired: { enabled: true } }))).toBe(true);
    expect(live.writes).toEqual([['config/app', { comingSoon: { enabled: true } }]]);
  });

  it('writes nothing when it is already as desired, and rewrites a block carrying anything extra', async () => {
    const same = fakeDb({ comingSoon: { enabled: true } });
    expect(await quiet(() => run(true, { db: same.db, admin: {}, desired: { enabled: true } }))).toBe(false);
    expect(same.writes).toEqual([]);
    const extra = fakeDb({ comingSoon: { enabled: true, stray: 1 } });
    expect(await quiet(() => run(true, { db: extra.db, admin: {}, desired: { enabled: true } }))).toBe(true);
    const off = fakeDb({ comingSoon: { enabled: true } });
    expect(await quiet(() => run(true, { db: off.db, admin: {}, desired: { enabled: false } }))).toBe(true);
    expect(off.writes).toEqual([['config/app', { comingSoon: { enabled: false } }]]);
  });
});
