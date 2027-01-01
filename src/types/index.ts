// ============================================
// User Types
// ============================================

export interface User {
  id: string;
  email: string;
  /** F-221: the chosen profile name, '' while there is none. Never the sign-in provider's name (authService.toUser). */
  displayName: string;
  /** F-221: server-written. null = none chosen yet; absent = the profile has not been read since this build was installed. */
  profileName?: string | null;
  photoURL?: string;
  isAdmin?: boolean;
  pushToken?: string;
  createdAt: Date;
  updatedAt: Date;
  settings: UserSettings;
  /**
   * F-175: paid Pit Wall access through chartered leagues, { leagueId: expiresAt epoch ms }.
   * Server-written only (firestore.rules deny it on create and update).
   */
  charterAccess?: { leagues: Record<string, number> };
  /** F-175: when the app last came to the foreground (server timestamp); drives the Monday Rank Up email */
  lastOpenAt?: unknown;
  /** F-175: set by the unsubscribe link; stops the weekly Charter emails (Rank Up, race scored) */
  charterEmailOptOut?: boolean;
  /**
   * F-164: a store tester or reviewer account (server-owned). F-175: sees the Charter offer before the sale opens.
   * markTestAccounts.js writes a map, not `true` (F-180): read it with isTestAccount (src/utils/testAccount.ts).
   */
  testAccount?: true | { reason?: string; markedAt?: unknown; by?: string } | null;
}

export interface UserSettings {
  notifications: boolean;
  darkMode: boolean;
  favoriteTeam?: string;
}

// ============================================
// Driver & Constructor Types
// ============================================

export interface Driver {
  id: string;
  name: string;
  shortName: string; // 3-letter code (e.g., VER, HAM)
  number: number;
  constructorId: string;
  constructorName: string;
  nationality: string;
  photoURL?: string;
  price: number; // Current price in fantasy points
  previousPrice: number;
  seasonPoints: number; // previous season championship points (used for initial price calculation)
  currentSeasonPoints: number; // current season championship points (displayed to users)
  fantasyPoints: number; // Total fantasy points scored
  tier: 'A' | 'B' | 'C'; // A = >100, B = >50, C = <=50
  isActive: boolean;
}

export interface Constructor {
  id: string;
  name: string;
  shortName: string;
  nationality: string;
  teamPrincipal?: string;
  logoURL?: string;
  primaryColor: string;
  secondaryColor: string;
  price: number;
  previousPrice: number;
  seasonPoints: number; // previous season points (used for initial pricing)
  currentSeasonPoints?: number; // current season points (displayed to users)
  fantasyPoints: number;
  drivers: string[]; // Driver IDs
  isActive: boolean;
}

export interface PriceHistory {
  id: string;
  entityId: string; // Driver or Constructor ID
  entityType: 'driver' | 'constructor';
  price: number;
  previousPrice?: number;
  change?: number; // Total price change (performance + dnf penalty)
  performanceChange?: number; // Price change from PPM-based performance
  dnfPenalty?: number; // Price penalty from DNF (positive number)
  points?: number; // Fantasy points scored in the race
  raceId: string;
  timestamp: Date;
}

// ============================================
// League Types
// ============================================

export interface League {
  id: string;
  name: string;
  description?: string;
  ownerId: string;
  ownerName: string;
  coAdminIds?: string[]; // User IDs of co-admins
  inviteCode: string;
  isPublic: boolean;
  maxMembers: number;
  memberCount: number;
  seasonId: string;
  createdAt: Date;
  updatedAt: Date;
  settings: LeagueSettings;
  avatarUrl?: string;
  avatarGeneratedAt?: string;
  /** Races that have a per-race leaderboard (server-written, F-062) */
  raceResultIds?: string[];
  // F-175 Charter. All four are server-written; firestore.rules deny them on create and update.
  /** The league's Charter for one season, when one was bought. */
  charter?: LeagueCharter;
  /** Query flag: true while chartered, cleared on expiry or refund. */
  chartered?: boolean;
  /** Sum of approved members' season totals, the search order for chartered leagues. */
  searchPoints?: number;
  /** Rank Ups received in the ISO week `weekId` ("YYYY-Www"). */
  rankUpsWeek?: { weekId: string; count: number };
  /** Member slots bought as slot packs (server-counted); a charter covers 22 plus these. */
  paidSlots?: number;
}

