import { create } from 'zustand';
import { firebaseAuth } from '../config/firebase';
import { PRICING_CONFIG } from '../config/pricing.config';
import { BUDGET, TEAM_SIZE } from '../config/constants';
import { errorLogService } from '../services/errorLog.service';
import { teamService } from '../services/team.service';
import { useAceCallPrompt } from '../simple/grid/aceCallPrompt';
import { hasMoves, holdsLineup, landedBefore, makeDraft, rebaseDraft, type DraftMarket, type LineupDraft } from '../simple/grid/lineupDraft';
import type { PendingLineup } from '../simple/grid/lineupPlan';
import type { FantasyTeam } from '../types';
import { saveClientTag } from '../utils/appClient';
import { isMissingCallable, isRefusal } from '../utils/callableErrors';
import { readSaved, savedEpoch, writeSaved } from '../utils/savedCopy';
import { accountGuard } from './accountGuard';
import { useConnectionStore } from './connection.store';
import { useTeamStore } from './team.store';

/**
 * F-217: Save puts the lineup here, on the phone first, and the screen closes. This sends it, again
 * and again if it has to, until the server takes it or says why not. One per team; a newer save
 * replaces an older one that has not been confirmed. The server decides (functions/src/teams/saveGuard.ts).
 */
interface LineupDraftState {
  drafts: Record<string, LineupDraft>;
  /** Read what this account left unsent, then try it. */
  resume: (uid: string) => Promise<void>;
  submit: (a: { uid: string; team: FantasyTeam; pending: PendingLineup; market: DraftMarket; before: number | null }) => void;
  retry: (teamId: string) => void;
  sendAtNewPrices: (teamId: string) => void;
  discard: (teamId: string) => void;
  flush: () => void;
  forget: () => void;
}

const OPTIONS = { teamSize: TEAM_SIZE, defaultContract: PRICING_CONFIG.CONTRACT_LENGTH, defaultBudget: BUDGET };
const MAX_FAULTS = 4;
const running = new Set<string>();
const newSaveId = () => `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 12).padEnd(10, '0')}`;
const teamHeld = (id: string): FantasyTeam | undefined => {
  const { userTeams, currentTeam } = useTeamStore.getState();
  return userTeams.find((t) => t.id === id) ?? (currentTeam?.id === id ? currentTeam : undefined);
};

