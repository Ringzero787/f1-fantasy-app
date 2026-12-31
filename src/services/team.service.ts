import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  updateDoc,
  addDoc,
  deleteDoc,
  query,
  where,
  orderBy,
  limit,
  serverTimestamp,
  increment,
} from 'firebase/firestore';
import { db, functions, httpsCallable } from '../config/firebase';
import { dirtyMetadataKeys } from '../utils/syncDirty';
import { BUDGET, TEAM_SIZE } from '../config/constants';
import { shouldWarmLineup } from '../utils/lineupWarmup';

/**
 * A roster callable returns the team as it reads after the write (see
 * projectTeam in functions/src/teams/teamOperations.ts). Adopting it saves the
 * getDoc round-trip that used to follow every transfer. Timestamps cross the
 * callable boundary as {_seconds,_nanoseconds} or ISO strings; normalise the
 * two the app reads to Dates like createTeam does.
 */
function toDate(v: unknown): Date | undefined {
  if (v instanceof Date) return v;
  if (typeof v === 'string' || typeof v === 'number') {
    const d = new Date(v);
    return Number.isNaN(d.getTime()) ? undefined : d;
  }
  if (v && typeof v === 'object') {
    const o = v as { _seconds?: number; seconds?: number };
    const secs = o._seconds ?? o.seconds;
    if (typeof secs === 'number') return new Date(secs * 1000);
  }
  return undefined;
}

export function teamFromCallable(raw: unknown, expectedTeamId: string): FantasyTeam | null {
  if (!raw || typeof raw !== 'object') return null;
  const t = raw as Record<string, unknown>;
  // Shape and identity: a payload for another team (a mis-deployed function
  // version, a wrong-team response) must fall through to the rules-checked read.
  if (t.id !== expectedTeamId || !Array.isArray(t.drivers)) return null;
  const createdAt = toDate(t.createdAt);
  const updatedAt = toDate(t.updatedAt);
  return {
    ...t,
    ...(createdAt ? { createdAt } : {}),
    ...(updatedAt ? { updatedAt } : {}),
  } as unknown as FantasyTeam;
}

// ─── Server-authoritative roster callables ───
// All roster/budget mutations go through Cloud Functions: prices are read
// server-side inside a transaction, fees are computed by ONE implementation
// (quoteSale in functions/src/teams/teamOperations.ts), and sold entities'
// points are banked with the compensating totalPoints decrement. Direct
// Firestore writes to drivers/constructor/budget/totalSpent are denied by
// security rules.
const callAddDriver = httpsCallable(functions, 'addDriverSecure');
const callRemoveDriver = httpsCallable(functions, 'removeDriverSecure');
const callSetConstructor = httpsCallable(functions, 'setConstructorSecure');
const callRemoveConstructor = httpsCallable(functions, 'removeConstructorSecure');
const callBuildTeam = httpsCallable(functions, 'buildTeamSecure');
const callQuoteSale = httpsCallable(functions, 'quoteSaleSecure');
// F-176: a whole lineup change in one call
// F-217: 20 s, not the default 70: a save that got no answer is safe to send again
const callApplyLineup = httpsCallable(functions, 'applyLineupSecure', { timeout: 20_000 });
// F-199: reopen a locked lineup for the weekend
const callUnlockLineup = httpsCallable(functions, 'unlockLineupSecure');

/** F-176: what applyLineupSecure takes (besides the team id). */
export interface LineupPlanInput {
  sellDrivers: string[];
  sellConstructor: boolean;
  buyConstructor: { id: string; contractLength?: number } | null;
  buyDrivers: Array<{ id: string; contractLength?: number }>;
  /** F-183: the app version and platform, for the server's log line only. */
  client?: { version: string; platform: string };
  /** F-217: makes sending the same save twice safe */
  saveId?: string;
  /** F-217: what the player was looking at; the server refuses, with the reason, when it no longer holds */
  expect?: { roster: string[]; prices: Record<string, number>; before: number | null };
}

