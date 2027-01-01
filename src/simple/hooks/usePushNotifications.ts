/**
 * F-223: keeps this phone's push token on the signed-in account. It never asks for permission:
 * that is the card on the LEAGUE tab and the row in Profile. Runs again when the phone replaces
 * the token, and when the player comes back from the phone's settings having allowed it there.
 * A tap on an announcement or a join request opens that league.
 */
import { useEffect } from 'react';
import { AppState, Platform } from 'react-native';
import { router } from 'expo-router';
import { addNotificationResponseReceivedListener, addPushTokenListener, clearLastNotificationResponse, getLastNotificationResponse, type NotificationResponse } from 'expo-notifications';
import { useAuthStore } from '../../store/auth.store';
import { useNotificationStore } from '../../store/notification.store';
import { useAnnouncementStore } from '../../store/announcement.store';
import { useTeamStore } from '../../store/team.store';
import { leagueToOpen } from '../grid/announcement';

function openTapped(response: NotificationResponse | null): void {
  if (!response) return;
  clearLastNotificationResponse(); // handled once, not on every start
  const leagueId = leagueToOpen(response.notification.request.content.data);
  if (!leagueId) return;
  const { userTeams, selectTeam } = useTeamStore.getState();
  const team = userTeams.find((t) => t.leagueId === leagueId);
  if (team) selectTeam(team.id);
  void useAnnouncementStore.getState().loadActiveAnnouncements([leagueId]);
  router.navigate({ pathname: '/(simple)', params: { tab: 'league', at: String(Date.now()) } } as never);
}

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
    openTapped(getLastNotificationResponse()); // the tap that started the app
    const tap = addNotificationResponseReceivedListener(openTapped);
    return () => { token.remove(); app.remove(); tap.remove(); };
  }, [userId, isDemoMode]);
}
