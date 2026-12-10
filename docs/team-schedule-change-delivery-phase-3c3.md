# Phase 3C.3: Durable schedule change notification delivery

## Status

**INCOMPLETE.** This record captures prerequisite reconciliation corrections only. The requested explicit confirmation and durable email/SMS delivery workflow is not implemented. Do not treat this phase as complete or production-ready.

Work began on `in-progress-3` at reviewed reference commit `f6160f1b0fc97afffe292c1d69514a1f83f61734`.

## Goal and authorization

The December 9, 2026 product-owner request authorizes leaders to review schedule changes, select recipients and one channel, inspect personalized content, explicitly confirm delivery, close the review while work continues, and later recover and monitor durable operations. Existing email and SMS infrastructure must be extended; no independent delivery service or communication ledger is authorized.

Supported intended purposes are new assignments, changed responsibilities or positions, changed service dates/times, supported material assignment details, and removed assignments. New assignments reuse initial-notification purpose and coverage. Updates and removals use distinct purpose identities. Service cancellation remains unsupported without authoritative saved cancellation evidence. Combined-channel sending, automatic edit notifications, free-form messages, broad resend, permanent mark-as-communicated, Phase 4, production deployment, backfill, index deployment, and live provider use remain out of scope.

## Before behavior

The Schedule updates panel supports read-only review and a five-minute signed preview. Preparing a review sends nothing. No confirmation or schedule-change dispatch endpoint exists. Existing durable manual email actions, schedule SMS batches, notification intents, attempts, provider receipts, claims, and callbacks support their existing purposes only.

Historical removal proposals could lose assignment identity when communicated content was unknown. Uncertain assignment delivery could disappear from review when the current schedule returned to baseline. Identical restored responsibilities could be treated as new solely because canonical delivery generation changed.

## Corrections implemented

1. **Historical removal identity and wording.** Removal proposals now retain recipient, occurrence, cell, and available assignment generation in their difference content and fingerprint even when exact previous message content is unknown. When verified assignment facts are available, email/SMS wording identifies the service and responsibility without claiming an unknown prior value. Multiple removals remain independently identified. A removal with an incomplete recipient/occurrence/cell identity is blocked as `investigation_required` and shown as not ready for a message.
2. **Uncertain removed assignments.** Pending and uncertain assignment coverage is considered for removal review even when there are no current assignments and no publication difference. It remains blocked as queued or uncertain and never becomes an automatic cancellation or duplicate initial message.
3. **Responsibility versus generation.** An identical accepted responsibility in the same occurrence can resolve a restored responsibility after its generation changes. This is reconciliation only: accepted initial delivery coverage remains attached to the original generation. Accepted removals still allow a restored responsibility to require new communication; different occurrences remain separate.

## Architecture and compatibility

These changes extend `scheduleChangeCommunicationReview.js` and pass the immutable publication baseline's assignment facts into reconciliation. No collections, provider paths, API routes, indexes, delivery budgets, worker invocations, retry behavior, or persisted schedule shapes were added or changed. The client API type now represents the investigation-required state, and the review panel explains that history must be checked before preparing a removal message.

Existing initial email/SMS, automatic publication notifications, consent and STOP handling, response links, replacement invitations, reminders, claims, retries, provider idempotency, and rollout restrictions remain intentionally unchanged.

## Delivery work still required

- Implement confirmation by recomputing authoritative review scope and validating signed token integrity/expiry, actor, tenant, schedule/team ownership, permissions, destinations, eligibility, content, current publication/archive state, and overlapping accepted/pending/uncertain work.
- Persist one deterministic, actor- and scope-bound operation transactionally; recover committed operations after a lost HTTP response and reject expired tokens for new work.
- Extend durable manual schedule email processing and durable SMS batch/intent processing, sharing existing bounded budgets and provider safeguards. Automatic scheduling notification settings must not become a prerequisite for manually authorized updates.
- Revalidate each approved responsibility immediately before dispatch. Do not expand the selected scope or bypass an uncertain provider attempt with a new idempotency key.
- Generate only the appropriate dispatch-time secure schedule/response links. Updates must preserve existing response semantics; removals must not expose obsolete confirm/decline actions.
- Persist exact dispatched content and purpose-specific responsibility evidence. Advance communicated state only on provider acceptance, preserving order, late receipts, uncertainty, partial outcomes, and removal/restoration semantics.
- Resolve accepted proposals, preserve queued/failed/suppressed/uncertain distinctions, and expose bounded operation discovery, status recovery, progress, and recipient outcomes in the existing review panel.
- Add isolated provider-rendering, API authorization/recovery/concurrency, Firestore claims/acceptance/recovery, shared-budget, permission-revocation, overlap, partial-success, late-acceptance, and leader UI tests.
- Document production worker invocation/configuration/index prerequisites without enabling them or using live services.

No service cancellation message is supported. The current service model does not supply authoritative saved cancellation evidence to this workflow. This phase must not redesign recurring-service propagation.

## Verification

Development checks run for the implemented corrections:

- `node --test server/scheduleChangeCommunicationReview.test.js server/teamScheduleChangeTracking.test.js` — **34 passed, 0 failed**.
- `npm.cmd test --prefix client -- --runInBand --runTestsByPath src/pages/Teams/schedule/ScheduleChangeSummaryPanel.test.tsx` — **1 suite, 10 tests passed**.
- `node --check server/scheduleChangeCommunicationReview.js` and `node --check server/teamsAuthHandlers.js` — passed.
- `npm.cmd run lint:check --prefix client` — passed.
- `npm.cmd run type-check --prefix client` — passed.
- `git diff --check` — passed; Git reported only the checkout's LF-to-CRLF normalization warnings.

These checks verify prerequisite reconciliation changes only. No full offline server, client, or Firestore emulator suite was run for this partial implementation. No browser fixture, authenticated application, production Firestore, live provider, production credential, deployment, or production readiness verification was performed.

## Completion decision

Phase 3C.3 is **not complete**. The explicit authorization workflow, durable dispatch, response-link substitution, acceptance evidence, proposal resolution, operation tracking, required integration verification, and production prerequisites remain unimplemented. Phase 3C as a whole cannot be declared complete.
