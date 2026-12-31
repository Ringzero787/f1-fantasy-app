import { useEffect, useState } from 'react';
import { hasSavedSession } from '../utils/savedSession';
import { useRemoteConfigStore } from '../store/remoteConfig.store';
import { useAuthStore } from '../store/auth.store';
import { authService } from '../services/auth.service';

// Tracks whether Firebase onAuthStateChanged has fired at least once.
// Shared across all useAuth() consumers so the root index can gate on it.
let _authReady = false;
const _listeners = new Set<(v: boolean) => void>();
function setAuthReady() {
  if (_authReady) return;
  _authReady = true;
  _listeners.forEach(fn => fn(true));
}

/** F-216: release the opening screen when this phone holds a session for the saved account. */
async function openFromSavedSession(): Promise<void> {
  if (_authReady) return;
  await authHydrated();
  const { user, isAuthenticated, isDemoMode } = useAuthStore.getState();
  if (!user || !isAuthenticated || isDemoMode) return;
  if (!(await hasSavedSession(user.id))) return;
  // the saved drivers, prices and calendar first, so the bundled demo data is never what shows
  await useRemoteConfigStore.getState().hydrate();
  if (useAuthStore.getState().user?.id === user.id) setAuthReady();
}

function authHydrated(): Promise<void> {
  if (useAuthStore.persist.hasHydrated()) return Promise.resolve();
  return new Promise((resolve) => { const off = useAuthStore.persist.onFinishHydration(() => { off(); resolve(); }); });
}

export function useAuth() {
  const {
    user,
    isAuthenticated,
    isLoading,
    isDemoMode,
    isAdmin,
    error,
    setUser,
    signIn,
    signInWithGoogle,
    signInWithApple,
    signInWithAmazon,
    signUp,
    signOut,
    resetPassword,
    enterDemoMode,
    clearError,
  } = useAuthStore();

  const [authReady, setReady] = useState(_authReady);

  useEffect(() => {
    // Demo mode is always "ready"
    if (isDemoMode) {
      setAuthReady();
      return;
    }

    // Subscribe to auth state changes
    const savedUser = (uid: string) => { const u = useAuthStore.getState().user; return u?.id === uid ? u : null; };
    const unsubscribe = authService.onAuthStateChanged((user) => {
      setUser(user);
      setAuthReady();
    }, savedUser);
    // F-216: open from the session on the phone; Firebase confirms it (or signs out) behind the screen
    void openFromSavedSession();

    return () => unsubscribe();
  }, [setUser, isDemoMode]);

  // Listen for the global authReady flag
  useEffect(() => {
    if (_authReady) { setReady(true); return; }
    const handler = (v: boolean) => setReady(v);
    _listeners.add(handler);
    return () => { _listeners.delete(handler); };
  }, []);

  return {
    user,
    isAuthenticated,
    isLoading,
    isDemoMode,
    isAdmin,
    error,
    authReady,
    signIn,
    signInWithGoogle,
    signInWithApple,
    signInWithAmazon,
    signUp,
    signOut,
    resetPassword,
    enterDemoMode,
    clearError,
  };
}
