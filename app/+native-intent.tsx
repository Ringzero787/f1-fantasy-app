import { holdInvite, inviteCode, landingFor } from '../src/utils/inviteLink';

/** expo-router asks this where every link that opens the app should go, before it picks a screen (F-227). */
export function redirectSystemPath({ path }: { path: string; initial: boolean }): string {
  try {
    const to = landingFor(path);
    if (to !== path) holdInvite(inviteCode(path));
    return to;
  } catch {
    return '/';
  }
}
