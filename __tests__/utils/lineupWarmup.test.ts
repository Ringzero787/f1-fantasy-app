/**
 * F-183: the picker warms applyLineupSecure at most once every five minutes per app session, and a
 * save carries a short version/platform tag for the server's log line.
 */
import { LINEUP_WARMUP_THROTTLE_MS, lineupClientTag, shouldWarmLineup } from '../../src/utils/lineupWarmup';

describe('shouldWarmLineup', () => {
  it('warms the first time in a session', () => {
    expect(shouldWarmLineup(null, 1_000)).toBe(true);
  });

  it('not again within five minutes, then again after', () => {
    const t = 1_000_000;
    expect(shouldWarmLineup(t, t + 1)).toBe(false);
    expect(shouldWarmLineup(t, t + LINEUP_WARMUP_THROTTLE_MS - 1)).toBe(false);
    expect(shouldWarmLineup(t, t + LINEUP_WARMUP_THROTTLE_MS)).toBe(true);
    expect(LINEUP_WARMUP_THROTTLE_MS).toBe(5 * 60 * 1000);
  });
});

describe('lineupClientTag', () => {
  it('passes a normal version and platform through', () => {
    expect(lineupClientTag('2.10.1', 'ios')).toEqual({ version: '2.10.1', platform: 'ios' });
  });

  it('says unknown when either is missing', () => {
    expect(lineupClientTag(undefined, null)).toEqual({ version: 'unknown', platform: 'unknown' });
    expect(lineupClientTag('', '')).toEqual({ version: 'unknown', platform: 'unknown' });
  });

  it('cuts long strings to what the server accepts', () => {
    const tag = lineupClientTag('9'.repeat(50), 'a'.repeat(30));
    expect(tag.version).toHaveLength(32);
    expect(tag.platform).toHaveLength(16);
  });
});
