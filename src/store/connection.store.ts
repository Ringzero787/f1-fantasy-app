import { create } from 'zustand';

/**
 * F-216: whether the last server read got through, and when one last did. Fed by the reads the app
 * makes anyway (no connectivity library): the screens use it to say OFFLINE or how old the data is.
 */
interface ConnectionState {
  offline: boolean;
  lastServerAt: number | null;
  reached: (at?: number) => void;
  unreachable: () => void;
}

export const useConnectionStore = create<ConnectionState>((set, get) => ({
  offline: false,
  lastServerAt: null,
  reached: (at = Date.now()) => set({ offline: false, lastServerAt: at }),
  unreachable: () => { if (!get().offline) set({ offline: true }); },
}));

/** A read that failed because the server could not be reached, not because it said no. */
export function isUnreachable(e: unknown): boolean {
  const code = String((e as { code?: unknown })?.code ?? '');
  return /(^|\/)(unavailable|deadline-exceeded|network-request-failed)$/.test(code);
}

/** Data older than this says so even when the phone is online. */
export const STALE_AFTER_MS = 60 * 60 * 1000;

/** The line above a screen's data, or null when it is fresh. */
export function freshnessLabel(offline: boolean, lastServerAt: number | null, nowMs: number): string | null {
  const age = lastServerAt == null ? null : Math.max(0, nowMs - lastServerAt);
  if (!offline && (age == null || age < STALE_AFTER_MS)) return null;
  const min = age == null ? null : Math.floor(age / 60_000);
  const ago = min == null ? null : min < 1 ? 'JUST NOW' : min < 60 ? `${min} MIN AGO` : min < 48 * 60 ? `${Math.floor(min / 60)} H AGO` : `${Math.floor(min / 1440)} DAYS AGO`;
  const updated = ago ? `UPDATED ${ago}` : null;
  return offline ? ['OFFLINE', updated].filter(Boolean).join(' · ') : updated;
}
