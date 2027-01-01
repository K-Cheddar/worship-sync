# Phase 7A.3B: Automated assignment confirmation and upcoming reminder SMS

**Target branch:** `in-progress-3`

## Implementation status: COMPLETE

The final `server/notificationIntents.test.js` run passed all 131 cases with no failures, cancellations, or skips. Together with the previously passing confirmation follow-up, upcoming reminder, and scheduling processor suites documented below, this establishes the Phase 7A.3B development regression baseline. The historical four-file aggregate was not rerun, as requested, and is superseded by the final individual suite results. Production activation readiness has not been established.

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

Additional focused emulator scenarios passed: SMS callback acceptance persisted after a lost provider response for follow-up and reminder (1 test); shared-budget behavior across published schedule and availability (2 tests); mixed-purpose shared budget (1 test); generation-specific reminder checks (2 tests); legacy action reuse (1 test); transactional dispatch recovery (1 test); and duplicate/delayed callback evidence preservation (1 test). The final notification-intent file run includes the automatic-availability consent recheck and the schedule confirmation and recipient-consent races.

The reminder read-count case measured 24 direct document reads + 24 transaction document reads + 0 query-result document reads = 48 counted document reads for one live reminder recipient.

Static verification passed: `node --check` on all changed JavaScript files, JSON parsing for `firestore.indexes.json` and the Phase 7A.3B release note, and `git diff --check`. No client files changed; the full client suite was not run.

## Final notification-intent closeout and historical aggregate

### Final current-source result

The complete notification-intent file was run independently through the repository Firestore emulator runner, using only the `demo-worshipsync` project and controlled test providers:

```text
powershell.exe -NoProfile -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 "node --import tsx --test --test-reporter=tap --test-timeout=60000 --test-concurrency=1 server/notificationIntents.test.js"
```

Final TAP result: **131 passed, 0 failed, 0 cancelled, 0 skipped**. The test names and per-case results are retained in the ignored durable log `artifacts/phase7a3b-notification-intents/notification-intents-final-rerun.log`; the process exit code is in `artifacts/phase7a3b-notification-intents/notification-intents-final-rerun-exit-code.txt` (0). The isolated final schedule confirmation race also passed in `artifacts/phase7a3b-notification-intents/schedule-confirmation-corrected-fixture.log`.

The following cases had failed or timed out in the earlier exploratory run and all pass in the final complete run:

- `schedule confirmation commits promptly and concurrent browser approval dispatches one approved intent`
- `approved schedule execution may outlive preview expiry while preserving the reviewed message`
- `worker startup resumes a persisted approved schedule batch and ignores unapproved drafts`
- `revocation during an in-flight schedule send preserves acceptance and requires a new review before resuming`
- `Firestore automatic availability dispatch rechecks consent immediately before provider call`
- `Firestore emulator commits repeated schedule confirmation before one approved batch starts`
- `Firestore emulator rechecks consent between schedule recipients after an in-flight acceptance`
- `compact personal SMS binds the reviewed URL/body to the provider and requires fresh review after replacement`

The targeted investigations identified and corrected test-fixture defects without changing production code or weakening assignment, consent, authorization, duplicate-prevention, or provider-uncertainty checks:

- The shared schedule harness used an expired fixed 2026 occurrence and omitted its canonical `serviceId`. The new assignment-coverage validation correctly rejected it. The fixture now uses a future occurrence with a service identity.
- The compact personal-SMS case fixed its schedule range to November 2026. It now selects the next November and aligns the occurrence start time with that future schedule.
- The automatic availability consent-recheck fixture attempted an external Firestore update from inside a transaction callback that held the consent record. It now stages the opt-out with the active transaction, exercising the dispatch-time recheck without deadlocking on an external write.

The initial invocation without `--import tsx` failed during module loading and executed no named tests. A later isolated schedule run after correcting only the date still timed out; the saved trace exposed the missing `serviceId`. After the identity fix, that isolated case passed, and the full file completed green. The earlier pre-change failure labels are superseded by these final-source results; no unresolved Phase 7A.3B failure remains in this file.

The historical four-file aggregate reported **176 tests: 103 passed, 39 failed, 34 cancelled, 0 skipped**. It was deliberately not repeated because the task specified that the new complete notification-intent result and the already passing three suites supersede it. Those historical totals are not represented as a final-source aggregate result.

Before the final emulator runs, port 8080 had no listener. The emulator was shut down by the runner after each invocation, and no listener remained after the completed run. Process command-line inspection through `Get-CimInstance Win32_Process` was denied by the environment; unrelated Node, Java, and PowerShell processes were not stopped because their ownership could not be established.

## Phase 7B readiness and production activation

**Phase 7A.3B completion verdict:** COMPLETE for development. All required focused regressions pass on final source, and no unresolved Phase 7A.3B regression remains.

**Phase 7B development readiness:** ready to proceed with development. The historical aggregate is superseded by the passing individual suite results and does not block Phase 7B development.

**Production activation readiness:** not established. Index deployment, production configuration, staged provider verification, operational approval, and rollout remain separate work. Release verification must also cover the legacy assignment-generation dual-channel compatibility case: an accepted-channel handoff must match the same authorized publication operation, selected channels, exact assignment generation, and opposite initial-notification purpose. Legacy evidence without generation metadata is valid only through the documented exact-receipt compatibility path; ambiguous evidence must fail closed. This is a release check, not reopened development work. See the [Phase 3C.3 cross-channel reservation record](../team-schedule-change-delivery-phase-3c3.md#L68) and [Phase 4A scheduling workspace audit](../phase-4a-scheduling-workspace-and-replacement-audit.md#production-release-verification-item).
