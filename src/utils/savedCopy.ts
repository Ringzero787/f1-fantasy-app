/**
 * F-216: the last good server answer, kept on the phone so a screen has something true to draw
 * before (or without) the network. Reads never throw and writes never block: a missing or damaged
 * copy is the same as none. Nothing secret goes here (AsyncStorage is plain text).
 */
const PREFIX = 'saved:';

async function store() {
  return (await import('@react-native-async-storage/async-storage')).default;
}

export async function readSaved<T>(key: string): Promise<T | null> {
  try {
    const raw = await (await store()).getItem(PREFIX + key);
    return raw ? (JSON.parse(raw) as T) : null;
  } catch {
    return null;
  }
}

/** Counts the times something was forgotten. Take it before a read, pass it to writeSaved after. */
let epoch = 0;
export const savedEpoch = (): number => epoch;

/** With `since`, nothing is written if anything was forgotten after that read began (sign-out, leaving). */
export async function writeSaved(key: string, value: unknown, since?: number): Promise<void> {
  try {
    const s = await store();
    if (since !== undefined && since !== epoch) return;
    await s.setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* the next good answer is saved instead */ }
}

/** Forget every copy whose key starts with `keyPrefix`. */
export async function clearSaved(keyPrefix: string): Promise<void> {
  epoch += 1;
  await removeKeys((k) => k.startsWith(PREFIX + keyPrefix));
}

/** Forget the copies of every league not in `leagueIds` (left, removed from, deleted). */
export async function keepOnlyLeagues(leagueIds: readonly string[]): Promise<void> {
  const keep = new Set(leagueIds);
  await removeKeys((k) => k.startsWith(`${PREFIX}league:`) && !keep.has(k.split(':')[2]));
}

async function removeKeys(match: (key: string) => boolean): Promise<void> {
  try {
    const s = await store();
    const keys = (await s.getAllKeys()).filter(match);
    await Promise.all(keys.map((k) => s.removeItem(k)));
  } catch { /* nothing readable, nothing to forget */ }
}
