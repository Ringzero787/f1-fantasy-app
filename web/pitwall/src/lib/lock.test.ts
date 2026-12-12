import { describe, expect, it } from 'vitest';
import { countdown, lockTime, nextSession, asOfLabel, isStale, seasonFinal } from './lock';
import { pageFor, pathFor, isHandoffPath, PAGES } from './router';

describe('lock countdown', () => {
  const fp3 = new Date('2026-09-26T08:30:00Z'), sq = new Date('2026-09-25T12:30:00Z'), q = new Date('2026-09-26T12:00:00Z');
  // F-103: qualifying, not FP3. This asserted FP3 until the ace line needed a lineup lock to
  // measure against and turned up that the server had always locked at qualifying — the portal
  // was showing a deadline three and a half hours before anything actually locked. FP3 scores
  // nothing, which is why it was never the right session.
  it('locks at qualifying, or at sprint qualifying on a sprint weekend', () => {
    expect(lockTime({ fp3, qualifying: q }, false)).toBe(q);
    expect(lockTime({ fp3, sprintQualifying: sq, qualifying: q }, true)).toBe(sq);
    expect(lockTime({ qualifying: q }, false)).toBe(q);
    // a sprint weekend whose sprint qualifying has not synced yet still has a deadline
    expect(lockTime({ fp3, qualifying: q }, true)).toBe(q);
    expect(lockTime({ fp3 }, false)).toBeNull();
    expect(lockTime({}, false)).toBeNull();
  });
  it('formats days and hours, then hours and minutes, then LOCKED', () => {
    expect(countdown(new Date('2026-09-20T04:30:00Z'), fp3)).toBe('6d 04h');
    expect(countdown(new Date('2026-09-26T05:18:00Z'), fp3)).toBe('3h 12m');
    expect(countdown(new Date('2026-09-26T08:30:00Z'), fp3)).toBe('LOCKED');
    expect(countdown(new Date(), null)).toBe('—');
  });
});

describe('routes', () => {
  it('round-trips every page and keeps the handoff path separate', () => {
    for (const p of PAGES) expect(pageFor(pathFor(p))).toBe(p);
    expect(pathFor('LINEUP LAB')).toBe('/lineup-lab');
    expect(pageFor('/nope')).toBe('BRIEFING');
    expect(pageFor('/board/')).toBe('BOARD');
    expect(isHandoffPath('/h')).toBe(true);
    expect(isHandoffPath('/h/')).toBe(true);
    expect(isHandoffPath('/help')).toBe(false);
  });
});

import { parseHandoffFragment } from './handoff';
describe('handoff fragment', () => {
  it('accepts only a well-formed code and a short source tag', () => {
    const code = 'A'.repeat(43);
    expect(parseHandoffFragment(`#${code}&src=profile`)).toEqual({ code, src: 'profile' });
    expect(parseHandoffFragment(`#${code}`)).toEqual({ code, src: null });
    expect(parseHandoffFragment('#short&src=profile').code).toBeNull();
    expect(parseHandoffFragment(`#${code}&src=<script>`).src).toBeNull();
    expect(parseHandoffFragment('')).toEqual({ code: null, src: null });
  });
});

describe('nextSession', () => {
  const s = { fp1: new Date('2026-09-24T09:30:00Z'), qualifying: new Date('2026-09-25T13:00:00Z'), race: new Date('2026-09-27T11:00:00Z') };
  it('names the next session still to run, not the first of the weekend', () => {
    expect(nextSession(s, new Date('2026-09-25T16:00:00Z'))).toBe('Race Sun 27 Sep 11:00 UTC');
    expect(nextSession(s, new Date('2026-09-20T00:00:00Z'))).toBe('FP1 Thu 24 Sep 09:30 UTC');
  });
  it('says so once the race has run', () => {
    expect(nextSession(s, new Date('2026-09-28T00:00:00Z'))).toBe('Weekend complete');
  });
});

describe('asOfLabel', () => {
  it('reads an ISO stamp as a short UTC time and leaves plain text alone', () => {
    expect(asOfLabel('2026-09-25T16:24:37.879Z')).toBe('25 Sep 16:24 UTC');
    expect(asOfLabel('19 Sep 06:00 UTC')).toBe('19 Sep 06:00 UTC');
  });
});

describe('isStale', () => {
  it('is true only for an ISO stamp older than the worker\'s daily cadence allows', () => {
    expect(isStale('2026-09-25T06:00:00.000Z', new Date('2026-09-26T13:00:00Z'))).toBe(true);
    expect(isStale('2026-09-26T06:00:00.000Z', new Date('2026-09-26T13:00:00Z'))).toBe(false);
    expect(isStale('19 Sep 06:00 UTC', new Date('2026-09-26T13:00:00Z'))).toBe(false);   // the example set is never "stale"
  });
});

describe('seasonFinal (F-194)', () => {
  const abuDhabi = '2026-12-04T09:30:00.000Z';
  it('is the final round once its weekend is over', () => {
    expect(seasonFinal(['YAS'], abuDhabi, new Date('2026-12-12T00:00:00Z'))).toBe(true);
  });
  it('is not during the final weekend, so a stall there still reads stale', () => {
    expect(seasonFinal(['YAS'], abuDhabi, new Date('2026-12-06T12:00:00Z'))).toBe(false);
  });
  it('is not while later rounds are listed, or when the date is unreadable', () => {
    expect(seasonFinal(['LVG', 'QAT', 'YAS'], abuDhabi, new Date('2026-12-12T00:00:00Z'))).toBe(false);
    expect(seasonFinal(['YAS'], '', new Date('2026-12-12T00:00:00Z'))).toBe(false);
    expect(seasonFinal([], abuDhabi, new Date('2026-12-12T00:00:00Z'))).toBe(false); // a broken publish, not the end
  });
});
