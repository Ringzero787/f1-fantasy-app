import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState, type ComponentType } from 'react';
import { MoonshotProvider } from './lib/moonshotStore';
import type { Lineup, Payload } from './data/types';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import { bareExamplePayload, examplePayload, EXAMPLE_LINEUP } from './data/example';
import { EMPTY_ACCOUNT, loadAccount, type Account } from './lib/account';
import { aceChange, planSave, teamLineup, withTeams, CONTRACT_LENGTH } from './data/team';
import { NO_PASS, PITWALL_CONTENT_OPEN, passFromClaims, payloadForAccess, type PassState } from './data/access';
import { executePlan, loadMarket, loadTeams, saveErrorText, watchTeams } from './lib/teamApi';
import { loadPayload } from './lib/payloadApi';
import { loadLeagueDoc } from './lib/leagueApi';
import { loadOffSeason } from './lib/seasonApi';
import { offSeasonText, type OffSeason } from './data/offseason';
import { renameErrorText, renameTeam as renameTeamApi, renameUser as renameUserApi } from './lib/profileApi';
import { withLeague, type LeagueDoc } from './data/league';
import { loadWirePrefs, saveWirePrefs } from './lib/wirePrefs';
import type { WirePrefs } from './data/wire';
import { callable } from './lib/firebase';
import { StoreProvider, type RealContext } from './state';
import { PREVIEW, hasFirebaseConfig } from './lib/env';
import { setAceMax } from './data/team';
import { auth } from './lib/firebase';
import { parseHandoffFragment, redeemHandoff } from './lib/handoff';
import { isHandoffPath, usePage, type PageName } from './lib/router';
import { Board } from './pages/Board';
import { Briefing } from './pages/Briefing';
import { Circuit } from './pages/Circuit';
import { LineupLab } from './pages/LineupLab';
import { Market } from './pages/Market';
import { PaceLab } from './pages/PaceLab';
import { Season } from './pages/Season';
import { Wire } from './pages/Wire';
import { Tooltip } from './ui/bits';
import { ContextBar, DISCLAIMER, Footer, Toast, Wrap } from './ui/Shell';
import { SignIn } from './ui/SignIn';
import { CompareTray, SlideOver } from './ui/SlideOver';
import { Boundary } from './ui/Boundary';

// F-191: the League page is its own chunk, outside the first-load budget
const loadLeague = () => import('./pages/League');
const League = lazy(() => loadLeague().then((m) => ({ default: m.League })));
const PAGE: Record<PageName, ComponentType> = { BRIEFING: Briefing, BOARD: Board, CIRCUIT: Circuit, 'PACE LAB': PaceLab, MARKET: Market, 'LINEUP LAB': LineupLab, LEAGUE: League, SEASON: Season, WIRE: Wire };

