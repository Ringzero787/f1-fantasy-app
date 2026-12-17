// F-213: the app deletes the sign-in and nothing else; the server removes the rest.
const firestore = {
  doc: jest.fn(() => ({})), getDoc: jest.fn(), setDoc: jest.fn(), updateDoc: jest.fn(), deleteDoc: jest.fn(),
  writeBatch: jest.fn(), runTransaction: jest.fn(), serverTimestamp: jest.fn(),
};
const auth: { currentUser: null | { uid: string; delete: jest.Mock } } = { currentUser: null };
jest.mock('firebase/firestore', () => firestore);
jest.mock('firebase/auth', () => ({ GoogleAuthProvider: {}, OAuthProvider: jest.fn() }));
jest.mock('../../src/config/firebase', () => ({ firebaseAuth: auth, db: {} }));

import { authService } from '../../src/services/auth.service';
import { NOT_SIGNED_IN } from '../../src/utils/deleteAccountCopy';

const noWrites = () => {
  for (const fn of [firestore.setDoc, firestore.updateDoc, firestore.deleteDoc, firestore.writeBatch, firestore.runTransaction]) expect(fn).not.toHaveBeenCalled();
};

describe('authService.deleteAccount (F-213)', () => {
  beforeEach(() => { jest.clearAllMocks(); auth.currentUser = null; });

  it('deletes the sign-in and writes nothing', async () => {
    const del = jest.fn().mockResolvedValue(undefined);
    auth.currentUser = { uid: 'me', delete: del };
    await authService.deleteAccount('me');
    expect(del).toHaveBeenCalledTimes(1);
    noWrites();
  });

  it('a refusal for an old sign-in reaches the caller with its code, and nothing was written', async () => {
    const refusal = Object.assign(new Error('Firebase: Error (auth/requires-recent-login).'), { code: 'auth/requires-recent-login' });
    auth.currentUser = { uid: 'me', delete: jest.fn().mockRejectedValue(refusal) };
    await expect(authService.deleteAccount('me')).rejects.toMatchObject({ code: 'auth/requires-recent-login' });
    noWrites();
  });

  it('refuses when the device holds no sign-in, or one for another account', async () => {
    await expect(authService.deleteAccount('me')).rejects.toMatchObject({ code: NOT_SIGNED_IN });
    const del = jest.fn();
    auth.currentUser = { uid: 'someone-else', delete: del };
    await expect(authService.deleteAccount('me')).rejects.toMatchObject({ code: NOT_SIGNED_IN });
    expect(del).not.toHaveBeenCalled();
    noWrites();
  });
});