/** F-175: `leagues/{id}.charter`. Mirrors `Charter` in functions/src/charter/charter.ts. */
export interface LeagueCharter {
  season: string;
  /** epoch ms */
  expiresAt: number;
  buyerId: string;
  source: 'stripe' | 'play' | 'apple';
  ref: string;
  /** epoch ms */
  purchasedAt: number;
}

export interface LeagueSettings {
  allowLateJoin: boolean;
  lockDeadline: 'qualifying' | 'race'; // When teams lock
  requireApproval?: boolean; // Require admin approval to join (default false for backward compat)
  scoringRules: ScoringRules;
}

export interface LeagueMember {
  id: string;
  leagueId: string;
  userId: string;
  displayName: string;
  teamName?: string; // The name of the user's team in this league
  teamAvatarUrl?: string; // Avatar URL for the team
  role: 'owner' | 'admin' | 'member';
  status?: 'pending' | 'approved'; // undefined = approved (backward compat)
  totalPoints: number;
  rank: number;
  joinedAt: Date;
  // V4: Late joiner support
  racesPlayed?: number; // For PPR calculation
  pprAverage?: number; // Points Per Race average
  recentFormPoints?: number; // Last 5 races total
  raceWins?: number; // Race weekend wins count
  isInCatchUp?: boolean; // Currently in catch-up multiplier period
  isWithdrawn?: boolean; // Team was deleted but score preserved
  previousRank?: number; // Rank before the last race (server-written, F-054)
  lastRacePoints?: number; // Points in the most recent scored race (server-written)
  moonshotPoints?: number; // F-107: the Moonshot share of totalPoints (server-written)
  secondHalfPoints?: number; // F-219: points since the second half began; absent before its first result (server-written)
  charterUnlockSeen?: boolean; // F-175: the joiner's one-time "PIT WALL IS ON" sheet was shown
}

export interface LeagueInvite {
  id: string;
  leagueId: string;
  email?: string;
  code: string;
  createdBy: string;
  expiresAt: Date;
  usedAt?: Date;
  usedBy?: string;
}

export interface LeagueAnnouncement {
  id: string;
  leagueId: string;
  leagueName: string;
  authorId: string;
  authorName: string;
  message: string;
  isActive: boolean;
  replyCount: number;
  createdAt: Date;
}

export interface AnnouncementReply {
  id: string;
  announcementId: string;
  userId: string;
  displayName: string;
  message: string;
  createdAt: Date;
}

// ============================================
// Fantasy Team Types
// ============================================

