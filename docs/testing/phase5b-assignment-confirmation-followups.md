# Phase 5B: Assignment confirmation follow-ups

**Phase 5B verdict (2026-11-30): COMPLETE.** The required Firestore matrix ran with 55 passed, 0 failed, and 0 skipped tests. The live controlled-provider dispatch path and full server suite pass. No production provider, Firestore project, deployment, index deployment, or activation was used.

**Phase 5C recommendation: READY TO BEGIN.** The 15 failures in five unrelated client Jest suites are recorded below as separate follow-up work. They do not leave a Phase 5B delivery-integrity or required emulator scenario unresolved. Production activation remains a separate release decision.

## Scope and architecture

Phase 5B adds one-time assignment confirmation-request emails after an accepted initial schedule email. It reuses scheduleAssignmentEmailDelivery.js, the durable teamSchedulingActions processor, shared email intent and assignment-coverage claims, notificationDeliveries, existing response state, and the signed /schedule-response/:token workflow. It adds no recurring reminder sequence, leader escalation, replacement invitation, automatic SMS, automatic publication, worker, or availability-cycle dependency.

Follow-ups remain default-off. Church activation, existing automation and email gates, team overrides, publication state, and their saved activation boundaries are checked before work is queued and again at delivery. Dry run is read-only, execute creates durable work without a provider call, and live uses the existing gated email provider. No assignment response is modified by a reminder.

## Stabilization findings and fixes

- validateDispatch now receives the Firestore database explicitly. Transactional authorization validates the immutable accepted initial intent and member-scoped accepted assignment coverage, so a later holder's receipt cannot overwrite historical evidence for an earlier holder.
- Eligibility resolves current assignment ownership. A follow-up is addressed to the current holder; a former holder is not included. Shared email addresses remain separated by member identity. Existing accepted follow-up coverage is excluded before preparing another action.
- The shared coverage claim is acquired before rendering the email. The rendered assignments are the actual uncovered slots returned by that claim. If current authorization or coverage changes, dispatch releases the unattempted claim for safe retry. Once provider dispatch is claimed, the payload and fingerprint remain fixed under that idempotency key.
- Intent identity and the message fingerprint are recalculated from the exact dispatch coverage. A transactional fingerprint check blocks a send if occurrence time, service details, position labels, destination, or response state changes after rendering.
- The volunteer's first name is passed into the existing email template. The email contains only that volunteer's church, team, upcoming service and position details, and signed Review & Respond link.
- Deterministic Firestore scenarios cover shared-address holders, partial and overlapping coverage, competing actions, previous accepted coverage, reassignment, immutable initial evidence, response changes, no duplicate resend, and provider suppression after material message changes.
- The confirmed intake-recipient 404 was a production handler bug: revoke lookup did not load and validate the actual roster member/current Team scope. The handler now checks the real member and current scoped teams before revocation. The test now represents an outside-roster member without a contradictory team-membership fixture.
- The selected-Team workflow test now closes forms between phases to respect active-form overlap rules. The scheduling-cycle API fixture uses a far-future period instead of a date that became historical. Notification type expectations include the follow-up category.

## Emulator setup on Windows

The Android Studio Java runtime is available at C:\Program Files\Android\Android Studio\jbr and was used successfully (Java 25). Use the repository's Firebase configuration and the demo project only. From the repository root in PowerShell:

~~~powershell
$env:XDG_CONFIG_HOME = Join-Path (Get-Location) '.firebase-cli-appdata'
$env:DOTENV_CONFIG_PATH = 'NUL'
$env:CI = '1'
$env:JAVA_HOME = 'C:\Program Files\Android\Android Studio\jbr'
$env:PATH = "$env:JAVA_HOME\bin;$env:PATH"
Remove-Item Env:DEBUG -ErrorAction SilentlyContinue
java -version
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-concurrency=1 server/schedulingAssignmentConfirmationFollowUp.firestore.test.js server/schedulingAvailabilityEmailIntegration.firestore.test.js server/schedulingAutomationProcessor.firestore.test.js server/schedulingCycles.firestore.test.js server/schedulingCycles.test.js server/schedulingAutomationPolicy.test.js server/notificationBatches.firestore.test.js"
~~~

XDG_CONFIG_HOME keeps Firebase CLI state writable in this workspace. DOTENV_CONFIG_PATH=NUL prevents local credentials from entering the run. The demo project and emulator-only callback fixtures prevent production Firestore and email calls. A CLI remote MOTD/network warning may appear; it did not stop the emulator. Do not remove FIRESTORE_EMULATOR_HOST from test processes or count skipped emulator cases as passes.

The full server command uses the same environment:

~~~powershell
firebase.cmd emulators:exec --only firestore --project demo-worshipsync "npm run test:server"
~~~

## Verification results

