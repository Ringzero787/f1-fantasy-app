/** F-221: reading the chosen name. Apart from profileNames.ts so that loading it opens nothing: scoring uses it. */
import type * as admin from 'firebase-admin';

/** The chosen name on a users document; '' when there is none. */
export const chosenName = (user: Record<string, unknown> | undefined): string => (typeof user?.profileName === 'string' ? user.profileName : '');

/** The chosen names as they are now, held until the transaction commits. Ids that cannot be one are skipped. */
export async function chosenNow(db: admin.firestore.Firestore, tx: admin.firestore.Transaction, uids: unknown[]): Promise<Map<string, string>> {
  const ids = [...new Set(uids)].filter((u): u is string => typeof u === 'string' && !!u && !u.includes('/'));
  return ids.length ? new Map((await tx.getAll(...ids.map((u) => db.collection('users').doc(u)))).map((d) => [d.id, chosenName(d.data())])) : new Map();
}
