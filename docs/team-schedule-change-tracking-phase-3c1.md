# Published schedule change tracking - Phase 3C.1

**Status:** Phase 3C.1 implementation and local verification complete; ready to advance to Phase 3C.2. Authenticated application verification and production deployment were not performed.

**Scope:** Establish a durable publication boundary, derive meaningful outstanding differences from the saved schedule, and show authorized editors a read-only summary with bounded communication evidence. This phase does not select, authorize, or send change notifications.

## Before and after

**Before:** A published schedule had assignment-generation-aware initial email/SMS coverage and durable manual email operations, but no durable publication snapshot or leader view of later responsibility changes. Schedule `updatedAt` could not distinguish a changed volunteer responsibility from notes, response state, or ordinary metadata.

**After:** A saved baseline is created with the first Draft-to-Published transaction. Existing published schedules receive one forward-only baseline on their first authorized review. Current saved state is compared with that baseline on demand; edits coalesce, reversals disappear, and a focused read-only panel shows outstanding differences. Communication evidence is queried only when details are opened and remains distinct from schedule state.

**Intentionally unchanged:** Existing publication policy, public schedule visibility, automatic initial email/SMS, explicit manual email/SMS authorization, replacement invitations, response links and status, consent, provider idempotency, retry and uncertain-send safeguards, and schedule mutation behavior. Summary/details reads never dispatch delivery.

## Architecture audit

| Authoritative path | Existing source of truth and change-tracking relationship |
| --- | --- |
| Draft creation and schedule form edits | Persist `teamSchedules` through the schedule save handler. A new schedule has a distinct `scheduleId`; it receives its own baseline only when first published. |
| Grid edits, picker assignment, clear, guest assignment, swap, bulk edits, and undo/redo | Persist through the existing assignment handlers and transaction/revision safeguards. The tracker reads the committed primary assignment map; it does not add a parallel write to each editing path. |
| Auto-fill and automatic draft preparation | Proposals are applied through the existing guarded assignment batch path. A saved assignment is compared like any other assignment; preparation does not publish or create a change baseline. |
| Copy schedule | A copy is a separate schedule identity. It does not inherit another schedule's baseline document. A published copy gets a new baseline on its own first publication. |
| Publish and unpublish | Publication changes and publication events remain in the existing publication transaction/outbox. First publication also creates the change baseline in that transaction. Unpublish preserves schedule and baseline; republish does not replace the original baseline or queue duplicate initial publication work. |
| Service occurrence construction/reconciliation | The compared fields come from `teamSchedules.occurrences`, the saved, server-validated occurrence snapshot. Period generation may add applicable occurrences and the existing reconciliation protects ownership and assignments. The tracker does not independently scan service definitions, recurrence rules, or exceptions and does not propagate canonical service edits into a schedule. A time/date/identity change appears only after the authoritative saved schedule occurrence reflects it. |
| Schedule archive and permanent deletion | Archive keeps the baseline for the archived historical record. Permanent schedule deletion removes the baseline alongside the schedule. |
| Volunteer decline/acceptance and response links | Response-map changes are not responsibility changes and are ignored. A replacement acceptance that changes the saved primary holder appears as a reassignment; the invitation itself is not initial-assignment coverage. |
| Shadow/reverse-shadow and equipment data | Shadow and equipment fields are not primary volunteer responsibility and are excluded from the baseline. The primary holder is read from the canonical primary assignment field. |

Schedule writes continue to use existing ownership checks, transaction boundaries, and stale-revision protection. Undo and redo are ordinary saved mutations: returning to the baseline clears the difference, and redoing it restores the same derived difference. Since the baseline is immutable and diffs are derived, retries or repeated saves do not append duplicate change records. The summary endpoint reads the schedule and baseline in one Firestore transaction when it must initialize an older schedule. It then derives the response from the saved state; a later edit is visible on the next read.

### Important service-occurrence boundary

The model recognizes date, instant, name, service identity, and group identity changes that are present in the saved occurrence snapshots. A unique single-service lineage or unique combined-group lineage can match an occurrence whose ID changed with its date. Ambiguous lineage remains a removal plus addition. A service omitted from the saved schedule is shown as per-assignment removal with its prior service details; there is no authoritative cancellation marker in `TeamScheduleOccurrence`, so the UI does not label it “canceled.” Recurring exceptions and service cancellations are not independently inferred from a missing row. Phase 3C.2 must decide whether schedule occurrence snapshots should be synchronized from canonical services, and what explicit cancellation evidence should be retained.

