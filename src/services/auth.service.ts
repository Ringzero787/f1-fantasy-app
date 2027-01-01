import {
  signInWithEmailAndPassword,
  createUserWithEmailAndPassword,
  signOut,
  sendPasswordResetEmail,
  onAuthStateChanged,
  signInWithCredential,
  signInWithCustomToken,
  linkWithCredential,
  unlink,
  GoogleAuthProvider,
  OAuthProvider,
  User as FirebaseUser,
} from 'firebase/auth';
import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  serverTimestamp,
} from 'firebase/firestore';
import { firebaseAuth, db } from '../config/firebase';
import { NOT_SIGNED_IN } from '../utils/deleteAccountCopy';
import { playerCallable } from './playerCall';
import type { User, UserSettings, LoginForm, RegisterForm } from '../types';

const DEFAULT_SETTINGS: UserSettings = {
  notifications: true,
  darkMode: false,
};

/**
 * F-221: the stored displayName can be the account's real name (released apps copied it at sign-in),
 * and the app puts `user.displayName` in front of other players. So it is the chosen name or nothing.
 */
const toUser = (id: string, data: Record<string, unknown>): User => {
  const profileName = typeof data.profileName === 'string' ? data.profileName : null;
  return { id, ...data, profileName, displayName: profileName ?? '' } as User;
};

