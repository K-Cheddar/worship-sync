# Phase 7A.3B: Automated assignment confirmation and upcoming reminder SMS

**Target branch:** `in-progress-3`

## Implementation status: INCOMPLETE

The Phase 7A.3B implementation and its focused retained regressions pass. The requested four-file aggregate had previously reported 103 passed, 39 failed, and 34 cancelled. Several failures are now confirmed against the pre-change baseline, but the full failure and cancellation set is not reconciled, so the regression exit gate remains open. Production activation readiness has not been established.

## Before behavior

Confirmation follow-ups and upcoming service reminders used email. SMS acceptance for these assignment automation paths did not consistently persist authoritative coverage, and the shared attempt-recovery path did not fully guard assignment SMS preparation against active, accepted, or uncertain attempts.

## After behavior

SMS acceptance for initial assignment notifications, confirmation follow-ups, and upcoming service reminders is reconciled through durable notification intent, delivery-attempt, and assignment-coverage records. Each purpose has a distinct channel-specific event identity. Current assignment-generation evidence is checked before follow-up/reminder preparation and again before dispatch; ambiguous historical evidence fails closed. Email and SMS remain independent channels.

## Confirmed findings and corrections

- `smsDeliveryAttempts.js` now invokes acceptance reconciliation for the assignment SMS purposes in scope. The reconciliation accepts `.sms` event suffixes and verifies the expected intent, channel, purpose, member, church, schedule, event, attempt, provider SID, and accepted receipt before writing coverage.
- Initial assignment, confirmation follow-up, and upcoming reminder SMS use separate event/coverage identities. Follow-up and reminder receipts do not overwrite initial coverage. Receipt records retain occurrence, position, assignment-generation metadata when available, channel, purpose, and accepted-at time. Repeated and late callbacks preserve existing evidence idempotently.
- SMS preparation and dispatch preserve active sending claims, accepted attempts, and unknown/review-required outcomes. Recovery is permitted only when durable evidence shows the provider call did not start; retryable provider failures continue through the bounded retry policy. Callback-before-response and post-acceptance recovery paths are covered by deterministic emulator tests.
- Assignment-generation identity is part of coverage and current-source checks. Follow-up/reminder eligibility rejects stale generation evidence and does not infer historical acceptance from the current schedule. Legacy evidence without generation metadata is accepted only through the documented exact-receipt compatibility path; ambiguity fails closed.
- Legacy Phase 5B actions are found and reused by their prior email-intent identity. Accepted receipts merge into the existing logical action. Terminal actions are not reopened, already-attempted payloads are not replaced, and no historical work is backfilled.
- The assignment email late-receipt path permits legacy ledger rows whose church, subject, or event fields are absent, while rejecting explicit identity conflicts. This preserves a previously accepted receipt without weakening checks where fields are present.
- The mixed-purpose processor scenario runs published-schedule SMS, availability SMS, confirmation follow-up SMS, and upcoming reminder SMS in one processor invocation. It verifies one shared budget context, four recipient callbacks, and four estimated segments through controlled providers. This validates budget sharing and processor wiring; real provider delivery is not invoked.

## Behavior intentionally unchanged

- SMS defaults Off. Selecting SMS does not authorize it; church SMS authorization and server-side eligibility gates still apply.
- Legacy missing-channel configuration preserves existing email behavior for enabled workflows. SMS-only operation does not turn on automatic email or require an email provider.
- Existing confirmation and reminder timing defaults, church-local dates, reminder deadline, occurrence grouping, and response rules remain in force.
- No historical work is backfilled, and no recurring reminders, replacement outreach, new notification purpose, production SMS activation, provider call, deployment, index deployment, scheduler, or worker was added.
- The composite index declaration remains in `firestore.indexes.json`; deployment is separate.

## Verified: focused regression matrix

Firestore tests used `scripts/run-firestore-emulator-tests.ps1` with the `demo-worshipsync` emulator and controlled providers. All listed focused runs completed without skips or cancellations.

| Area | Verification | Result |
| --- | --- | ---: |
| Phase 5A assignment email late receipt | `server/scheduleAssignmentEmailDelivery.test.js` | 10 passed |
| Phase 5B confirmation follow-ups | `server/schedulingAssignmentConfirmationFollowUp.firestore.test.js` | 3 passed |
| Phase 5C upcoming service reminders | `server/schedulingUpcomingServiceReminder.firestore.test.js` | 36 passed |
| Scheduling automation processor | `server/schedulingAutomationProcessor.firestore.test.js` | 11 passed |
| Replacement invitation and notification batches | `server/replacementInvitationEmail.test.js`; `server/notificationBatches.firestore.test.js` | 1 + 7 passed |
| Phase 7A.1 SMS delivery reliability and consent | `server/smsDeliveryReliability.test.js`; `server/smsConsent.test.js` | 35 + 18 passed |
| Phase 7A.2 published schedule SMS and status callback | `server/schedulingPublishedScheduleNotification.test.js`; targeted SMS-authorization case in `server/notificationIntents.test.js`; `server/smsStatusWebhook.test.js` | 4 + 1 + 3 passed |
| Phase 7A.3A automatic availability SMS | targeted automatic-availability cases in `server/notificationIntents.test.js` | 6 passed |
| Shared notification ledger | `server/notificationLedger.test.js` | 9 passed |
| Scheduling SMS recipient preparation and settings scope | `server/teamsAuthHandlers.scheduleSmsRecipients.firestore.test.js`; targeted `server/teamsApi.test.js` | 1 + 1 passed |

