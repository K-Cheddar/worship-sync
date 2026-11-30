# Phase 4 automated draft preparation verification

**Date:** 2026-11-29  
**Scope:** Firestore-backed Phase 4 preparation and Phase 3D availability email regression, using emulator data and controlled email callbacks. No production delivery, index deployment, or Heroku Scheduler change.

## Verified scenario

The deterministic December 2026 cycle uses the real `runSchedulingAutomationProcessor`, `createSchedulingDraftPreparationOperation`, schedule persistence/assignment batch operations, and draft-ready notification operation against Firestore Emulator. Two simultaneous processor invocations race for the same due preparation action; only one claims it. The same test advances to January and prepares a pre-existing partially assigned manual draft, verifying that the schedule is reused, its original assignment is retained, and four remaining assignments are added.

- Dry run reports a new draft and proposed fills without persisting a schedule or calling the provider.
- Execute mode runs with automatic form creation disabled, creates one schedule with four required occurrences, fills all four using shared Auto-fill, and keeps the schedule unpublished without sending email.
- Live mode first receives a controlled HTTP 429, stores a retryable durable intent, then accepts the same logical notification on a deterministic retry.
- Retrying the notification leaves the completed preparation attempt count unchanged. A repeated live run creates no second schedule and sends no duplicate accepted notification.
- The message reports actual assignment counts, links to the authenticated schedule workspace, and tells the leader to publish manually.
- The existing Phase 3D integration scenario verifies the controlled initial availability emails, 49 reminders, two leader summaries, fresh preference/membership checks, deadline behavior, obsolete intent suppression, and idempotent repeated runs.

The executed emulator command was:

```powershell
firebase emulators:exec --only firestore --project demo-worshipsync "node --import tsx --test --test-concurrency=1 server/schedulingAvailabilityEmailIntegration.firestore.test.js"
```

**Result:** 2 tests passed, 0 failed, 0 skipped. One test is the existing Phase 3D scenario; the other covers Phase 4 draft creation, one-claim concurrency, partial-draft reuse and manual-assignment preservation, and notification retry. The server wrapper mock is used for outbound email; the emulator stores real cycle/action/schedule/intent records.

## Controlled demo commands

From the repository root, first inspect one scoped cycle, then prepare it without delivery:

```powershell
npm run process:scheduling-automation -- --dry-run --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01
npm run process:scheduling-automation -- --execute --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
```

For a demo notification, use only an emulator callback or controlled email addresses and a non-production church. Enable that church's email setting and set `SCHEDULING_AUTOMATION_EMAIL_ENABLED=true`, `RESEND_API_KEY`, and `RESEND_FROM_EMAIL` only in the controlled environment, then run:

```powershell
npm run process:scheduling-automation -- --live --church=DEMO_CHURCH_ID --team=DEMO_TEAM_ID --period=2027-01 --limit=10
```

Review the saved draft in the schedule workspace, make a manual edit, and use the existing Publish action to complete the demo. The emulator test injects a fixed `now` function; do not change production dates to force work due.

## Phase 4B review and stabilization

The matrix uses the production scheduling processor and Firestore schedule transactions. Checkpoints pause preparation after Auto-fill and immediately before a selected assignment batch. Competing writes commit to the emulator at those checkpoints. The fixture supplies service times through the existing test adapter and uses a controlled email provider. The catch-up test runs the scheduling handler with a deterministic clock and a stubbed administrator session.

| Area | Deterministic scenarios |
| --- | --- |
| Publication and schedule ownership | A manual published owner appears after planning, publication follows draft creation, and publication after the first 100 writes preserves that batch. Preparation reuses a dated draft with a legacy occurrence key, and 505 historical schedules do not block current-period creation. |
| Assignment eligibility | A manual cell edit survives, and a stale batch is rejected after an unavailable answer, Time Off, team removal, archival, position eligibility change, staffing change, or a competing cross-team assignment. |
| Lease recovery | A replacement processor recovers an expired lease before schedule creation and after the first assignment batch. The obsolete worker is fenced, and committed cells are preserved on retry. |
| Delivery authorization | Disabling email inside the first provider call stops later calls. Reactivation holds the historical action until the administrator catch-up handler authorizes the current boundary. Published and archived drafts suppress queued email. Later sends reread permissions, account, contact, and preference. |
| Delivery reconciliation | Ready and retryable intents are suppressed after eligibility changes. Expired sending intents remain visible when the audience becomes ineligible. A receipt returned by the original attempt is saved even after recovery, and accepted sends never replay. Leader discovery includes eligible accounts beyond the old 500-membership window. |

The focused verification command, with the Firestore emulator listening locally, is:

```powershell
$env:FIRESTORE_EMULATOR_HOST = "127.0.0.1:8080"
node --import tsx --test --test-concurrency=1 server/schedulingAvailabilityEmailIntegration.firestore.test.js server/schedulingAutomationProcessor.firestore.test.js server/schedulingCycles.firestore.test.js server/schedulingCycles.test.js server/schedulingAutomationPolicy.test.js
```

**Result:** 44 passed, 0 failed, 0 skipped. The server CI runner discovers these suites and runs them with a Firestore emulator. Eight additional focused Teams API tests passed for manual publication, publication event recovery, duplicate ownership, legacy reuse, and grouped cross-team conflicts.

The focused Teams API command was:

```powershell
node --import tsx --test --test-name-pattern='duplicate ownership|reuses the populated legacy|cross-team service conflicts|joined and standalone|team schedule publication enforces|failed publication follow-ups' server/teamsApi.test.js
```

The schedule queries use the parent date ranges required by schedule saving, with direct lookups for existing occurrence claims and the deterministic generated schedule ID. For imported data, the date range must cover the saved occurrences unless the occurrence ownership already has a canonical claim. The production rollout needs the composite indexes in `firestore.indexes.json`; the emulator exercises the query results and concurrency. [Firestore range-query indexing](https://firebase.google.com/docs/firestore/query-data/multiple-range-fields).

## Broader verification and rollout

Client focused tests passed (59 tests across automation settings, Auto-fill, availability, scheduling utilities, occurrence conflicts, and workspace selection). Client lint and production build also passed. The client TypeScript check still reports five errors in unchanged files: one test mock return type in `src/containers/Media/localMediaCloudShare.lifecycle.test.tsx` and four comparison type errors in `src/containers/Toolbar/ToolbarElements/UserSection.tsx`.

The full server runner was attempted but stopped at test 31 when `server/authDesktopBroker.test.js` tried to reach Google Firestore and failed after the SDK's 10-minute network timeout (`ENETUNREACH`). The full client runner was also attempted and stopped after failures in `TeamsAndServices.test.tsx`, `store.test.ts`, and `itemListSlice.test.ts`; the two schedule-page failures were reproduced in isolation, but a clean baseline comparison was not performed. Browser E2E was not run because this checkout has no configured authenticated browser target.

The client and full-suite results above are from Phase 4. Phase 4B verification is scoped to the affected server workflows and controlled providers. Production rollout requires deployed indexes and a separately authorized controlled demo.
