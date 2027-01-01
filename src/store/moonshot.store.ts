/**
 * Moonshot state for the app (F-108). Not persisted: everything here is the server's answer
 * to a question asked moments ago (menu, quote, the team's calls, the league's board), and a
 * stale copy of a quote or a token count is exactly what must not be shown.
 *
 * Demo mode (the sign-in long-press used for store screenshots and web verification) never
 * reaches the callables; it answers from the fixtures at the foot of this file instead.
 */
import { create } from 'zustand';
import { useAuthStore } from './auth.store';
import { useTeamStore } from './team.store';
import { moonshotService, callableMessage, type MoonshotMenu, type QuoteRequest } from '../services/moonshot.service';
import { chasedMultiplier, type ActivityEntry, type BoardCall, type MoonshotCall, type MoonshotQuote } from '../simple/grid/moonshot';

interface MoonshotState {
  calls: MoonshotCall[];
  callsFor: string | null;          // `${uid}:${teamId}:${season}` the list belongs to
  loadingCalls: boolean;
  menu: MoonshotMenu | null;
  menuFor: string | null;           // `${teamId}:${raceId}:${driverId}`
  loadingMenu: boolean;
  quote: MoonshotQuote | null;
  quoteFor: string | null;          // the request the quote answers; a slower, older answer is dropped
  loadingQuote: boolean;
  busy: 'confirm' | 'cancel' | null;
  error: string | null;
  board: BoardCall[];
  boardFor: string | null;          // `${leagueId}:${raceId}`
  activity: ActivityEntry[];
  activityFor: string | null;       // leagueId
  tutorialSeen: boolean | null;     // null = not asked yet
  tutorialOpen: boolean;

  loadCalls: (uid: string, teamId: string, seasonId: string, force?: boolean) => Promise<void>;
  openMenu: (teamId: string, raceId: string, driverId: string) => Promise<MoonshotMenu | null>;
  closeMenu: () => void;
  requestQuote: (req: QuoteRequest) => Promise<MoonshotQuote | null>;
  clearQuote: () => void;
  confirm: (quoteId: string) => Promise<boolean>;
  cancel: (moonshotId: string) => Promise<boolean>;
  clearError: () => void;
  /** everything here belongs to one account; a sign-out or a switch empties it */
  reset: () => void;
  loadBoard: (leagueId: string, raceId: string, force?: boolean) => Promise<void>;
  loadActivity: (leagueId: string, force?: boolean) => Promise<void>;
  checkTutorial: (uid: string) => Promise<void>;
  openTutorial: () => void;
  finishTutorial: (uid: string) => Promise<void>;
}

const quoteKey = (r: QuoteRequest) => `${r.teamId}:${r.raceId}:${r.driverId}:${r.predictionType}:${r.predictionTarget ?? ''}:${r.stakeCurrency}:${r.stakeAmount}`;
const demo = () => useAuthStore.getState().isDemoMode;

