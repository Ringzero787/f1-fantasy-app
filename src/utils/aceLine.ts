/**
 * F-198: the ace price line in force. A pick priced above it cannot be the Ace.
 *
 * It comes from the server (config/gameRules.aceMaxPrice, loaded into the remote-config store), so
 * a season can move the line with no store build. The server refuses an ace above its own line
 * whatever the app shows; this only keeps what the app offers in step with what the server allows.
 * The bundled number is the fallback for a missing, unreadable or malformed value.
 */
import { PRICING_CONFIG } from '../config/pricing.config';
import { useRemoteConfigStore } from '../store/remoteConfig.store';

/** A usable line is a whole positive number of dollars; anything else is the bundled fallback. */
export function toAceLine(v: unknown): number {
  return typeof v === 'number' && Number.isInteger(v) && v > 0 ? v : PRICING_CONFIG.ACE_MAX_PRICE;
}

/** For stores and callbacks: the line as of this call. */
export function aceMaxPrice(): number {
  return toAceLine(useRemoteConfigStore.getState().config?.aceMaxPrice);
}

/** For components: re-renders when the line changes. */
export function useAceMaxPrice(): number {
  return useRemoteConfigStore((s) => toAceLine(s.config?.aceMaxPrice));
}
