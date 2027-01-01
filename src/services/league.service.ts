import {
  collection,
  doc,
  getDoc,
  getDocs,
  getDocsFromServer,
  setDoc,
  updateDoc,
  deleteDoc,
  addDoc,
  query,
  where,
  orderBy,
  limit,
  collectionGroup,
  serverTimestamp,
  increment,
  writeBatch,
  startAfter,
  onSnapshot,
  QueryDocumentSnapshot,
  DocumentData,
} from 'firebase/firestore';
import { db, functions, httpsCallable } from '../config/firebase';
import { playerCallable } from './playerCall';
import { isRefusal, neverReached } from '../utils/callableErrors';
import { approvalCap } from '../simple/grid/charter';
import { isUnreachable } from '../store/connection.store';
import { saveLeagueTeams } from './leagueTeamsSaved';
import { savedEpoch } from '../utils/savedCopy';
import {
  INVITE_CODE_LENGTH,
  INVITE_EXPIRY_DAYS,
  DEFAULT_MAX_MEMBERS,
  RACE_POINTS,
  SPRINT_POINTS,
  FASTEST_LAP_BONUS,
  POSITION_GAINED_BONUS,
} from '../config/constants';
import * as Crypto from 'expo-crypto';
import type {
  League,
  LeagueMember,
  LeagueInvite,
  LeagueSettings,
  CreateLeagueForm,
} from '../types';

// Default league settings
const DEFAULT_LEAGUE_SETTINGS: LeagueSettings = {
  allowLateJoin: true,
  lockDeadline: 'qualifying',
  scoringRules: {
    racePoints: RACE_POINTS,
    sprintPoints: SPRINT_POINTS,
    fastestLapBonus: FASTEST_LAP_BONUS,
    positionGainedBonus: POSITION_GAINED_BONUS,
    qualifyingPoints: [],
    dnfPenalty: 0,
    dsqPenalty: -5,
  },
};

/**
 * Generate a cryptographically secure random invite code
 */
function generateInviteCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const randomBytes = new Uint8Array(INVITE_CODE_LENGTH);
  Crypto.getRandomValues(randomBytes);
  let code = '';
  for (let i = 0; i < INVITE_CODE_LENGTH; i++) {
    code += chars.charAt(randomBytes[i] % chars.length);
  }
  return code;
}

const leaguesCollection = collection(db, 'leagues');

export interface JoinedLeague { leagueId: string; status: 'approved' | 'pending'; teamLinked: boolean }
const callJoinLeague = playerCallable<{ code: string; displayName: string; teamId?: string }, JoinedLeague>('joinLeagueSecure', { timeout: 20_000 });

