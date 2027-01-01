# Phase 8A: Release stabilization and production readiness review

**Review date:** December 3, 2026
**Repository:** `worship-sync-3`, branch `in-progress-3`
**Reviewed base commit:** `c686c03ff95fe033413a926a354435055563917b`
**Runtime used:** Node.js `v24.12.0`
**Worktree:** Changes are uncommitted; no commit or push was made.

## Readiness verdicts

| Area | Verdict | Evidence and remaining gate |
| --- | --- | --- |
| Phase 8A software completeness | **COMPLETE** | Scoped availability, scheduling, contact-index, messaging-configuration, notification, and UI changes are implemented and covered by the verification below. No known Phase 8A code task remains. |
| Release-candidate verification | **BLOCKED** | The full client and server suites pass, and the client audit has no high or critical findings. The root release-tooling tree still has two high findings in the npm CLI bundled under `@semantic-release/npm@13.2.0`. |
| Staging readiness | **NO-GO** | No staging deployment or authenticated staging smoke test was run. Credential rotation, provider configuration review, Firebase IAM/rules verification, RTDB credits checks, mixed-version checks, and physical-device acceptance remain open. |
| Production activation readiness | **NO-GO** | The root high findings, provider/security follow-ups, staging evidence, live IAM verification, and separate production change authorization remain open. |

The controlled Phase 8B rollout sequence is in [the rollout runbook](phase8b-rollout-runbook.md). It remains a prepared procedure; it does not authorize operations.

The later release-tooling investigation, local version-preparation change, fresh audit attempts, and current RC/staging/production verdicts are recorded in [the Phase 8A.1 closeout](phase8a1-release-tooling-closeout.md). That closeout is the current authority for the npm release-tooling blocker.

## Stabilization completed

### Volunteer availability and schedule operations

- My Schedule now sends an explicit `clearOccurrenceIds` list when a volunteer clears availability. Omitted answers preserve saved state. The server validates the church, member, occurrence, overlap, and revision scope before applying a clear; token-only and otherwise unauthorized clears fail closed. Empty omission remains a no-op.
- Availability UI/API contracts and public portal fixtures now include the explicit clear list. Intake fixtures exercise the current accountless availability purpose, unanswered choice, and wording.
- Lazy Teams-route loading fallbacks include an accessible screen-reader heading while a route chunk loads.

### Scheduling processor and message safety

- Mutating processor modes now acquire a Firestore-backed global execution lease. Dry-run remains read-only. Overlapping execute/live runs return `another_processor_run_is_active`; lease ownership controls release and safe expiry/recovery.
- The lease is 13 minutes: the eight-minute processor budget plus the five-minute action-claim lease. Deployment must keep exactly one scheduled invocation. The provider concurrency governor remains process-local, so it is not a distributed rate limiter.
- Existing bounded work limits remain explicit: up to 100 churches, 50 teams per church, 250 scheduling scopes/cycles, 100 actions, four months of lookahead, and an eight-minute processing budget. Automatic SMS is capped at 10 recipient requests and 30 estimated segments per invocation. Published-schedule operations retain the 200-recipient and 400-assignment-slot limits.
- Notification delivery reconciliation now uses the same assignment generation/hash inputs during candidate reconciliation and before send. An authorization-review result no longer suppresses otherwise-ready intents solely because a manual-send fence exists. Safe failure metadata avoids exposing recipient content.

### Operator tools and contact-index safety

- The volunteer contact-index CLI requires an explicit project and one church. `--inspect-only` is read-only and bounded; coverage markers and derived roster-field changes require `--apply`. Coverage is marked only after a complete audit. Personal/contact values are omitted from CLI output.
- The church messaging CLI also requires explicit project and church IDs. `--show` is read-only, configuration changes remain previews unless `--apply` is supplied, and edits/provider verification records require the current revision. Twilio verification is a read-only provider check until `--apply` is explicitly supplied.
- Messaging configuration does not provision Twilio resources or claim A2P approval. Older or unverified configurations remain ineligible for send operations.

### Dependency remediation

The final client lockfile pins patched dependency versions for the audited client issues:

