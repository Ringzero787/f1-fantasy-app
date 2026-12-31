/**
 * F-216: is this phone already signed in as `uid`? Firebase answers that only after a call to its
 * own server (reloadAndSetCurrentUserOrClear, 30 s timeout), so the app waited on the network to
 * open. The session itself is on the phone: this reads the entry Firebase keeps in AsyncStorage.
 *
 * The auth store alone is not enough. It lives in the keychain, which survives a reinstall on iOS;
 * Firebase's entry does not, so a fresh install finds no entry here and waits for Firebase.
 * It only decides which screen opens first: every read and write is still checked by the server,
 * and when Firebase answers "signed out" the app goes to sign-in.
 */
export async function hasSavedSession(uid: string, apiKey: string = process.env.EXPO_PUBLIC_FIREBASE_API_KEY || ''): Promise<boolean> {
  try {
    const AsyncStorage = (await import('@react-native-async-storage/async-storage')).default;
    const raw = await AsyncStorage.getItem(`firebase:authUser:${apiKey}:[DEFAULT]`);
    return !!raw && JSON.parse(raw)?.uid === uid;
  } catch {
    return false;
  }
}