function Portal({ noTeam = false, account, real, pass, published, league, reloadReal, reloadAccount, selectTeam, checkoutFn, wire, onWire, onSignOut, displayName, onDisplayName }: { noTeam?: boolean; account: Account | null; reloadAccount?: () => Promise<void>; displayName?: string | null; onDisplayName?: (name: string) => void; real: RealContext | null; pass?: PassState; published?: Payload | null; league?: LeagueDoc | null; reloadReal?: () => Promise<RealContext | null>; selectTeam?: (id: string) => void; checkoutFn?: () => Promise<string>; wire?: WirePrefs; onWire?: (prefs: WirePrefs) => void; onSignOut?: () => void }) {
  const [page, go] = usePage();
  // The published payload when the worker has put one out and the rules let this user read it;
  // the browser-generated example set otherwise, which labels itself on every page.
  // The viewer's league document fills ownership, the league line and the rivals; the rules show
  // it only to that league's members, so a reader outside the league gets the payload as published.
  const payload = useMemo(() => withLeague(published ?? examplePayload(), league ?? null, real?.team.id ?? null), [published, league, real?.team.id]);
  const Page = PAGE[page];
  // F-220: fetched once the first page has settled, so the tab opens without a wait. A failure here
  // is silent: opening the tab asks again.
  useEffect(() => {
    const id = window.setTimeout(() => { void loadLeague().catch(() => {}); }, 2000);
    return () => window.clearTimeout(id);
  }, []);
  // With a real team the lineup starts from it (ids the example payload may not know are kept as-is);
  // without one the example lineup stands in.
  const lineup = useMemo(() => (real ? teamLineup(real.team) : EXAMPLE_LINEUP), [real]);
  const saver = real && reloadReal ? async (target: Lineup, onStatus: (s: string | null) => void, expect?: { bankAfter: number }) => {
    const fresh = (await reloadReal()) ?? real;
    const plan = planSave(fresh.team, target, fresh.market, CONTRACT_LENGTH, fresh.completedRaces);
    const ace = aceChange(fresh.team, target, fresh.market);
    if (plan.blocked) throw new Error(plan.blocked);
    if (ace.blocked) throw new Error(ace.blocked);
    // A one-click write shows its cost first; if prices moved in between, the person has not
    // agreed to the new number, so nothing is written.
    if (expect && Math.round(plan.bankAfter) !== Math.round(expect.bankAfter)) throw new Error('Prices moved since this was shown. Look again before swapping.');
    if (!plan.changed && ace.to === null) return target;
    const uid = auth().currentUser?.uid;
    if (!uid) throw new Error('You are signed out. Sign in again and retry.');
    try {
      await executePlan(fresh.team, uid, plan, ace.to, (p) => onStatus(p.step ? (p.total > 1 ? `Saving ${p.done + 1} of ${p.total}…` : 'Saving…') : null));
    } catch (e) {
      await reloadReal();
      throw new Error(saveErrorText(e));
    }
    const after = await reloadReal();
    return after ? teamLineup(after.team) : target;
  } : undefined;
  // Renames (F-100): the team through the server, the person through their own users document and
  // Auth profile; the shell's bar and the hero re-read afterwards so the new name shows at once.
  const renameTeam = real && reloadReal ? async (name: string) => { try { await renameTeamApi(real.team.id, name); } catch (e) { throw new Error(renameErrorText(e)); } await reloadReal(); await reloadAccount?.(); } : undefined;
  const renameUser = onDisplayName ? async (name: string) => { try { await renameUserApi(name); } catch (e) { throw new Error(renameErrorText(e)); } onDisplayName(name); } : undefined;
  return (
    <StoreProvider key={real?.team.id ?? 'example'} noTeam={noTeam} payload={payload} lineup={lineup} real={real} pass={pass} checkoutFn={checkoutFn} selectTeam={selectTeam} saver={saver} wire={wire} onWire={onWire} go={go} displayName={displayName ?? null} renameTeam={renameTeam} renameUser={renameUser}>
      <MoonshotProvider team={real?.team ?? null}>
      <Wrap>
        <ContextBar page={page} account={account} onSignOut={onSignOut} />
        <main id="main"><Boundary key={page} label={page.toLowerCase()}><Suspense fallback={<div className="page"><span className="mut c12" role="status">Loading…</span></div>}><Page /></Suspense></Boundary></main>
        <CompareTray />
        <Footer page={page} />
      </Wrap>
      <Boundary label="the detail panel"><SlideOver /></Boundary><Tooltip /><Toast />
      </MoonshotProvider>
    </StoreProvider>
  );
}

type Session = { state: 'loading' } | { state: 'out'; notice?: string } | { state: 'in'; user: User };

/**
 * A handoff link never signs anyone in by itself. Someone could send a victim a link carrying the SENDER'S
 * code, and a silent redeem would put the victim's browser into the sender's account (login CSRF), where a
 * later purchase or lineup edit would land on the wrong account. So the code is held in memory, the person
 * is told what is about to happen, and an existing session is only replaced when they say so.
 */
