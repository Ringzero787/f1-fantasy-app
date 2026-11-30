/**
 * F-183: the two non-plan fields applyLineupSecure accepts. Pure, so the tests run without Firestore.
 *
 * - `warmup: true` — the picker sends this when it opens, so the 2–3 s cold start happens while the
 *   player is choosing, not when they press Save. The handler returns before any Firestore read.
 * - `client: { version, platform }` — the app version and platform, for the log line only. It is
 *   the caller's word, so it is never trusted for anything: anything that is not a short plain
 *   string is dropped.
 */

/** Is this call a warm-up? Only the literal `true` counts. */
export function isWarmup(data: unknown): boolean {
  return !!data && typeof data === 'object' && (data as { warmup?: unknown }).warmup === true;
}

const VERSION_RE = /^[0-9A-Za-z.+-]{1,32}$/;
const PLATFORM_RE = /^[a-z]{1,16}$/;

/** The client's version and platform when both look like what the app sends, else nulls. */
export function clientTag(data: unknown): { version: string | null; platform: string | null } {
  const c = data && typeof data === 'object' ? (data as { client?: unknown }).client : undefined;
  if (!c || typeof c !== 'object') return { version: null, platform: null };
  const { version, platform } = c as { version?: unknown; platform?: unknown };
  return {
    version: typeof version === 'string' && VERSION_RE.test(version) ? version : null,
    platform: typeof platform === 'string' && PLATFORM_RE.test(platform) ? platform : null,
  };
}
