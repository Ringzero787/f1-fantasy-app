/**
 * F-223: join a league by its code in one transaction: the member row and the team's league are
 * written together or not at all. The app did this in about eleven steps, and a failure after the
 * member row left a player in the league with no team in it.
 *
 * The rules of joining are the ones firestore.rules hold for the app's own writes (memberMayJoin):
 * room in the league, and pending when the owner approves players. The refusals use the app's words.
 * The team keeps its lineup, points and lock. `memberCount` is left to onLeagueMemberWritten (F-059).
 */
import * as functions from 'firebase-functions';
import * as admin from 'firebase-admin';
import { warnIfNoAppCheck } from '../utils/appCheck';
import { charterActive } from '../charter/charter';
import { isApproved, memberLimit } from '../charter/membership';
import { isUsableLeagueId } from '../utils/leagueId';
import { chosenName } from '../users/profileNames';

const db = admin.firestore();
const { HttpsError } = functions.https;

/** A repeat of a join this recent is the same request again: its first answer was lost on the way. */
const REPEAT_MS = 10 * 60 * 1000;

export interface JoinResult { leagueId: string; status: 'approved' | 'pending'; teamLinked: boolean }

export const joinLeagueSecure = functions.https.onCall(async (data, context): Promise<JoinResult> => {
  if (!context.auth) throw new HttpsError('unauthenticated', 'Must be authenticated');
  warnIfNoAppCheck(context, 'joinLeagueSecure');
  const uid = context.auth.uid;
  const code = typeof data?.code === 'string' ? data.code.trim().toUpperCase() : '';
  if (!code || code.length > 32) throw new HttpsError('not-found', 'Invalid invite code');
  const teamId = typeof data?.teamId === 'string' && data.teamId ? data.teamId : null;

  return db.runTransaction(async (tx) => {
    const now = Date.now();
    const [found, mine, user] = await Promise.all([
      tx.get(db.collection('leagues').where('inviteCode', '==', code).limit(1)),
      tx.get(db.collection('fantasyTeams').where('userId', '==', uid)),
      tx.get(db.doc(`users/${uid}`)),
    ]);
    if (found.empty) throw new HttpsError('not-found', 'Invalid invite code');
    const leagueRef = found.docs[0].ref;
    const league = found.docs[0].data();
    const team = teamId ? mine.docs.find((d) => d.id === teamId) : undefined;
    if (teamId && !team) throw new HttpsError('not-found', 'Team not found');
    // the whole list, so two players cannot both take the last place
    const members = await tx.get(leagueRef.collection('members'));
    const me = members.docs.find((d) => d.id === uid)?.data();
    const teamHere = team?.data().leagueId === leagueRef.id;
    // one team per player per league
    const otherTeamHere = mine.docs.some((d) => d.id !== teamId && d.data().leagueId === leagueRef.id);
    // Moving a team out of a league its player is still in would leave that league a member with no
    // team. An id left over from a league that is gone, or that removed the player, holds nothing.
    const from = team?.data().leagueId;
    let teamTaken = false;
    if (from && !teamHere && isUsableLeagueId(from)) {
      const [old, row] = await tx.getAll(db.doc(`leagues/${from}`), db.doc(`leagues/${from}/members/${uid}`));
      teamTaken = old.exists && row.exists;
    }
    const link = () => {
      if (team && !teamHere && !otherTeamHere) tx.update(team.ref, { leagueId: leagueRef.id, updatedAt: admin.firestore.FieldValue.serverTimestamp() });
      return !!team && (teamHere || !otherTeamHere);
    };

    if (me) {
      // A repeat, or a join that stopped half-way in an older app, is finished rather than refused.
      const joinedAt = typeof me.joinedAt?.toMillis === 'function' ? me.joinedAt.toMillis() : 0;
      const unfinished = team ? teamHere || (!teamTaken && !otherTeamHere) : !otherTeamHere && now - joinedAt <= REPEAT_MS;
      if (!unfinished) throw new HttpsError('already-exists', 'Already a member of this league');
      return { leagueId: leagueRef.id, status: isApproved(me) ? 'approved' : 'pending', teamLinked: link() };
    }
    if (teamTaken) throw new HttpsError('failed-precondition', 'Your team is in another league. Leave that league first.');

    const approved = members.docs.filter((d) => isApproved(d.data())).length;
    if (approved >= memberLimit(league, charterActive(league, now))) throw new HttpsError('failed-precondition', 'League is full');
    const pending = league.settings?.requireApproval === true || (typeof league.charter?.expiresAt === 'number' && league.charter.expiresAt > now);
    tx.create(leagueRef.collection('members').doc(uid), {
      leagueId: leagueRef.id,
      userId: uid,
      displayName: chosenName(user.data()), // F-221: never the name the phone sends
      role: 'member',
      status: pending ? 'pending' : 'approved',
      totalPoints: 0,
      rank: pending ? 0 : approved + 1,
      joinedAt: admin.firestore.FieldValue.serverTimestamp(),
    });
    return { leagueId: leagueRef.id, status: pending ? 'pending' as const : 'approved' as const, teamLinked: link() };
  });
});
