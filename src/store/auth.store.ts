import { create } from 'zustand';
import { persist, createJSONStorage } from 'zustand/middleware';
import { secureStorage } from '../utils/secureStorage';
import type { User } from '../types';
import { authService } from '../services/auth.service';
import { firebaseAuth } from '../config/firebase';
import { isUnreachable } from './connection.store';
import { clearSaved } from '../utils/savedCopy';
import { usePrefsStore } from './prefs.store';

// Check admin status from Firebase custom claims
// F-216: null when the server could not be asked; the flag then keeps its value (it only picks screens,
// the server checks the claim itself). Reading that as "not admin" hid an admin's own team offline.
const checkIsAdmin = async (): Promise<boolean | null> => {
  const currentUser = firebaseAuth.currentUser;
  if (!currentUser) return false;
  try {
    const tokenResult = await currentUser.getIdTokenResult(true);
    return tokenResult.claims.admin === true;
  } catch (e) {
    return isUnreachable(e) ? null : false;
  }
};

interface AuthState {
  user: User | null;
  isAuthenticated: boolean;
  isLoading: boolean;
  isDemoMode: boolean;
  isAdmin: boolean;
  error: string | null;
  linkedProviders: string[];

  // Actions
  setUser: (user: User | null) => void;
  setLoading: (loading: boolean) => void;
  setError: (error: string | null) => void;
  signIn: (email: string, password: string) => Promise<void>;
  signInWithGoogle: (idToken: string) => Promise<void>;
  signInWithApple: (identityToken: string, nonce: string) => Promise<void>;
  signInWithAmazon: (customToken: string, profile: { email: string }) => Promise<void>;
  signUp: (email: string, password: string, displayName: string) => Promise<void>;
  signOut: () => Promise<void>;
  /** F-221: throws the server's refusal, worded for the player */
  setProfileName: (name: string) => Promise<void>;
  resetPassword: (email: string) => Promise<void>;
  enterDemoMode: () => void;
  clearError: () => void;
  refreshLinkedProviders: () => void;
  linkWithGoogle: (idToken: string) => Promise<void>;
  linkWithApple: (identityToken: string, nonce: string) => Promise<void>;
  unlinkProvider: (providerId: string) => Promise<void>;
}