export const authService = {
  /**
   * Sign in with email and password
   */
  async signIn({ email, password }: LoginForm): Promise<User> {
    const credential = await signInWithEmailAndPassword(firebaseAuth, email, password);

    if (!credential.user) {
      throw new Error('Authentication failed');
    }

    const userDoc = await getDoc(doc(db, 'users', credential.user.uid));

    if (!userDoc.exists()) {
      // Create user profile if it doesn't exist
      return this.createUserProfile(credential.user.uid, {
        email: credential.user.email || email,
      });
    }

    return toUser(userDoc.id, userDoc.data());
  },

  /**
   * Sign in with Google
   */
  async signInWithGoogle(idToken: string): Promise<User> {
    const credential = GoogleAuthProvider.credential(idToken);
    const result = await signInWithCredential(firebaseAuth, credential);

    if (!result.user) {
      throw new Error('Google authentication failed');
    }

    const userDoc = await getDoc(doc(db, 'users', result.user.uid));

    if (!userDoc.exists()) {
      // Create user profile for new Google user
      return this.createUserProfile(result.user.uid, {
        email: result.user.email || '',
        photoURL: result.user.photoURL || undefined,
      });
    }

    return toUser(userDoc.id, userDoc.data());
  },

  /**
   * Sign in with Apple
   */
  async signInWithApple(identityToken: string, nonce: string): Promise<User> {
    const provider = new OAuthProvider('apple.com');
    const credential = provider.credential({
      idToken: identityToken,
      rawNonce: nonce,
    });
    const result = await signInWithCredential(firebaseAuth, credential);

    if (!result.user) {
      throw new Error('Apple authentication failed');
    }

    const userDoc = await getDoc(doc(db, 'users', result.user.uid));

    if (!userDoc.exists()) {
      // Create user profile for new Apple user
      // Apple may or may not provide the email, based on user preferences
      return this.createUserProfile(result.user.uid, {
        email: result.user.email || '',
      });
    }

    return toUser(userDoc.id, userDoc.data());
  },

  /**
   * Sign in with Amazon (custom token from Cloud Function)
   */
  async signInWithAmazon(
    customToken: string,
    profile: { email: string }
  ): Promise<User> {
    const result = await signInWithCustomToken(firebaseAuth, customToken);

    if (!result.user) {
      throw new Error('Amazon authentication failed');
    }

    const userDoc = await getDoc(doc(db, 'users', result.user.uid));

    if (!userDoc.exists()) {
      return this.createUserProfile(result.user.uid, {
        email: profile.email,
      });
    }

    return toUser(userDoc.id, userDoc.data());
  },

  /**
   * Register a new user
   */
  async register({ email, password, displayName }: RegisterForm): Promise<User> {
    const credential = await createUserWithEmailAndPassword(firebaseAuth, email, password);

    if (!credential.user) {
      throw new Error('Registration failed');
    }

    const user = await this.createUserProfile(credential.user.uid, { email });
    // refused (taken, not allowed) or unreachable: the account stands and the app asks for a name again
    const profileName = await this.setProfileName(displayName).catch(() => null);
    return { ...user, profileName, displayName: profileName ?? '' };
  },

  /**
   * Create user profile in Firestore
   */
  async createUserProfile(
    userId: string,
    data: { email: string; photoURL?: string }
  ): Promise<User> {
    const now = new Date();
    const user: Omit<User, 'id'> = {
      email: data.email,
      displayName: '',
      photoURL: data.photoURL,
      createdAt: now,
      updatedAt: now,
      settings: DEFAULT_SETTINGS,
    };

    // Strip undefined values — Firestore rejects them
    const firestoreData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(user)) {
      if (value !== undefined) firestoreData[key] = value;
    }

    await setDoc(doc(db, 'users', userId), {
      ...firestoreData,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return toUser(userId, { ...user });
  },

  /**
   * Sign out
   */
  async signOut(): Promise<void> {
    await signOut(firebaseAuth);
  },

  /**
   * Send password reset email
   */
  async resetPassword(email: string): Promise<void> {
    await sendPasswordResetEmail(firebaseAuth, email);
  },

  /**
   * Get current user
   */
  getCurrentUser() {
    return firebaseAuth.currentUser;
  },

  /**
   * Get user profile from Firestore
   */
  async getUserProfile(userId: string): Promise<User | null> {
    const userDoc = await getDoc(doc(db, 'users', userId));

    if (!userDoc.exists()) {
      return null;
    }

    return toUser(userDoc.id, userDoc.data());
  },

  /** F-221: choose or change the name other players see. The server checks it and carries it to every league. */
  async setProfileName(name: string): Promise<string> {
    const call = playerCallable<{ name: string }, { name: string }>('setProfileName');
    return (await call({ name })).data.name;
  },

  /**
   * Update user profile
   */
  async updateUserProfile(
    userId: string,
    data: Partial<Pick<User, 'photoURL' | 'settings'>>
  ): Promise<void> {
    // Strip undefined values — Firestore rejects them
    const cleanData: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(data)) {
      if (value !== undefined) cleanData[key] = value;
    }
    await updateDoc(doc(db, 'users', userId), {
      ...cleanData,
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * Update user settings
   */
  async updateSettings(userId: string, settings: Partial<UserSettings>): Promise<void> {
    await updateDoc(doc(db, 'users', userId), {
      settings,
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * Delete user account
   */
  async deleteAccount(userId: string): Promise<void> {
    // F-213: the sign-in goes first and nothing else is deleted here. The server removes the
    // profile and everything else when the sign-in is deleted (onUserDeleted). The profile used to
    // be deleted first, so a refusal of the second step (Firebase wants a recent sign-in) left an
    // account that could still sign in but had no profile.
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser || currentUser.uid !== userId) {
      throw Object.assign(new Error('Not signed in as this account'), { code: NOT_SIGNED_IN });
    }
    await currentUser.delete();
  },

  /**
   * Link current user with Google credential
   */
  async linkWithGoogle(idToken: string): Promise<void> {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) throw new Error('No user signed in');
    const credential = GoogleAuthProvider.credential(idToken);
    await linkWithCredential(currentUser, credential);
  },

  /**
   * Link current user with Apple credential
   */
  async linkWithApple(identityToken: string, nonce: string): Promise<void> {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) throw new Error('No user signed in');
    const provider = new OAuthProvider('apple.com');
    const credential = provider.credential({
      idToken: identityToken,
      rawNonce: nonce,
    });
    await linkWithCredential(currentUser, credential);
  },

  /**
   * Unlink a provider from the current user
   */
  async unlinkProvider(providerId: string): Promise<void> {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) throw new Error('No user signed in');
    await unlink(currentUser, providerId);
  },

  /**
   * Get list of linked provider IDs for the current user
   */
  getLinkedProviders(): string[] {
    const currentUser = firebaseAuth.currentUser;
    if (!currentUser) return [];
    return currentUser.providerData.map(p => p.providerId);
  },

  /**
   * Subscribe to auth state changes
   */
  // F-216: a profile that cannot be read keeps the saved one. The failure used to go unhandled, so
  // the callback never ran and the app stayed on "Loading...".
  onAuthStateChanged(callback: (user: User | null) => void, saved: (uid: string) => User | null = () => null) {
    return onAuthStateChanged(firebaseAuth, async (firebaseUser: FirebaseUser | null) => {
      if (firebaseUser) {
        let profile: User | null;
        try {
          profile = await this.getUserProfile(firebaseUser.uid);
        } catch (e) {
          console.warn('[auth] profile not read, using the saved one:', e);
          profile = saved(firebaseUser.uid);
        }
        // a slow read must not sign back in an account that has since signed out
        if (firebaseAuth.currentUser?.uid !== firebaseUser.uid) return;
        callback(profile);
      } else {
        callback(null);
      }
    });
  },
};