export interface FantasyTeam {
  id: string;
  userId: string;
  leagueId: string | null; // null for solo teams
  name: string;
  drivers: FantasyDriver[];
  constructor: FantasyConstructor | null;
  budget: number; // Remaining budget
  totalSpent: number;
  totalPoints: number;
  isLocked: boolean;
  lockStatus: LockStatus;
  createdAt: Date;
  updatedAt: Date;
  /** metadata fields changed on this device and not yet pushed (client-only; the sync strips it) */
  dirtyKeys?: string[];
  avatarUrl?: string;
  avatarGeneratedAt?: string;
  // V3: Ace System - choose one driver OR constructor each race weekend for 2x points
  aceDriverId?: string;
  aceConstructorId?: string;
  /** F-219 (server-written): the Ace the lock set for a team that had none, and the race it was for */
  autoAce?: { kind: 'driver' | 'constructor'; id: string; raceId: string } | null;
  // V3: Transfer tracking for stale roster penalty and hot hand bonus
  lastTransferRaceId?: string; // Race ID when last transfer was made
  racesSinceTransfer: number; // Count of races since last transfer
  // V4: Late joiner support
  racesPlayed: number; // Number of races participated in (for PPR calculation)
  pointsHistory: number[]; // Points earned per race (for Recent Form leaderboard)
  joinedAtRace: number; // Season race number when team was created (for catch-up multiplier)
  raceWins: number; // Number of race weekend wins in league
  // V5: Driver lockout after contract expiry (1-race cooldown per team)
  driverLockouts?: Record<string, number>; // driverId -> completedRaceCount when lockout expires
  /** F-169 (server-owned): drivers sold this window → races held in a row and the clock then */
  driverStreaks?: Record<string, { held: number; atRace: number }>;
  // V7: Banked points from departed drivers (contract expiry, trade, removal)
  lockedPoints?: number;
  // Server-written: race/quali/sprint keys this team has been scored for
  scoredRaces?: string[];
  /** F-217 (server-written): the id of the last lineup save applied */
  lastSaveId?: string;
  // Server-written by onRaceCompleted (F-054): best single-race total
  bestRacePoints?: number;
  bestRaceId?: string;
  // F-107: Moonshot settlement, server-written; a separate column from totalPoints/lockedPoints
  moonshotPoints?: number;
  moonshotStats?: { used: number; hit: number; missed: number; voided: number; pointsRisked: number; pointsWon: number; cashRisked: number; cashWon: number; biggestHit: { moonshotId: string; adjustmentAmount: number; driverId: string; predictionType: string; raceId: string } | null };
}

export interface FantasyDriver {
  driverId: string;
  name: string;
  shortName: string;
  constructorId: string;
  purchasePrice: number;
  currentPrice: number;
  pointsScored: number;
  racesHeld: number; // For multi-race lock bonus
  lockedAt?: Date;
  // V3: Track when driver was purchased for hot hand bonus
  purchasedAtRaceId?: string;
  // V5: Contract system - drivers auto-sell after contractLength races
  contractLength?: number; // Default 5
  /** F-169 (server-owned): races already held in a row when re-bought in the window it was sold */
  streakBefore?: number;
  isReservePick?: boolean; // true if system auto-filled at lockout
  addedAtRace?: number; // Completed race count when driver was added
}

export interface FantasyConstructor {
  constructorId: string;
  name: string;
  purchasePrice: number;
  currentPrice: number;
  pointsScored: number;
  racesHeld: number;
  lockedAt?: Date;
  // V8: Contract system - constructors auto-sell after contractLength races
  contractLength?: number; // Default 5
  isReservePick?: boolean; // true if system auto-filled at contract expiry
  addedAtRace?: number; // Completed race count when added
}

export interface LockStatus {
  isSeasonLocked: boolean;
  seasonLockRacesRemaining: number;
  nextUnlockTime?: Date;
  /**
   * F-095/F-098: the window in which the ace cannot be changed. It runs from
   * `aceFreezeFrom` — the first session of the weekend whose points the ace doubles,
   * qualifying or the sprint — to `aceLockUntil`, the same failsafe ceiling the roster
   * unlock uses, with one gap: once `aceQualiKey` appears in the team's `scoredRaces`
   * and before `aceLockTime` (lights out), the ace moves freely. Stamped by
   * autoLockTeams and enforced by firestore.rules, so this is the lock that actually
   * counts; the schedule-derived one in lockout.ts knows only about the race. It carries
   * an end so nothing has to ask whether the team is locked: a window cannot be opened
   * early, and one nobody clears expires. The timestamps arrive from Firestore as
   * Timestamps, which is why `serverAceLocked` coerces rather than reading `.getTime()`.
   */
  aceFreezeFrom?: Date | null;
  aceLockTime?: Date | null;
  aceLockUntil?: Date | null;
  aceQualiKey?: string | null;
  aceSprintKey?: string | null;
  /**
   * F-199: the lineup unlock. `unlocks` counts the season's uses; `unlockedRaceId` and
   * `unlockedUntil` mark the weekend the lineup was reopened for and when it closes again (one
   * hour before the race). Written only by the server; read through src/utils/lineupUnlock.ts.
   */
  unlocks?: { season: string; used: number; raceIds?: string[] } | null;
  unlockedRaceId?: string | null;
  unlockedUntil?: Date | null;
  canModify: boolean;
  lockReason?: string;
}

