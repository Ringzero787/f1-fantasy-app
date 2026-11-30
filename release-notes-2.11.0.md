# Undercut 2.11.0 — release notes

Android versionCode 85 · Amazon versionCode 85 · iOS build 69

Cut 2026-11-30 from `794759a` (master). Earlier cuts were held: vc82 / build 66 from `101e067` for the round-header fix, vc83 / build 67 from `acb27eb` for the contract-choice fix, then vc84 / build 68 from `fbf029c` for the LEAGUE tab summary, the end-of-season build for the last round (Abu Dhabi, R25, locks Saturday 5 December).

The build carries the app halves of:
- F-179 live calendar refetch (#337): the picker no longer offers contracts longer than the races left.
- F-180 test-account mark (#338): marked store testers see the Android Charter pre-sale offer.
- F-181 owner league card (#339): owners see "LEAGUE · n/max PLAYERS · MANAGE ›" on the LEAGUE tab.
- F-182 Moonshot season summary (#344): a per-race summary instead of one line per call; stakes over the reward cap are greyed out.
- F-183 save warm-up (#341): the picker starts the save function when it opens; each save logs the app version; the in-app Pass buy row is hidden while Pit Wall content is free.
- F-185 orphan-league prune (#342): a team's league link is cleared only when the server says the league is gone.
- Round header fix (#346): the team panel read "RD 25 / 24" at Abu Dhabi because round 4 has no race document; it now counts to the season's last round. The profile RACES total counts races that run.
- Contract choices (#349): with one race left the only contract choice no longer stretches across the sheet; choices keep the six-choice size and the length that runs to the finale shows a chequered flag.
- LEAGUE tab summary (#352): the tab is the standings plus one SUMMARY row; the round report, Moonshots for the season and the Charter cards are on the new SUMMARY page; the owner has MANAGE next to SHARE and MANAGE LEAGUE on the summary page; two-digit positions no longer wrap.

Server-only, deployed by op, not in this binary: F-184 (lock sweep and reminders at scale, `minInstances: 1` on the save function), the server halves of F-180 and F-183, the Moonshot caps for R25 (#340), the F-185 relink repair, and the warm-up that also opens the save function's database connection (save probe OP-259/260: a first full save took 2.7 s, later ones 1.25 s, swaps about 0.5 s).

## Store copy

### English (all stores)

Ready for the season finale. The driver and constructor picker now only offers contracts for the races that are left. Saving your team is quicker. Moonshot history is now a clear per-round summary with the call of the round, and stakes above the reward limit are shown as unavailable. League owners can find the league page, extra player slots and the player count straight from the LEAGUE tab. Plus fixes that keep your team linked to your league.

### Deutsch (alle Stores)

Bereit für das Saisonfinale. Die Fahrer- und Teamauswahl bietet nur noch Verträge für die verbleibenden Rennen an. Dein Team speichert schneller. Der Moonshot-Verlauf ist jetzt eine klare Übersicht pro Runde mit dem Call der Runde, und Einsätze über dem Belohnungslimit werden als nicht verfügbar angezeigt. Liga-Besitzer erreichen die Ligaseite, zusätzliche Plätze und die Spielerzahl direkt über den Tab LEAGUE. Dazu Korrekturen, damit dein Team mit deiner Liga verbunden bleibt.

### Nederlands (alle stores)

Klaar voor de seizoensfinale. De keuze van coureurs en teams biedt nu alleen contracten voor de resterende races. Je team opslaan gaat sneller. De Moonshot-geschiedenis is nu een duidelijk overzicht per ronde met de call van de ronde, en inzetten boven de beloningslimiet worden als niet beschikbaar getoond. Eigenaars bereiken de competitiepagina, extra plekken en het aantal spelers direct via het tabblad LEAGUE. Plus correcties zodat je team aan je competitie gekoppeld blijft.

## Store actions that go with this build

- **Play Data Safety:** tick "Diagnostics" (app version and platform on each save, server logs only; F-183). `.aidlc/data-safety.yaml` already declares it.
- **App Store privacy label:** check that "Other Diagnostic Data" is declared.
- **Charter:** still not on sale; do not submit `pitwall.charter.season` on the App Store with this build.
- **Slot packs:** unchanged since 2.10.0.

## What actually changed since 2.10.0

- **Live calendar (F-179).** The app fetches races, drivers and constructors again on foreground or when the picker opens with stale or incomplete data, retries a failed start-up fetch, and never puts the bundled calendar back over live data. The contract picker never takes lengths from the bundled calendar (owner report: "still shows 6 races").
- **Owner league card (F-181).** Owner-only row above the standings opens the League Manager for that league; the header league name carries "›". One capacity everywhere in the manager (`approvalCap`); LEAGUE SIZE reads "n/max · +3 · price". Leaving a league only detaches the team if it is in that league, and the alert names the league.
- **Moonshot (F-182).** LEAGUE tab: "MOONSHOTS · SEASON" card, latest race expanded with the call of the round, earlier rounds folded; the pre-race board is a count plus the top call with SHOW ALL. The card stays after the last race. POINTS stakes whose reward would pass `maxSingleRewardPoints` are greyed with "MAX REWARD … PTS PER MOONSHOT".
- **Faster save (F-183).** One un-awaited warm-up call when the picker opens (at most every 5 minutes); `client: { version, platform }` on each save, logged only. Pass buy row hidden while `PITWALL_CONTENT_OPEN`.
- **Test accounts (F-180).** `charterTester` reads the server's map mark.
- **League links (F-185).** The start-up prune confirms with `getDocFromServer` before clearing a team's `leagueId`.
