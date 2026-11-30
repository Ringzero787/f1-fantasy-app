# Sign-off uc-v2.11.0

Decision: **G13 did not run.** The model gate crashed before a verdict: the aidlc engine's Anthropic API account has no credit ("Your credit balance is too low to access the Anthropic API", 2026-11-30T02:47:13Z). This is not a code finding. Every other release gate ran and passed; the hand evidence below stands in for G13's artifact checks, as for the earlier evidence-gap holds. Re-run `aidlc run --tier release --unit undercut --version 2.11.0 -g G13` once credit is restored.

# Release sign-off — Undercut 2.11.0 (uc-v2.11.0, 101e0671)

## What shipped
- Features: F-179, F-180 (app half), F-181, F-182, F-183 (app half), F-185 (app prune)
- Not in the binary: F-184 (server only) and the server halves of F-180, F-183 and F-185, which are deployed by op
- Notes: `.aidlc/releases/undercut-v2.11.0.md`, CHANGELOG.md, `release-notes-2.11.0.md` (EN, DE, NL store copy)
- Version 2.11.0 explicit, since uc-v2.10.0

## Gates
| Gate | Verdict | Notes |
|---|---|---|
| G03 | warn | advisory: `npm run lint` failed (low), as in earlier releases |
| G04 | pass | uc-android, uc-amazon and uc-ios all built |
| G05 | warn | no security-relevant hunks; scanners only |
| G07 | pass | — |
| G08 | pass | no regression |
| G10 | pass | — |
| G13 | error | API credit exhausted; no verdict (see above) |
| G16 | pass | 9 languages in sync |

The ADR-003 model review (spec, security, quality, IP) ran on this machine for every feature PR in the release: #338, #339, #340, #341, #342, #343, #344.

## Hand evidence (2026-11-30)
| Artifact | sha256 | Checks |
|---|---|---|
| `undercut-2.11.0-vc82.aab` | `cc6eb56191eb3dda5de316030c5abd6c6a3a727dd108a88eeee491e848911c58` | upload cert CN=Nathan Shanks, O=Undercut (SHA-256 70:EC:4C:19…CF:E7, valid to 2053-07-08); Firebase web key in `index.android.bundle` |
| `undercut-2.11.0-vc82-amazon.apk` | `6247bfdd04d1d2cdde1c8c511604cb14f9aa0bc4332a7db6f741d083ccf870a0` | apksigner: same cert (70ec4c19…16cfe7); aapt2: com.undercut.app versionCode 82 versionName 2.11.0; Firebase web key in the bundle |
| `undercut-2.11.0-build66.ipa` | `a80dea8271937b1a1cfcb29fbe3659767f6efaae9047f108f191ddf6c8713be0` | DTSDKName iphoneos26.5, DTXcode 2650 (Xcode 26.5 pin, not iOS 27); CFBundleVersion 66; Firebase web key in `main.jsbundle`; App Store Connect upload accepted (PROCESSING, only warning 90725 about the April 2027 SDK requirement) |

New code confirmed in both the Android and iOS bundles: `MAX REWARD` (F-182), `getDocFromServer` (F-185), `warmup` (F-183), `MANAGE` / `EARLIER ROUNDS` copy.

Dependencies: the release worktree ran a fresh `npm ci` from the lockfiles (the shared node_modules was behind: sharp 0.34.5 vs ^0.35.5, overrides missing).

## Rebuild (2026-11-30, from `acb27eb`, adds #346 round-header fix)
vc82 / build 66 were held. The owner wanted the "RD 25 / 24" header fixed before the last race. The store artifacts are now:

| Artifact | sha256 |
|---|---|
| `undercut-2.11.0-vc83.aab` | `8d5f42c18a52eabe52cbab93c8921d95408e330d940f2dc34bcb204b27a2031e` |
| `undercut-2.11.0-vc83-amazon.apk` | `893a4647d534b515e4ef25d1e9636017978bb6e0591562d24ba33a9cd45578ce` |
| `undercut-2.11.0-build67.ipa` | `da0167be2fbdaa94b972e37ff9ffa0a57bd75fa3f879a07b53ef4d7a3088ebf8` |

