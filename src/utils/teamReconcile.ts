/**
 * F-204: which teams held on this device the server no longer has.
 *
 * The team store is local-first and used to keep any local team the server's list lacked, from
 * the time teams could exist on a device before they were pushed. Since the roster moved to the
 * server (2026-06) every team is created there, so a team missing from the server's answer is
 * gone: the 2027 season wipe left every player looking at a 2026 team that no save could reach.
 *
 * Only a team of this player that was already held before the server was asked is named. One
 * created while the read was in flight is on the device and not yet in that answer; it stays.
 */
export function teamsServerLacks<T extends { id: string; userId: string }>(
  local: readonly T[],
  server: readonly { id: string }[],
  userId: string,
  heldBefore: ReadonlySet<string>,
): T[] {
  const onServer = new Set(server.map((t) => t.id));
  return local.filter((t) => t.userId === userId && heldBefore.has(t.id) && !onServer.has(t.id));
}
