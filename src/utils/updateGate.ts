/** The decision behind the launch-time update prompt (src/components/AppUpdateGate.tsx). */
import type { AppVersionConfig } from '../services/remoteConfig.service';

/**
 * Compare two dotted version strings (e.g. "2.1.6" vs "2.10.0").
 * Returns -1 if a<b, 0 if equal, 1 if a>b. Non-numeric segments → 0.
 * Returns null if either string can't be parsed (caller should fail open).
 */
function compareVersions(a: string, b: string): number | null {
  const pa = a.split('.').map((n) => parseInt(n, 10));
  const pb = b.split('.').map((n) => parseInt(n, 10));
  if (pa.some(isNaN) || pb.some(isNaN)) return null;
  const len = Math.max(pa.length, pb.length);
  for (let i = 0; i < len; i++) {
    const x = pa[i] ?? 0;
    const y = pb[i] ?? 0;
    if (x < y) return -1;
    if (x > y) return 1;
  }
  return 0;
}

const below = (a: unknown, b: unknown): boolean =>
  a != null && b != null && compareVersions(String(a), String(b)) === -1;

/**
 * True when this device's system is older than the store's newest build accepts (`minOs`). Anything
 * missing or unreadable is "no limit", which leaves the version rules as they were.
 */
function osTooOld(minOs: unknown, os: string, osVersion: string | number | undefined): boolean {
  if (!minOs || typeof minOs !== 'object') return false;
  return below(osVersion, (minOs as Record<string, unknown>)[os]);
}

export interface UpdateGate { mode: 'none' | 'soft' | 'force'; message: string }

const NONE: UpdateGate = { mode: 'none', message: '' };

export function updateGate(
  current: string | null,
  config: Pick<AppVersionConfig, 'minVersion' | 'latestVersion' | 'updateMessage' | 'minOs'>,
  os: string,
  osVersion: string | number | undefined,
): UpdateGate {
  if (!current || osTooOld(config.minOs, os, osVersion)) return NONE;
  const { minVersion, latestVersion, updateMessage } = config;
  if (below(current, minVersion)) {
    return { mode: 'force', message: updateMessage || 'A newer version is required to keep playing. Please update to continue.' };
  }
  if (below(current, latestVersion)) {
    return { mode: 'soft', message: updateMessage || 'A new version of Undercut is available with the latest features and fixes.' };
  }
  return NONE;
}
