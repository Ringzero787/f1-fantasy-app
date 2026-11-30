# Changelog

## uc-v2.11.0 — 2026-11-30

Undercut 2.11.0: ready for the season finale, a Moonshot round summary, quicker saves and a clearer league page for owners

## Added
- **Moonshot round summary**: each round's calls in one line, with the call of the round; earlier rounds fold away.
- **League page for owners**: "LEAGUE · n/max PLAYERS · MANAGE ›" on the LEAGUE tab opens the League Manager, where extra player slots are sold.

## Changed
- **Contracts follow the calendar**: the driver and constructor picker only offers contracts for the races that are left.
- **Quicker saves**: the save starts warming up as soon as you open the picker.
- **Reward limit**: Moonshot stakes above the reward limit show as unavailable.

## Fixed
- Your team stays linked to your league even if the league list is slow to load.
- Store testers' test purchases of player slots are no longer refused.

## Behind the scenes
- Charter (Pit Wall for a whole league) is built but not on sale yet.

## uc-v2.10.0 — 2026-11-25

Undercut 2.10.0: find a public league, join requests, faster lineup saves

## Added
- **Find a public league**: browse public leagues and ask to join with one tap.
- **Join requests**: league owners see requests in one place and approve or decline each player.
- **League slot packs**: add 3 player slots at a time, once your store lists them.

## Changed

- **Faster lineup saves**: your lineup now saves in one step.
- The +20 slot pack is no longer sold; packs already bought still apply.

## Behind the scenes

- Charter (Pit Wall for a whole league) is built but not on sale yet.

## uc-v2.9.0 — 2026-11-24

Undercut 2.9.0: contract lengths that follow the calendar, open-slot highlight, season from the server, and a notice banner for the 2027 reset

## Added

- Server-driven notice banner at the top of the Team panel (F-174). Its text comes from `config/app.notice`, can be changed or withdrawn without a build, and is dismissible per notice on the device. It is off until an op sets it.
- Open lineup slots get a soft accent wash, a dashed border and a ringed plus (F-167).

## Changed

- The app reads the current season from the server instead of the device year (F-157), so the 2027 season works in this build once the rollover runs.
- The contract picker offers only lengths that fit: at most 6 races, the races left this season, and six races in a row on the team. It says why when fewer are offered, and the Rules Guide explains the caps (F-169, app half; the server half is already live).

## Fixed

- iOS builds on Xcode 27 from a clean cache (pods raised to iOS 15.1, an iOS 16 call guarded, fmt built as C++17, React Native prebuilts). This is build-only, with no change players see.

## Already live without this build

The server changes since 2.8.0 need no store build and are not part of this binary:
- post-race corrections and expiry prices (F-168);
- auto-fill counting as a transfer, and the stale-penalty refund (F-170);
- season-aware ingestion, scope and rollover (F-149..F-151, F-155 server side);
- held-result retry (F-152);
- test accounts (F-164);
- the dependency pass (F-148).

## uc-v2.8.0 — 2026-11-14

Undercut 2.8.0: Pit Wall plans the rest of your lineup from your first picks and calls your ace when you confirm, plus the fixes from the latest playtest: a driver you can afford is never blocked, any market driver opens its details, and team names lead.

### Added

- **Pit Wall strategies.** The first drivers you add tell Pit Wall how you are building: a top-priced driver reads STARS, only budget drivers read VALUE, anything else BALANCED. A PIT WALL STRATEGY strip on the drivers tab lets you switch, and the drivers in its plan for your open seats are marked PIT WALL PLAN, within your bank after the cheapest constructor.
- **Ace call when you confirm.** Saving a full lineup opens Pit Wall's ace call as soon as you are back on your team.

### Changed

- **Team names first.** Your team name leads in large type with the player's name small beneath it, on the Grid, in leagues and in the round report. The league Moonshot feed is one line: MOONSHOT +N POINTS · TEAM.
- **Car numbers** are larger, bold and in team colours on team and league tiles.
- **Pit Wall is gold.** Its pick band, ace call, analysis and Pass rows use gold instead of red, and Pit Wall warnings are orange.
- **A held roster says when it reopens.** After a race the header reads RESULTS PENDING, REOPENS IN … or REOPENING SOON instead of a countdown over locked rows, and your team is read again when you come back to it.

### Fixed

