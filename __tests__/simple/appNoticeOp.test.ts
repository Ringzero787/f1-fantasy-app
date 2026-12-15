// F-197: the notice the op script writes must be one the app shows. functions/scripts/setAppNotice.js
// holds it as DESIRED; this runs it through the app's own parser (src/simple/grid/notice.ts), which
// drops a malformed notice silently, so a bad one would otherwise ship as "no banner".
import { parseNotice, noticeToShow, NOTICE_LIMITS } from '../../src/simple/grid/notice';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const { DESIRED } = require('../../functions/scripts/setAppNotice.js');

describe('setAppNotice.js DESIRED', () => {
  it('is null (clear) or a notice the app accepts whole', () => {
    if (DESIRED === null) return;
    const n = parseNotice(DESIRED);
    expect(n).not.toBeNull();
    expect(n!.title.length).toBeLessThanOrEqual(NOTICE_LIMITS.title);
    expect(n!.body.length).toBeLessThanOrEqual(NOTICE_LIMITS.body);
    // every key is one the parser knows: a typo ("untill") is ignored by the app, not refused
    for (const k of Object.keys(DESIRED)) expect(['id', 'title', 'body', 'tone', 'from', 'until', 'minVersion', 'maxVersion', 'url']).toContain(k);
    if (DESIRED.url !== undefined) expect(n!.url).toBe(DESIRED.url);
  });

  it('shows on the live build before its end and not after', () => {
    if (DESIRED === null) return;
    const at = (iso: string) => noticeToShow(DESIRED, { nowMs: Date.parse(iso), appVersion: '2.11.0', dismissedIds: [] });
    expect(at('2026-12-20T00:00:00Z')).not.toBeNull();
    if (DESIRED.until) expect(at('2027-06-01T00:00:00Z')).toBeNull();
  });

  it('keeps to the copy rules: no watchlist marks, no betting words', () => {
    if (DESIRED === null) return;
    const text = `${DESIRED.title} ${DESIRED.body}`;
    expect(text).not.toMatch(/\bF1\b|Formula\s*1|\bFIA\b|Grand Prix|Moonshot|\bbet|wager|odds|parlay|sportsbook/i);
  });
});
