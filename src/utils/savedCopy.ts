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

export async function writeSaved(key: string, value: unknown): Promise<void> {
  try {
    await (await store()).setItem(PREFIX + key, JSON.stringify(value));
  } catch { /* the next good answer is saved instead */ }
}

/** Forget every copy whose key starts with `keyPrefix`. */
export async function clearSaved(keyPrefix: string): Promise<void> {
  try {
    const s = await store();
    const keys = (await s.getAllKeys()).filter((k) => k.startsWith(PREFIX + keyPrefix));
    await Promise.all(keys.map((k) => s.removeItem(k)));
  } catch { /* nothing readable, nothing to forget */ }
}