export const useMoonshotStore = create<MoonshotState>((set, get) => ({
  calls: [],
  callsFor: null,
  loadingCalls: false,
  menu: null,
  menuFor: null,
  loadingMenu: false,
  quote: null,
  quoteFor: null,
  loadingQuote: false,
  busy: null,
  error: null,
  board: [],
  boardFor: null,
  activity: [],
  activityFor: null,
  tutorialSeen: null,
  tutorialOpen: false,

  loadCalls: async (uid, teamId, seasonId, force) => {
    const key = `${uid}:${teamId}:${seasonId}`;
    if (!force && get().callsFor === key) return;
    if (demo()) { set({ calls: DEMO.calls(teamId), callsFor: key }); return; }
    set({ loadingCalls: true });
    try {
      const calls = await moonshotService.teamCalls(uid, teamId, seasonId);
      set({ calls, callsFor: key, loadingCalls: false });
    } catch (e) {
      // a failed read keeps whatever was shown; the rules allow this read, so this is transport
      console.warn('[moonshot] calls failed:', e);
      set({ loadingCalls: false });
    }
  },

  openMenu: async (teamId, raceId, driverId) => {
    const key = `${teamId}:${raceId}:${driverId}`;
    set({ loadingMenu: true, menuFor: key, menu: null, quote: null, quoteFor: null, error: null });
    if (demo()) { const menu = DEMO.menu(teamId, raceId, driverId, get().calls); set({ menu, loadingMenu: false }); return menu; }
    try {
      const menu = await moonshotService.menu(teamId, raceId, driverId);
      if (get().menuFor !== key) return null;   // the player moved on
      set({ menu, loadingMenu: false });
      return menu;
    } catch (e) {
      if (get().menuFor === key) set({ loadingMenu: false, error: callableMessage(e) });
      return null;
    }
  },
  closeMenu: () => set({ menu: null, menuFor: null, quote: null, quoteFor: null, loadingMenu: false, loadingQuote: false, error: null }),

  requestQuote: async (req) => {
    const key = quoteKey(req);
    set({ loadingQuote: true, quote: null, quoteFor: key, error: null });
    if (demo()) { DEMO.lastRequest = req; const quote = DEMO.quote(req, get().menu); set({ quote, loadingQuote: false }); return quote; }
    try {
      const quote = await moonshotService.quote(req);
      if (get().quoteFor !== key) return null;   // a later request superseded this one
      set({ quote, loadingQuote: false });
      return quote;
    } catch (e) {
      if (get().quoteFor === key) set({ loadingQuote: false, error: callableMessage(e) });
      return null;
    }
  },
  clearQuote: () => set({ quote: null, quoteFor: null, loadingQuote: false }),

  confirm: async (quoteId) => {
    set({ busy: 'confirm', error: null });
    if (demo()) { DEMO.confirm(get()); set({ busy: null, quote: null, quoteFor: null, callsFor: null }); return true; }
    try {
      await moonshotService.confirm(quoteId);
      set({ busy: null, quote: null, quoteFor: null, callsFor: null });   // the list is stale now; the screen reloads it
      return true;
    } catch (e) {
      set({ busy: null, error: callableMessage(e) });
      return false;
    }
  },

  cancel: async (moonshotId) => {
    set({ busy: 'cancel', error: null });
    if (demo()) { DEMO.cancel(moonshotId); set((s) => ({ busy: null, callsFor: null, calls: s.calls.map((c) => (c.id === moonshotId ? { ...c, status: 'CANCELLED' as const } : c)) })); return true; }
    try {
      await moonshotService.cancel(moonshotId);
      set((s) => ({ busy: null, callsFor: null, calls: s.calls.map((c) => (c.id === moonshotId ? { ...c, status: 'CANCELLED' as const } : c)) }));
      return true;
    } catch (e) {
      set({ busy: null, error: callableMessage(e) });
      return false;
    }
  },

  clearError: () => set({ error: null }),
  reset: () => set({ calls: [], callsFor: null, menu: null, menuFor: null, quote: null, quoteFor: null, busy: null, error: null, board: [], boardFor: null, activity: [], activityFor: null, tutorialSeen: null, tutorialOpen: false }),

  loadBoard: async (leagueId, raceId, force) => {
    const key = `${leagueId}:${raceId}`;
    if (!force && get().boardFor === key) return;
    if (demo()) { set({ board: DEMO.board(raceId), boardFor: key }); return; }
    try {
      const board = await moonshotService.leagueBoard(leagueId, raceId);
      set({ board, boardFor: key });
    } catch (e) { console.warn('[moonshot] board failed:', e); }
  },

  loadActivity: async (leagueId, force) => {
    if (!force && get().activityFor === leagueId) return;
    if (demo()) { set({ activity: DEMO.activity(), activityFor: leagueId }); return; }
    try {
      const activity = await moonshotService.leagueActivity(leagueId);
      set({ activity, activityFor: leagueId });
    } catch (e) { console.warn('[moonshot] activity failed:', e); }
  },

  checkTutorial: async (uid) => {
    if (get().tutorialSeen !== null) return;
    if (demo()) { set({ tutorialSeen: false }); return; }
    set({ tutorialSeen: await moonshotService.tutorialSeen(uid) });
  },
  openTutorial: () => set({ tutorialOpen: true }),
  finishTutorial: async (uid) => {
    set({ tutorialOpen: false, tutorialSeen: true });
    if (!demo()) await moonshotService.markTutorialSeen(uid);
  },
}));

// a second account on the same device must not inherit the first one's calls or its tutorial answer
useAuthStore.subscribe((state, prev) => { if (state.user?.id !== prev.user?.id) useMoonshotStore.getState().reset(); });

// ── demo fixtures ───────────────────────────────────────────────────────────
// Plausible numbers in the server's shapes, so screenshots and web verification can walk the
// whole flow without a model, a config document or a signed-in account. Not the app's pricing.