export const useLineupDraftStore = create<LineupDraftState>()((set, get) => {
  const put = (teamId: string, d: LineupDraft | null) => {
    const drafts = { ...get().drafts };
    const uid = d?.uid ?? drafts[teamId]?.uid;
    if (d) drafts[teamId] = d; else delete drafts[teamId];
    set({ drafts });
    if (uid) void writeSaved(`draft:${uid}`, drafts, savedEpoch());
  };
  /** Change the draft only if it is still the one that was sent. */
  const patch = (d: LineupDraft, p: Partial<LineupDraft> | null): boolean => {
    const now = get().drafts[d.teamId];
    if (now?.saveId !== d.saveId) return false;
    put(d.teamId, p ? { ...now, ...p } : null);
    return true;
  };
  const freshTeam = async (d: LineupDraft): Promise<FantasyTeam | undefined> => {
    const t = (await teamService.getUserTeamsFromServer(d.uid)).find((x) => x.id === d.teamId);
    return t;
  };

  const run = async (teamId: string): Promise<void> => {
    if (running.has(teamId)) return; // the loop below picks up a draft that replaced the one in flight
    running.add(teamId);
    const gone = accountGuard();
    try {
      for (let round = 0; round < 6; round++) {
        let d = get().drafts[teamId];
        if (!d || gone() || (d.state !== 'sending' && d.state !== 'waiting')) return;
        try {
          // the app can be open before Firebase has restored the session
          await firebaseAuth.authStateReady?.();
          if (gone()) return;
          if (firebaseAuth.currentUser?.uid !== d.uid) { patch(d, { state: 'waiting' }); return; }
          let team = teamHeld(teamId);
          if (!hasMoves(d.plan)) { // back to what the server held, unless an earlier save has landed since
            team = await freshTeam(d);
            if (gone()) return;
            if (!team || !landedBefore(d, team)) { if (patch(d, null)) return; continue; }
            useTeamStore.getState().adoptTeam(team);
          }
          if (team && landedBefore(d, team)) {
            d = rebaseDraft(d, team, OPTIONS);
            if (!hasMoves(d.plan)) { if (patch(d, null)) return; continue; }
          }
          if (!patch(d, { ...d, state: 'sending' })) continue;
          const saved = await teamService.applyLineup(teamId, { ...d.plan, saveId: d.saveId, expect: d.expect, client: saveClientTag() });
          if (gone()) return;
          useConnectionStore.getState().reached();
          useTeamStore.getState().adoptTeam(saved);
          if (patch(d, null)) { useAceCallPrompt.getState().request(); return; } // F-143
        } catch (e) {
          if (gone()) return;
          if (isMissingCallable(e)) { patch(d, { state: 'failed', message: 'Saving is not available right now. Try again later.', faults: 1 }); return; }
          if (!isRefusal(e)) {
            // no answer: it may or may not have landed, and the same saveId makes sending it again safe
            const { offline, lastServerAt } = useConnectionStore.getState();
            const up = !offline && lastServerAt != null && Date.now() - lastServerAt < 60_000;
            const faults = d.faults + (up ? 1 : 0);
            if (up) errorLogService.logError('lineupDraft', e);
            const stillThis = patch(d, faults >= MAX_FAULTS
              ? { state: 'failed', message: 'The server did not answer. Try again in a moment.', tries: d.tries + 1, faults }
              : { state: 'waiting', tries: d.tries + 1, faults });
            if (!stillThis) { const n = get().drafts[teamId]; if (n) patch(n, { state: 'waiting' }); }
            useConnectionStore.getState().unreachable();
            return;
          }
          const details = (e as { details?: { reason?: string; prices?: Record<string, number> } }).details;
          if (details?.reason === 'roster' || d.tries > 0 || d.after.length) {
            let now: FantasyTeam | undefined;
            try { now = await freshTeam(d); } catch { /* the refusal below still stands */ }
            if (gone()) return;
            if (now) {
              useTeamStore.getState().adoptTeam(now);
              if (holdsLineup(d, now)) { if (patch(d, null)) return; continue; }
              if (landedBefore(d, now)) continue; // rebased at the top of the loop
            }
          }
          const message = e instanceof Error ? e.message : 'Something went wrong.';
          const next: Partial<LineupDraft> = details?.reason === 'prices' ? { state: 'prices', newPrices: details.prices ?? {} }
            : details?.reason === 'roster' ? { state: 'roster' } : { state: 'failed', message, faults: 0 };
          if (patch(d, next)) return;
        }
      }
      const left = get().drafts[teamId];
      if (left?.state === 'sending') patch(left, { state: 'waiting' });
    } finally { running.delete(teamId); }
  };

  const again = (teamId: string, p: Partial<LineupDraft>) => {
    const d = get().drafts[teamId];
    if (!d) return;
    patch(d, { state: 'sending', message: null, newPrices: null, faults: 0, ...p });
    void run(teamId);
  };

  return {
    drafts: {},
    resume: async (uid) => {
      const gone = accountGuard();
      const saved = await readSaved<Record<string, LineupDraft>>(`draft:${uid}`);
      if (gone()) return;
      const kept: Record<string, LineupDraft> = {};
      for (const [id, d] of Object.entries(saved ?? {})) {
        if (d?.uid === uid && d.saveId && d.plan && d.expect && d.view && d.pending && d.market) kept[id] = d.state === 'sending' ? { ...d, state: 'waiting' } : d;
      }
      set({ drafts: { ...kept, ...get().drafts } });
      get().flush();
    },
    submit: ({ uid, team, pending, market, before }) => {
      const old = get().drafts[team.id] ?? null;
      // only a save that may have reached the server matters to the next one
      const previous = old && (old.state === 'sending' || old.tries > 0 || old.after.length > 0) ? old : null;
      put(team.id, makeDraft({ uid, team, pending, market, before, previous, now: Date.now(), saveId: newSaveId(), options: OPTIONS }));
      void run(team.id);
    },
    retry: (teamId) => again(teamId, {}),
    sendAtNewPrices: (teamId) => {
      const d = get().drafts[teamId];
      if (d?.newPrices) again(teamId, { expect: { ...d.expect, prices: { ...d.expect.prices, ...d.newPrices } } });
    },
    discard: (teamId) => {
      put(teamId, null);
      // it may have landed with the reply lost: show what the server holds
      const uid = teamHeld(teamId)?.userId;
      if (uid) void useTeamStore.getState().loadUserTeams(uid);
    },
    flush: () => { for (const d of Object.values(get().drafts)) if (d.state === 'waiting') void run(d.teamId); },
    forget: () => set({ drafts: {} }),
  };
});

// the signal is back
useConnectionStore.subscribe((s, prev) => { if (prev.offline && !s.offline) useLineupDraftStore.getState().flush(); });