- **An affordable driver you could not buy.** 2.7.2 blocked any driver that left too little for the cheapest finish, so $18 in the bank would not buy a $5 driver. A driver you can afford can always be bought now; one that leaves too little is flagged TIGHT · LEAVES TOO LITTLE FOR THE REST.
- **Market details outside edit mode.** Tapping a locked or unavailable market row opens a read-only details sheet, and a long press opens it on any row.
- **"JR" as a surname.** Names with Jr., Sr. or a numeral show the real surname.
- **Hirakawa and Câmara by name.** Cars 50 and 51 show their drivers' names in live timing and race views since the Haas seat change.

## uc-v2.7.2 — 2026-10-27

Undercut 2.7.2: three Pick Team fixes from the Mexico picks — the picker holds back the cheapest finish so a driver can never leave you without a constructor, your picks save before the lineup is complete, and Pit Wall's pick is a highlighted row instead of a badge over the stats.

### Fixed

- **A driver that left no room for a constructor.** A driver counted as affordable when its price fit the cash left, with nothing held back for the seats still open, so four Pit Wall drivers on $65 left no constructor you could buy, and Pit Wall marked the very driver that caused it. A row is now affordable only if the cheapest finish for the open seats, the constructor included while none is picked, still fits after it; the budget line counts the constructor as a seat and the LEAVES badge says what the money is for.
- **Picks that could not be saved.** SAVE LINEUP waited for five drivers and a constructor, so four picks could not be kept without a constructor you could not afford. A changed lineup now saves as it is, the summary names the seats still open and that they auto-fill at lock, and leaving with unsaved picks (CANCEL, the back button or the iOS swipe) asks first.
- **The PIT WALL PICK badge over the stats.** The badge sat beside the team name and ran under the projection column. Pit Wall's pick is now the whole row, highlighted, with the label on its own line above the name; BEST VALUE and the pairing hints sit on a line below the team name.

## uc-v2.7.1 — 2026-10-27

Undercut 2.7.1: fixes the crash at launch in 2.7.0, makes the weekend recap tell your weekend as it was scored, one recap per team, and keeps Moonshot on after a fresh sign-in.

### Fixed

- **Crash at launch in 2.7.0.** 2.7.0 was built without its Firebase web configuration and stopped on the splash screen on every platform. 2.7.1 is the same features built correctly, and the build scripts now refuse to produce a bundle without that configuration.
- **Moonshot off after signing in.** The app read its configuration once at startup, sometimes before the session was restored, and kept the defaults for the whole session: the Moonshot counter, the recap's Moonshot card and the next-round line stayed hidden until a cold start. The configuration is now read again once sign-in is known.

### Changed

- **Weekend recap from the record.** The recap now shows your points as the server scored them, pick by pick, with ACE ×2, TEAM and AUTO marked and picks that scored 0 on one line; FIELDED n OF 6 when slots were open; your place in the round with the gap to its winner, and your season rank with how it moved; your settled Moonshot with the weekend total; and the next round with its lock and your Moonshot on it. The card names the team, and a player with two teams gets one recap per team.

## uc-v2.7.0 — 2026-10-26

Undercut 2.7.0: the market stays open while your lineup is locked, your Moonshot is on the weekend recap, the Moonshot counter counts at lock, and Pit Wall's ace call leads the driver sheet. Server side, results now arrive on time because the timing feed is read with the paid key (no build needed for that).

### Added

- **Market while locked.** MARKET on the team row opens the picker as a read-only market through the race weekend: prices, points and projections, nothing to tap. The save bar reads LOCKED · AUTO-FILL ON.
- **Moonshot in the weekend recap.** A card between the weekend's points and the scorers shows your call, the driver's finish and the points, and one line adds roster and Moonshot into the weekend total. A cash stake is named as cash; a void says the token came back.
- **Race-day running score, switched off.** The code for a live LIVE +N on every tile and a LIVE · SO FAR stat during a race is in this build, but nothing shows until the live-timing switch is turned on after the timing provider's written confirmation.

### Changed

- **Moonshot counter.** A token counts as spent when its call locks, not when you place it, since an open call can still be cancelled for a full refund: ONE IN PLAY · COUNTS WHEN SELECTIONS LOCK, then ONE USED THIS WEEKEND.
- **Ace call first.** Pit Wall's ACE CALL is the first block in the driver sheet, under the driver's name and team; when the call is to ace this driver, MAKE ACE · 2× POINTS sits right there and the bottom pill is gone.