// ============================================
// Race Types
// ============================================

export interface Race {
  id: string;
  seasonId: string;
  round: number;
  name: string;
  officialName: string;
  circuitId: string;
  circuitName: string;
  country: string;
  city: string;
  timezone: string;
  schedule: RaceSchedule;
  hasSprint: boolean;
  status: 'upcoming' | 'in_progress' | 'completed' | 'cancelled';
  totalLaps?: number; // Total laps in the race (used for DNF penalty calculation)
  results?: RaceResults;
}

export interface RaceSchedule {
  fp1: Date;
  fp2?: Date;
  fp3?: Date;
  sprintQualifying?: Date;
  sprint?: Date;
  qualifying: Date;
  race: Date;
}

export interface RaceResults {
  raceId: string;
  qualifyingResults: QualifyingResult[];
  sprintResults?: SprintResult[];
  raceResults: RaceResult[];
  fastestLap?: string; // Driver ID
  processedAt: Date;
}

export interface QualifyingResult {
  position: number;
  driverId: string;
  constructorId: string;
  q1Time?: string;
  q2Time?: string;
  q3Time?: string;
}

export interface SprintResult {
  position: number;
  driverId: string;
  constructorId: string;
  points: number;
  time?: string;
  status: 'finished' | 'dnf' | 'dsq';
}

export interface RaceResult {
  position: number;
  driverId: string;
  constructorId: string;
  gridPosition: number;
  points: number;
  positionsGained: number;
  time?: string;
  laps: number;
  status: 'finished' | 'dnf' | 'dsq';
  fastestLap: boolean;
}

// ============================================
// Scoring Types
// ============================================

export interface ScoringRules {
  racePoints: number[]; // [25, 18, 15, 12, 10, 8, 6, 4, 2, 1]
  sprintPoints: number[]; // [8, 7, 6, 5, 4, 3, 2, 1]
  fastestLapBonus: number;
  positionGainedBonus: number;
  qualifyingPoints: number[]; // Optional bonus for qualifying
  dnfPenalty: number;
  dsqPenalty: number;
}

export interface DriverScore {
  driverId: string;
  raceId: string;
  racePoints: number;
  sprintPoints: number;
  qualifyingPoints: number;
  positionBonus: number;
  fastestLapBonus: number;
  penalties: number;
  lockBonus: number;
  totalPoints: number;
  breakdown: ScoreBreakdown;
}

export interface ScoreBreakdown {
  items: ScoreItem[];
  total: number;
}

export interface ScoreItem {
  label: string;
  points: number;
  description?: string;
}

export interface ConstructorScore {
  constructorId: string;
  raceId: string;
  driver1Points: number;
  driver2Points: number;
  totalPoints: number;
  lockBonus: number;
}

// ============================================
// Transaction Types
// ============================================

export interface Transaction {
  id: string;
  userId: string;
  leagueId: string | null;
  teamId: string;
  type: 'buy' | 'sell' | 'swap';
  entityType: 'driver' | 'constructor';
  entityId: string;
  entityName: string;
  price: number;
  previousEntityId?: string; // For swaps
  previousEntityName?: string;
  timestamp: Date;
  raceId?: string;
}

// ============================================
// Season Types
// ============================================

