import { holdInvite, landingFor } from '../src/utils/inviteLink';

/** expo-router asks this where every link that opens the app should go, before it picks a screen (F-227). */
export function redirectSystemPath({ path, initial }: { path: string; initial: boolean }): string {
  try {
    holdInvite(path, initial);
    return landingFor(path, initial);
  } catch {
    return initial ? '/' : '';
  }
}
