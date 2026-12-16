# Runbook

How the recurring jobs are done. `CLAUDE.md` has the rules; this has the steps. Where a step needs the owner, it says so.

## Where things run

| Thing | Where |
|---|---|
| CI (deterministic gates: typecheck, tests, export build, scanners) | GitHub Actions, on every non-draft PR. Nothing runs on `master` itself |
| Model review (spec, security, quality, IP) | the build box, before a merge, through Claude Code (ADR-003) |
| Android and Amazon store builds | the build box, with gradle |
| iOS store build | the Mac Mini, driven from the build box over SSH |
| Production operations (`aidlc op`) | the build box only: the service-account key lives there |
| Pit Wall worker | the build box, `systemctl status pitwall-worker` |
| Pit Wall health check | the build box, hourly from cron |
| Off-box alarm (F-162) | Cloud Functions, every 15 minutes: the one watcher that is not on the build box |

Work in a git worktree of your own, branched from `origin/master`. The checkout at `/data/f1-app` is shared between sessions and holds many untracked files; do not move its branch and do not `git add` a directory in it.

## A feature

1. `aidlc feature check "<name>"` — does it already exist?
2. `aidlc feature add "UC: <name>"` — registers it and creates `.aidlc/specs/F-###.md`. Check `git status .aidlc/` straight after: the command has been seen to reuse an id.
3. Fill in the spec: goal, testable acceptance criteria, targets, data, what is out of scope.
4. Branch `feat/F-###-slug`, Conventional Commits, PR against `master`.
5. Run the model review on the branch diff with the four `aidlc:*` agents, fix what they find, and record in the PR body that it ran and what it found.
6. Merge when CI is green.
7. Update the registry entry: `shipped` with `shipped_at` once it is live, or leave the status and write what it waits for in a `status_note` field. See "Reading a feature's status" in the root `README.md`.

## A production operation

Anything that changes production — a deploy of functions, rules, indexes, Hosting, the portal or the worker; a data script; a Moonshot model seed; a Play publish — is an op.

1. `aidlc op kinds` lists what exists. `aidlc op new <kind> -t "<title>" -p key=value` plans one and writes `.aidlc/ops/OP-###.yaml`.
2. `aidlc op dryrun OP-###` shows what it would do.
3. **The owner reads the dry-run output and runs `aidlc op apply OP-###`.** Do not merge anything between the dry run and the apply: the apply checks that the code has not moved.
4. Read the apply output for each resource's own success line. The op's final verdict has said "applied" over a failed deploy before.
5. Commit the op record in a `chore(aidlc): record …` PR.

Backups and logs go to the private share (`/mnt/smb/f1-app/aidlc-ops/OP-###/`), never into this repository.

A change to `firestore.rules`, the indexes, Hosting or `functions/src/ingestion/` also reaches Track Limits. Say so in the PR and the op title.

## A release

1. Everything for the release is merged, and the last merged PR's CI was green.
2. On the build box, from a checkout that has the untracked build inputs (`.env`, `google-services.json`, `GoogleService-Info.plist`, the keystore): `aidlc run --tier release --unit undercut --version X.Y.Z`. It bumps the version, builds the Play bundle and the Amazon APK, and drives the Mac Mini to archive the iOS build. It writes the notes under `.aidlc/releases/`, the `CHANGELOG.md` entry, and updates the registry and roadmap.
3. **It publishes one thing by itself:** the iOS build is uploaded to App Store Connect unless `UC_SKIP_PUBLISH=1` is set. The bundle and the APK are copied to the share.
4. **It does not commit or tag.** Commit the version bump and the records, then tag `uc-vX.Y.Z` on the `master` commit by hand.
5. Read the generated notes before using them; write `release-notes-X.Y.Z.md` by hand from them.
6. Check the registry afterwards. The run marks every `building` `UC:` feature shipped. It also marks every `UC:` feature named in the subject of a commit that touches the release paths (`app/`, `src/`, `functions/`, `app.config.js`, `package.json`) since the last tag, and overwrites the version on one that was already shipped. Put back anything it marked that is not live.
7. Publish: Play through the `uc-play-publish` op. Submitting the App Store build for review and uploading the APK to Amazon are the owner's.

## A race weekend

Results come from the timing provider into Cloud Functions; nothing on the build box is needed to score a race. The box only publishes the Pit Wall numbers.