| Check | Result |
| --- | --- |
| Required Phase 5B + retained Phase 3D/4B/5A Firestore matrix (command above) | **55 passed, 0 failed, 0 skipped.** Controlled callbacks; demo Firestore only. |
| Assignment email delivery and manual delivery fence unit suites | **12 passed, 0 failed** (scheduleAssignmentEmailDelivery.test.js, publishedScheduleManualDeliveryFence.test.js). |
| Complete built public My Schedule browser journey | **1 passed, 0 failed, 0 skipped** under Firestore emulator with actual routes and controlled recovery. |
| Signed /schedule-response/:token through PublicApp, Redux, and GlobalInfoProvider | **18 passed, 0 failed**; individual accept/decline, accept all pending, remount persistence, invalid/expired tokens, and privacy. |
| Selected-Team workflow, notification-intent type, recipient revocation/Team-scope lock, and scheduling-cycle settings focused regressions | **6 passed, 0 failed** in focused runs. The Team-scope selected workflow also passed in its dedicated emulator run. |
| Full npm run test:server under demo Firestore emulator | **1,712 passed, 0 failed, 2 skipped** (1,714 total), 466.5 seconds. |
| Client full Jest run | **828 suites passed, 5 failed**; **10,122 tests passed, 15 failed** (10,137 total). Failures are in src/store/store.test.ts, src/store/itemListSlice.test.ts, src/pages/Controller/outlineHistoricalRevisions.integration.test.tsx, src/pages/Teams/TeamsAndServices.test.tsx, and src/utils/outlineCrossDeviceSync.pouch.test.ts. The failed assertions cover store/item-list conflict behavior, historical revision and cross-device sync assertions, and stale period fixtures (expected December 2026 but received January 2027). The focused changed public-shell suite passed separately. |
| npm.cmd run type-check --prefix client | Passed, 0 diagnostics. |
| npm.cmd run lint:check --prefix client | Passed. |
| npm.cmd run build:heroku --prefix client | Passed. Vite reported an existing CSS parser warning around javascript:alert(1) and large chunk warnings. |
| Changed server JavaScript node --check and git diff --check | Passed. |

The two full-server skips are unrelated to the required Phase 5B matrix:

- **createSharedDataToken succeeds for valid human Bearer when Firebase Admin is configured** needs Firebase Admin credentials to create a custom token.
- **Phase 3B schedule messaging uses current Team ownership through production composition** is an older manual-email test whose behavior now requires Firestore-backed claims and is covered by the emulator delivery suites.

The required Phase 5B matrix itself had no skips.

The earlier full-server baseline had 1,707 passed, 5 failed, and 2 skipped. All five failures were resolved: stale notification-type expectation, selected-Team form fixture, real recipient-revocation scope lookup, a cycle fixture with an expired period, and the My Schedule browser fixture. The full rerun passed with zero failures.

## Public response shell and My Schedule finding

PublicApp.portal.test.tsx mounts the actual signed response route through the production PublicApp shell with Redux and GlobalInfoProvider; no signed-in administrator session or unrelated volunteer data is provided. The browser test exercises the built My Schedule UI, real volunteer routes, Firestore emulator, and synthetic recovery delivery.

The My Schedule startup symptom was in the browser fixture configuration, not the signed response route. client/.env.local points Vite's API base to https://local.worshipsync.net:5000, while the browser fixture listens on an ephemeral HTTPS loopback port. The test now routes only that local development API host to its isolated server, answers CORS preflight for the fixture origin, and blocks other external requests. A direct API write in the fixture supplies the browser Origin header expected by the real handler. The rerun completed the full journey. This was independent of the public response shell and required no Volunteer Portal redesign or production CORS change.

## Queries, indexes, and rollout prerequisites

Due work continues to use bounded processor queries. Schedule-message history adds a schedule-scoped action query with a 501-record cap; above the cap the history requires review. The corresponding composite index is present in firestore.indexes.json but **has not been deployed**. The initial assignment coverage snapshot is bounded at 400 slots; oversized work is held for review. No production index deployment was performed.

Before production rollout, use the normal release process to review and deploy the required index, verify the existing scheduling processor runner and server email gate/provider sender policy, and complete a separately authorized controlled staging demo. Production activation, emails, SMS, deployment, scheduler changes, and infrastructure changes were not part of this work.

## Known follow-ups and readiness

- Track the 15 unrelated client Jest failures listed above in their owning store, outline-sync, and Teams test areas; they do not affect the Phase 5B server delivery contract or required emulator matrix.
- Follow-up actions already created retain their saved due time if the delay changes. Provider acceptance does not prove inbox delivery; uncertain results remain visible for review.
- No historical migration, production send, production configuration, index deployment, or Phase 5C implementation was performed.

**Phase 5B verdict: COMPLETE. Phase 5C recommendation: READY TO BEGIN**, with the unrelated client Jest failures tracked separately and production rollout prerequisites above still outstanding.
