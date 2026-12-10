# Phase 3C.3: Durable schedule change notification delivery

## Status

**Implementation status: INCOMPLETE.** The functional workflow is implemented: authorized leaders can review an exact published-schedule change scope, explicitly confirm one channel, leave the page, and recover operation progress while the existing email or SMS infrastructure processes the work. Provider acceptance updates the applicable communicated state; review and queueing do not. The required full client-suite gate has one reproducible failure in an untouched public portal test, so Phase 3C.3 cannot be declared complete yet. This does not mark the broader Phase 3 or production rollout complete.

Work continued on `in-progress-3` from the product-owner supplied reference commit `fd4ea28c3ae0f43b389988420ade26c4dc63412f`.

## Before behavior

Leaders could inspect a signed, short-lived preview of changes to a published schedule, but confirmation and durable schedule-change delivery were missing. Email and SMS workflows handled initial published assignments and other existing purposes only. Accepted schedule-change messages could not advance purpose-specific communicated evidence or close the corresponding proposals.

## After behavior

The leader chooses eligible recipients and exactly one channel, inspects the personalized content and reviewed changes, and explicitly confirms. Confirmation revalidates the signed review, actor, church/team/schedule scope, current permission, publication state, destination, eligibility, content, responsibility identity, and existing pending, accepted, or uncertain evidence. The deterministic operation is written transactionally. A repeated confirmation recovers the same operation, including after a lost response; the signed preview cannot be reused after expiry to create new work. The approved scope is never expanded.

Email is an operation in the existing durable manual schedule-email processor and shares its claims, leases, per-recipient revalidation, provider idempotency, retries, acceptance handling, and 12-recipient live-run budget. SMS uses the existing notification batch, intents, attempts, provider readiness and callback paths, consent/STOP rules, provider idempotency, retry, and uncertainty safeguards. Both paths use existing secure volunteer schedule/response-link generation; removals do not offer obsolete confirm/decline actions. No new worker service or communication ledger was introduced.

Progress and recipient outcomes are saved with the operation and can be reopened or refreshed from the existing Schedule updates panel after leaving it. Outcomes distinguish accepted, queued, failed, suppressed, and uncertain states. Phone numbers and other unnecessary contact details are omitted from operation history responses.

Only authoritative provider acceptance advances communicated evidence. Accepted email and SMS record the actual dispatched content and purpose-specific fingerprint/receipt against the exact reviewed responsibility. Accepted updates resolve only their applicable proposals; a removal resolves the matching old responsibility without creating a service cancellation. Position and assignment changes supersede the correct previous responsibility. Schedule reversals can become new proposals. Late receipts cannot replace newer accepted state, and partial success is assignment-specific. Uncertain outcomes remain protected across channels and assignment generations. Initial delivery and change delivery share the existing per-assignment fence to prevent duplicate applicable initial notifications.

## Architecture and compatibility

The implementation extends `scheduleChangeCommunicationReview.js`, `scheduleCommunicatedState.js`, the existing manual schedule email action/processor, and the existing SMS batch/intent/attempt/callback pipeline. Schedule-change operations use the existing `teamSchedulingActions` collection; SMS uses existing `notificationBatches` and `notificationIntents`. The new Firestore index definitions are in `firestore.indexes.json`; index deployment remains an operations step and was not performed. The existing scheduling processor entry point/configuration remains the worker mechanism; no separate service was added.

Assignment removal is supported only when historical recipient, occurrence, and cell identity can be established. Incomplete historical identity requires investigation and cannot be sent. Service cancellation remains unsupported without authoritative saved cancellation evidence. Automatic edit-triggered notifications, combined-channel sending, broad resends, permanent mark-as-communicated, backfill, production access, live provider messages, index deployment, and production deployment remain out of scope.

Existing initial schedule notifications, manual sends, publication behavior, response links, consent and STOP handling, replacement invitations, reminders, claims, retries, provider idempotency, callbacks, and rollout restrictions remain unchanged except for the explicit schedule-change purpose extensions and acceptance reconciliation described above.

## Verification

- `npm.cmd run checks`: server suite passed (1,740 passed, 165 skipped, 0 failed). Client suite had 10,438 passed and 1 failed. The failure is `client/src/public/PublicApp.portal.test.tsx`, “opens the unified My Schedule from the accountless availability URL”; the accountless URL remains on loading and does not issue the expected `/schedule` fetch. The same test fails when run alone with `npm.cmd test --prefix client -- --runInBand --runTestsByPath src/public/PublicApp.portal.test.tsx -t "opens the unified My Schedule from the accountless availability URL"`. The failing test and its production component are untouched by this change.
- `npm.cmd run test:server:emulator` with the loopback Firestore emulator: 1,496 passed, 418 skipped, 0 failed (1,914 total). The focused integration `published schedule email prepares durably, groups private assignments, reconciles manual sends, and is idempotent` passed within this suite; delivery used isolated fake providers.
- `npm.cmd run test:e2e:schedule-change-review --prefix client`: passed at 360, 390, 768, 1024, 1280, and 1920px. Recipient selection, channel-specific previews, stale refresh, exclusions, pending/addressed states, keyboard focus, limited access, and no-dispatch preparation were verified.
- `npm.cmd run lint:check --prefix client`: passed.
- `npm.cmd run type-check --prefix client`: passed.
- `npm.cmd run build --prefix client`: passed. Vite emitted existing dynamic/static import and large-chunk advisories.
- `node --check` on changed JavaScript modules and the browser test: passed. `firestore.indexes.json` and the updated release-note JSON parsed successfully. `git diff --check`: passed (Git reported line-ending normalization warnings only).
- `client/src/pages/Teams/schedule/ScheduleChangeSummaryPanel.test.tsx`: focused suite passed, 11 tests.

No production Firestore, real provider, production credential, backfill, deployed index, production deployment, or production-readiness verification was used or performed.

## Release note

Updated the existing unreleased **Review published schedule changes** product note to cover explicit sending and follow-up progress. No duplicate release fragment was added.

## Completion decision

The functional implementation milestones are complete, but overall Phase 3C.3 status remains **INCOMPLETE** until the required full client suite passes. The public portal failure is outside this change's scope and must be resolved or otherwise addressed before rerunning that gate. This decision applies to implementation and offline verification only; the required Firestore indexes still need the normal reviewed deployment before production rollout.
