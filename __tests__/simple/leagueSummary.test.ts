// Owner request 2026-11-30: the LEAGUE tab is the standings and one SUMMARY row; the owner keeps MANAGE.
import { manageLinkVisible, summaryRowLabel } from '../../src/simple/grid/leagueSummary';

describe('summaryRowLabel', () => {
  it('names the latest round when there is one', () => {
    expect(summaryRowLabel('SUMMARY', 'RD 24 · QATAR')).toBe('SUMMARY · RD 24 · QATAR');
    expect(summaryRowLabel('ROUND REPORT', 'RD 24 · QATAR')).toBe('ROUND REPORT · RD 24 · QATAR');
  });
  it('is just the prefix before any round is recorded', () => {
    expect(summaryRowLabel('SUMMARY', null)).toBe('SUMMARY');
    expect(summaryRowLabel('SUMMARY', '')).toBe('SUMMARY');
    expect(summaryRowLabel('SUMMARY', undefined)).toBe('SUMMARY');
  });
});

describe('manageLinkVisible', () => {
  it('shows only for the approved owner outside demo mode', () => {
    expect(manageLinkVisible({ isOwner: true, demo: false, pending: false })).toBe(true);
    expect(manageLinkVisible({ isOwner: false, demo: false, pending: false })).toBe(false);
    expect(manageLinkVisible({ isOwner: true, demo: true, pending: false })).toBe(false);
    expect(manageLinkVisible({ isOwner: true, demo: false, pending: true })).toBe(false);
  });
});
