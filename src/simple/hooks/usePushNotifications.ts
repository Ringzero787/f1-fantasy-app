/**
 * F-223: keeps this phone's push token on the signed-in account. It never asks for permission:
 * that is the card on the LEAGUE tab and the row in Profile. Runs again when the phone replaces
 * the token, and when the player comes back from the phone's settings having allowed it there.
 */
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { addPushTokenListener } from 'expo-notifications';
import { useAuthStore } from '../../store/auth.store';
import { useNotificationStore } from '../../store/notification.store';

export function usePushNotifications(): void {
  const userId = useAuthStore((s) => s.user?.id ?? null);
  const isDemoMode = useAuthStore((s) => s.isDemoMode);

  useEffect(() => {
    if (!userId || isDemoMode || Platform.OS === 'web') return;
    const { registerToken } = useNotificationStore.getState();
    void registerToken(userId);
    const token = addPushTokenListener((t) => { void registerToken(userId, t); });
    const app = AppState.addEventListener('change', (state) => {
      if (state === 'active' && !useNotificationStore.getState().pushToken) void registerToken(userId);
    });
    return () => { token.remove(); app.remove(); };
  }, [userId, isDemoMode]);
}