const DEMO_PREDICTIONS = [
  { type: 'TOP_5' as const, probability: 0.76, band: 'SAFE', multiplier: 0.5 },
  { type: 'PODIUM' as const, probability: 0.43, band: 'BOLD', multiplier: 1.25 },
  { type: 'WIN' as const, probability: 0.16, band: 'FULL SEND', multiplier: 5 },
];
/** F-219: the showcase team is second in its league */
const DEMO_CHASER = { boost: 1.4, behind: 120 };
const demoCalls = new Map<string, MoonshotCall>();
let demoSeq = 1;

const DEMO: { lastRequest: QuoteRequest | null; [k: string]: unknown } & Record<string, any> = {
  lastRequest: null,
  calls: (teamId: string): MoonshotCall[] => [...demoCalls.values()].filter((c) => c.teamId === teamId),
  menu: (teamId: string, raceId: string, driverId: string, calls: MoonshotCall[]): MoonshotMenu => ({
    // the server's rule, not the Team screen's (F-126): a confirmed call has spent its token the moment it exists
    availability: 'open', unlockRound: 13, tokensPerTeam: 3, tokensLeft: Math.max(0, 3 - calls.filter((c) => c.status !== 'CANCELLED' && c.status !== 'VOID').length),
    lockAtMs: Date.now() + 36 * 60 * 60 * 1000, round: 19,
    current: calls.find((c) => c.raceId === raceId && c.status !== 'CANCELLED') ?? null,
    ownsDriver: !!useTeamStore.getState().currentTeam?.drivers?.some((d) => d.driverId === driverId), modelAvailable: true, driverInModel: true, carriedFrom: null,
    predictions: DEMO_PREDICTIONS, exactFinishEnabled: false, positionsCount: 22, maxMultiplier: 8,
    stakes: { POINTS: [50, 100, 200], CASH: [50, 100, 200] }, balances: { POINTS: 1284, CASH: 240 },
    model: { expectedFinish: 3.4, likelyLo: 1, likelyHi: 6, predicted: 3.1 }, copy: {}, tutorialEnabled: true, chaser: DEMO_CHASER,
  }),
  quote: (req: QuoteRequest, menu: MoonshotMenu | null): MoonshotQuote => {
    const p = (menu?.predictions ?? DEMO_PREDICTIONS).find((x) => x.type === req.predictionType) ?? DEMO_PREDICTIONS[1];
    const multiplier = chasedMultiplier(p.multiplier, req.stakeCurrency, DEMO_CHASER);
    return {
      quoteId: `demo-quote-${Date.now()}`, modelProbability: p.probability, rewardBand: p.band, multiplier, chaser: req.stakeCurrency === 'POINTS' ? DEMO_CHASER : null,
      stakeAmount: req.stakeAmount, potentialReward: Math.round(req.stakeAmount * multiplier), expiresAt: Date.now() + 10 * 60 * 1000, ownsDriver: menu?.ownsDriver ?? false, carriedFrom: null,
      tokensLeft: menu?.tokensLeft ?? 3, model: { expectedFinish: 3.4, likelyLo: 1, likelyHi: 6, predicted: 3.1 },
    };
  },
  confirm: (s: MoonshotState) => {
    const q = s.quote; const r = DEMO.lastRequest;
    if (!q || !r) return;
    const id = `demo-call-${demoSeq++}`;
    demoCalls.set(id, {
      id, teamId: r.teamId, raceId: r.raceId, roundNumber: 19, driverId: r.driverId, predictionType: r.predictionType, predictionTarget: r.predictionTarget ?? null, stakeCurrency: r.stakeCurrency, stakeAmount: r.stakeAmount,
      modelProbability: q.modelProbability, rewardBand: q.rewardBand, multiplier: q.multiplier, potentialReward: q.potentialReward, ownsDriver: q.ownsDriver, status: 'CONFIRMED',
      lockAtMs: Date.now() + 36 * 60 * 60 * 1000, result: null, officialDriverFinish: null, adjustmentAmount: null,
    });
  },
  cancel: (id: string) => { const c = demoCalls.get(id); if (c) demoCalls.set(id, { ...c, status: 'CANCELLED' }); },
  board: (raceId: string): BoardCall[] => [
    { id: 'demo-b1', teamId: 'demo-t2', userId: 'demo-u2', displayName: 'Mike', teamName: 'LATE BRAKERS', raceId, roundNumber: 19, driverId: 'hadjar', predictionType: 'PODIUM', predictionTarget: null, stakeCurrency: 'POINTS', stakeAmount: 200, modelProbability: 0.11, rewardBand: 'FULL SEND', multiplier: 5, potentialReward: 1000, ownsDriver: false, status: 'LOCKED', lockAtMs: Date.now() - 60 * 60 * 1000, result: null, officialDriverFinish: null, adjustmentAmount: null },
    { id: 'demo-b2', teamId: 'demo-t3', userId: 'demo-u3', displayName: 'Sam', teamName: 'DIRTY AIR', raceId, roundNumber: 19, driverId: 'norris', predictionType: 'WIN', predictionTarget: null, stakeCurrency: 'CASH', stakeAmount: 100, modelProbability: 0.22, rewardBand: 'LONGSHOT', multiplier: 2.5, potentialReward: 250, ownsDriver: true, status: 'LOCKED', lockAtMs: Date.now() - 60 * 60 * 1000, result: null, officialDriverFinish: null, adjustmentAmount: null },
  ],
  activity: (): ActivityEntry[] => [
    { id: 'demo-a1', type: 'MOONSHOT_HIT', userId: 'showcase-0', driverId: 'hadjar', predictionType: 'PODIUM', predictionTarget: null, officialDriverFinish: 3, stakeCurrency: 'POINTS', stakeAmount: 200, multiplier: 5, modelProbability: 0.11, adjustmentAmount: 1000, raceId: 'demo-r18', roundNumber: 18, createdAtMs: Date.now() - 6 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a2', type: 'MOONSHOT_MISSED', userId: 'showcase-2', driverId: 'norris', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 2, stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 2.5, modelProbability: 0.22, adjustmentAmount: -100, raceId: 'demo-r18', roundNumber: 18, createdAtMs: Date.now() - 6 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a3', type: 'MOONSHOT_HIT', userId: 'showcase-3', driverId: 'norris', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 1, stakeCurrency: 'CASH', stakeAmount: 100, multiplier: 2.5, modelProbability: 0.22, adjustmentAmount: 250, raceId: 'demo-r18', roundNumber: 18, raceName: 'Qatar', createdAtMs: Date.now() - 6 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a4', type: 'MOONSHOT_VOID', userId: 'showcase-5', driverId: 'gasly', predictionType: 'TOP_5', predictionTarget: null, officialDriverFinish: null, stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 1.25, modelProbability: 0.41, adjustmentAmount: 0, raceId: 'demo-r18', roundNumber: 18, raceName: 'Qatar', createdAtMs: Date.now() - 6 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a5', type: 'MOONSHOT_HIT', userId: 'showcase-1', driverId: 'russell', predictionType: 'PODIUM', predictionTarget: null, officialDriverFinish: 2, stakeCurrency: 'POINTS', stakeAmount: 100, multiplier: 1.25, modelProbability: 0.43, adjustmentAmount: 125, raceId: 'demo-r17', roundNumber: 17, raceName: 'Las Vegas', createdAtMs: Date.now() - 13 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a6', type: 'MOONSHOT_MISSED', userId: 'showcase-4', driverId: 'alonso', predictionType: 'TOP_5', predictionTarget: null, officialDriverFinish: 9, stakeCurrency: 'POINTS', stakeAmount: 200, multiplier: 1.25, modelProbability: 0.38, adjustmentAmount: -200, raceId: 'demo-r17', roundNumber: 17, raceName: 'Las Vegas', createdAtMs: Date.now() - 13 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a7', type: 'MOONSHOT_MISSED', userId: 'showcase-6', driverId: 'hadjar', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 6, stakeCurrency: 'CASH', stakeAmount: 50, multiplier: 8, modelProbability: 0.06, adjustmentAmount: -50, raceId: 'demo-r17', roundNumber: 17, raceName: 'Las Vegas', createdAtMs: Date.now() - 13 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a8', type: 'MOONSHOT_MISSED', userId: 'showcase-0', driverId: 'leclerc', predictionType: 'WIN', predictionTarget: null, officialDriverFinish: 4, stakeCurrency: 'POINTS', stakeAmount: 50, multiplier: 5, modelProbability: 0.16, adjustmentAmount: -50, raceId: 'demo-r16', roundNumber: 16, raceName: 'Brazil', createdAtMs: Date.now() - 20 * 24 * 60 * 60 * 1000 },
    { id: 'demo-a9', type: 'MOONSHOT_HIT', userId: 'showcase-7', driverId: 'piastri', predictionType: 'TOP_5', predictionTarget: null, officialDriverFinish: 3, stakeCurrency: 'POINTS', stakeAmount: 200, multiplier: 0.5, modelProbability: 0.76, adjustmentAmount: 100, raceId: 'demo-r16', roundNumber: 16, raceName: 'Brazil', createdAtMs: Date.now() - 20 * 24 * 60 * 60 * 1000 },
  ],
};
