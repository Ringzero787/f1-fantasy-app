import * as Notifications from 'expo-notifications';
import { Platform } from 'react-native';
import { db, collections, doc, functions, httpsCallable } from '../config/firebase';
import {
  getDoc,
  getDocs,
  query,
  where,
  orderBy,
  updateDoc,
  writeBatch,
  limit,
} from 'firebase/firestore';
import type { Notification, Race, FantasyTeam } from '../types';
import { TEAM_SIZE } from '../config/constants';

// Configure notification behavior
Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowAlert: true,
    shouldPlaySound: true,
    shouldSetBadge: true,
    shouldShowBanner: true,
    shouldShowList: true,
  }),
});

export type PushPermission = 'granted' | 'undetermined' | 'denied';

/** What the phone says now. Never shows a prompt; the web has no phone notifications. */
export async function getPushPermission(): Promise<PushPermission> {
  if (Platform.OS === 'web') return 'denied';
  const p = await Notifications.getPermissionsAsync();
  return p.status === 'granted' ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
}

/** Shows the phone's own prompt. Only ever called from a button the player pressed (F-223). */
export async function askPushPermission(): Promise<PushPermission> {
  await ensureChannel(); // Android 13+ shows no prompt until the app has a channel
  const p = await Notifications.requestPermissionsAsync();
  return p.status === 'granted' ? 'granted' : p.canAskAgain ? 'undetermined' : 'denied';
}

async function ensureChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;
  await Notifications.setNotificationChannelAsync('default', {
    name: 'Default',
    // eslint-disable-next-line import/namespace -- exported at runtime; the rule cannot parse the SDK 58 build file
    importance: Notifications.AndroidImportance.HIGH,
    vibrationPattern: [0, 250, 250, 250],
  });
}

/**
 * Save this phone's Expo push token to the signed-in account, if notifications are already allowed.
 * `refreshed` is the new device token when the phone replaced it; `saved` is the token already on
 * the account, so a refresh that changes nothing writes nothing.
 */
export async function registerPushToken(userId: string, refreshed?: Notifications.DevicePushToken, saved?: string | null): Promise<string | null> {
  if ((await getPushPermission()) !== 'granted') return null;
  await ensureChannel();

  try {
    const tokenData = await Notifications.getExpoPushTokenAsync({
      projectId: 'e79dd8e5-5f63-40f9-a153-87c5225a2516',
      // without this the call asks the phone again, which fires the refresh listener again
      ...(refreshed ? { devicePushToken: refreshed } : {}),
    });
    const token = tokenData.data;
    if (refreshed && token === saved) return token;

    // The server also takes the token off any other account that had it. Until that function is
    // live, or if it fails, the account's own field is written as before.
    try {
      await httpsCallable(functions, 'savePushToken')({ token });
    } catch {
      await updateDoc(doc(db, 'users', userId), { pushToken: token });
    }

    return token;
  } catch (error) {
    console.warn('Failed to get push token:', error);
    return null;
  }
}

/**
 * Read whether the incomplete-team reminder is enabled (default on).
 * Server `notifyIncompleteTeams` honours users/{uid}.notificationPrefs.incompleteTeamReminder.
 */
export async function getIncompleteTeamReminderPref(userId: string): Promise<boolean> {
  try {
    const snap = await getDoc(doc(db, 'users', userId));
    return snap.data()?.notificationPrefs?.incompleteTeamReminder !== false;
  } catch {
    return true;
  }
}

/** Enable/disable the server-side incomplete-team reminder for this user. */
export async function setIncompleteTeamReminderPref(userId: string, enabled: boolean): Promise<void> {
  await updateDoc(doc(db, 'users', userId), {
    'notificationPrefs.incompleteTeamReminder': enabled,
  });
}

/** How long sign-out waits for the token to come off the account; offline, the write never answers. */
const REMOVE_WAIT_MS = 3000;