Additional focused emulator scenarios passed: SMS callback acceptance persisted after a lost provider response for follow-up and reminder (1 test); shared-budget behavior across published schedule and availability (2 tests); mixed-purpose shared budget (1 test); generation-specific reminder checks (2 tests); legacy action reuse (1 test); transactional dispatch recovery (1 test); and duplicate/delayed callback evidence preservation (1 test). The selected automatic-availability consent recheck reproduced a pre-change failure described below.

The reminder read-count case measured 24 direct document reads + 24 transaction document reads + 0 query-result document reads = 48 counted document reads for one live reminder recipient.

Static verification passed: `node --check` on all changed JavaScript files, JSON parsing for `firestore.indexes.json` and the Phase 7A.3B release note, and `git diff --check`. No client files changed; the full client suite was not run.

## Earlier aggregate and failure classification

The earlier exploratory run reported **176 tests: 103 passed, 39 failed, 34 cancelled, 0 skipped** across:

- `server/schedulingAssignmentConfirmationFollowUp.firestore.test.js`
- `server/schedulingUpcomingServiceReminder.firestore.test.js`
- `server/schedulingAutomationProcessor.firestore.test.js`
- `server/notificationIntents.test.js`

The first three suites now pass individually (3/3, 36/36, and 11/11). The historical aggregate totals have not been replaced with a final aggregate result. A later attempt was launched sequentially through the emulator runner, but its detached output could not be recovered. After more than 13 minutes without an accessible final result, the test and emulator processes were stopped. A second launch during that run was correctly refused because the emulator owned port 8080. No conclusion is drawn from that incomplete attempt.

The following notification-intent failures were reproduced on an untouched pre-change snapshot and are therefore **confirmed pre-existing**, not Phase 7A.3B regressions:

- `schedule confirmation commits promptly and concurrent browser approval dispatches one approved intent`
- `approved schedule execution may outlive preview expiry while preserving the reviewed message`
- `worker startup resumes a persisted approved schedule batch and ignores unapproved drafts`
- `revocation during an in-flight schedule send preserves acceptance and requires a new review before resuming`
- `Firestore emulator rechecks consent between schedule recipients after an in-flight acceptance` (also reproduced with the pre-change snapshot under the emulator)
- `compact personal SMS binds the reviewed URL/body to provider and requires fresh review after replacement` (reproduced on the untouched snapshot in the prior baseline replay; its exact mapping to the aggregate's failure or cancellation count is uncertain)

Classification of the remaining historical outcomes:

- **Confirmed pre-existing:** the six failures listed above.
- **Stale test expectation corrected:** a follow-up test expected a later accepted receipt to overwrite the first ledger provider ID. The assertion now checks immutable first-receipt identity and accumulation of later receipts. This is a fixture expectation correction; production evidence is not weakened.
- **Test isolation/environment:** the attempted aggregate retry could not start a second emulator because port 8080 was occupied by the still-running prior emulator process. This attempt produced no test result.
- **Unresolved:** the remaining aggregate failures and all 34 cancellations have not been individually tied to baseline behavior, stale expectations, or isolation effects. The exact aggregate membership of the compact personal SMS failure is also uncertain. The full `notificationIntents.test.js` run was interrupted after a prolonged stall and has no final aggregate summary.

The previous handoff also cited a separate tracked baseline of 10 server and 13 client failures. Those counts were not rerun as part of this task and are not used to classify the 39/34 aggregate outcomes above.

Because the remaining failures and cancellations are unexplained, this handoff does not claim the four-file aggregate or the regression exit gate passed.

## Phase 7B readiness and production activation

**Phase 7A.3B completion verdict:** INCOMPLETE pending classification of the unresolved aggregate failures and cancellations.

**Phase 7B development readiness:** implementation work can be prepared, but Phase 7A.3B is not a verified regression baseline until the open aggregate cases are classified. Do not treat this status as release approval.

**Production activation readiness:** not established. Index deployment, production configuration, staged provider verification, operational approval, and rollout remain separate work.