## uc-v2.6.0 — 2026-10-14

Closed-beta pack: picker arithmetic, a shareable round-report image, the new marketing site, and
Pit Wall open to every signed-in user. Also the lock-at-creation fix and the 23-race season length.

### Added

- Picker arithmetic. Value (season points ÷ price), leftover budget for remaining slots, and
  pairing hints. The picker never writes a roster.
- Round-report image share. After each race you can share a picture of the league report; text
  share remains if image capture is unavailable.
- Marketing site at undercut.humannpc.com: store badges, screenshots, private leagues, contracts,
  Ace, join-by-code.

### Changed

- Pit Wall content is open to every signed-in user until 50+ store ratings. Pass purchase stays in
  the code and is not charged.
- Store name line is Undercut: Fantasy Motorsport. The short description names private leagues,
  contracts and Ace; the long description still describes a Formula 1 season.

### Fixed

- A team created after the weekend's first scoring session has started is locked at creation.
- Full-season bonus matches 23 scored races; USA, Las Vegas and Qatar session times match OpenF1.

## uc-v2.5.3 — 2026-10-12

The first build to reach players since 2.5.1: 2.5.2 was built and held, so its two changes arrive
here with the round report and the fixes that followed.

### Added

- Round report. After each race, how the whole league did on one screen: your place, the podium,
  every Moonshot settled on the race with the call of the round set apart, the biggest climb and
  drop against each manager's own previous round, the top and low score, and the best and least
  value (race points per $100 of roster, for full lineups). Opens from the League tab and as the
  next step after the weekend recap.
- From 2.5.2: with a Pit Wall Pass, Pit Wall says who to ace on the Team screen and in each
  driver's sheet.

### Changed

- Sign-in buttons use each provider's own artwork and wording: Google's current G and Google Sans,
  Apple's system button on iOS, Amazon's own button image. On the Amazon build they read Amazon,
  Google, Apple.

### Fixed

- From 2.5.2: the driver sheet scrolls on iOS.
- The Moonshot sheet keeps CLOSE on screen and the driver's name full size on iOS.
- At the largest display size: the team name wraps, Moonshot cards keep their words whole, the
  sign-in wordmark stays on one line, the season total is not squeezed, and the League feed does
  not clip its first lines.
- The team name is saved once when return is pressed, not twice.

### Behind the scenes

- Scoring records each full lineup's roster value on the league's race result (deployed).
- Patched versions of four tooling and server dependencies with critical advisories.

## uc-v2.5.2 — 2026-10-09

Two things reported from the field on the driver sheet.

### Added

- Pit Wall says who to ace. With a Pit Wall Pass, the Team screen and each driver's sheet say
  whether to set the ace, move it or keep it, from the same projections as the Pit Wall site.

### Fixed

- The driver sheet scrolls on iPhone again. It is taller than the screen and a swipe did nothing,
  so the stats, the contract and the Ace and Remove buttons were out of reach. The Moonshot sheet
  and the League race selector were built the same way and get the same change.

## uc-v2.5.1 — 2026-10-08

Two fixes reported from the field.

### Fixed

- A league invite opens the app instead of a browser. The address those emails pointed at did not
  exist until now, so the link had been going nowhere; the host is live and the app claims
  `/join` and `/join.html` on it directly.
- The budget on the driver-pick screen can be read again. It was dim grey on a dark panel, barely
  above the contrast floor for normal text and well below what a small letterspaced label needs.
  It changes colour when the budget runs low, and deliberately not to red.

## uc-v2.5.0 — 2026-10-07

Moonshot racing predictions, team name editing, and live-timing improvements in Undercut 2.5.0.

## Added

- **Moonshot**: from round 13 a team behind in its league can make one call on a driver for the next race — win, podium, points, or beat a rival — staking some of its season points or roster budget. A hit lands the reward on your season total; a miss costs the stake. Available in the team and league views, with a first-run walkthrough.
- Live-timing data ingestion for race day, distributed across Firestore for real-time updates.
- Ability to rename your team and manager's display name from the Pit Wall portal; changes sync across all your devices.
- Archivo typeface in the app, matching the Pit Wall web portal.

## Changed