/**
 * Remove the push token on sign-out, while the account can still write. If that does not land in
 * time the phone itself stops receiving, and the next sign-in here takes the token over.
 */
export async function removePushToken(userId: string): Promise<void> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      updateDoc(doc(db, 'users', userId), { pushToken: null }),
      new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), REMOVE_WAIT_MS); }),
    ]);
  } catch (error) {
    console.warn('Failed to remove push token:', error);
    await Notifications.unregisterForNotificationsAsync().catch(() => undefined);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Schedule a local notification reminding the user their team is incomplete
 * before the next race qualifying session. Cancels any existing reminder first.
 */
export async function scheduleIncompleteTeamReminder(
  race: Race,
  team: FantasyTeam,
): Promise<void> {
  // Cancel existing reminders first
  await cancelIncompleteTeamReminders();

  const isIncomplete = team.drivers.length < TEAM_SIZE || !team.constructor;
  if (!isIncomplete) return;

  const qualifyingTime = race.schedule.qualifying instanceof Date
    ? race.schedule.qualifying
    : new Date(race.schedule.qualifying);

  // 3 days before qualifying
  const reminderTime = new Date(qualifyingTime.getTime() - 3 * 24 * 60 * 60 * 1000);
  const now = new Date();

  if (reminderTime <= now) return; // Already past reminder window

  const daysUntil = Math.ceil((qualifyingTime.getTime() - now.getTime()) / (1000 * 60 * 60 * 24));

  const missingParts: string[] = [];
  if (team.drivers.length < TEAM_SIZE) {
    missingParts.push(`${TEAM_SIZE - team.drivers.length} driver${TEAM_SIZE - team.drivers.length > 1 ? 's' : ''}`);
  }
  if (!team.constructor) {
    missingParts.push('a constructor');
  }

  await Notifications.scheduleNotificationAsync({
    content: {
      title: 'Your team is incomplete!',
      body: `${race.name} starts in ${daysUntil} days. Add ${missingParts.join(' and ')} to earn points.`,
      data: { type: 'incomplete_team', raceId: race.id, teamId: team.id },
    },
    trigger: {
      type: Notifications.SchedulableTriggerInputTypes.DATE,
      date: reminderTime,
    },
    identifier: 'incomplete-team-reminder',
  });
}

/**
 * Cancel incomplete team reminder notifications
 */
async function cancelIncompleteTeamReminders(): Promise<void> {
  await Notifications.cancelScheduledNotificationAsync('incomplete-team-reminder');
}

/**
 * Cancel all scheduled notifications (on sign-out)
 */
export async function cancelAllScheduledNotifications(): Promise<void> {
  await Notifications.cancelAllScheduledNotificationsAsync();
}

/**
 * Fetch notifications for a user from Firestore
 */
export async function getNotifications(userId: string): Promise<Notification[]> {
  const q = query(
    collections.notifications,
    where('userId', '==', userId),
    orderBy('createdAt', 'desc'),
    limit(50),
  );
  const snapshot = await getDocs(q);
  return snapshot.docs.map((d) => {
    const data = d.data();
    return {
      id: d.id,
      userId: data.userId,
      type: data.type,
      title: data.title,
      body: data.body,
      data: data.data,
      read: data.read ?? false,
      createdAt: data.createdAt?.toDate?.() ?? new Date(data.createdAt),
    } as Notification;
  });
}

/**
 * Mark a single notification as read
 */
export async function markAsRead(notificationId: string): Promise<void> {
  const ref = doc(db, 'notifications', notificationId);
  await updateDoc(ref, { read: true });
}

/**
 * Mark all notifications as read for a user
 */
export async function markAllAsRead(userId: string): Promise<void> {
  const q = query(
    collections.notifications,
    where('userId', '==', userId),
    where('read', '==', false),
  );
  const snapshot = await getDocs(q);
  if (snapshot.empty) return;

  const batch = writeBatch(db);
  snapshot.docs.forEach((d) => {
    batch.update(d.ref, { read: true });
  });
  await batch.commit();
}
