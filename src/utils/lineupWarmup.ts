/**
 * F-183: when the picker may warm the lineup save callable, and the version tag a save carries. Pure.
 *
 * applyLineupSecure is a first-generation function that is usually cold, and a cold start is
 * 2–3 s on top of the save. The picker sends one warm-up call when it opens, so the instance is
 * up by the time the player presses Save. An instance stays warm for some minutes, so once every
 * five minutes in an app session is enough.
 */
export const LINEUP_WARMUP_THROTTLE_MS = 5 * 60 * 1000;

/** Warm now? The first time in the session, then at most once every five minutes. */
export function shouldWarmLineup(lastWarmMs: number | null, now: number): boolean {
  return lastWarmMs === null || now - lastWarmMs >= LINEUP_WARMUP_THROTTLE_MS;
}

/** The app version and platform a save sends for the server's log line, cut to short strings. */
export function lineupClientTag(version: string | null | undefined, platform: string | null | undefined): { version: string; platform: string } {
  return {
    version: (typeof version === 'string' && version ? version : 'unknown').slice(0, 32),
    platform: (typeof platform === 'string' && platform ? platform : 'unknown').slice(0, 16),
  };
}