- Team metadata sync is now smarter: only your device's local changes upload to Firestore, preventing reversions from edits made elsewhere.
- Lineup lock displayed in the app now matches the server's enforced lock time.

## Fixed

- Security review hardening applied before the 2.5.0 release.
- League creation no longer grants paid features without proper licensing.
- Team league IDs now validate as usable Firestore document IDs.
- Metadata sync no longer overwrites newer server copies during periodic updates.

## uc-v2.4.3 — 2026-10-04

**This entry covers everything since `uc-v2.3.4`** — 2.4.0, 2.4.1 and 2.4.2 were released
without a tag, so the generator had nothing nearer to stop at. Most of what follows reached
players at 2.4.1 (versionCode 66, renumbered to 67 as 2.4.2).

**New in 2.4.3 itself:** the Ace lock. It is enforced by the server now, across every session the
Ace scores in — qualifying, the sprint and the race — rather than by client code that a player
could step around. See `release-notes-2.4.3.md`.

Undercut 2.4.0–2.4.3: unified accounts, purchase security, the server-side Ace lock, and Pit Wall
premium features.

## Added

- Cross-store sign-in: your account works whether you installed from Google Play, the App Store, or Amazon Appstore
- Share league standings and your team directly from the app
- Pit Wall Pass entitlements now revoke when the store refunds your purchase
- Driver detail in the app showing what your pass purchased
- Pit Wall Briefing redesign with hero section, calls strip, and price movers

## Changed

- The Ace lock now reads the server calendar instead of the bundled one
- Pit Wall projections include floor, median, ceiling, DNF risk, and next price estimates
- The Pit Wall Pass ($14.99/season) is the sole premium product; League Pro derives from pass ownership

## Fixed

- **Security**: Crafted Play Store tokens could no longer purchase packs or passes at incorrect prices
- **Security**: Production API key fallback removed; no silent downgrade on configuration errors
- Ace window now freezes for every session it scores in, not just races
- Sign-in handoff locked to the device that started it
- Purchases now grant once per transaction, not once per app launch
- Pass grants work correctly after revokes
- Stranded purchases in the store's queue now finish properly
- Round mapping corrected; Bahrain reinstated at Sepang as R18
- Nine operational scripts no longer silently fail on import
- Team SHARE field reads as control, not caption
- Seeder import halted; calendar now correct
- iOS build no longer offers Amazon Appstore option

## Security

- Ace lock moved to server; removed app-only implementation
- Amazon and Apple shared secrets migrated to Secret Manager
- Amazon receipt IDs use their own shape, not Play Store's
- High-severity dependency advisories cleared
- All import-time guards and escape classes now closed


## uc-v2.3.4 — 2026-09-24

Undercut 2.3.4 adds per-race league leaderboards with race wins, and an R8-optimised Android build.

## Added

- Per-race league leaderboard: the League screen's SEASON toggle is now a selector for season, last race, or any race with a recorded leaderboard; race wins show on the season table (F-062)
- Per-race roster and Ace snapshots, written by the server from round 17 on (F-029)

## Changed

- Android release builds use R8 minification and resource shrinking: a smaller install and a leaner native side

## Not in this app release

- The Pit Wall web portal (F-075) is separate from the app and is not part of this build
- F-059 step B (scoped team reads, owner-only member count) is still not in force

## uc-v2.3.3 — 2026-09-19

Undercut 2.3.3 adds the new U-mark icon with its launch reveal and fixes the Team grid at some screen widths. It is the first Grid build intended for the stores; 2.3.0 to 2.3.2 were never submitted.

## Added

- New app icon: a white U with a red cut on the app's near-black ground, on the launcher, splash and store listings (F-067)
- Launch reveal: on a cold start the splash's U unrolls into the UNDERCUT wordmark and fades into the app, in under two seconds; reduced motion gets a still wordmark

## Fixed

- The six Team tiles no longer wrap into a single column at fractional screen widths

## Internal

- Store-screenshot showcase data for demo mode, enabled only by two build flags that the store build scripts refuse
- F-059 step B (scoped team reads, owner-only member count, `maxMembers` lock) is still not in force

## uc-v2.3.2 — 2026-09-19

Undercut 2.3.2 moves league bookkeeping to the server. It is step A of F-059; the rule tightening (step B) follows once 2.3.2 is the minimum supported version.

## Added

- Team-name availability is checked by a Cloud Function instead of a broad query from the device

