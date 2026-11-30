# Phase 5A published schedule notifications: initial audit

**Status: INCOMPLETE.** This is an audit and baseline, not an implementation or a production-readiness report. Automatic published-schedule notifications have not been added or activated. Do not use this document as a controlled-delivery demo.

## Existing infrastructure

- `updateTeamSchedulePublication` in `server/teamsAuthHandlers.js` authorizes the editor, changes publication state, and creates audit, Teams update, and public-plan invalidation events in the same Firestore transaction. Repeated requests for the existing state do not create events. Its existing event recovery owns those events; it does not currently enqueue assignment notifications.
- `server/schedulingAutomationProcessor.js` is a bounded, short-lived processor with dry-run, execute, and live modes. Its existing action discovery is cycle-based; manually published schedules do not necessarily have a cycle. A publication handoff must therefore be discoverable without scanning historical schedules or requiring a cycle.
- The manual schedule email route builds primary-assignment slots, includes schedule guests, groups by email address, renders the existing assignment email, and uses signed schedule/member response links. It records per-assignment ledger keys only after the email provider call succeeds. A process interruption between acceptance and ledger recording can leave the result ambiguous; the ledger alone is not a transactional send claim.
- The manual email route separately calls `saveNotificationEventIntents` to record **previews** after the send attempt. These records and the schedule's `sentAt` are not provider-acceptance evidence. Reliable reconciliation must distinguish these from successfully recorded ledger entries and durable provider outcomes.
- `server/scheduleInitialSms.js` has stable schedule/member initial identity and assignment grouping; `server/notificationIntents.js` and `server/notificationBatches.js` implement reviewed SMS intents, claims, and delivery recovery. Automatic SMS remains outside this phase.
- `server/assignmentResponseToken.js` supplies a signed, expiring church/schedule/member link, including for volunteers without accounts. The existing response paths and signed-in My Schedule remain the authority for responses.
- `server/schedulingEmailIntentLifecycle.js` supplies suppression and fenced finalization for scheduling email, including late acceptance after an interrupted claim. It does not by itself authorize a published-schedule send.

## Findings to resolve before implementation

1. Publication must atomically persist an authorized notification handoff using current administrator settings and activation boundary. The existing publication event consumer and processor need distinct, noncompeting ownership and restart-safe transfer. A new event per republish cannot serve as the logical recipient notification identity.
2. Manual email delivery has a post-provider ledger-write window and no shared claim with a future automatic sender. A reliable design must reconcile existing ledger evidence and prevent simultaneous manual and automatic sends without mistaking previews for receipts. Uncertain outcomes must remain visible and fenced.
3. The manual email path groups by email address while its response link uses the first member in that group. Automatic grouping must be by stable member identity, including when different volunteers share an address, to avoid disclosing one volunteer's assignments through another person's link.
4. Existing SMS date formatting has a UTC fallback. Automatic email must validate the authoritative church timezone and fail closed rather than inherit that fallback.
5. Current assignment, roster, membership, contact, preference, publication, settings, claims, and channel authorization must be rechecked immediately before each send. Outstanding intents must also be reconciled when their recipient has dropped out of the current audience.
6. The requested settings, workspace visibility, operator history, assignment-change suppression, processor integration, index assessment, and required unit and emulator scenarios remain unimplemented. The current feature contracts still describe publishing and sending as separate actions; they must be updated only alongside the actual opt-in behavior.

## Baseline verification

On the unchanged `in-progress-3` checkout, the following focused tests passed (18 passed, 0 failed, 0 skipped):

```powershell
node --import tsx --test --test-concurrency=1 server/schedulingCycles.test.js server/schedulingAutomationPolicy.test.js server/scheduleInitialSms.test.js
```

These tests establish only the existing planner, policy, and SMS grouping baseline. They do not verify Phase 5A, Firestore publication recovery, provider delivery, or the full Phase 3D/4B regression matrix. No production activation, deployment, index deployment, or Scheduler configuration was performed.

## Rollout and Phase 5B readiness

**Not ready.** Implementation and the requested deterministic and Firestore emulator verification are required first. A controlled demo, production rollout prerequisites, actual query/index requirements, and a Phase 5B recommendation must be documented after those results exist.
