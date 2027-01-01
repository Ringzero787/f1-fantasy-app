/** F-161: the photo upload sends the picture's own bytes. React Native's Blob cannot be built from them. */
const user = { uid: 'u1', getIdToken: async () => 'tok' };
const auth: { currentUser: typeof user | null } = { currentUser: user };
jest.mock('../../src/config/firebase', () => ({ get firebaseAuth() { return auth; } }));

import { uploadProfileImage } from '../../src/services/profileImage.service';

const realFetch = global.fetch;
const realBlob = global.Blob;
const fetchMock = jest.fn();
beforeEach(() => {
  auth.currentUser = user;
  fetchMock.mockReset().mockResolvedValue({ ok: true, json: async () => ({ downloadTokens: 'dl' }) });
  global.fetch = fetchMock as unknown as typeof fetch;
  // as on the phone: building a Blob from a typed array throws
  global.Blob = class { constructor() { throw new Error('Creating blobs from ArrayBufferView is not supported'); } } as unknown as typeof Blob;
});
afterAll(() => { global.fetch = realFetch; global.Blob = realBlob; });

it('posts every byte unchanged, signed in and typed', async () => {
  const picture = Uint8Array.from({ length: 256 }, (_, i) => i); // every byte value, so no text decoding survives
  const url = await uploadProfileImage('u1', Buffer.from(picture).toString('base64'), 'image/png');
  const [to, init] = fetchMock.mock.calls[0];
  expect(init.body).toBeInstanceOf(Uint8Array);
  expect(Array.from(init.body)).toEqual(Array.from(picture));
  expect(init.method).toBe('POST');
  expect(init.headers).toEqual({ Authorization: 'Firebase tok', 'Content-Type': 'image/png' });
  expect(to).toContain(encodeURIComponent('avatars/u1/user/'));
  expect(url).toBe(`${to}?alt=media&token=dl`);
});

it('a refused upload and a signed-out player both fail', async () => {
  const log = jest.spyOn(console, 'error').mockImplementation(() => undefined);
  fetchMock.mockResolvedValue({ ok: false, status: 403, text: async () => 'no' });
  await expect(uploadProfileImage('u1', 'AAAA')).rejects.toThrow('403');
  log.mockRestore();
  fetchMock.mockClear();
  auth.currentUser = null;
  await expect(uploadProfileImage('u1', 'AAAA')).rejects.toThrow('authenticated');
  expect(fetchMock).not.toHaveBeenCalled();
});