function HandoffGate({ current, busy, onContinue, onDecline }: { current: User | null; busy: boolean; onContinue: () => void; onDecline: () => void }) {
  const who = current ? current.displayName || current.email || 'another account' : null;
  return (
    <main className="signin">
      <div className="card">
        <span className="lbl">Undercut · analytics</span>
        <div className="brand"><h1>Pit Wall</h1></div>
        <p style={{ color: 'var(--fg2)', margin: 0, fontFamily: 'var(--disp)', fontSize: 13, lineHeight: 1.6 }}>
          {who ? `This browser is already signed in as ${who}. The link you opened would switch it to the account signed in on the Undercut app.` : 'You opened Pit Wall from the Undercut app. Continue to sign in here with the same account, without typing a password.'}
        </p>
        <p className="mut" style={{ fontSize: 11, margin: 0 }}>Only continue if you tapped PIT WALL in the app yourself just now. If someone sent you this link, do not continue.</p>
        <button type="button" className="btn light" disabled={busy} onClick={onContinue}>{busy ? 'Signing in…' : who ? 'Switch to the app’s account' : 'Continue'}</button>
        <button type="button" className="btn line" disabled={busy} onClick={onDecline}>{who ? `Stay signed in as ${who}` : 'Sign in another way'}</button>
        <p className="mut" style={{ fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', margin: 0 }}>{DISCLAIMER}</p>
      </div>
    </main>
  );
}

export function App() {
  const [session, setSession] = useState<Session>({ state: 'loading' });
  const [account, setAccount] = useState<Account>(EMPTY_ACCOUNT);
  const [real, setReal] = useState<RealContext | null>(null);
  const teamIdRef = useRef<string | null>(null);
  const realRef = useRef(real);
  realRef.current = real;
  const uidRef = useRef<string | null>(null);
  const [pass, setPass] = useState<PassState>(NO_PASS);
  // Tagged with the access it was fetched for: a pass that lapses or a sign-out must not leave a
  // pass-gated payload on screen while the next read is in flight.
  const [published, setPublished] = useState<{ access: PassState['access']; payload: Payload } | null>(null);
  const [payloadStatus, setPayloadStatus] = useState<'loading' | 'ready' | 'empty'>('loading');
  const [wirePrefs, setWirePrefs] = useState<WirePrefs | undefined>(undefined);
  const [league, setLeague] = useState<LeagueDoc | null>(null);
  const [pendingCode, setPendingCode] = useState<string | null>(null);
  const [redeeming, setRedeeming] = useState(false);
  const [notice, setNotice] = useState<string | undefined>();
  const [displayName, setDisplayName] = useState<string | null>(null);
  // F-155: undefined until a payload has been checked; null = in season
  const [offseason, setOffseason] = useState<OffSeason | null | undefined>(undefined);
  // F-189: the team read has answered "none" — not still loading, not failed
  const [noTeam, setNoTeam] = useState(false);
  // after a rename the shell's bar re-reads the team document; a sign-out mid-flight drops the result
  const reloadAccount = useCallback(async () => { const uid = uidRef.current; if (!uid) return; const a = await loadAccount(uid).catch(() => EMPTY_ACCOUNT); if (uidRef.current === uid) setAccount(a); }, []);

  useEffect(() => {
    if (PREVIEW) return;
    if (!hasFirebaseConfig) { setSession({ state: 'out' }); setNotice('This build has no sign-in configuration.'); return; }
    if (isHandoffPath(window.location.pathname)) {
      const { code } = parseHandoffFragment(window.location.hash);
      // Drop the code from the address bar and history before doing anything else; it lives in memory only.
      window.history.replaceState({}, '', '/');
      if (code) setPendingCode(code); else setNotice(EXPIRED);
    }
    return onAuthStateChanged(auth(), (user) => { setSession(user ? { state: 'in', user } : { state: 'out' }); setDisplayName(user?.displayName ?? null); });   // Auth name until the users document answers
  }, []);

  const uid = session.state === 'in' ? session.user.uid : null;
  uidRef.current = uid;
  const loadedRef = useRef(false);
  // The listener's newest answer, and a count of answers. A one-shot read that a snapshot overtook
  // while it was in flight must not put the older roster back (F-144 review): it keeps its prices
  // and takes the listener's teams.
  const snapTeamsRef = useRef<RealContext['teams'] | null>(null);
  const snapGenRef = useRef(0);
  const reloadReal = useCallback(async (): Promise<RealContext | null> => {
    if (!uid) return null;
    const gen = snapGenRef.current;
    try {
      const [fetched, market] = await Promise.all([loadTeams(uid), loadMarket()]);
      // A sign-out and sign-in while this was in flight must not show one account another's team.
      if (uidRef.current !== uid) return null;
      const teams = snapGenRef.current !== gen && snapTeamsRef.current ? snapTeamsRef.current : fetched;
      setNoTeam(teams.length === 0);
      if (teams.length === 0) { setReal(null); loadedRef.current = true; return null; }
      // Keep the chosen team across a reload; fall back to the first when it is gone.
      const next: RealContext = { team: teams.find((t) => t.id === teamIdRef.current) ?? teams[0], teams, market, completedRaces: market.completedRaces };
      teamIdRef.current = next.team.id;
      // An unchanged reload keeps the object, so a refresh on focus does not churn every page.
      setReal((cur) => (cur && JSON.stringify(cur) === JSON.stringify(next) ? cur : next));
      loadedRef.current = true;
      return next;
    } catch { return null; }
  }, [uid]);

  const selectTeam = useCallback((id: string) => {
    teamIdRef.current = id;
    setReal((cur) => (cur ? { ...cur, team: cur.teams.find((t) => t.id === id) ?? cur.team } : cur));
  }, []);
  // The pass comes from the same auth claim the Firestore rules read, so the UI and the rules can
  // never disagree. `getIdTokenResult(true)` forces a refresh, which is what picks up a purchase
  // made moments ago in Stripe.
  const refreshPass = useCallback(async (force = false) => {
    const user = session.state === 'in' ? session.user : null;
    if (!user) { setPass(NO_PASS); return; }
    try {
      const token = await user.getIdTokenResult(force);
      setPass(passFromClaims(token.claims as Record<string, unknown>, Date.now()));
    } catch { setPass(NO_PASS); }
  }, [session]);

  useEffect(() => {
    // Always force, not only on the way back from Stripe.
    //
    // A pass bought in the app is written server-side and stamped onto the claim by a trigger. The
    // browser knows nothing about any of that: it keeps using the ID token it already had, which
    // predates the claim, so the portal showed "no pass" for up to an hour after a real purchase —
    // and the rules refused the paid document for exactly as long, so the two agreed and were both
    // wrong. Forcing costs one token refresh per sign-in, which is nothing against a page that is
    // already reading several documents.
    const paid = new URLSearchParams(window.location.search).has('paid');
    void refreshPass(true);
    if (paid) window.history.replaceState({}, '', '/');
  }, [refreshPass]);

  // The published payload. Which document it comes from follows the pass, so a purchase swaps the
  // free look for the full one without a reload; the rules refuse the rest either way.
  useEffect(() => {
    if (!uid) { setPublished(null); setPayloadStatus('loading'); setOffseason(undefined); return; }
    let live = true;
    const access = pass.access;
    setPayloadStatus('loading');
    void loadPayload(PITWALL_CONTENT_OPEN || access === 'pass').then(async (p) => {
      // F-155/F-158: is this payload for a season that is over? Asked BEFORE the payload is shown,
      // so last season's lineup advice never renders for a moment ahead of the off-season page.
      // No payload: no claim. A failed read is "not off-season" (loadOffSeason never throws).
      const off = p ? await loadOffSeason(p.round.season ?? null) : null;
      if (!live) return;
      setOffseason(off);
      // F-158: the season's ace line rides in the payload; set before the page renders from it
      if (p) { setAceMax(p.aceMax); setPublished({ access, payload: p }); setPayloadStatus('ready'); } else setPayloadStatus('empty');
    });
    return () => { live = false; };
  }, [uid, pass.access]);

  // The league document for the chosen team and the published round.
  const leagueId = real?.team.leagueId ?? null, roundNo = published?.payload.round.number ?? null;
  // F-158: the season the payload names (its document id on older payloads), never the build's
  const shownSeason = published?.payload.round.season ?? null;
  useEffect(() => {
    let live = true;
    setLeague(null);
    if (!leagueId || !roundNo || !shownSeason) return;
    void loadLeagueDoc(leagueId, shownSeason, roundNo).then((d) => { if (live) setLeague(d); });
    return () => { live = false; };
  }, [leagueId, roundNo, shownSeason, published?.payload.asOf]);

  // The reader's wire history, loaded once per sign-in and saved on every change.
  useEffect(() => {
    if (!uid) { setWirePrefs(undefined); return; }
    let live = true;
    void loadWirePrefs(uid).then((p) => { if (live) setWirePrefs(p); });
    return () => { live = false; };
  }, [uid]);
  const onWire = useCallback((prefs: WirePrefs) => { if (uid) void saveWirePrefs(uid, prefs); }, [uid]);

  useEffect(() => {
    setNoTeam(false);
    if (!uid) { setReal(null); teamIdRef.current = null; return; }
    let live = true;
    loadAccount(uid).then((a) => { if (live) { setAccount(a); if (a.displayName) setDisplayName(a.displayName); } }).catch(() => { if (live) setAccount(EMPTY_ACCOUNT); });
    void reloadReal();
    return () => { live = false; };
  }, [uid, reloadReal]);

  // The team follows the server. A sale or buy made in the app reaches the portal through a live
  // listener on the owner's teams (the bank the recommendations rank against moves with it); prices
  // and the race count, which move on a slower clock, re-read when the tab comes back into view,
  // at most once a minute. The listener's own failure is covered by that same refresh.
  useEffect(() => {
    loadedRef.current = false;
    snapTeamsRef.current = null;
    if (!uid) return;
    let inFlight = false;
    const reload = () => {
      if (inFlight) return;
      inFlight = true;
      void reloadReal().finally(() => { inFlight = false; });
    };
    const stop = watchTeams(uid, (teams) => {
      if (uidRef.current !== uid) return;
      snapTeamsRef.current = teams;
      snapGenRef.current += 1;
      // Not loaded yet: the first load is in flight (it takes these teams when it lands) or it
      // failed (load again, rather than leave the listener deaf). No team shown yet but one exists:
      // a first team created in the app. Either way a full load, one at a time.
      if (!loadedRef.current || (!realRef.current && teams.length)) { reload(); return; }
      const cur = realRef.current;
      if (!cur) return;
      const next = withTeams(cur, teams, teamIdRef.current);
      if (next) teamIdRef.current = next.team.id;
      setReal(next);
    }, (e) => console.warn('[pitwall] team listener:', e));
    let last = Date.now();
    const onVisible = () => {
      if (document.visibilityState !== 'visible' || inFlight || Date.now() - last < 60_000) return;
      last = Date.now();
      reload();
    };
    document.addEventListener('visibilitychange', onVisible);
    window.addEventListener('focus', onVisible);
    return () => { stop(); document.removeEventListener('visibilitychange', onVisible); window.removeEventListener('focus', onVisible); };
  }, [uid, reloadReal]);

  // The preview build (scroll budget, design review) renders as a pass holder: locked frames keep
  // the same height, so the unlocked layout is the taller case and every control is reachable.
  // The preview build (scroll budget, design review) renders as a pass holder, since locked frames
  // keep the same height and the unlocked layout is the taller case. `?free=1` shows a free user's
  // view for design review. Neither path exists in a production bundle: PREVIEW is build-time.
  if (PREVIEW) {
    const params = new URLSearchParams(window.location.search);
    const free = params.has('free');
    // `?bare=1` renders what the worker publishes today, so the design preview and the scroll
    // budget also cover every "not published yet" state.
    const published = params.has('bare') ? bareExamplePayload(free) : null;
    return <Portal account={null} real={null} published={published} pass={free ? NO_PASS : { access: 'pass', expiresAt: Number.MAX_SAFE_INTEGER, trial: false }} />;
  }
  if (session.state === 'loading') return <main className="signin"><span className="lbl" role="status">Loading…</span></main>;
  if (pendingCode) {
    const code = pendingCode;
    return (
      <HandoffGate current={session.state === 'in' ? session.user : null} busy={redeeming}
        onDecline={() => setPendingCode(null)}
        onContinue={() => { setRedeeming(true); redeemHandoff(code).catch(() => setNotice(EXPIRED)).finally(() => { setRedeeming(false); setPendingCode(null); }); }} />
    );
  }
  if (session.state === 'out') return <SignIn notice={notice} />;
  const checkoutFn = async (): Promise<string> => {
    const create = await callable<Record<string, never>, { url: string }>('pw-createCheckout');
    const res = await create({});
    if (!res.data?.url) throw new Error('Checkout could not be opened. Try again.');
    return res.data.url;
  };
  // A signed-in reader is never shown the example set. It has news, a weather panel, rivals and a
  // full board, so falling back to it looks exactly like a working page carrying last week's
  // product, and the swap when the real payload lands reads as the page resetting itself.
  // F-155: from the rollover, last season's final round is advice for teams that were reset
  if (offseason) {
    const t = offSeasonText(offseason);
    return (
      <main className="signin">
        <div className="card" role="status">
          <span className="lbl">Undercut · analytics · off-season</span>
          <div className="brand"><h1>Pit Wall</h1></div>
          <h2 style={{ margin: 0, fontFamily: 'var(--disp)', fontSize: 18 }}>{t.title}</h2>
          <p style={{ color: 'var(--fg2)', margin: 0, fontFamily: 'var(--disp)', fontSize: 13, lineHeight: 1.6 }}>{t.body}</p>
          <button type="button" className="btn line" onClick={() => void signOut(auth())}>Sign out</button>
          <p className="mut" style={{ fontSize: 10, letterSpacing: '.08em', textTransform: 'uppercase', margin: 0 }}>{DISCLAIMER}</p>
        </div>
      </main>
    );
  }
  const current = payloadForAccess(published, pass.access);
  if (!current) {
    return (
      <main className="signin">
        <span className="lbl" role="status">
          {payloadStatus === 'empty' ? 'No round has been published yet. Check back once the next one is up.' : 'Loading this round…'}
        </span>
      </main>
    );
  }
  return <Portal noTeam={noTeam} account={account} real={real} pass={pass} published={current} league={league} reloadReal={reloadReal} reloadAccount={reloadAccount} selectTeam={selectTeam} checkoutFn={checkoutFn} wire={wirePrefs} onWire={onWire} onSignOut={() => void signOut(auth())} displayName={displayName} onDisplayName={setDisplayName} />;
}

const EXPIRED = 'That sign-in link has expired or was already used. Sign in below, or open Pit Wall from the app again.';