## Changed

- The app no longer writes a league's member count; the server recounts approved members when membership changes and once a day
- Extra league player slots are granted by the server from a validated store purchase (an interim client fallback remains until a live test purchase validates end to end)

## Fixed

- Google Play purchase validation uses the correct package name (com.undercut.app)

## Security

- League and member rule hardening (F-056), live on the server since 2026-09-18
- Not yet in force: scoped fantasy-team reads, owner-only member count and the `maxMembers` lock (F-059 step B)

## uc-v2.3.1 — 2026-09-18

Tap team tiles for instant stats and roster management.

## Added

- Team tile detail sheet: tap a driver or constructor tile on the Team screen to view season and last-race points, breakdown, recent form, price versus paid, and current contract value.
- Quick Ace and Remove actions: ace or remove team members directly from the detail sheet with the sale quote, without navigating to Pick Team.

## Changed

- Team screen now supports direct interaction with individual tiles for faster roster management.

## uc-v2.3.0 — 2026-09-18

Undercut 2.3.0: Grid redesign complete with standings tracking and profile photo fixes.

## Added

- **Grid redesign** across sign-in, team creation, league standings, league manager, profile, and team selection screens with new theme and typography
- Standings movement indicators and best-race fields to track league progression
- Android release automation with secure signing for Play Store builds

## Changed

- Profile photo uploads now write to owner-scoped avatars path (storage rules compliant)
- Team screen layout, typography, and visual theme refreshed

## Fixed

- Profile photo uploads (Choose from library now works)
- TypeScript compilation errors in theme colors and file system types
- ESLint configuration and 20+ failing test suites
- Dead client-side scoring service removed

## Security

