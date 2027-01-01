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

/** Where a link that opens the app should land. Anything that is not an invite is left as it is. */
export function landingFor(url: string): string {
  // a provider's sign-in redirect is collected by the browser session that opened it (F-094)
  if (url.includes('/auth/')) return url;
  const code = inviteCode(url);
  if (code) return `/(simple)?join=true&code=${code}`;
  return ANY_JOIN.test(url) ? '/' : url;
}

// Signed out, the link lands on the sign-in page; the code waits here for the player to sign in.
// In memory only: a code is good for this run of the app.
let waiting: string | null = null;
export function holdInvite(code: string | null): void { waiting = code; }
export function takeInvite(): string | null { const c = waiting; waiting = null; return c; }