- **Before the first session:** the hourly check is quiet when all is well. To look: `bash scripts/ops/pitwall-check.sh` prints a report and files it on the share.
- **After each scoring session:** results are fetched and scored without anyone doing anything. If a round has not scored within a few hours, read `blockedReason` on the race's `pendingResults` document first. A car number the driver table does not know is first resolved by name from the provider's entry list; when that fails too, the whole result is held. Held results are retried by themselves every 30 minutes for 14 days, so deploying the missing mapping is enough.
- **An email from the worker** means a round of its work failed. Whatever the cause — the box losing its network connection, a stuck database client, a failed job — it delays the portal and does not touch scoring. The email says in plain words what happened and whether anything needs doing, and an "is back" email follows (F-153). From the worker release after F-166, one network failure that clears on the next tick sends nothing; the ops check still lists it under alerts.
- **An "entry" email** comes from the weekend entry check (F-165, `scripts/ops/uc-entry-check.js`, run hourly by cron at :13 and quiet outside a race weekend). It means a car on the race, qualifying or sprint list has a number missing from `DRIVER_NUMBER_TO_ID`, or a different driver than at the last race. Map it in `functions/src/ingestion/config.ts` and deploy the functions before the session is scored. The email clears when the fix is merged, which is before it is deployed. Practice-only stand-ins are logged in `/data/scripts/uc-entry-check.log`, never emailed. To look by hand: `node scripts/ops/uc-entry-check.js --dry` (this weekend) or `--dry --meeting <key>` (any weekend). State is in `~/.local/state/undercut/entry-*`.
- **A result changed after it scored** (a stewards' penalty or a late re-classification). From F-168, the result checker re-fetches a completed race for 72 h after the race. A changed classification is re-approved, and `onRaceCompleted` applies the difference to every team that fielded it (`functions/src/scoring/raceCorrection.ts`): race, qualifying and sprint points, the Ace doubling, banked points for picks sold since, `raceScores`, best race and league standings. Prices are not rewound. The ops check compares the last week's races with the provider: a difference is a WARN inside the 72 h and a FAIL (emailed) after it. Past the window, run `aidlc op new uc-script -p script=correctRaceResults.js -p backup=…` (the dry run prints the backup paths). It corrects the latest completed race and refuses an older one. Writing corrected results also re-grades that race in Track Limits, which settles from the same race document.
- **The provider's entry list is the source for a driver mapping.** Read it before mapping a stand-in; guessing a car number has cost a three-day delay before.

## The season change

The 2026 to 2027 change is specified in `.aidlc/specs/F-150.md` (the rollover op), with `F-149` and `F-151` (season-aware ingestion and server season scope) already live. The rollover must not run until the last 2026 race is scored and a day has passed, and nothing for 2027 may be seeded before then. The work between the rollover and the 2027 opener is listed in `.aidlc/specs/F-150.md` under "before the 2027 opener", and in the 2027 readiness milestone in `.aidlc/roadmap.yaml` once that exists.

## The build box is down

The box hosts the Pit Wall worker, the hourly ops check, both of their mailers, the service-account key and every op. The game does not run there: locks, result fetching, scoring, auto-fill, reminders and purchases are Cloud Functions.

**How you find out.** The off-box alarm (F-162, `opsOffBoxAlarm`, Cloud Functions, every 15 minutes) reads two heartbeats: the worker's (`pw_status/worker.lastTickAt`, every 5 minutes) and the check's (`pw_status/check.lastRunAt`, every run). When the worker has been quiet for 30 minutes or the check for 150, it tells every account with the admin claim, by an Undercut notification on the phone and by email to that account's sign-in address. It says so once, again when the picture changes, once a day while it lasts, and once when the box reports again. A worker parked on purpose (`systemctl disable --now pitwall-worker`) is not reported while the check is running; run the check once by hand straight after parking it (`bash scripts/ops/pitwall-check.sh`), or the alarm sends one "gone quiet" and one "reporting again" before the next hourly run tells it. For the first hour of an outage only the worker is past its limit, so the first notice may name the worker alone and say it could be the whole box; the second, when the check is overdue too, says the box has gone quiet. The hourly check watches the alarm back: a FAIL when the alarm has not run for an hour.

**What stops while the box is down**

| Stops | Effect |
|---|---|
| Pit Wall worker | The portal keeps the last published numbers; "data as of" ages |
| Hourly ops check, entry check | Nobody is told about a held result or a changed entry list. The entry list still decides whether a result is held |
| Every op | No functions, rules or portal deploy; no repair script; no calendar reconcile; no Moonshot model seed |
| Store builds | No Android or Amazon build; the iOS build is driven from the box |

**What keeps working without it:** team locks and the unlock window, result fetching and scoring (held results retry by themselves every 30 minutes for 14 days), corrections inside 72 hours, reminders, sign-in, purchases, the app and the portal as last published.

**Running an op from a second machine: there is no way to, by decision.** The service-account key, the `aidlc` CLI and the op backups (`/mnt/smb/f1-app/aidlc-ops`) exist only on the box and its share, and a copy of the key on a laptop is a larger risk than a delayed op. What cannot wait for the box on a race weekend is a short list, and each has a path that does not need it:

- A held result whose car mapping is missing: the functions deploy can wait, because the result stays held and scores when the mapping lands. Nothing is lost; players see the round late.
- A wrong result already scored: the 72-hour re-fetch corrects it without an op. Beyond that it waits for the box.
- A race the provider cancelled: the schedule monitor cancels it once its stored race time has passed.

This is the owner's call to change. If a second machine is ever wanted it needs: a clone of this repo at `origin/master`, Node 22, `npm ci` in `functions/`, the `aidlc` CLI, the key at the path in `~/.config/aidlc/env`, and somewhere to write backups (`/mnt/smb/f1-app/aidlc-ops` is on the same network as the box, so the same outage may take it away).

## The 2027 opener: go or no-go

The first lock of 2027 is the opener's first locking session; read its time from the race document (`races/bahrain_2027`, `schedule`), not from this page. The owner decides go or no-go two days before that lock. Nothing below is automatic: it is a list to read down, with what to do when a line is not true.

### Two days before the lock

| Must be true | How to check | If it is not |
|---|---|---|
| The calendar matches the provider | A `uc-calendar-reconcile` op dry run says "in step" (F-159) | Apply the op (tell the Track Limits session first: it reads the same races). A refusal is read, not forced |
| The 2027 car numbers and lineup are deployed (F-156) | No "entry" email from the weekend entry check (F-165); to look by hand once the provider publishes the entry list: `node scripts/ops/uc-entry-check.js --dry` | **Scoring starts held.** Every result with an unknown car is held and scores when the mapping is deployed. Go is still possible; say so in the app notice |
| The worker is publishing round 1 | `bash scripts/ops/pitwall-check.sh`: `worker` and `payload` are OK | Restart it (`sudo systemctl restart pitwall-worker`, owner). The portal is not needed to lock or score |
| The off-box alarm is alive and reaches the owner | The check's `off-box alarm` line is OK. Test it once: stop the worker for 45 minutes or more (`sudo systemctl stop pitwall-worker`, owner); the notice must reach the phone or the inbox, and "reporting again" must follow the restart | Fix before the weekend, or accept that a dead box is found by looking |
| The check's own alerts reach the owner | Leave the worker stopped in that test until the check's own mail arrives: it calls the worker a FAIL once the last tick is 20 minutes old and mails after two hourly runs in a row, so allow up to two hours and a quarter (F-140). It also goes to the phone when `ALERT_PUSH_UID` is set in the alert env file (F-178) | The check's FAILs are then only in `/data/scripts/pitwall-check.log` |
| The build with the 2027 rules is live in all three stores | Store consoles (owner) | **Do not raise the update floor.** Older builds stay usable; the server enforces every rule (ace price line, lock, unlock, budget), so an older build shows stale wording, not a wrong result |
| The update floor is raised only if the line above is true for every store | `config/app.minVersion` (set by `functions/scripts/setAppVersionGate.js` through an op); the forced-update button must open the right store on each platform | Leave the floor where it is. A floor that points an Amazon player at Google Play locks them out |
| The pre-season banner ends when it should | `config/app.notice` (set by OP-287 to end 2027-03-12) | `functions/scripts/setAppNotice.js` through an op |
| Round 1 prices are the ones the owner approved | The Market in the app against Ben's sheet | Correct them through an op before the lock; teams already built keep what they paid |
| Nothing merged is waiting for a deploy | `git log` on `master` against the last functions, rules and portal ops | Deploy, or write down what is deliberately held |
| The dependency waivers that expire on 2027-03-01 are renewed or closed | `.aidlc/waivers.yaml` | An expired waiver fails its gate on every PR, including a weekend fix |

No-go means one of two things, and the owner picks: the season starts on time with scoring held (results are kept and scored later, nothing is lost), or the update floor stays where it is. There is no switch that delays a lock: the lock follows the race document's schedule.

### On the day of the lock

| When | Must be true | How to check |
|---|---|---|
| A day before | The incomplete-team reminder went out | `notifyIncompleteTeams` log in the Firebase console |
| At the lock | Teams are locked for the opener | `config/lockState` names the race; a team's `isLocked` is true and its `lockStatus` carries the weekend. `autoLockTeams` runs every 15 minutes |
| At the lock | Auto-fill completed the incomplete teams (a team that joins after the lock is locked empty) | `autoLockTeams` log lines for auto-fill; a demo account left incomplete on purpose |
| After each scored session | The session is fetched and scored within the hour | The race document's `qualifyingScored` / `sprintScored`; no `pendingResults` document with a `blockedReason`. The ops check lists a held result as a FAIL |
| After qualifying is scored | The unlock opens, and closes one hour before the race (F-199) | A demo account: unlock, change a pick, see it re-lock |
| After the race | The race is completed, teams have points, prices moved by the expected-points rule | The race's `status`; the app's standings; the ops check is OK |
| After the race | Pit Wall publishes round 2 | The check's `payload` line the next morning (the daily run is 06:00 UTC) |

### Rehearsal

Run the first table once as a dry rehearsal before 2027-03-12 and write the date and what was found in `.aidlc/specs/F-162.md`. Stage an unlock weekend on a demo account as part of it.