| Dependency | Final installed version | Evidence |
| --- | ---: | --- |
| Electron | `42.11.18` | At or above the fixed release in the [Electron advisory](https://github.com/electron/electron/security/advisories/GHSA-jr5w-w6x2-84p9). |
| PDF.js (`pdfjs-dist`) | `6.5.438` | At or above the patched release in the [PDF.js advisory](https://github.com/mozilla/pdf.js/security/advisories/GHSA-hq66-cqwq-w95j). |
| `@grpc/grpc-js` | `1.14.5` | Pinned to the fixed release in the [gRPC Node advisory](https://github.com/grpc/grpc-node/security/advisories/GHSA-m9gg-hp2v-232j). |
| `tar` | `8.1.2` | Client override is above the fixed versions in the [node-tar advisory](https://github.com/advisories/GHSA-7c32-79xj-j3jp). |
| `dompurify` | `3.5.0` | Added after the Dec 3 audit exposed the newly published high finding. This is the patched release in the [DOMPurify advisory](https://github.com/advisories/GHSA-hrxw-jjj6-2g2j). |

The PDF.js update changes the test teardown API. The Planning Center PDF regression now destroys its `PDFDocumentLoadingTask`, and the emulator-backed regression passes.

## Security and release-tooling findings

### Final lockfile audit

`npm audit --audit-level=high --json` was run against both final lockfiles after the DOMPurify update:

| Tree | Total | Critical | High | Moderate | Low | Command exit |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Client | 30 | 0 | 0 | 29 | 1 | 0 |
| Root/server/release tools | 33 | 0 | 2 | 31 | 0 | 1 |

The client high-severity DOMPurify issue is closed in the Phase 8A audit. The root high findings are in the nested `npm@11.21.3` CLI and its bundled `tar@7.5.22` below `@semantic-release/npm@13.2.0`. The Phase 8A audit proposed `@semantic-release/npm@10.0.6`; that major downgrade trial was reverted after it produced two critical and 27 high findings across the root tree. The Phase 8A.1 fresh audit proposed a separate `semantic-release@21.1.2` major downgrade, which selects the same older npm-plugin line and is not retained. The current findings and remediation review are detailed in the linked closeout. A security owner must approve a safe toolchain remediation before an RC can receive a GO.

This is the successful Phase 8A audit snapshot, not a post-Phase 8A.1 audit result. Fresh root, production-only root, and client audits completed for Phase 8A.1 and returned current advisories; see the linked closeout for their exact counts, exit codes, and reports. Initial sandboxed requests that could not reach the npm advisory endpoint were superseded by those registry-backed results.

The checked-in `dependabot-alerts.json` is a dated snapshot with 94 open records, last written Nov 20, 2026. It is not the final lockfile audit. It includes a high picomatch record for [an advisory GitHub withdrew on Nov 18](https://github.com/advisories/GHSA-fc5q-39xc-vjpf). Use the final `npm audit` results above for the current installed trees; keep the snapshot only as historical evidence.

### External security work remains open

The prior [Phase 7.1 blocker report](../phase-7.1-release-blocker-report.md) records security work that local code verification cannot close:

- The old exposed Cloudinary key still requires revocation after the replacement is confirmed. The deployed unsigned-upload preset was not inspected. Temporary conversion, member profile images, and church branding still use unsigned upload paths; their provider-side restrictions need an operator review.
- Legacy Cloudant/CouchDB connection credentials appeared in prior local audit output. Treat them as exposed until the security owner confirms rotation and revocation. No secret values are reproduced here.
- Firebase IAM and deployed browser-deny rules were not inspected with deployment identities. Emulator tests establish local behavior only.
- RTDB credits permissions/synchronization, older-client coexistence, and cross-church/viewer denials remain staging checks.
- The target low-end Android tablet’s clean first sync, warm restart, and recovery remain unverified. Installed PWA, Electron, projector, monitor, stream, OBS capture, overlay, media, and reconnect acceptance must be completed on staging devices.
- No authenticated staging browser run was available: `E2E_BASE_URL`, `E2E_TEST_EMAIL`, and Playwright auth state were absent. Local deterministic fixtures do not substitute for a signed-in staging session.
- The contact-index scan/read costs were not benchmarked against live church data. The prior Phase 5A baseline observed 21 targeted roster reads for 10 assigned members; Phase 8A did not repeat a live cost benchmark. The operator procedure bounds inspection and requires explicit church scope.

## Verification results

All application and Firestore checks below used local fixtures or the `demo-worshipsync` emulator. No Twilio, Resend, Cloudinary, live Firestore data write, hosted configuration write, migration, index deployment, scheduler activation, message send, deploy, publish, or release was performed. Emulator logs contain credential-less Firebase Auth OAuth bootstrap failures; no valid Google OAuth token was obtained, and the credential-dependent custom-token test was skipped.

| Check | Result | Evidence |
| --- | --- | --- |
| Full client Jest suite | **PASS** — 851/851 suites, 10,358/10,358 tests | `artifacts/phase8a/full-client-jest-release-final.log`; duration 765,112 ms. Jest warned that one worker was force-exited after tests completed. |
| Final client PDF regressions, after DOMPurify 3.5.0 | **PASS** — 3 suites, 18 tests | `artifacts/phase8a/client-pdf-security-regressions.log`. |
| Full Firestore emulator server suite, after PDF.js teardown correction | **PASS** — 1,858 pass, 0 fail, 2 skipped of 1,860 | `artifacts/phase8a/full-server-suite-release-clean.log`; duration 629,605 ms. Skips: credential-dependent Firebase custom-token creation, and the documented manual schedule-email composition test requiring Firestore-backed delivery claims. |
| Focused PDF.js emulator regression | **PASS** — 1/1 | `artifacts/phase8a/pdfjs-v6-server-regression.log`. |
| Root scheduling policy E2E | **PASS** — 6/6 | `artifacts/phase8a/scheduling-policy.log`. |
| Root auth policy E2E | **PASS** — 24/24 | `artifacts/phase8a/auth-policy.log`. |
| Root controller fixture policy E2E | **PASS** — 14/14 | `artifacts/phase8a/controller-fixture-policy.log`. |
| Public intake and portal regressions | **PASS** — 43/43 | `artifacts/phase8a/client-intake-regressions-fixed-final.log`. |
| Availability workspace browser fixture | **PASS** — desktop, short mobile, and long mobile | `artifacts/phase8a/e2e-availability-workspace.log`. The fixture now uses the app shell’s safe-area navigation padding. |
| Public team-availability intake browser fixture | **PASS** — desktop and mobile round trips | `artifacts/phase8a/e2e-team-availability-intake.log`. |
| My Schedule cards browser fixture | **PASS** — 320, 768, 1280, and 1920 px | `artifacts/phase8a/e2e-my-schedule-cards.log`. The fixture now supplies a router, opens the collapsed organizer, and stubs the read-only version check. |
| Schedule quick-member browser fixture | **PASS** — phone and desktop | `artifacts/phase8a/e2e-schedule-quick-member-elevated.log`. Native scrollbar dragging was skipped because Chromium uses overlay scrollbars. |
| Volunteer workspace browser fixture | **PASS** — accountless and signed-in phone, tablet, and desktop layouts | `artifacts/phase8a/e2e-volunteer-workspace.log`. |
| Responsive schedule staffing fixture | **PASS** — mobile, tablet, and desktop; persisted layout choice | `artifacts/phase8a/e2e-schedule-staffing-responsive-final.log`. The measurement fixture now includes the summary top coordinate used by its overlap assertion. |
| Client lint | **PASS** — zero warnings | `artifacts/phase8a/client-lint-release-final.log`. |
| Client TypeScript check | **PASS** | `artifacts/phase8a/client-type-check-release-final.log`. |
| Final client production/PWA build | **PASS** — Vite transformed 11,520 client modules; PWA precache has 287 entries (15.9 MiB) | `artifacts/phase8a/client-production-build-release-final.log`. It retains non-blocking chunk-size warnings, including the 1.96 MiB lazy-route bundle and 2.69 MiB Tabler icon bundle. |
| Changed JavaScript syntax | **PASS** | `artifacts/phase8a/javascript-syntax-release-final.exit-code.txt`. |
| Package/lock/index JSON validation | **PASS** | `artifacts/phase8a/json-validation-release-final.log`. |
| `git diff --check` | **PASS** | `artifacts/phase8a/diff-check-release-final.log`; Git emitted its standard LF-to-CRLF notices for several tracked files. |
| Final npm audit | Client **PASS** at high threshold; root **BLOCKED** by two highs | `artifacts/phase8a/client-npm-audit-release-final.json` and `artifacts/phase8a/root-npm-audit-release-final.json`. |

The full client Jest suite, focused PDF regressions, audit, and production build all ran after the final DOMPurify 3.5.0 lockfile update.

## Capacity and operational bounds

- Keep one Heroku Scheduler invocation. The Firestore execution lease prevents overlapping mutating runs and is sized to the processor and action-claim limits. The provider governor remains per-process.
- The processor admits at most 100 actions per invocation, operates within an eight-minute budget, scans at most four months ahead, and caps automatic SMS at 10 recipient requests/30 estimated segments. A segment estimate is not provider billing data.
- Published-schedule sends retain the 200-recipient/400-assignment-slot bounds. No live recipient-volume or cost benchmark was run for Phase 8A.
- Contact-index `--inspect-only` defaults to a one-church bounded scan with an explicit member cap. The Phase 8B runbook requires explicit project/church identifiers and a separate `--apply` step for any marker or derived-field write.
- `firestore.indexes.json` was not changed. Emulator queries passed; deployed index parity and index deployment were not checked or performed.

## Final state

Phase 8A software implementation and local verification are complete. Release-candidate verification remains blocked by the two root release-tooling high findings. Staging is NO-GO until the provider, credential, Firebase IAM/rules, RTDB, mixed-version, and physical-device gates above have evidence. Production activation is NO-GO pending staging sign-off, security-owner closure, a production change window, and separate operator authorization.

The worktree remains uncommitted on `in-progress-3` at base commit `c686c03ff95fe033413a926a354435055563917b`. No external deployment, provider write, message send, migration, index change, scheduler activation, or production configuration change occurred during this review.
