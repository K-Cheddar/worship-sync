# Team schedule email operations — Phase 3B.2

## Scope and approval

This implementation follows the current product-owner request for durable, manual initial email from a published team schedule. It replaces the new client flow's inline send with a durable, explicitly authorized operation. Existing automatic published-schedule email, SMS, assignment communication, response handling, provider callbacks, and Phase 3C schedule-change notifications remain separate.

## Operator flow

1. Open the established schedule email review from the schedule communication workflow. The server returns the current eligible recipients, exclusions, personalized preview, and a five-minute review token. The leader may select up to 200 volunteers.
2. Confirm the displayed review. The server recomputes eligibility and the private review fingerprint, then transactionally writes one standalone `manual_schedule_assignment_email` action. Confirmation acknowledges a queued operation; it makes no provider call.
3. The existing bounded scheduling processor resumes the action only in an explicitly live run. It sends at most 12 recipients in one run, stores per-recipient delivery intents/receipts through the existing email ledger, and requeues pending recipients for a later run.
4. The client can close and reopen the dialog or browser. The operation can be reloaded from the latest-operation endpoint; bounded polling stops on terminal status, unmount, hidden document, or offline state. The communication center also shows the latest operation.

## Authorization, scope, and privacy

The signed approval binds the actor, church, schedule, selected member IDs, scoped schedule assignments, assignment creation generations, current delivery context, destination HMACs, message HMACs, and channel-specific coverage. Final authorization rechecks the current permission and publication state before the durable action is created. Processing rechecks permission, publication, team and roster membership, contact, account and notification preference, assignment owner/generation, message context, and existing email coverage for each approved recipient.

The action contains only selected recipient identity and display name, bounded assignment details, and HMAC fingerprints; raw email addresses are not persisted in the operation. Status endpoints return recipient names and status without contact addresses. Recipients added or newly eligible after confirmation are never appended. A changed or ineligible recipient is suppressed; an uncertain provider outcome is held for review and is not automatically resent. Provider acceptance is not inbox delivery.

## Bounds and recovery

- Review lifetime: five minutes.
- Recipient selection and durable scopes: at most 200.
- Existing schedule review bound: at most 400 assignment cells.
- Email provider dispatch: at most 12 recipients per processor run; the existing processor run limit remains 100 actions.
- Status polling is bounded to 24 polls at 15-second intervals and is disabled while hidden or offline.
- Retryable or still-processing work remains associated with the same durable operation. Terminal accepted, covered, suppressed, failed, or review-needed outcomes are retained and summarized per recipient.
- A deterministic action ID makes repeated confirmation of the same signed review idempotent.

## Verification record

All final checks passed:

- `node --test server/scheduleEmailReview.test.js` — 4 passed.
- `npm.cmd run test:server:file -- --file server/schedulingAvailabilityEmailIntegration.firestore.test.js --emulator` — 22 passed, including the durable queue, 12-recipient first batch, changed contact/assignment suppression, and uncertain provider outcome.
- `npm.cmd test -- --runInBand --runTestsByPath src/pages/Teams/schedule/ScheduleInitialEmailSendFlow.test.tsx src/pages/Teams/schedule/ScheduleMessagesPanel.test.tsx` — 2 suites, 21 tests passed.
- `npm.cmd run type-check` — passed.
- `npm.cmd run lint:check` — passed.
- `npm.cmd run test:e2e:schedule-send-workflow` — passed at 360, 390, 768, 1024, 1280, and 1920 pixels. The browser flow confirmed the durable queue endpoint is used, the synchronous email send endpoint is not called, and there is no horizontal overflow.
- `node --check` on `server.js`, `authService.js`, `server/teamsAuthHandlers.js`, `server/schedulingAutomationProcessor.js`, and `server/scheduleEmailReview.js` — passed.
- `git diff --check` — passed.

The Firestore emulator ran locally at `127.0.0.1:8080` with the demo project ID. The pinned Firebase CLI could not be fetched because npm registry access returned `EACCES`; verification used the cached Firestore emulator JAR directly. No remote Firebase project or data was used.

The full offline server suite also passed earlier in the implementation run (1,692 passed, 165 skipped); the final retry timing and date-sensitive fixtures were then covered by the focused Firestore emulator run above.