export const useAuthStore = create<AuthState>()(
  persist(
    (set, get) => ({
      user: null,
      isAuthenticated: false,
      isLoading: false,  // Start as false - will show login if no persisted user
      isDemoMode: false,
      isAdmin: false,
      error: null,
      linkedProviders: [],

      setUser: (user) => {
        // F-207: the same account again (every cold start restores the session through here) keeps
        // its admin flag until the claim check below answers. Resetting it first showed an admin
        // the coming-soon screen for a moment on each launch.
        const sameAccount = !!user && get().user?.id === user.id;
        set({
          user,
          isAuthenticated: !!user,
          isAdmin: sameAccount ? get().isAdmin : false,
          isLoading: false,
        });
        if (user) {
          checkIsAdmin().then((isAdmin) => { if (isAdmin !== null && get().user?.id === user.id) set({ isAdmin }); });
          set({ linkedProviders: authService.getLinkedProviders() });
        } else {
          set({ linkedProviders: [] });
        }
      },

      setLoading: (isLoading) => set({ isLoading }),

      setError: (error) => set({ error, isLoading: false }),

      signIn: async (email, password) => {
        set({ isLoading: true, error: null });
        try {
          const user = await authService.signIn({ email, password });
          const isAdmin = (await checkIsAdmin()) === true;
          set({ user, isAuthenticated: true, isAdmin, isLoading: false, linkedProviders: authService.getLinkedProviders() });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Sign in failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      signInWithGoogle: async (idToken) => {
        set({ isLoading: true, error: null });
        try {
          const user = await authService.signInWithGoogle(idToken);
          const isAdmin = (await checkIsAdmin()) === true;
          set({ user, isAuthenticated: true, isAdmin, isLoading: false, linkedProviders: authService.getLinkedProviders() });
          usePrefsStore.getState().setSignInWith('google');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Google sign in failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      signInWithApple: async (identityToken, nonce) => {
        set({ isLoading: true, error: null });
        try {
          const user = await authService.signInWithApple(identityToken, nonce);
          const isAdmin = (await checkIsAdmin()) === true;
          set({ user, isAuthenticated: true, isAdmin, isLoading: false, linkedProviders: authService.getLinkedProviders() });
          usePrefsStore.getState().setSignInWith('apple');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Apple sign in failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      signInWithAmazon: async (customToken, profile) => {
        set({ isLoading: true, error: null });
        try {
          const user = await authService.signInWithAmazon(customToken, profile);
          const isAdmin = (await checkIsAdmin()) === true;
          set({ user, isAuthenticated: true, isAdmin, isLoading: false, linkedProviders: authService.getLinkedProviders() });
          usePrefsStore.getState().setSignInWith('amazon');
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Amazon sign in failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      signUp: async (email, password, displayName) => {
        set({ isLoading: true, error: null });
        try {
          const user = await authService.register({
            email,
            password,
            confirmPassword: password,
            displayName,
          });
          const isAdmin = (await checkIsAdmin()) === true;
          set({ user, isAuthenticated: true, isAdmin, isLoading: false, linkedProviders: authService.getLinkedProviders() });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Sign up failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      signOut: async () => {
        const { isDemoMode, user } = get();
        set({ isLoading: true });
        try {
          // Clean up push token and notifications before signing out
          // (F-223: awaited; after sign-out the account's own document can no longer be written)
          const { useNotificationStore } = await import('./notification.store');
          if (user && !isDemoMode) await useNotificationStore.getState().removeToken(user.id);
          useNotificationStore.getState().reset();

          if (!isDemoMode) {
            await authService.signOut();
          }
          set({ user: null, isAuthenticated: false, isDemoMode: false, isAdmin: false, isLoading: false, linkedProviders: [] });
          usePrefsStore.getState().setSignInWith(null); // logged out on purpose: ask again

          // the account's data is forgotten by the subscription at the end of this file
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Sign out failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      setProfileName: async (name) => {
        const { user, isDemoMode } = get();
        if (!user) return;
        const saved = isDemoMode ? name : await authService.setProfileName(name);
        const now = get().user;
        if (now?.id === user.id) set({ user: { ...now, profileName: saved, displayName: saved } });
      },

      resetPassword: async (email) => {
        set({ isLoading: true, error: null });
        try {
          await authService.resetPassword(email);
          set({ isLoading: false });
        } catch (error) {
          const message = error instanceof Error ? error.message : 'Password reset failed';
          set({ error: message, isLoading: false });
          throw error;
        }
      },

      enterDemoMode: () => {
        const demoUser: User = {
          id: 'demo-user',
          email: 'demo@theundercut.app',
          displayName: 'Demo User',
          createdAt: new Date(),
          updatedAt: new Date(),
          settings: {
            notifications: true,
            darkMode: false,
          },
        };
        set({
          user: demoUser,
          isAuthenticated: true,
          isDemoMode: true,
          isAdmin: false,
          isLoading: false,
        });

        // Clear other stores when entering demo mode for fresh start
        // Import dynamically to avoid circular dependencies
        import('./league.store').then(({ useLeagueStore }) => {
          useLeagueStore.getState().setLeagues([]);
          useLeagueStore.getState().setCurrentLeague(null);
        });
        import('./team.store').then(({ useTeamStore }) => {
          useTeamStore.getState().resetTeamState();
        });
      },

      refreshLinkedProviders: () => {
        set({ linkedProviders: authService.getLinkedProviders() });
      },

      linkWithGoogle: async (idToken) => {
        await authService.linkWithGoogle(idToken);
        set({ linkedProviders: authService.getLinkedProviders() });
      },

      linkWithApple: async (identityToken, nonce) => {
        await authService.linkWithApple(identityToken, nonce);
        set({ linkedProviders: authService.getLinkedProviders() });
      },

      unlinkProvider: async (providerId) => {
        await authService.unlinkProvider(providerId);
        set({ linkedProviders: authService.getLinkedProviders() });
      },

      clearError: () => set({ error: null }),
    }),
    {
      name: 'auth-storage',
      storage: createJSONStorage(() => secureStorage),
      partialize: (state) => ({
        user: state.user,
        isAuthenticated: state.isAuthenticated,
        isDemoMode: state.isDemoMode,
        isAdmin: state.isAdmin,
      }),
      // F-112: a demo session persisted by a verification build must not survive into a store build
      merge: (persisted, current) => {
        const p = (persisted ?? {}) as Partial<AuthState>;
        // F-221: a session saved by an earlier build holds the sign-in provider's name
        if (p.user && !p.isDemoMode) p.user = { ...p.user, displayName: p.user.profileName ?? '' };
        const demoAllowed = __DEV__ || process.env.EXPO_PUBLIC_ALLOW_DEMO === '1';
        return { ...current, ...p, ...(p.isDemoMode && !demoAllowed ? { isDemoMode: false, user: null, isAuthenticated: false } : {}) };
      },
    }
  )
);

/**
 * F-216: what one account read must not be left for the next. Runs whenever the signed-in account
 * changes or goes, so every way out is covered: sign-out, a deleted account, a session Firebase
 * rejects, the coming-soon screen.
 */
function forgetAccountData(): void {
  void clearSaved('league:');
  // F-217: a lineup not sent yet goes too; it could only ever be sent as the account that made it
  void clearSaved('draft:');
  import('./lineupDraft.store').then(({ useLineupDraftStore }) => useLineupDraftStore.getState().forget());
  import('./league.store').then(({ useLeagueStore }) => {
    useLeagueStore.getState().setLeagues([]);
    useLeagueStore.getState().setCurrentLeague(null);
    useLeagueStore.getState().forgetSavedMembers();
  });
  import('./team.store').then(({ useTeamStore }) => {
    useTeamStore.getState().resetTeamState();
  });
  // league announcements are kept on the phone too
  import('./announcement.store').then(({ useAnnouncementStore }) => {
    useAnnouncementStore.setState({ activeAnnouncements: [], announcementHistory: [], dismissedIds: [] });
  });
  // F-120: league leaderboards read this session must not be served to the next account
  import('../simple/hooks/useRoundReport').then(({ clearRoundReportCache }) => clearRoundReportCache());
}
useAuthStore.subscribe((s, prev) => { if (prev.user && s.user?.id !== prev.user.id) forgetAccountData(); });