// F-183: when this app session last warmed applyLineupSecure (module state, so it lasts the session).
let lastLineupWarm: number | null = null;
let lastCreateWarm: number | null = null;

export { isMissingCallable } from '../utils/callableErrors';
const callCheckTeamName = httpsCallable<{ name: string; excludeTeamId?: string }, { available: boolean }>(functions, 'checkTeamNameAvailable');
const callCreateTeam = httpsCallable<{ name: string; leagueId: string | null } | { warmup: true }, Record<string, unknown>>(functions, 'createTeamSecure');

/**
 * Is this team name free? Asked of the server (F-059): the old global
 * `where('name','==',…)` query is why any signed-in user could read any team,
 * and it stops working once fantasyTeams reads are scoped.
 */
async function assertTeamNameAvailable(name: string, excludeTeamId?: string): Promise<void> {
  const res = await callCheckTeamName(excludeTeamId ? { name, excludeTeamId } : { name });
  if (!res.data.available) throw new Error('A team with this name already exists');
}

export interface SaleQuote {
  marketPrice: number;
  earlyTermFee: number;
  saleReturn: number;
  feeWaived: boolean;
  bankedPoints: number;
}
import type {
  FantasyTeam,
  FantasyDriver,
  FantasyConstructor,
  LockStatus,
  Driver,
  Constructor,
  Transaction,
  TeamSelectionState,
} from '../types';
import { driverService } from './driver.service';
import { constructorService } from './constructor.service';

const teamsCollection = collection(db, 'fantasyTeams');
const transactionsCollection = collection(db, 'transactions');