export const leagueService = {
  /**
   * Create a new league
   */
  async createLeague(
    userId: string,
    userName: string,
    data: CreateLeagueForm,
    seasonId: string
  ): Promise<League> {
    // Check for duplicate league name globally
    const nameQuery = query(
      leaguesCollection,
      where('name', '==', data.name),
      limit(1)
    );
    const nameSnapshot = await getDocs(nameQuery);
    if (!nameSnapshot.empty) {
      throw new Error('A league with this name already exists');
    }

    const inviteCode = generateInviteCode();

    const leagueSettings: LeagueSettings = {
      ...DEFAULT_LEAGUE_SETTINGS,
      ...(data.requireApproval !== undefined && { requireApproval: data.requireApproval }),
    };

    const leagueData = {
      name: data.name,
      description: data.description || null,
      ownerId: userId,
      ownerName: userName,
      inviteCode,
      isPublic: data.isPublic,
      maxMembers: data.maxMembers || DEFAULT_MAX_MEMBERS,
      memberCount: 1,
      seasonId,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      settings: leagueSettings,
    };

    // Create league + owner member in a single batch write
    const leagueRef = doc(leaguesCollection);
    const memberRef = doc(db, 'leagues', leagueRef.id, 'members', userId);

    const batch = writeBatch(db);
    batch.set(leagueRef, leagueData);
    batch.set(memberRef, {
      leagueId: leagueRef.id,
      userId,
      displayName: userName,
      role: 'owner',
      totalPoints: 0,
      rank: 1,
      joinedAt: serverTimestamp(),
    });
    await batch.commit();

    return {
      id: leagueRef.id,
      ...data,
      ownerId: userId,
      ownerName: userName,
      inviteCode,
      maxMembers: data.maxMembers || DEFAULT_MAX_MEMBERS,
      memberCount: 1,
      seasonId,
      createdAt: new Date(),
      updatedAt: new Date(),
      settings: leagueSettings,
    };
  },

  /**
   * Get league by ID
   */
  async getLeagueById(leagueId: string): Promise<League | null> {
    const docRef = doc(db, 'leagues', leagueId);
    const docSnap = await getDoc(docRef);

    if (!docSnap.exists()) {
      return null;
    }

    return { id: docSnap.id, ...docSnap.data() } as League;
  },

  /**
   * Get league by invite code
   */
  async getLeagueByCode(code: string): Promise<League | null> {
    const q = query(
      leaguesCollection,
      where('inviteCode', '==', code.toUpperCase()),
      limit(1)
    );
    const snapshot = await getDocs(q);

    if (snapshot.empty) {
      return null;
    }

    const docSnap = snapshot.docs[0];
    return { id: docSnap.id, ...docSnap.data() } as League;
  },

  /**
   * Get leagues for a user
   */
  /** `onPartial` is called when only the leagues the player owns could be read, not the ones they joined. */
  async getUserLeagues(userId: string, onPartial?: () => void): Promise<League[]> {
    try {
      // Get all league IDs where user is a member using collection group
      const membershipQuery = query(
        collectionGroup(db, 'members'),
        where('userId', '==', userId)
      );
      // F-216: from the server or not at all. Offline, getDocs answers "empty" rather than failing,
      // which read as "in no leagues" and replaced the saved list.
      const membershipSnapshot = await getDocsFromServer(membershipQuery);

      if (membershipSnapshot.empty) {
        return [];
      }

      const leagueIds = membershipSnapshot.docs
        .map((doc) => doc.ref.parent.parent?.id)
        .filter(Boolean) as string[];

      // Fetch league details
      // F-215: together, not one after another; the order stays the membership query's
      const leagues = await Promise.all(leagueIds.map((leagueId) => this.getLeagueById(leagueId)));
      return leagues.filter((league): league is League => !!league);
    } catch (error) {
      if (isUnreachable(error)) throw error; // F-216: the caller keeps what it has
      // If collection group query fails (permissions/index), try alternate approach
      // Query leagues where user is owner as fallback
      console.log('Collection group query failed, trying fallback:', error);
      try {
        const ownerQuery = query(leaguesCollection, where('ownerId', '==', userId));
        const ownerSnapshot = await getDocsFromServer(ownerQuery);
        onPartial?.();
        return ownerSnapshot.docs.map((doc) => ({
          id: doc.id,
          ...doc.data(),
          createdAt: doc.data().createdAt?.toDate() || new Date(),
          updatedAt: doc.data().updatedAt?.toDate() || new Date(),
        })) as League[];
      } catch (fallbackError) {
        console.log('Fallback query also failed:', fallbackError);
        throw fallbackError; // F-216: "could not read" is not "in no leagues"
      }
    }
  },

  /**
   * Get public leagues
   */
  async getPublicLeagues(limitCount: number = 20): Promise<League[]> {
    const q = query(
      leaguesCollection,
      where('isPublic', '==', true),
      orderBy('memberCount', 'desc'),
      limit(limitCount)
    );
    const snapshot = await getDocs(q);

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
    })) as League[];
  },

  /**
   * F-223: join by code in one server call, the player's team with it. null when the server does
   * not have the call yet: the caller then uses joinLeague below. Asking again after a lost answer
   * is safe.
   */
  async joinByCode(code: string, displayName: string, teamId?: string): Promise<JoinedLeague | null> {
    try {
      return (await callJoinLeague({ code, displayName, ...(teamId ? { teamId } : {}) })).data;
    } catch (e) {
      if (neverReached(e)) return null;
      throw isRefusal(e) ? e : new Error('Could not join that league. Try again.');
    }
  },

  /**
   * Join a league
   */
  async joinLeague(
    leagueId: string,
    userId: string,
    userName: string
  ): Promise<LeagueMember> {
    const league = await this.getLeagueById(leagueId);

    if (!league) {
      throw new Error('League not found');
    }

    // A chartered league is full at its cover (22 + paid slots), which can be below a maxMembers
    // raised for free from an older build (F-175); memberCount is the server's approved count.
    if (league.memberCount >= approvalCap(league, Date.now())) {
      throw new Error('League is full');
    }

    // Check if already a member
    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    const existingMember = await getDoc(memberRef);
    if (existingMember.exists()) {
      throw new Error('Already a member of this league');
    }

    const isPending = league.settings?.requireApproval === true;

    // Add member
    const memberData: Omit<LeagueMember, 'id'> = {
      leagueId,
      userId,
      displayName: userName,
      role: 'member',
      status: isPending ? 'pending' : 'approved',
      totalPoints: 0,
      rank: isPending ? 0 : league.memberCount + 1,
      joinedAt: new Date(),
    };

    await setDoc(memberRef, {
      ...memberData,
      joinedAt: serverTimestamp(),
    });

    // memberCount is server-owned (F-059): onLeagueMemberWritten recounts approved members.

    return { id: userId, ...memberData };
  },

  /**
   * Leave a league
   */
  async leaveLeague(leagueId: string, userId: string): Promise<void> {
    const league = await this.getLeagueById(leagueId);

    if (!league) {
      throw new Error('League not found');
    }

    if (league.ownerId === userId) {
      throw new Error('Owner cannot leave the league. Transfer ownership first.');
    }

    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    await deleteDoc(memberRef);
    // memberCount is server-owned (F-059): the member trigger recounts.
  },

  /**
   * Get league members (excludes pending members)
   */
  async getLeagueMembers(leagueId: string): Promise<LeagueMember[]> {
    const membersCollection = collection(db, 'leagues', leagueId, 'members');
    const q = query(membersCollection, orderBy('totalPoints', 'desc'), limit(100));
    const since = savedEpoch();
    const snapshot = await getDocsFromServer(q); // F-216: never an offline "empty"

    // Filter out pending members (undefined status = approved for backward compat)
    const approved = snapshot.docs
      .filter((doc) => {
        const status = doc.data().status;
        return status !== 'pending';
      })
      .map((doc, index) => ({
        id: doc.id,
        ...doc.data(),
        rank: index + 1,
      })) as LeagueMember[];

    // Enrich members with team data (teamName, teamAvatarUrl)
    // Member docs don't store team info, so fetch from fantasyTeams collection
    try {
      const teamsQuery = query(
        collection(db, 'fantasyTeams'),
        where('leagueId', '==', leagueId)
      );
      const teamsSnapshot = await getDocsFromServer(teamsQuery);
      saveLeagueTeams(leagueId, teamsSnapshot.docs.map((d) => ({ id: d.id, data: d.data() })), since);
      const teamsByUserId = new Map<string, { name: string; avatarUrl?: string }>();
      teamsSnapshot.docs.forEach((doc) => {
        const data = doc.data();
        if (data.userId) {
          teamsByUserId.set(data.userId, {
            name: data.name || 'Unnamed Team',
            avatarUrl: data.avatarUrl,
          });
        }
      });

      approved.forEach((member) => {
        const team = teamsByUserId.get(member.userId);
        if (team) {
          member.teamName = team.name;
          member.teamAvatarUrl = team.avatarUrl;
        }
      });
    } catch (e) {
      console.warn('Failed to enrich members with team data:', e);
    }

    return approved;
  },

  /**
   * Subscribe to real-time league member updates.
   * Returns an unsubscribe function. Only listens to the members subcollection
   * (small dataset) — team enrichment is done once on initial snapshot.
   */
  subscribeToLeagueMembers(
    leagueId: string,
    onUpdate: (members: LeagueMember[]) => void,
    onError?: (error: Error) => void,
  ): () => void {
    const membersCollection = collection(db, 'leagues', leagueId, 'members');
    const q = query(membersCollection, orderBy('totalPoints', 'desc'), limit(100));

    const since = savedEpoch();
    // Cache team data so we don't re-fetch on every snapshot
    let teamCache: Map<string, { name: string; avatarUrl?: string }> | null = null;

    const unsubscribe = onSnapshot(q, async (snapshot) => {
      // F-216: offline, the first answer is an empty cache, not an empty league
      if (snapshot.empty && snapshot.metadata?.fromCache) return;
      const approved = snapshot.docs
        .filter((d) => d.data().status !== 'pending')
        .map((d, index) => ({
          id: d.id,
          ...d.data(),
          rank: index + 1,
        })) as LeagueMember[];

      // Fetch team data once, then cache it
      if (!teamCache) {
        try {
          const teamsQuery = query(
            collection(db, 'fantasyTeams'),
            where('leagueId', '==', leagueId)
          );
          const teamsSnapshot = await getDocsFromServer(teamsQuery);
          saveLeagueTeams(leagueId, teamsSnapshot.docs.map((d) => ({ id: d.id, data: d.data() })), since);
          teamCache = new Map();
          teamsSnapshot.docs.forEach((d) => {
            const data = d.data();
            if (data.userId) {
              teamCache!.set(data.userId, {
                name: data.name || 'Unnamed Team',
                avatarUrl: data.avatarUrl,
              });
            }
          });
        } catch (e) {
          console.warn('Failed to enrich members with team data:', e);
        }
      }

      if (teamCache) {
        approved.forEach((member) => {
          const team = teamCache!.get(member.userId);
          if (team) {
            member.teamName = team.name;
            member.teamAvatarUrl = team.avatarUrl;
          }
        });
      }

      onUpdate(approved);
    }, (error) => {
      console.error('League members listener error:', error);
      onError?.(error);
    });

    return unsubscribe;
  },

  /**
   * Update member points and recalculate rankings
   */
  async updateMemberPoints(
    leagueId: string,
    userId: string,
    pointsToAdd: number
  ): Promise<void> {
    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    await updateDoc(memberRef, {
      totalPoints: increment(pointsToAdd),
    });

    // Recalculate rankings
    await this.recalculateRankings(leagueId);
  },

  /**
   * Recalculate rankings for all members
   */
  async recalculateRankings(leagueId: string): Promise<void> {
    const members = await this.getLeagueMembers(leagueId);
    const batch = writeBatch(db);

    members.forEach((member, index) => {
      const memberRef = doc(db, 'leagues', leagueId, 'members', member.userId);
      batch.update(memberRef, { rank: index + 1 });
    });

    await batch.commit();
  },

  /**
   * Delete league
   */
  async deleteLeague(leagueId: string, userId: string): Promise<void> {
    const league = await this.getLeagueById(leagueId);

    if (!league) {
      throw new Error('League not found');
    }

    if (league.ownerId !== userId) {
      throw new Error('Only the owner can delete the league');
    }

    // Delete all members
    const membersCollection = collection(db, 'leagues', leagueId, 'members');
    const membersSnapshot = await getDocs(membersCollection);
    const batch = writeBatch(db);

    membersSnapshot.docs.forEach((docSnap) => {
      batch.delete(docSnap.ref);
    });

    // Delete league
    batch.delete(doc(db, 'leagues', leagueId));

    await batch.commit();
  },

  /**
   * Get league members with cursor-based pagination
   */
  async getLeagueMembersPage(
    leagueId: string,
    pageSize: number = 25,
    startAfterDoc?: QueryDocumentSnapshot<DocumentData>
  ): Promise<{ members: LeagueMember[]; lastDoc: QueryDocumentSnapshot<DocumentData> | null }> {
    const membersCollection = collection(db, 'leagues', leagueId, 'members');
    const q = startAfterDoc
      ? query(membersCollection, orderBy('totalPoints', 'desc'), startAfter(startAfterDoc), limit(pageSize))
      : query(membersCollection, orderBy('totalPoints', 'desc'), limit(pageSize));
    const snapshot = await getDocs(q);

    const members = snapshot.docs.map((doc, index) => ({
      id: doc.id,
      ...doc.data(),
      rank: startAfterDoc ? -1 : index + 1, // Rank only accurate on first page
    })) as LeagueMember[];

    const lastDoc = snapshot.docs.length > 0
      ? snapshot.docs[snapshot.docs.length - 1]
      : null;

    return { members, lastDoc };
  },

  /**
   * Remove a member from the league (admin only)
   */
  async removeMember(leagueId: string, memberId: string): Promise<void> {
    const memberRef = doc(db, 'leagues', leagueId, 'members', memberId);

    await deleteDoc(memberRef);
    // memberCount is server-owned (F-059): the member trigger recounts.

    // Recalculate rankings
    await this.recalculateRankings(leagueId);
  },

  /**
   * Invite a member by email (sends an invitation)
   */
  async inviteMemberByEmail(leagueId: string, email: string): Promise<void> {
    // Check invite limit: max 3x maxMembers
    const league = await this.getLeagueById(leagueId);
    if (!league) {
      throw new Error('League not found');
    }
    const invitesCollection = collection(db, 'leagues', leagueId, 'invites');
    const inviteSnap = await getDocs(invitesCollection);
    const maxInvites = 3 * league.maxMembers;
    if (inviteSnap.size >= maxInvites) {
      throw new Error(`Invite limit reached (${maxInvites}). You cannot send more than 3x your league's max members in invitations.`);
    }

    await addDoc(invitesCollection, {
      email: email.toLowerCase(),
      status: 'pending',
      createdAt: serverTimestamp(),
      expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000), // 7 days
    });
  },

  /**
   * Promote a member to co-admin
   */
  async promoteToCoAdmin(leagueId: string, userId: string): Promise<void> {
    const league = await this.getLeagueById(leagueId);
    if (!league) {
      throw new Error('League not found');
    }

    // Update league's coAdminIds array
    const leagueRef = doc(db, 'leagues', leagueId);
    const currentCoAdmins = league.coAdminIds || [];

    if (currentCoAdmins.includes(userId)) {
      throw new Error('User is already a co-admin');
    }

    await updateDoc(leagueRef, {
      coAdminIds: [...currentCoAdmins, userId],
      updatedAt: serverTimestamp(),
    });

    // Update member's role in the members subcollection
    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    await updateDoc(memberRef, {
      role: 'admin',
    });
  },

  /**
   * Demote a co-admin back to member
   */
  async demoteFromCoAdmin(leagueId: string, userId: string): Promise<void> {
    const league = await this.getLeagueById(leagueId);
    if (!league) {
      throw new Error('League not found');
    }

    // Update league's coAdminIds array
    const leagueRef = doc(db, 'leagues', leagueId);
    const currentCoAdmins = league.coAdminIds || [];

    if (!currentCoAdmins.includes(userId)) {
      throw new Error('User is not a co-admin');
    }

    await updateDoc(leagueRef, {
      coAdminIds: currentCoAdmins.filter(id => id !== userId),
      updatedAt: serverTimestamp(),
    });

    // Update member's role in the members subcollection
    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    await updateDoc(memberRef, {
      role: 'member',
    });
  },

  /**
   * Update league name and/or description
   */
  async updateLeagueDetails(
    leagueId: string,
    userId: string,
    updates: { name?: string; description?: string }
  ): Promise<void> {
    const league = await this.getLeagueById(leagueId);

    if (!league) {
      throw new Error('League not found');
    }

    if (league.ownerId !== userId) {
      throw new Error('Only the owner can edit league details');
    }

    // If name is changing, check for duplicates
    if (updates.name && updates.name !== league.name) {
      const nameQuery = query(
        leaguesCollection,
        where('name', '==', updates.name),
        limit(1)
      );
      const nameSnapshot = await getDocs(nameQuery);
      if (!nameSnapshot.empty) {
        throw new Error('A league with this name already exists');
      }
    }

    const leagueRef = doc(db, 'leagues', leagueId);
    const updateData: { updatedAt: ReturnType<typeof serverTimestamp>; name?: string; description?: string | null } = {
      updatedAt: serverTimestamp(),
    };
    if (updates.name !== undefined) updateData.name = updates.name;
    if (updates.description !== undefined) updateData.description = updates.description || null;
    await updateDoc(leagueRef, updateData);
  },

  /**
   * Get pending members for a league
   */
  async getPendingMembers(leagueId: string): Promise<LeagueMember[]> {
    const membersCollection = collection(db, 'leagues', leagueId, 'members');
    const q = query(membersCollection, where('status', '==', 'pending'));
    const snapshot = await getDocs(q);
    if (snapshot.empty) return [];
    // F-221: a request from a player with no profile name is known by its team
    const teams = await getDocs(query(collection(db, 'fantasyTeams'), where('leagueId', '==', leagueId))).catch(() => null);
    const teamNames = new Map(teams?.docs.map((d) => [d.data().userId, d.data().name]));

    return snapshot.docs.map((doc) => ({
      id: doc.id,
      ...doc.data(),
      teamName: teamNames.get(doc.id),
    })) as LeagueMember[];
  },

  /**
   * Approve a pending member
   */
  async approveMember(leagueId: string, userId: string): Promise<void> {
    // F-175: approval is server-side (charter-approveMember). It holds the cap — 22 approved in a
    // chartered league, `maxMembers` otherwise — and gives a chartered league's new member Pit
    // Wall. The rules refuse a client status change in a chartered league.
    const approve = httpsCallable<{ leagueId: string; userId: string }, { ok: boolean }>(functions, 'charter-approveMember');
    try {
      await approve({ leagueId, userId });
    } catch (e) {
      const msg = (e as { message?: unknown })?.message;
      throw new Error(typeof msg === 'string' && msg ? msg : 'Could not approve this player. Try again.');
    }
  },

  /**
   * Give this week's Rank Up to another approved member of a chartered league (F-175). It moves
   * the league in search and never changes anyone's points. One a week, back on Monday.
   */
  async giveRankUp(leagueId: string, toUid: string): Promise<{ weekId: string; count: number }> {
    const give = httpsCallable<{ leagueId: string; toUid: string }, { weekId: string; count: number }>(functions, 'charter-giveRankUp');
    const res = await give({ leagueId, toUid });
    return res.data;
  },

  /**
   * This week's Rank Ups in a league (F-175): `leagues/{id}/rankUps` documents for `week`. Approved
   * members and the owner may read them; anyone else gets an empty list.
   */
  async getRankUpsForWeek(leagueId: string, week: string): Promise<Array<{ fromUid: string; toUid: string }> | null> {
    // null, not [], when the read fails: an empty list would show a spent Rank Up as still to give
    try {
      const snap = await getDocs(query(collection(db, 'leagues', leagueId, 'rankUps'), where('weekId', '==', week)));
      return snap.docs.map((d) => ({ fromUid: String(d.data().fromUid ?? ''), toUid: String(d.data().toUid ?? '') }));
    } catch {
      return null;
    }
  },

  /**
   * Remember that this member saw the one-time "PIT WALL IS ON" sheet (F-175). The only field a
   * member may set on their own member document besides their display name; the rules allow `true` only.
   */
  async markCharterUnlockSeen(leagueId: string, userId: string): Promise<void> {
    await updateDoc(doc(db, 'leagues', leagueId, 'members', userId), { charterUnlockSeen: true });
  },

  /**
   * Reject a pending member (deletes the doc so they can re-request)
   */
  async rejectMember(leagueId: string, userId: string): Promise<void> {
    const memberRef = doc(db, 'leagues', leagueId, 'members', userId);
    await deleteDoc(memberRef);
  },

  /**
   * Update league settings (e.g. requireApproval)
   */
  async updateLeagueSettings(
    leagueId: string,
    settings: Partial<LeagueSettings>
  ): Promise<void> {
    const league = await this.getLeagueById(leagueId);
    if (!league) {
      throw new Error('League not found');
    }

    const leagueRef = doc(db, 'leagues', leagueId);
    const updatedSettings = { ...league.settings, ...settings };
    await updateDoc(leagueRef, {
      settings: updatedSettings,
      updatedAt: serverTimestamp(),
    });
  },

  /**
   * Expand league capacity by adding additional member slots
   */
  async expandLeagueCapacity(
    leagueId: string,
    userId: string,
    additionalSlots: number
  ): Promise<number> {
    const league = await this.getLeagueById(leagueId);
    if (!league) {
      throw new Error('League not found');
    }
    if (!this.isUserAdmin(league, userId)) {
      throw new Error('Only league owners or admins can expand capacity');
    }

    const newMaxMembers = league.maxMembers + additionalSlots;
    const leagueRef = doc(db, 'leagues', leagueId);
    await updateDoc(leagueRef, {
      maxMembers: newMaxMembers,
      updatedAt: serverTimestamp(),
    });

    return newMaxMembers;
  },

  /**
   * Check if a user is an admin (owner or co-admin) of a league
   */
  isUserAdmin(league: League, userId: string): boolean {
    if (league.ownerId === userId) return true;
    return league.coAdminIds?.includes(userId) || false;
  },
};
