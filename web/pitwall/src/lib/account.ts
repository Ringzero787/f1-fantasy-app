/** The signed-in user's real team and the next round, read from the same documents the app reads. */
import { firestore } from './firebase';
import { currentSeason } from './seasonApi';
import { aceFreezeTime, aceOutlivesLineup, countdown, lockTime, nextSession, type RaceSchedule } from './lock';

export interface Account {
  teamName: string | null; bank: number | null; leagueName: string | null; roundLabel: string | null;
  firstSession: string | null; locksIn: string | null;
  /**
   * F-103: the team's own `isLocked`, which is the lock that is ENFORCED. The schedule-derived
   * countdown cannot be trusted on its own: `autoLockTeams` runs every fifteen minutes over
   * races locking within the next hour, so `isLocked` goes true up to an hour before qualifying.
   * A header counting down to a deadline that has already passed is the offer-then-refuse this
   * portal keeps having to be fixed for.
   */
  lineupLocked: boolean;
  /**
   * F-098: when the ace stops moving, as epoch ms — but only on a weekend where that is later
   * than the roster lock, which in practice means a sprint weekend. Null the rest of the time,
   * because on a normal weekend the two coincide and `locksIn` has already said it.
   *
   * A moment rather than a formatted countdown on purpose: this loads once and never ticks, so
   * `aceFreezeLine` derives the words at render time instead (F-102).
   */
  aceFreezesAtMs: number | null;
  /**
   * F-103: when the lineup locks, epoch ms, for the same reason — `locksIn` below is a string
   * computed once at sign-in, so a tab open across the deadline would count down past it for
   * ever. The header takes the later of this and `lineupLocked`.
   */
  locksAtMs: number | null;
  /** the name the app shows for this person (users document), null when there is none */
  displayName: string | null;
}
export const EMPTY_ACCOUNT: Account = { teamName: null, bank: null, leagueName: null, roundLabel: null, firstSession: null, locksIn: null, aceFreezesAtMs: null, locksAtMs: null, lineupLocked: false, displayName: null };

const toDate = (v: unknown): Date | undefined => (v && typeof (v as { toDate?: () => Date }).toDate === 'function' ? (v as { toDate: () => Date }).toDate() : undefined);

export async function loadAccount(uid: string): Promise<Account> {
  const { m, db } = await firestore();
  const out: Account = { ...EMPTY_ACCOUNT };
  // The app's profile reads users/{uid}.displayName, not the Auth profile, so that is the name to show and edit (F-100).
  const me = await m.getDoc(m.doc(db, 'users', uid)).catch(() => null);
  out.displayName = typeof me?.data()?.displayName === 'string' ? (me.data()!.displayName as string) : null;
  const teams = await m.getDocs(m.query(m.collection(db, 'fantasyTeams'), m.where('userId', '==', uid), m.limit(2)));
  const team = teams.docs[0]?.data();
  if (team) {
    out.teamName = typeof team.name === 'string' ? team.name : null;
    out.lineupLocked = team.isLocked === true || team.lockStatus?.canModify === false;
    out.bank = typeof team.budget === 'number' ? team.budget : null;
    if (typeof team.leagueId === 'string') {
      const league = await m.getDoc(m.doc(db, 'leagues', team.leagueId)).catch(() => null);
      out.leagueName = (league?.data()?.name as string | undefined) ?? null;
    }
  }
  // The round being run, else the next one. Asking only for `upcoming` skipped the weekend in
  // progress, so the bar announced the next race while every projection on the page was for the one
  // being run — the page contradicted itself from the first line.
  const season = await currentSeason();
  const rounds = !season ? null : await m.getDocs(m.query(
    m.collection(db, 'races'),
    m.where('seasonId', '==', season),
    m.where('status', 'in', ['in_progress', 'upcoming']),
    m.orderBy('round'),
    m.limit(6),
  )).catch(() => null);
  const docs = (rounds?.docs ?? []).map((d) => d.data());
  const race = docs.find((r) => r.status === 'in_progress') ?? docs[0];
  if (race) {
    const s = (race.schedule ?? {}) as Record<string, unknown>;
    const schedule: RaceSchedule = { fp1: toDate(s.fp1), fp2: toDate(s.fp2), fp3: toDate(s.fp3), sprintQualifying: toDate(s.sprintQualifying), sprint: toDate(s.sprint), qualifying: toDate(s.qualifying), race: toDate(s.race) };
    out.roundLabel = `RD ${race.round} · ${String(race.city ?? race.country ?? race.name ?? '').toUpperCase()}`;
    out.firstSession = nextSession(schedule, new Date());
    const hasSprint = race.hasSprint === true;
    const locksAt = lockTime(schedule, hasSprint);
    out.locksAtMs = locksAt ? locksAt.getTime() : null;
    out.locksIn = countdown(new Date(), locksAt);
    // Only worth a line when the ace genuinely outlives the lineup — see Account.aceFreezesAtMs.
    if (aceOutlivesLineup(schedule, hasSprint)) {
      const at = aceFreezeTime(schedule, hasSprint);
      out.aceFreezesAtMs = at ? at.getTime() : null;
    }
  }
  return out;
}