## Baseline and difference model

The `teamScheduleChangeBaselines` document ID is a SHA-256 hash of the church and saved schedule IDs. Its fields are the baseline version, source (`publication` or `legacy_initialization`), timestamps/revision, schedule/team identity, published occurrence details, position labels, and at most 400 occupied primary assignment cells. The safety limit counts all schedule cells, including empty cells, before saving the baseline. It stores member/guest identity, cell and position identity, known position/guest display names, and assignment generation. It does not store email addresses, phone numbers, response maps, notes, message bodies, or provider credentials.

Assignment generation is the existing member-plus-`primaryAssignmentCreatedAt` hash. It is retained for evidence matching and identity; changing the generation alone does not create a responsibility difference. Schedule revision is metadata for refresh/display and does not create a difference by itself.

### Meaningful-change behavior matrix

| Difference | Evidence from saved schedule | Before/after and matching rule | Communication relevance in this phase |
| --- | --- | --- | --- |
| New assignment | A primary holder exists now but was absent at baseline. | Current occurrence, cell, position, holder and generation. | Potential initial assignment; the existing initial purpose remains authoritative. The panel does not authorize it. |
| Removed assignment | A baseline primary holder is absent now. | Baseline holder, cell, generation and baseline occurrence details. | Cancellation may be relevant only when prior communication evidence supports it. Absence of a receipt is not proof the person was never told. |
| Reassignment | The holder for the matched cell changed. | One coherent before/after cell entry; old and new holders retain their own generation evidence. | Potential assignment update. No separate cancellation plus new-message operation is created. |
| Position change | One removed and one added cell for the same person and matched occurrence are uniquely paired. | Before/after position; only a unique one-to-one pairing is coalesced. Ambiguous multi-cell changes stay as additions/removals. | Potential assignment update; no message is created. |
| Service occurrence moved | A changed occurrence ID has a unique single-service or same-group/same-service-membership lineage. | Same person/cell remains attached to the matched service; date/time differences are represented as service details. If lineage is ambiguous, keep removal/addition. | Potential assignment update; no move is invented across unrelated occurrences. |
| Service date/time/name or service identity changed | The saved before/after occurrence fields differ. | One service-details change per affected volunteer, with that person's assignments at the occurrence on each side. | Potential service update. Prior message content is not claimed to be available. |
| Position name changed | The holder and cell remain stable, and both baseline and current names are known and differ. | Same assignment identity plus old/current position labels. | Potential detail update. Missing/archived position records do not invent a rename. |
| Service removed from schedule | A baseline occurrence and its assigned cells have no unambiguous current occurrence. | Report per-assignment removals with before details; do not pair ambiguous occurrences. | No separate cancellation category exists because saved occurrence data has no cancellation marker. |

Internal notes, response changes, assignment-generation-only changes, updated timestamps, display order, workspace preferences, communication processing state, shadows, and unrelated schedule metadata do not create differences. Position and service labels are material because they appear in assignment communication. Location and volunteer-directed notes are not included because the current authoritative occurrence model and initial assignment message do not expose those fields as communicated details.

Adding then removing an uncommunicated assignment, restoring the same holder, repeated time edits returned to the baseline, repeated position edits, undo, and redo all resolve against the original baseline. A changed holder remains a reassignment even if a later save changes its assignment-generation timestamp again. New and removed slots that cannot be paired are kept separate.

## Communication evidence and privacy

The details endpoint checks bounded, schedule-scoped records from:

- `notificationDeliveries` for `schedule.assigned` provider acceptance and exact recipient/cell/generation/channel/purpose coverage, including grouped recipient receipts;
- `notificationIntents` for exact generation-matched ready/pending, sending, retryable, sent, failed, or uncertain initial email/SMS work;
- referenced SMS delivery attempts for `delivered` confirmation;
- active durable manual email operations and their authorized recipient slot scopes.

The API distinguishes provider acceptance from confirmed SMS delivery, queued, processing, retry pending, failed, uncertain/review, no matching initial record, and incomplete history. It does not infer acceptance from `sentAt` alone, volunteer response state, an unrelated purpose, another recipient, another channel, or an obsolete generation. Confirmation follow-ups, reminders, availability messages, and replacement invitation messages do not establish initial-assignment coverage.

Coverage is not a historical message snapshot. Existing accepted records can identify recipient, assignment generation, occurrence/cell, channel, purpose, and provider acceptance, and SMS attempts can establish a delivered callback. They do not guarantee the exact service/position text or full content the recipient saw. The details view says earlier content is unavailable when service details changed. Missing/deleted records remain “no matching initial message record” or incomplete history, never an invented historical state.

