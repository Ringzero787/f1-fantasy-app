/**
 * F-227: an invite link, in the forms the app shares: `theundercut://join/CODE` (the landing page)
 * and `https://undercut.humannpc.com/join?code=CODE` (email, share text). There is no /join screen;
 * the router used to look for one and show "Unmatched Route" when the link started the app.
 */
const IN_PATH = /\/join\/([A-Za-z0-9]+)\/?(?:[?#]|$)/;
const IN_QUERY = /\/join(?:\.html)?\/?\?(?:[^#]*&)?code=([A-Za-z0-9]+)/;
const ANY_JOIN = /\/join(?:\.html)?(?:[/?#]|$)/;

export function inviteCode(url: string): string | null {
  const m = IN_PATH.exec(url) ?? IN_QUERY.exec(url);
  return m ? m[1].toUpperCase() : null;
}

/**
 * Where a link that opens the app should go. An invite never names a screen: its code is held below
 * and the home screen opens the join form, now or after sign-in. So the app starts as it always
 * does, or ('' is no navigation to the router) stays where it is. Anything else is left alone.
 */
export function landingFor(url: string, initial: boolean): string {
  // a provider's sign-in redirect is collected by the browser session that opened it (F-094)
  if (url.includes('/auth/') || !ANY_JOIN.test(url)) return url;
  return initial ? '/' : '';
}

// In memory only: a code is good for this run of the app.
let waiting: string | null = null;
let startSeen = false;
const listeners = new Set<() => void>();

/**
 * `initial`: the link that started the app. Both the router and the root layout report it, because
 * the router stops waiting for it after 150 ms; it counts once.
 */
export function holdInvite(url: string, initial: boolean): void {
  if (url.includes('/auth/')) return;
  if (initial) { if (startSeen) return; startSeen = true; }
  const code = inviteCode(url);
  if (!code) return;
  waiting = code;
  listeners.forEach((l) => l());
}
export function heldInvite(): string | null { return waiting; }
/** Hands the code over once, so two home screens cannot both open the form. */
export function takeInvite(): string | null { const c = waiting; waiting = null; if (c) listeners.forEach((l) => l()); return c; }
export function onInvite(listener: () => void): () => void { listeners.add(listener); return () => { listeners.delete(listener); }; }
