/**
 * The custom claims to set when granting or revoking admin. Every other claim is kept: setting
 * `{ admin }` alone replaced the whole set, which dropped a Pit Wall pass holder's `pw` claim and
 * locked them out of paid pages until their pass was next written (pitwall/passStore.ts merges
 * for the same reason). A revoked admin has the claim removed, not left as `false`.
 */
export function adminClaims(existing: Record<string, unknown> | null | undefined, isAdmin: boolean): Record<string, unknown> {
  const claims = { ...(existing ?? {}) };
  if (isAdmin) claims.admin = true;
  else delete claims.admin;
  return claims;
}