- The build scripts' own checks passed: signature O=Undercut, Firebase key in the bundle, IPA iphoneos26.5 with Xcode 26.5.
- The IPA was uploaded to App Store Connect (delivery 78fb1278-48d8-4021-ab44-5373d297f47c) and has not been submitted.
- The Amazon APK vc83 was installed over the earlier build on the gamer emulator and launches to the welcome screen.
- The ADR-003 review also ran for #346, #347 (save probe script) and #348 (server warm-up).

## Rebuild 2 (2026-11-30, from `fbf029c`, adds the #349 contract-choice fix): superseded by rebuild 3
| Artifact | sha256 |
|---|---|
| `undercut-2.11.0-vc84.aab` | `d92178acbd045948ab36f6e4868ba89733304fb44ab5db7c494f678dd42a4c25` |
| `undercut-2.11.0-vc84-amazon.apk` | `ad1828c49284ce3f6ce19af609e9ab5073605cdf602d902e7d9fa5f1a5c70589` |
| `undercut-2.11.0-build68.ipa` | `851f8fb0888b396bb827f248a7150886b69f4ac6ded1391812a5edce5a900527` |

- The build scripts' checks passed: O=Undercut signature, Firebase key in the bundle, IPA iphoneos26.5 / Xcode 26.5.
- The IPA was uploaded to App Store Connect (delivery c15b7454-b84a-4a23-8dae-3f67d0ff9471) and has not been submitted.
- vc83 and build 67 are superseded.

**Gamer emulator, Amazon vc84, owner account:**
- Google sign-in works after the OP-263 secret fix.
- The header reads "RD 25 / 25 · ABU DHABI".
- The contract sheet shows one normal-sized "1 🏁" choice, checked on a vc84 test build of the same code.
- The owner's real save took 855 ms on the server.
- The picker warm-up took 97 ms.

## Rebuild 3 (2026-11-30, from `794759a`, adds the #352 LEAGUE tab summary): **the build to ship**
| Artifact | sha256 |
|---|---|
| `undercut-2.11.0-vc85.aab` | `49a3194dccdaaa7d33f655cb306133875f0ecffa745519fdb57059daebeaa8f8` |
| `undercut-2.11.0-vc85-amazon.apk` | `96fb58c073a52b4f81051ebf9eedbc15d97f64921164f89379d0868a85540628` |
| `undercut-2.11.0-build69.ipa` | `e8ca6de263c057388fdbf7110e6e4feab689dce5ab4736eac61f51cafd03e031` |

- The build scripts' checks passed: O=Undercut signature, Firebase key in the bundle, IPA iphoneos26.5 / Xcode 26.5.
- The IPA was uploaded to App Store Connect (delivery a78f5393-ca92-4ead-af8d-fea7f699bb45) and has not been submitted.
- vc84 and build 68 are superseded.

**Gamer emulator, the store Amazon vc85, owner account:**
- The LEAGUE tab shows SEASON ▾ · MANAGE · SHARE, one "SUMMARY · RD 24 · QATAR ›" row, and ranks 01–08 on one line.
- The SUMMARY page shows ← BACK, MANAGE LEAGUE ›, "ROUND REPORT · RD 24 · QATAR" and the Moonshots season card.
- The TEAM tab shows RD 25 / 25.

## Residual risk
- No SBOM or cosign evidence (syft and cosign not installed), as in every earlier release.
- iOS build 66 is also the build number of the resubmitted 2.10.0; App Store Connect accepted it under 2.11.0. `app.config.js` now records 66, so the next build is 67.

## Owner actions
- Submit 2.11.0 (build 69) in App Store Connect; upload vc85 to Play and Amazon; Play and Amazon uploads from the Windows box Downloads.
- Play Data Safety: tick "Diagnostics" (F-183). App Store privacy label: check "Other Diagnostic Data".
- Restore credit on the aidlc engine's Anthropic API key, then re-run G13.