export const teamService = {
  /**
   * Create a new fantasy team
   */
  async createTeam(
    userId: string,
    leagueId: string | null,
    teamName: string
  ): Promise<FantasyTeam> {
    // F-215: one call. createTeamSecure refuses a second team in the league and a name already
    // taken, with the words the two checks here used to show.
    // F-020: createTeamSecure locks the team when the weekend window is already open.
    // A client addDoc always stored isLocked: false, so a team born inside the quali
    // window stayed editable until the next sweep (or through the race, on an old build).
    const res = await callCreateTeam({ name: teamName, leagueId });
    const raw = res.data as Record<string, unknown>;
    const id = typeof raw.id === 'string' ? raw.id : typeof raw.teamId === 'string' ? raw.teamId : '';
    const team = teamFromCallable({ ...raw, id, userId, leagueId, name: typeof raw.name === 'string' && raw.name ? raw.name : teamName, drivers: raw.drivers ?? [] }, id);
    if (!team) throw new Error('Failed to create team');
    return team;
  },

  /**
   * Get team by ID
   */
  async getTeamById(teamId: string): Promise<FantasyTeam | null> {
    const docRef = doc(db, 'fantasyTeams', teamId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      return null;
    }

    return { id: docSnap.id, ...docSnap.data() } as FantasyTeam;
  },

  /**
   * Get user's team in a specific league
   */
  async getUserTeamInLeague(userId: string, leagueId: string): Promise<FantasyTeam | null> {
    const q = query(
      teamsCollection,
      where('userId', '==', userId),
      where('leagueId', '==', leagueId),
      limit(1)
    );
    const snapshot = await getDocsFromServer(q); // F-216: offline must fail, not read as "no team"

    if (snapshot.empty) {
      return null;
    }

    const docSnap = snapshot.docs[0];
    const data = docSnap.data();
    return {
      id: docSnap.id,
      ...data,
      constructor: (data as Record<string, any>)['constructor'] ?? null,
    } as FantasyTeam;
  },

  /**
   * F-204: the same list, from the server or not at all. `getDocs` answers from the local cache
   * when the network is down, and an empty cache reads as "this player has no teams"; a caller
   * that deletes on the answer must not act on that. Rejects when the server cannot be reached.
   */
  async getUserTeamsFromServer(userId: string): Promise<FantasyTeam[]> {
    const snapshot = await getDocsFromServer(query(teamsCollection, where('userId', '==', userId)));
    return snapshot.docs.map((doc) => ({ id: doc.id, ...doc.data() })) as FantasyTeam[];
  },

  /**
   * Get all teams in a league
   */
  async getLeagueTeams(leagueId: string): Promise<FantasyTeam[]> {
    const q = query(
      teamsCollection,
      where('leagueId', '==', leagueId),
      orderBy('totalPoints', 'desc')
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as FantasyTeam[];
  },

  /**
   * F-183: start applyLineupSecure's instance while the player is still picking, so Save does not
   * wait out a 2–3 s cold start. Fire-and-forget: never awaited, any error swallowed (a server
   * without the warm-up branch refuses it as invalid-argument before reading anything). At most
   * once every five minutes per app session. Returns whether a call was sent.
   */
  warmLineup(now: number = Date.now()): boolean {
    if (!shouldWarmLineup(lastLineupWarm, now)) return false;
    lastLineupWarm = now;
    void Promise.resolve().then(() => callApplyLineup({ warmup: true })).catch(() => { /* a warm-up that fails changes nothing */ });
    return true;
  },

  /** F-215: the same warm-up for createTeamSecure, sent when the "Name your team" screen opens. */
  warmCreateTeam(now: number = Date.now()): boolean {
    if (!shouldWarmLineup(lastCreateWarm, now)) return false;
    lastCreateWarm = now;
    void Promise.resolve().then(() => callCreateTeam({ warmup: true })).catch(() => { /* a warm-up that fails changes nothing */ });
    return true;
  },

  /**
   * F-199: spend one of the season's unlocks to reopen this team's lineup until one hour before
   * the race. The server decides; a refusal arrives as the callable's message. Returns the team
   * as the server now holds it.
   */
  async unlockLineup(teamId: string): Promise<FantasyTeam> {
    await callUnlockLineup({ teamId });
    const team = await this.getTeamById(teamId);
    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * F-176: apply a whole lineup change — driver sales, a constructor sale or swap, driver buys — in
   * ONE server call and one transaction (applyLineupSecure), instead of one call per move. All or
   * nothing: a refusal at any step changes nothing.
   */
  async applyLineup(teamId: string, plan: LineupPlanInput): Promise<FantasyTeam> {
    const res: any = await callApplyLineup({ teamId, ...plan });
    const team = teamFromCallable(res?.data?.team, teamId) ?? await this.getTeamById(teamId);
    if (!team) throw new Error('Team not found');
    // The transaction log is best-effort, as for the single moves.
    const log = (type: 'buy' | 'sell', entityType: 'driver' | 'constructor', entityId: string, entityName: string, price: number) =>
      this.recordTransaction({ userId: team.userId, leagueId: team.leagueId, teamId, type, entityType, entityId, entityName, price }).catch(() => { /* best-effort */ });
    for (const sale of (res?.data?.sales ?? []) as Array<{ kind: 'driver' | 'constructor'; id: string; saleReturn: number }>) {
      void log('sell', sale.kind, sale.id, sale.id, sale.saleReturn ?? 0);
    }
    const ctor = res?.data?.boughtConstructor;
    if (ctor) void log('buy', 'constructor', ctor.constructorId, ctor.name || ctor.constructorId, ctor.purchasePrice ?? 0);
    for (const d of (res?.data?.boughtDrivers ?? []) as Array<{ driverId: string; name?: string; purchasePrice?: number }>) {
      void log('buy', 'driver', d.driverId, d.name || d.driverId, d.purchasePrice ?? 0);
    }
    return team;
  },

  /**
   * Add a driver to the team — server-authoritative via addDriverSecure.
   * Price, budget check, lockouts, and lock state are validated server-side
   * inside a transaction.
   */
  async addDriver(
    teamId: string,
    driverId: string,
    contractLength?: number
  ): Promise<FantasyTeam> {
    const res: any = await callAddDriver({ teamId, driverId, contractLength });
    const team = teamFromCallable(res?.data?.team, teamId) ?? await this.getTeamById(teamId);
    if (team) {
      this.recordTransaction({
        userId: team.userId,
        leagueId: team.leagueId,
        teamId,
        type: 'buy',
        entityType: 'driver',
        entityId: driverId,
        entityName: res?.data?.driver?.name || driverId,
        price: res?.data?.driver?.purchasePrice ?? 0,
      }).catch(() => { /* transaction log is best-effort */ });
    }

    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Remove (sell) a driver — server-authoritative via removeDriverSecure.
   * The server banks the driver's points (lockedPoints += pts,
   * totalPoints -= pts) and computes the sale return with the single
   * authoritative fee implementation.
   */
  async removeDriver(teamId: string, driverId: string): Promise<FantasyTeam> {
    const res: any = await callRemoveDriver({ teamId, driverId });
    const team = teamFromCallable(res?.data?.team, teamId) ?? await this.getTeamById(teamId);
    if (team) {
      this.recordTransaction({
        userId: team.userId,
        leagueId: team.leagueId,
        teamId,
        type: 'sell',
        entityType: 'driver',
        entityId: driverId,
        entityName: driverId,
        price: res?.data?.saleReturn ?? 0,
      }).catch(() => { /* transaction log is best-effort */ });
    }

    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Set (buy) team constructor — server-authoritative via setConstructorSecure.
   * If a constructor is already held it is sold server-side in the same
   * transaction with the standard sale quote.
   */
  async setConstructor(teamId: string, constructorId: string, contractLength?: number): Promise<FantasyTeam> {
    const res: any = await callSetConstructor({ teamId, constructorId, contractLength });
    const team = teamFromCallable(res?.data?.team, teamId) ?? await this.getTeamById(teamId);
    if (team) {
      this.recordTransaction({
        userId: team.userId,
        leagueId: team.leagueId,
        teamId,
        type: 'buy',
        entityType: 'constructor',
        entityId: constructorId,
        entityName: res?.data?.constructor?.name || constructorId,
        price: res?.data?.constructor?.purchasePrice ?? 0,
      }).catch(() => { /* transaction log is best-effort */ });
    }

    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Build the initial roster (all drivers + constructor) atomically at server
   * prices. Only valid while the team's roster is empty.
   */
  async buildTeam(
    teamId: string,
    driverIds: string[],
    constructorId: string | null
  ): Promise<FantasyTeam> {
    await callBuildTeam({ teamId, driverIds, constructorId: constructorId || undefined });
    const team = await this.getTeamById(teamId);
    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Get the exact sale quote (fee, return, banked points) the server would
   * apply — for confirm dialogs, so the quoted number IS the charged number.
   */
  async getSaleQuote(
    teamId: string,
    entityType: 'driver' | 'constructor',
    driverId?: string
  ): Promise<SaleQuote> {
    const res: any = await callQuoteSale({ teamId, entityType, driverId });
    return res.data as SaleQuote;
  },

  /**
   * V3: Set ace driver (gets 2x points for that race weekend)
   * Any driver on the team can be ace - must be set before qualifying
   */
  async setAce(teamId: string, driverId: string): Promise<FantasyTeam> {
    const team = await this.getTeamById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    if (!team.lockStatus.canModify) {
      throw new Error('Team is locked and cannot be modified');
    }

    const driverExists = team.drivers.some((d) => d.driverId === driverId);
    if (!driverExists) {
      throw new Error('Driver not in team');
    }

    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      aceDriverId: driverId,
      updatedAt: serverTimestamp(),
    });

    return this.getTeamById(teamId) as Promise<FantasyTeam>;
  },

  /**
   * V3: Clear ace selection
   */
  async clearAce(teamId: string): Promise<FantasyTeam> {
    const team = await this.getTeamById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      aceDriverId: null,
      updatedAt: serverTimestamp(),
    });

    return this.getTeamById(teamId) as Promise<FantasyTeam>;
  },

  /**
   * V3: Update transfer tracking after a transfer is made
   */
  async updateTransferTracking(teamId: string, raceId: string): Promise<void> {
    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      lastTransferRaceId: raceId,
      racesSinceTransfer: 0,
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * V3: Increment races since transfer counter (called after each race)
   */
  async incrementRacesSinceTransfer(teamId: string): Promise<void> {
    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      racesSinceTransfer: increment(1),
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * Remove (sell) constructor — server-authoritative via removeConstructorSecure.
   */
  async removeConstructor(teamId: string): Promise<FantasyTeam> {
    const res: any = await callRemoveConstructor({ teamId });
    const team = teamFromCallable(res?.data?.team, teamId) ?? await this.getTeamById(teamId);
    if (team) {
      this.recordTransaction({
        userId: team.userId,
        leagueId: team.leagueId,
        teamId,
        type: 'sell',
        entityType: 'constructor',
        entityId: 'constructor',
        entityName: 'Constructor',
        price: res?.data?.saleReturn ?? 0,
      }).catch(() => { /* transaction log is best-effort */ });
    }

    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Swap a driver: sell + buy as two server transactions. Not atomic across
   * the pair — if the buy fails after the sell succeeded, the user keeps the
   * sale proceeds and an open slot (same outcome as selling then changing
   * their mind), never an inconsistent roster.
   */
  async swapDriver(teamId: string, oldDriverId: string, newDriverId: string): Promise<FantasyTeam> {
    await callRemoveDriver({ teamId, driverId: oldDriverId });
    try {
      await callAddDriver({ teamId, driverId: newDriverId });
    } catch (err) {
      // Sell succeeded, buy failed — surface the error with honest state.
      const team = await this.getTeamById(teamId);
      const message = err instanceof Error ? err.message : 'Buy failed';
      throw new Error(`Sold ${oldDriverId} but could not buy ${newDriverId}: ${message}. ` +
        `Sale proceeds are in your budget${team ? ` ($${team.budget})` : ''}.`);
    }

    const team = await this.getTeamById(teamId);
    if (!team) throw new Error('Team not found');
    return team;
  },

  /**
   * Update team name
   */
  async updateTeamName(teamId: string, name: string): Promise<FantasyTeam> {
    const team = await this.getTeamById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    // Check for duplicate team name globally (server-side, excluding this team)
    await assertTeamNameAvailable(name, teamId);

    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      name,
      updatedAt: serverTimestamp(),
    });

    return this.getTeamById(teamId) as Promise<FantasyTeam>;
  },

  /**
   * Update team with partial data
   */
  async updateTeam(teamId: string, updates: Partial<Pick<FantasyTeam, 'name' | 'leagueId'>>): Promise<FantasyTeam> {
    const team = await this.getTeamById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    const teamRef = doc(db, 'fantasyTeams', teamId);
    await updateDoc(teamRef, {
      ...updates,
      updatedAt: serverTimestamp(),
    });

    return this.getTeamById(teamId) as Promise<FantasyTeam>;
  },

  /**
   * Sync a team's METADATA to Firestore (name, avatar, ace, leagueId, …).
   *
   * Roster, budget, points, and locks are server-authoritative and are NEVER
   * written from the client — security rules deny them, and the roster
   * callables are the only writers. (The old fullWrite mode replaced the
   * whole drivers array with scoring fields stripped, which DELETED
   * pointsScored/racesHeld server-side on every buy — resetting loyalty
   * bonuses and contract clocks.)
   */
  async syncTeam(team: FantasyTeam): Promise<{ pushed: string[]; refused?: boolean }> {
    // Only the metadata fields this device changed (F-101). A copy rehydrated from storage that
    // nobody edited has no dirty keys and writes nothing, so it can no longer revert a rename made
    // on the Pit Wall portal or another device; an ace change carries the ace fields and not the
    // name. Roster, budget, points and locks are never written from here (rules deny them).
    const keys = dirtyMetadataKeys(team);
    if (keys.length === 0) return { pushed: [] };

    const payload: Record<string, unknown> = {};
    for (const k of keys) payload[k] = (team as unknown as Record<string, unknown>)[k] ?? null;   // Firestore rejects undefined

    // updateDoc (NOT setDoc/merge): syncTeam must only ever UPDATE an existing team. New teams are
    // created via createTeam (addDoc). setDoc/merge would re-create a team that was deleted
    // server-side (e.g. admin cleanup of a duplicate) as an empty "ghost". On not-found we skip.
    const teamRef = doc(db, 'fantasyTeams', team.id);
    try {
      await updateDoc(teamRef, { ...payload, updatedAt: serverTimestamp() });
    } catch (e: any) {
      if (e?.code === 'not-found') {
        console.warn(`[syncTeam] team ${team.id} no longer exists server-side; skipping (not re-creating)`);
        return { pushed: [] };
      }
      // The rules said no (an ace change inside the freeze, say). Re-pushing it every minute would
      // never succeed and would keep a value the scorer will never see on screen; the caller drops
      // the pending keys and takes the server's copy instead.
      if (e?.code === 'permission-denied') {
        console.warn(`[syncTeam] server refused ${keys.join(',')} for ${team.id}; dropping the pending edit`);
        return { pushed: [], refused: true };
      }
      throw e;
    }
    return { pushed: keys };
  },

  /**
   * Sync multiple teams to Firebase
   */
  async syncTeams(teams: FantasyTeam[]): Promise<Array<{ id: string; pushed: string[]; refused?: boolean }>> {
    // Settled, not all-or-nothing: one team's failure must not stop another team's successful
    // push from being forgotten, or its keys would be re-pushed every minute.
    const settled = await Promise.allSettled(teams.map((team) => this.syncTeam(team)));
    return settled.map((r, i) => (r.status === 'fulfilled' ? { id: teams[i].id, ...r.value } : (console.warn(`[syncTeams] ${teams[i].id}: ${(r.reason as Error)?.message ?? r.reason}`), { id: teams[i].id, pushed: [] })));
  },

  /**
   * Delete team
   */
  async deleteTeam(teamId: string): Promise<void> {
    const team = await this.getTeamById(teamId);
    if (!team) {
      throw new Error('Team not found');
    }

    const teamRef = doc(db, 'fantasyTeams', teamId);
    await deleteDoc(teamRef);
  },

  /**
   * Validate team selection
   */
  validateTeamSelection(
    selectedDrivers: Driver[],
    selectedConstructor: Constructor | null,
    budget: number = BUDGET
  ): TeamSelectionState {
    const errors: string[] = [];
    const totalDriverCost = selectedDrivers.reduce((sum, d) => sum + d.price, 0);
    const constructorCost = selectedConstructor?.price || 0;
    const totalCost = totalDriverCost + constructorCost;
    const remainingBudget = budget - totalCost;

    // Validate driver count
    if (selectedDrivers.length > TEAM_SIZE) {
      errors.push(`Maximum ${TEAM_SIZE} drivers allowed`);
    }

    // Validate budget
    if (remainingBudget < 0) {
      errors.push('Budget exceeded');
    }

    // Validate unique drivers
    const uniqueIds = new Set(selectedDrivers.map((d) => d.id));
    if (uniqueIds.size !== selectedDrivers.length) {
      errors.push('Duplicate drivers not allowed');
    }

    const isValid =
      errors.length === 0 &&
      selectedDrivers.length === TEAM_SIZE &&
      selectedConstructor !== null &&
      remainingBudget >= 0;

    return {
      selectedDrivers: selectedDrivers.map((d) => d.id),
      selectedConstructor: selectedConstructor?.id || null,
      totalCost,
      remainingBudget,
      isValid,
      validationErrors: errors,
    };
  },

  /**
   * Record transaction
   */
  async recordTransaction(data: Omit<Transaction, 'id' | 'timestamp'>): Promise<void> {
    await addDoc(transactionsCollection, {
      ...data,
      timestamp: serverTimestamp(),
    });
  },

  /**
   * Get team transactions
   */
  async getTeamTransactions(teamId: string, limitCount: number = 20): Promise<Transaction[]> {
    const q = query(
      transactionsCollection,
      where('teamId', '==', teamId),
      orderBy('timestamp', 'desc'),
      limit(limitCount)
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as Transaction[];
  },

};