export interface Season {
  id: string;
  year: number;
  name: string;
  isActive: boolean;
  startDate: Date;
  endDate: Date;
  totalRaces: number;
  currentRound: number;
  scoringRules: ScoringRules;
  pricingRules: PricingRules;
  budget: number; // Starting budget (1000)
  teamSize: number; // Number of drivers (5)
}

export interface PricingRules {
  greatPPMThreshold: number; // 0.8
  goodPPMThreshold: number; // 0.6
  poorPPMThreshold: number; // 0.4
  aTierPriceChange: PriceChangeConfig;
  bTierPriceChange: PriceChangeConfig;
}

export interface PriceChangeConfig {
  great: number;
  good: number;
  poor: number;
  terrible: number;
}

// ============================================
// Lock Bonus Types
// ============================================

export interface LockBonusConfig {
  tier1: { races: number; bonus: number }; // 1-3 races: +1 per race
  tier2: { races: number; bonus: number }; // 4-6 races: +2 per race
  tier3: { races: number; bonus: number }; // 7+ races: +3 per race
  fullSeasonBonus: number; // +100 for 24 races
}

// ============================================
// Notification Types
// ============================================

export interface Notification {
  id: string;
  userId: string;
  type: NotificationType;
  title: string;
  body: string;
  data?: Record<string, unknown>;
  read: boolean;
  createdAt: Date;
}

export type NotificationType =
  | 'race_reminder'
  | 'lock_warning'
  | 'results_available'
  | 'price_change'
  | 'league_invite'
  | 'league_update'
  | 'announcement'
  | 'new_story'
  | 'incomplete_team'
  | 'chat_message'
  | 'join_request'
  | 'system_broadcast';

// ============================================
// API Response Types
// ============================================

export interface ApiResponse<T> {
  success: boolean;
  data?: T;
  error?: ApiError;
}

export interface ApiError {
  code: string;
  message: string;
  details?: Record<string, unknown>;
}

// ============================================
// Article Types
// ============================================

export interface Article {
  id: string;
  title: string;
  summary: string;
  sourceUrl: string;
  source: 'F1' | 'FIA';
  category: ArticleCategory;
  guid: string;
  publishedAt: Date;
  status: ArticleStatus;
  createdAt: Date;
  reviewedBy?: string;
  reviewedAt?: Date;
  imageUrl?: string;
  isRead?: boolean;
}

export type ArticleStatus = 'draft' | 'approved' | 'rejected';
export type ArticleCategory = 'practice' | 'qualifying' | 'race' | 'transfer' | 'regulation' | 'general';

// ============================================
// Filter & Sort Types
// ============================================

export interface DriverFilter {
  search?: string;
  constructorId?: string;
  tier?: 'A' | 'B' | 'C';
  minPrice?: number;
  maxPrice?: number;
  sortBy?: 'price' | 'points' | 'name' | 'priceChange';
  sortOrder?: 'asc' | 'desc';
}

export interface LeagueFilter {
  search?: string;
  isPublic?: boolean;
  hasSpace?: boolean;
  sortBy?: 'name' | 'memberCount' | 'createdAt';
  sortOrder?: 'asc' | 'desc';
}

// ============================================
// Form Types
// ============================================

export interface LoginForm {
  email: string;
  password: string;
}

export interface RegisterForm {
  email: string;
  password: string;
  confirmPassword: string;
  displayName: string;
}

export interface CreateLeagueForm {
  name: string;
  description?: string;
  isPublic: boolean;
  maxMembers: number;
  requireApproval?: boolean;
}

export interface TeamSelectionState {
  selectedDrivers: string[];
  selectedConstructor: string | null;
  totalCost: number;
  remainingBudget: number;
  isValid: boolean;
  validationErrors: string[];
}

// ============================================
// Chat Types
// ============================================

export type { ChatMessage, ChatReadReceipt } from './chat';
