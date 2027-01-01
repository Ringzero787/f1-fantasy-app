/** F-221: the app shows and sends the chosen profile name, never the one the sign-in provider gave. */
const REAL = 'Ada Quill';
const stored: { doc: Record<string, unknown> | null } = { doc: null };
const setDoc = jest.fn();
jest.mock('firebase/firestore', () => ({
  doc: jest.fn(() => ({})), updateDoc: jest.fn(), serverTimestamp: jest.fn(() => 'ts'),
  setDoc: (...a: unknown[]) => setDoc(...a),
  getDoc: async () => ({ id: 'u1', exists: () => !!stored.doc, data: () => stored.doc }),
}));
const signedIn = async () => ({ user: { uid: 'u1', email: 'ada@example.com', displayName: REAL } });
jest.mock('firebase/auth', () => ({
  GoogleAuthProvider: { credential: jest.fn() }, OAuthProvider: jest.fn(() => ({ credential: jest.fn() })),
  signInWithCredential: () => signedIn(), signInWithCustomToken: () => signedIn(), signInWithEmailAndPassword: () => signedIn(), createUserWithEmailAndPassword: () => signedIn(),
}));
const server = jest.fn();
jest.mock('../../src/config/firebase', () => ({ firebaseAuth: {}, db: {}, functions: {}, httpsCallable: () => (data: unknown) => server(data) }));
jest.mock('../../src/utils/secureStorage', () => ({ secureStorage: { getItem: async () => null, setItem: async () => {}, removeItem: async () => {} } }));

import { authService } from '../../src/services/auth.service';
import { useAuthStore } from '../../src/store/auth.store';
import { needsProfileName, profileNameError } from '../../src/utils/profileName';

(globalThis as { __DEV__?: boolean }).__DEV__ = false;
beforeEach(() => { jest.clearAllMocks(); stored.doc = null; });

const WAYS: Array<[string, () => Promise<unknown>]> = [
  ['Google', () => authService.signInWithGoogle('t')],
  ['Apple', () => authService.signInWithApple('t', 'n')],
  ['Amazon', () => authService.signInWithAmazon('t', { email: 'ada@example.com' })],
  ['email', () => authService.signIn({ email: 'ada@example.com', password: 'x' })],
];

it.each(WAYS)('first sign-in with %s stores no name and asks for one', async (_w, signIn) => {
  const user = await signIn() as never;
  expect(JSON.stringify(setDoc.mock.calls)).not.toContain(REAL);
  expect(user).toMatchObject({ displayName: '', profileName: null });
  expect(needsProfileName(user, false)).toBe(true);
});

it.each(WAYS)('an account whose real name an earlier build stored: %s does not hand it to the app', async (_w, signIn) => {
  stored.doc = { email: 'ada@example.com', displayName: REAL };
  expect(await signIn()).toMatchObject({ displayName: '', profileName: null });
  stored.doc = { displayName: 'Apex', profileName: 'Apex' };
  const user = await signIn() as never;
  expect(user).toMatchObject({ displayName: 'Apex', profileName: 'Apex' });
  expect(needsProfileName(user, false)).toBe(false);
  expect(setDoc).not.toHaveBeenCalled();
});

it('registering uses the typed name, and a refusal leaves the account asking', async () => {
  const form = { email: 'ada@example.com', password: 'x', confirmPassword: 'x', displayName: 'Apex' };
  server.mockResolvedValueOnce({ data: { name: 'Apex' } });
  expect(await authService.register(form)).toMatchObject({ displayName: 'Apex', profileName: 'Apex' });
  server.mockRejectedValue(Object.assign(new Error('That name is taken. Try another.'), { code: 'functions/already-exists' }));
  expect(await authService.register(form)).toMatchObject({ displayName: '', profileName: null });
});

it('a saved session from an earlier build loses the real name, and is not asked before the server answers', () => {
  const merge = useAuthStore.persist.getOptions().merge!;
  const from = (user: unknown, isDemoMode = false) => merge({ user, isDemoMode, isAuthenticated: true }, useAuthStore.getState()).user as never;
  expect(from({ id: 'u1', displayName: REAL })).toMatchObject({ displayName: '' });
  expect(needsProfileName(from({ id: 'u1', displayName: REAL }), false)).toBe(false);
  expect(from({ id: 'u1', displayName: 'Apex', profileName: 'Apex' })).toMatchObject({ displayName: 'Apex' });
});

it('the store keeps the name the server saved; a refusal changes nothing', async () => {
  useAuthStore.setState({ user: { id: 'u1', displayName: '', profileName: null } as never, isDemoMode: false });
  server.mockRejectedValueOnce(Object.assign(new Error('taken'), { code: 'functions/already-exists' }));
  await expect(useAuthStore.getState().setProfileName('Apex')).rejects.toThrow('taken');
  expect(useAuthStore.getState().user).toMatchObject({ displayName: '', profileName: null });
  server.mockResolvedValue({ data: { name: 'Apex Hunter' } });
  await useAuthStore.getState().setProfileName('  Apex Hunter');
  expect(useAuthStore.getState().user).toMatchObject({ displayName: 'Apex Hunter', profileName: 'Apex Hunter' });
});

it('shows the server\'s own refusal, and a plain sentence for anything else', () => {
  expect(profileNameError(Object.assign(new Error('That name is taken. Try another.'), { code: 'functions/already-exists' }))).toBe('That name is taken. Try another.');
  expect(profileNameError(Object.assign(new Error('internal'), { code: 'functions/internal' }))).toBe('Could not save your name. Try again.');
  expect(profileNameError(null)).toBe('Could not save your name. Try again.');
});