Summary reads do not query communication history. Detail reads cap delivery and intent queries at 1,001 rows and active manual email operations at 51; hitting a bound marks evidence incomplete. SMS-attempt and referenced member/position reads are batched in groups of at most 300. No contact destinations, response tokens, message bodies, or arbitrary provider IDs are returned. Referenced roster records are checked against the church before names are projected; removed people fall back to a saved guest name when available or “Former volunteer.”

## API and user interface

- `GET /api/churches/:churchId/team-schedules/:scheduleId/changes` returns state and category/affected-volunteer counts. It does not read delivery history.
- `GET /api/churches/:churchId/team-schedules/:scheduleId/changes/details` returns bounded difference details and communication evidence.
- Both require current schedule-Team edit access, validate church/team ownership, reject archived/missing entities, and do not write schedule state. First view of a historical published schedule may create its baseline once.
- The client shows a compact panel only for a saved Published schedule to an editor, only when outstanding differences exist (or a summary check fails). “Review changes” opens read-only details; there is no send, authorize, dismiss, or mark-reviewed action.
- Schedule identity, server schedule revision, and assigned-position name revision guard refreshes against stale UI responses. The dialog supports loading, error/retry, empty-after-refresh, long content, keyboard focus through the existing modal, and small-screen wrapping.

Changes are not dismissed or marked reviewed in this phase. The banner represents the current net difference from the baseline, not a permanent audit log. A new save can add, resolve, or reshape the same outstanding difference.

## Storage, lifecycle, and future integration

There is one compact baseline document per schedule that has been published or lazily initialized, up to 400 assignment cells. New publication adds it atomically to the existing publication transaction. A legacy published schedule is baselined at the exact first-read state, so rollout creates no historical notification backlog. A baseline is retained through unpublish, republish, and archive; permanent deletion removes it. Summary derives changes on demand, so edits do not create per-change documents or unbounded change history.

Firestore cost is one extra document write on first publication (or one-time legacy initialization), one schedule/baseline transaction read when a summary is requested, bounded position lookups, and history reads only when details open. The implementation has not queried or measured production schedule counts or Firestore byte usage. A schedule exceeding 400 assignment cells fails closed rather than silently truncating the baseline; the 400-cell limit matches the existing schedule-message safety limit.

For future reviewed delivery, Phase 3C.2 must consume these derived categories with a separate explicit review/approval boundary. It must revalidate current schedule revision, authorization, eligible recipient, assignment generation, channel, consent/preferences, exact purpose and coverage immediately before queuing. It must preserve provider idempotency and uncertain-send holds, avoid re-sending accepted initial coverage unless the change requires a distinct approved purpose, and never convert a summary/detail refresh into authorization. Historical message-content gaps and cancellation semantics need explicit handling. This record does not claim any such delivery exists.

## Verification record

Final local verification on 2026-12-07:

- Change-model unit tests: 11 passed.
- Focused change-summary client tests: 4 passed.
- Existing Teams publication workflow regression: 1 passed (the remaining tests in that file were filtered for this focused run).
- Full client suite: 857 suites and 10,432 tests passed.
- Full offline server suite: 1,872 tests; 1,707 passed, 165 skipped, 0 failed.
- Full Firestore emulator suite on the final code: 1,881 tests; 1,463 passed, 418 skipped, 0 failed. The skipped cases are marked emulator-incompatible by their fixtures. The run used Firebase CLI 15.13.0, JDK 21, the Firestore emulator, the isolated `demo-worshipsync` project, and loopback-only infrastructure.
- Focused Firestore integration run after the legacy-baseline `initialized` flag correction: 22 passed, 0 failed. It covers concurrent legacy baseline initialization, schedule lifecycle, access-denied and cross-tenant requests, response privacy, and the Phase 3B reconciliation/authorization regressions.
- Isolated Playwright review fixture passed at 360, 390, 768, 1024, 1280, and 1920 pixels, including representative details/evidence states, read-only requests, limited access, and keyboard/focus behavior. Screenshots are in `artifacts/schedule-change-review/`.
- Client lint, TypeScript `--noEmit`, production build, relevant server `node --check` checks, and `git diff --check` passed. Vite emitted its existing large-chunk and mixed static/dynamic import advisories; build completed successfully.

The browser fixture renders the actual panel component against a mocked API. Authenticated application verification was not performed. No production Firebase access, live email/SMS, index deployment, or production deployment was used or performed.
