/** F-223: announcements in the current League screen, and league chat gone from the app. */
import fs from 'node:fs';
import path from 'node:path';
import { ANNOUNCEMENT_MAX, announcementFor, announcementReady, leagueToOpen } from '../../src/simple/grid/announcement';

const ann = (id: string, leagueId: string, isActive = true) => ({ id, leagueId, leagueName: 'Paddock Pals', authorId: 'o', authorName: 'Olive', message: 'Lineups by Friday', isActive, replyCount: 0, createdAt: new Date(0) });

it('a member sees this league\'s active announcement until they put it away; the owner always sees theirs', () => {
  const list = [ann('x', 'L2'), ann('old', 'L1', false), ann('a', 'L1')];
  expect(announcementFor(list, [], 'L1', false)?.id).toBe('a');
  expect(announcementFor(list, ['a'], 'L1', false)).toBeNull();
  expect(announcementFor(list, ['a'], 'L1', true)?.id).toBe('a');
  expect(announcementFor(list, [], 'L3', false)).toBeNull();
});

it('only words within the limit can be posted', () => {
  expect([announcementReady('  '), announcementReady('ok'), announcementReady('x'.repeat(ANNOUNCEMENT_MAX + 1))]).toEqual([false, true, false]);
});

it('a tapped announcement or join request opens its league; anything else just opens the app', () => {
  expect(leagueToOpen({ type: 'announcement', leagueId: 'L1' })).toBe('L1');
  expect(leagueToOpen({ type: 'join_request', leagueId: 'L1' })).toBe('L1');
  for (const other of [null, undefined, {}, { type: 'chat_message', leagueId: 'L1' }, { type: 'announcement' }]) expect(leagueToOpen(other)).toBeNull();
});

it('no screen or service reads or writes league chat', () => {
  const root = path.join(__dirname, '..', '..');
  const files = ['app', 'src'].flatMap((d) => (fs.readdirSync(path.join(root, d), { recursive: true }) as string[]).filter((f) => /\.tsx?$/.test(f)).map((f) => path.join(root, d, f)));
  expect(files.length).toBeGreaterThan(100);
  expect(files.filter((f) => /chat\.(store|service)|chatReadReceipts|'messages'/.test(fs.readFileSync(f, 'utf8')))).toEqual([]);
});