- Profile photos now upload to owner-scoped avatars/{uid}/user/ path with 5 MB limit and image/* type enforcement

All notable changes to **Undercut**.

Versions are Android `versionName (versionCode)`. Many fixes are **Cloud Functions**
(server-side) and reach all users on deploy regardless of app version — those are
tagged **(server)**.

The format is loosely based on [Keep a Changelog](https://keepachangelog.com/).

## [2.2.3] (54) — 2026-09-17
### Changed
- Roster edits adopt the team the server returns: no follow-up reads and no
  full-screen spinner while a transfer saves. Constructor add/remove paint
  immediately and roll back if the server refuses. (F-045)
- League standings follow a live listener seeded from the cached table, and the
  league list loads stale-while-revalidate. (F-045)
- Rules Guide: the Auto-Fill section describes the lock-time, value-based fill. (F-044)
### Server
- **(server)** Contract expiry leaves the seat open; `autoLockTeams` fills seats
  still empty at the lock with the best-value cars the bank affords, instead of
  re-buying the cheapest driver at expiry. (F-044, F-046)
- **(server)** The four roster callables return the updated team. (F-045)

## [2.2.2] (53) — 2026-07-25
### Changed
- `targetSdkVersion` 35 → 36 (Android 16) for the Play Store Aug 30, 2026
  target-API requirement. No other client changes. Also supersedes stale
  pre-2.1.0 artifacts on testing tracks for the Billing Library warning
  (re-verified: no `com.android.billingclient` classes or BILLING permission
  in this artifact).

## [2.2.1] (52) — 2026-07-22
### Changed
- No client changes vs 2.2.0. Fresh versionCode to publish onto every active
  Play track and clear the "old Google Play Billing Library" warning — the
  library was removed in 2.1.0, but pre-2.1.0 artifacts lingering on testing
  tracks still trigger it. (Verified: no `com.android.billingclient` classes
  or BILLING permission in the current artifact.)

## [2.2.0] (51) — 2026-07-06
### Added
- **Constructor budget guard**: while the constructor slot is empty, the
  add-driver sheet warns when a buy would drop the budget below the cheapest
  constructor, and the Market header shows a persistent strip once it already has.

### Changed
- **Race Day redesign** of the whole (simple) UI, from the design handoff:
  - New theme: carbon-dark default + "paddock white" light, primary swapped
    from F1 red to the Undercut logo teal; reds now only mean negative/remove.
  - New type system: Inter body + Space Grotesk display with synthesized
    oblique "speed" numerals; skewed toggle tabs; teal `///` section labels.
  - My Team: full 5+1 roster + stat bar + header fit one phone viewport;
    driver tiles show racing numbers on team-color gradients; per-row figures
    (last-race delta · season total · price) right-aligned on one baseline;
    price rises shown as a green price + ▴ (exact delta on long-press);
    constructors use short names on roster cards; inline team rename.
  - Market: budget strip, segmented Drivers/Constructors toggle, search, sort
    chips, team-color row stripes, bottom-sheet add flow with 1–6 contract picker.
  - Standings/league, profile sheet, weekend recap, member team view and
    create-team all restyled to match.

### Fixed
- Crash ("Rendered more hooks…") on the first render after creating a team.
- Custom fonts silently failed to load in release builds (expo-font runtime
  asset resolution); the faces now ship natively in the Android project.
- Android ignores skew transforms on text — the display oblique uses real
  synthesized italics there instead.

### Fixed (server)
- Sprint weekends now lock at sprint qualifying, and teams no longer unlock
  mid-weekend between sessions.
- 2026 sprint calendar corrected (rounds 7/11/14/18).
- Results ingestion re-checks recently-completed races for stewards' corrections.

## [2.1.9] (50) — 2026-06-30
### Changed
- No client changes vs 2.1.8 — fresh `versionCode` for a clean Play upload.
### Fixed (server)
- **Not-classified cars** (ran but outside the official classification, e.g. Albon at
  Barcelona) now score 0 via a distinct `nc` status instead of a phantom `P0 finished`.
- **Phantom positions-gained**: a `position 0` "finished" row had been awarding points
  equal to its grid slot (Albon: grid 18 → +18 race **and** +18 price points). Gated all
  of race scoring, the breakdown, and pricing on `position ≥ 1`.
- **Settle delay**: results auto-approve only 3h after the race ends, so stewards'
  post-race penalties are in the final classification (the Barcelona Colapinto +10s
  penalty had been missed).
- **Barcelona/Spain re-scored** to the official result (Colapinto P8→P10, Lawson P9→P8,
  Lindblad P10→P9, Albon NC); 19 teams adjusted, full audit passes.

## [2.1.8] (49) — 2026-06-21
### Added
- **Weekend recap** card on sign-in: total points, league rank, top/lowest scorer and a
  per-roster breakdown, shown once per completed race.

## [2.1.7] (48) — 2026-06-13
### Added
- **Remote-config version gate** (`config/app`): launch-time `minVersion` (force) /
  `latestVersion` (suggest) update prompts. Fails open. Doubles as a kill-switch for old
  clients incompatible with server changes.

## [2.1.6] (47) — 2026-06-13
### Fixed
- Removed deprecated edge-to-edge window APIs (`statusBarColor`/`navigationBarColor`,
  RN `StatusBar` `backgroundColor`) that triggered Google Play's API-35 warning.

## [2.1.5] (46) — 2026-06-13
### Added
- "Team reminders" opt-out toggle in profile settings (client side of the alerts feature).

## [2.1.4] (45) — 2026-06-12
A full scoring/economy overhaul after an audit found multiple calculation defects.
### Added (server)
- **Incomplete-team alerts** (`notifyIncompleteTeams`): push (email fallback) ~24h and ~2h
  before qualifying for teams missing drivers/a constructor; opt-out honoured.
### Changed
- **Server-authoritative roster operations** — buys/sells/swaps/builds go through
  transactional callables at server prices; budget is a cash ledger; Firestore rules deny
  client writes to roster/budget/points.
- Client: true sale quotes (single 3% fee impl), banked-points displays consistent across
  team/profile/standings, lock timing re-evaluated over time, schedule Timestamps parsed.
### Fixed (server)
- Single qualifying scoring path (removed the trigger double-fire).
- Idempotent market phases (`pricesApplied` stamp + deterministic price-history ids).
- Formula corrections: full-season lock bonus reachable, DNS distinct from DNF, MAX_PRICE
  clamp, grid from `/starting_grid`, league ranking tiebreaks, `lastRacePoints` two-team
  double-count.
- Hardening discovered while monitoring: skip empty shell teams (a crash that left Monaco
  unscored); coerce non-finite `racesHeld` so `increment(NaN)` can't abort a scoring batch.
- Roster callable crash: constructor writes use `set(merge)` not `update()` (the literal
  field `constructor` collided with `Object.prototype.constructor`).

---
_Earlier history predates this changelog; see git log._
