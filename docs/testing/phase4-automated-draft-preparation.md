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

## Remaining verification

Client focused tests passed (59 tests across automation settings, Auto-fill, availability, scheduling utilities, occurrence conflicts, and workspace selection). Client lint and production build also passed. The client TypeScript check still reports five errors in unchanged files: one test mock return type in `src/containers/Media/localMediaCloudShare.lifecycle.test.tsx` and four comparison type errors in `src/containers/Toolbar/ToolbarElements/UserSection.tsx`.

The full server runner was attempted but stopped at test 31 when `server/authDesktopBroker.test.js` tried to reach Google Firestore and failed after the SDK's 10-minute network timeout (`ENETUNREACH`). The full client runner was also attempted and stopped after failures in `TeamsAndServices.test.tsx`, `store.test.ts`, and `itemListSlice.test.ts`; the two schedule-page failures were reproduced in isolation, but a clean baseline comparison was not performed. Browser E2E was not run because this checkout has no configured authenticated browser target.

The emulator coverage still omits manual publication during an in-flight write, mid-computation availability/eligibility changes, claim-expiry recovery, and interrupted schedule/assignment persistence. The complete server/client suites, browser E2E, and full concurrency/recovery matrix remain unverified. This document does not claim a real-church demo or production readiness.
