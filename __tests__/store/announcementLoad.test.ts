/** F-223: loads are kept per league, and replacing an announcement is one batch. */
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));
jest.mock('../../src/config/firebase', () => ({ db: {} }));
jest.mock('../../src/store/auth.store', () => ({ useAuthStore: { getState: () => ({ isDemoMode: false }) } }));
const mockBatch = { update: jest.fn(), set: jest.fn(), commit: jest.fn() };
const mockUpdateDoc = jest.fn();
jest.mock('firebase/firestore', () => ({
  collection: (_db: unknown, ...p: string[]) => p.join('/'), doc: (c: string, id = 'new') => ({ id, path: `${c}/${id}` }),
  query: jest.fn(), where: jest.fn(), limit: jest.fn(), orderBy: jest.fn(), serverTimestamp: () => 'now',
  getDocs: async () => ({ empty: false, docs: [{ id: 'old', data: () => ({ leagueId: 'A' }) }] }),
  updateDoc: (...a: unknown[]) => mockUpdateDoc(...a), writeBatch: () => mockBatch,
}));

import { announcementService } from '../../src/services/announcement.service';
import { useAnnouncementStore } from '../../src/store/announcement.store';

const ann = (id: string, leagueId: string) => ({ id, leagueId, isActive: true }) as never;
const shown = () => useAnnouncementStore.getState().activeAnnouncements.map((a) => a.id).sort();
const answers: Array<(v: never[]) => void> = [];
const load = (id: string) => useAnnouncementStore.getState().loadActiveAnnouncements([id]);
beforeEach(() => {
  jest.restoreAllMocks(); answers.length = 0;
  useAnnouncementStore.setState({ activeAnnouncements: [], isLoading: false });
  jest.spyOn(announcementService, 'getActiveAnnouncementsForLeagues').mockImplementation(() => new Promise((r) => { answers.push(r as never); }));
});

it('switching league while the first still loads shows both, whichever answers last', async () => {
  const a = load('A'); const b = load('B');
  answers[1]([ann('b1', 'B')]); await b;
  answers[0]([ann('a1', 'A')]); await a;
  expect(shown()).toEqual(['a1', 'b1']);
  expect(useAnnouncementStore.getState().isLoading).toBe(false);
});

it('an older answer does not undo a newer one, a post or a take-down', async () => {
  const first = load('A'); const second = load('A');
  answers[1]([ann('new', 'A')]); await second;
  answers[0]([ann('old', 'A')]); await first;
  expect(shown()).toEqual(['new']);
  const during = load('A');
  jest.spyOn(announcementService, 'deactivateAnnouncement').mockResolvedValue();
  await useAnnouncementStore.getState().deactivateAnnouncement('A', 'new');
  answers[2]([ann('new', 'A')]); await during;
  expect(shown()).toEqual([]);
});

it('a failed replacement writes nothing on its own, so the old one stays', async () => {
  mockBatch.commit.mockRejectedValueOnce(new Error('offline'));
  await expect(announcementService.postAnnouncement('A', 'Apex Club', 'o', 'Olive', 'Lineups by Friday')).rejects.toThrow('offline');
  expect(mockBatch.update).toHaveBeenCalledWith(expect.objectContaining({ id: 'old' }), { isActive: false });
  expect(mockBatch.set).toHaveBeenCalledTimes(1);
  expect(mockUpdateDoc).not.toHaveBeenCalled();
});
