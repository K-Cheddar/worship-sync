# WorshipSync Phase 3C.2: Communicated State and Schedule Change Review

**Implementation status: COMPLETE.** The communicated-state corrections and non-sending review are implemented. The final full offline server suite and full isolated Firestore emulator suite pass; the previously timing-dependent concurrency cases now use deterministic barriers. See Sections 22 and 27 for final evidence and the finding-by-finding closeout.

## 1. Phase 3C.1 findings

1. **Identity versus content:** factual changes now have a stable `changeId` and a deterministic SHA-256 `changeFingerprint` covering meaningful before/after assignment and occurrence content, including purpose, recipient, generation, service lineage, position labels, time, membership, and cancellation state. Traversal and object key order do not affect the fingerprint. A material content change invalidates review even if the stable identity remains the same.
2. **Overlapping changes:** recipient proposals are reconciled against each recipient’s current assignments and latest accepted responsibility. A reassigned volunteer does not inherit a separate time-change proposal for a slot they no longer hold; the incoming volunteer receives the existing initial-assignment purpose, while remaining affected volunteers can receive an update.
3. **Tracking limit and publication:** schedules over 400 assignment cells remain publishable. Their baseline explicitly records `trackingAvailable: false`; it is not silently truncated or represented as complete. Review fails closed with a tracking-unavailable state.
4. **Evidence interpretation:** only purpose-, recipient-, channel-, and assignment-scoped acceptance evidence can establish communicated content. Pending and uncertain work is surfaced or blocks review when it concerns the same generation. Bounded or incomplete history disables actionable preparation. Older failures and obsolete generations do not replace current accepted evidence.

## 2. Existing communication evidence audit

The publication baseline records saved schedule facts, not receipt by volunteers. Initial email uses durable schedule assignment operations and delivery ledger rows. Initial SMS uses notification intents, durable SMS attempts, and the same assignment coverage ledger. Existing provider acceptance and late-receipt reconciliation remain authoritative; SMS callbacks can separately confirm delivery. Replacement invitations use their existing intent, provider attempt, and volunteer response records. Confirmation follow-ups, reminders, automatic publication notifications, and manual schedule email continue through their existing paths.

Existing accepted coverage can prove that an assignment was addressed without proving the old message’s exact service details. The new review reads bounded, schedule-scoped evidence lazily when details are opened; it does not perform a full ledger scan during ordinary schedule navigation. No second notification service or worker was added.

## 3. Communicated-state architecture

The publication baseline remains immutable and separate from communicated state. A compact structured content snapshot is captured on existing intent/attempt records at the durable provider-dispatch boundary and projected onto the existing per-assignment delivery ledger only after provider acceptance. This keeps accepted facts beside the current coverage identity and preserves the existing acceptance and late-acceptance machinery.

The snapshot omits message bodies, raw destinations, provider payloads, and response credentials. The per-channel ledger projection is the efficient current communicated-state view; accepted receipts and existing intents remain the supporting evidence. There is no new database service, permanent full-message archive, history worker, or production backfill.

## 4. Acceptance and late acceptance

Reviewed or prepared content does not advance communicated state. SMS content is stored with the provider attempt immediately before the provider call; email content is attached to its existing dispatch claim. The exact snapshot travels with that attempt through normal acceptance and late-acceptance reconciliation, so a late receipt records the content actually dispatched even if the schedule has changed since then.

Provider acceptance means the provider accepted the request; it does not mean inbox delivery. SMS delivery confirmation is separately represented when the provider callback supports it. A normal assignment response is not used as proof of a particular email or SMS. An accepted replacement invitation is treated specially only when its own sent intent and accepted invitation response establish that the specific invitation was acted on.

## 5. Forward-looking content evidence

Snapshots version and fingerprint the recipient, channel, purpose, template, message, and normalized assignment rows. Assignment facts include assignment generation, occurrence and logical occurrence, service identity and combined service membership, service name/date/time, group, cancellation state, cell and position identity/name, and status. Rows are canonically sorted. A separate content fingerprint is derived for each assignment coverage row so one accepted multi-assignment message does not cover another volunteer or assignment.

Initial email and SMS retain their existing audiences, triggers, settings, consent checks, retry policies, and budgets. The added metadata does not cause another dispatch.

## 6. Historical evidence and compatibility

The review distinguishes exact accepted content, accepted assignment coverage with unknown historical content, no matching evidence, queued work, uncertain/review-required work, and incomplete history. It never reconstructs an old time or position from today’s schedule. Missing receipts are not proof that no message was sent, and historical coverage is not treated as uncovered just because its content snapshot predates this phase.

Legacy published schedules receive a one-time `legacy_initialization` baseline from their current saved schedule when the review is first opened. This avoids inventing a rollout backlog. There is no production migration or backfill. If record bounds are exceeded or required attempt evidence is unavailable, the system reports incomplete history and does not prepare an actionable review.

## 7. Outstanding communication reconciliation

The factual publication diff remains available independently from recipient proposals. Actionable reconciliation compares that baseline with the current saved assignments, exact accepted content by channel, legacy coverage, pending/uncertain operations, replacement invitations, and current assignment generations. A current assignment already matching an accepted responsibility is shown as addressed. Unresolved communication for an applicable assignment is shown as queued or uncertain; incomplete evidence disables preparation.

The model handles add/remove before contact without a proposal, a communicated new assignment removed later, a changed time included in a later initial message, a communicated intermediate change followed by reversion, partial coverage across a volunteer’s assignments, and channel-specific accepted content. It does not treat a schedule-wide revision timestamp as the content fingerprint.

## 8. Net-zero changes and assignment generations

Generation-only changes remain non-material in the publication diff. Generation remains part of initial delivery and coverage identity; accepted coverage is never copied to a new generation. For review only, an exact previously communicated responsibility can establish that the same person already knows an unchanged responsibility even after remove-and-restore created a new generation. A different volunteer or materially changed responsibility is reconciled separately. Initial notification eligibility is not weakened or rewritten to make review simpler.

## 9. Recipient-specific proposals

Proposals are grouped by volunteer instead of converting every factual change into a separate message. Newly applicable assignments use the existing `schedule_initial_notification` purpose. Material changes to a previously communicated responsibility use an assignment update; removal of a previously communicated responsibility uses an assignment removal. Proposals include factual change IDs and content fingerprints for future durable delivery. Where the earlier content is unknown, the preview gives current information without asserting an invented before value.

## 10. Service occurrence and cancellation support

Occurrence comparisons use stable logical identity or an unambiguous service/group lineage match and preserve combined-service membership. Ambiguous moves are not guessed. Saved occurrence service name, date, time, service identity, group, and explicit cancellation state participate in factual comparison. A missing occurrence alone is not interpreted as a cancellation.

There is no dedicated service-cancellation message proposal or delivery in this phase. Cancellation is available as factual review context; Phase 3C.3 must define any cancellation-specific wording and authorization. Recurring service-definition edits that do not change a saved schedule do not propagate into that saved schedule through this work.

## 11. Replacement invitation interaction

An accepted replacement invitation can establish the exact invited responsibility as communicated when the existing sent intent includes the dispatch snapshot and the volunteer accepted that invitation. This can prevent a redundant change proposal. It does not manufacture initial schedule delivery coverage or transfer coverage to another generation. Legacy invitations without content metadata remain coverage-only evidence.

## 12. Eligibility and historical recipient authorization

The review API rechecks the current schedule notification-edit permission and tenant/team/schedule ownership. Audience evaluation is batched and bounded to 200 proposals for a prepared review. It checks current roster and team membership, inactive/archived status, linked account and membership status, schedule notification preferences, channel configuration, and channel-specific recipient eligibility.

Email requires a reachable valid address and configured email delivery; email guests can be considered through the schedule’s current guest record. SMS is limited to roster volunteers and requires church SMS readiness, a valid mobile number, current consent, and no opt-out. Reasons are shown for excluded channels. Destination values are represented by keyed fingerprints; raw email and phone values are not returned in the review contract. A historical assignment does not grant access to a former volunteer’s contact details.

## 13. Pending and accepted communication

Accepted coverage is filtered by recipient, purpose, channel, occurrence/cell, and generation wherever those records provide it. Exact communicated state is channel-specific; a current accepted email can address a change without automatically requiring a duplicate SMS. Pending intent and ledger states are classified as queued/processing/retry-pending or uncertain/review-required. An uncertain operation for the same applicable generation blocks another prepared proposal; a pending or uncertain operation tied only to an obsolete generation does not block the current holder.

The review keeps accepted channel history visible as addressed context and never promotes a prepared intent to accepted state. Accepted content is not overwritten by a later schedule reconstruction.

## 14. Leader-facing review experience

The published, persisted schedule workspace now has a “Schedule updates” review panel. It preserves the factual change summary, opens detailed recipient-specific proposals, and distinguishes addressed items, eligible proposals, exclusions, queued work, uncertain outcomes, incomplete history, and tracking-unavailable schedules. It provides selection, refresh/retry, channel choice, and a prepared-review state. No comprehensive scheduling workspace redesign was made.

## 15. Recipient and channel selection

Leaders can select a subset of eligible volunteers and choose one channel for that prepared review. Email and SMS availability and exclusion reasons are shown separately. Existing selections are constrained by the currently loaded proposal set; newly appearing recipients are not silently added. Server-side preparation revalidates the selected IDs and rejects any recipient who is no longer eligible for the chosen channel.

## 16. Email and SMS previews

Both channels render from the same structured message model. Email shows a subject and body; SMS shows its body and existing segment measurement. Initial assignment, update, and removal wording is recipient-specific. Unknown historical details are described generically or omitted; the preview does not fabricate a before value. Placeholder schedule and personal-response links are used instead of generating live volunteer credentials during review.

## 17. Review contract and freshness

The review prepare endpoint accepts only an exact selected recipient list, one channel, and the current review-context fingerprint. It recomputes schedule facts, bounded communication evidence, recipient eligibility, destinations, and previews before creating a short-lived HMAC token. The token binds church, team, schedule, actor, channel, selected recipients, item scopes, current generations, communicated-state fingerprint, destination and eligibility fingerprints, template/content fingerprint, and expiry. It expires after five minutes.

Changed schedule content, communication evidence, permissions, channel eligibility, destination, selection scope, or expired review prevents reuse. Stale requests return a refresh-required error. Client request sequencing invalidates in-flight prepare results after channel/selection changes, refresh, schedule changes, or modal close so older responses cannot overwrite current review state.

## 18. Response links and volunteer response

The prepared preview uses non-live placeholders for the schedule and any personal confirm/decline links. Existing assignment-response and secure personal-access flows remain authoritative for actual response credentials. Phase 3C.3 must generate and bind response links to the exact authorized message at delivery time, then preserve current response expiry and assignment-generation checks. A response alone does not establish general delivery of a message; the accepted replacement invitation case remains tied to its invitation record and response.

## 19. API, schema, and indexes

The existing `GET /api/churches/:churchId/team-schedules/:scheduleId/changes` summary and `/changes/details` read paths now expose factual details and reconciled recipient context. The new `POST /api/churches/:churchId/team-schedules/:scheduleId/changes/review` prepares a non-sending review. Client API methods and types were added for proposals, channel eligibility, addressed/blocked state, previews, and prepared review.

Structured content metadata is stored on the existing schedule notification intent/attempt and assignment delivery records, including per-channel communicated content and content fingerprints. The baseline uses the existing team schedule change baseline collection. No new collection or Firestore index was required; existing schedule-scoped query indexes are reused.

## 20. Performance and storage impact

Ordinary summary loading computes the bounded baseline diff and does not query notification history. Detailed reconciliation is lazy and caps delivery and intent query results at 1,000 rows, replacement invitations at 100, active email actions at 50, SMS attempts at 1,000, review recipients at 200, and tracked assignment cells at 400. SMS attempt and roster/eligibility reads use batched reads (up to 300 documents per Firestore batch). Exceeding a history bound makes review unavailable rather than assuming the omitted records do not exist.

The additional accepted-delivery writes are compact structured content metadata on existing records; no full body or new unbounded message archive is written. One immutable baseline is stored per published schedule. Storage and latency were not measured against production data; the estimates are architectural, and all verification used local/offline or isolated emulator infrastructure.

## 21. Permissions and privacy verification

Read and prepare handlers use the existing schedule notification-edit permission and validate schedule, team, church, and roster ownership. Roster/account records are fetched by ID in bounded batches and accepted only when church ownership matches. Guest data comes from the schedule record. Former or missing people receive a safe fallback label. The review response omits raw contact information, provider payloads, credentials, and volunteer response tokens; private destination fingerprints are keyed.

The Firestore integration coverage includes unauthorized and cross-tenant review cases. No production Firestore was accessed.

## 22. Tests and browser verification

- Final offline server suite: **1,897 tests; 1,732 passed, 165 skipped, 0 failed**.
- Focused communicated-state and reconciliation unit tests: **33/33 passed**. Focused SMS intent and rendering tests: **128 passed, 16 skipped, 0 failed**. The targeted client schedule summary panel suite passed **10/10 tests**; it covers proposal and blocked states when the factual difference count is zero.
- Targeted Firestore verification passed for both concurrency cases (**12/12 tests**) and for partial automatic email capture, late acceptance, and immutable historical content (**1/1 targeted integration test**). The same email integration and both concurrency cases also passed in the final full run.
- Final isolated Firestore emulator suite: **1,906 tests; 1,488 passed, 418 skipped, 0 failed** (625.865 s). Both formerly failing concurrency assertions passed with their deterministic barriers.
- The previous full client suite remains applicable: **857 suites and 10,437 tests passed, 0 failed**. Client runtime code, API contracts, and rendered behavior did not change; this closeout adds a focused test only. The earlier client type-check, lint, production build, and browser fixture are also reused for the same reason.
- Relevant Node syntax checks and `git diff --check`: **passed**.
- Browser fixture previously passed with 17 requests at 360, 390, 768, 1024, 1280, and 1920 px. It exercised selection, channel previews, stale refresh, exclusions, queued/addressed states, keyboard focus, limited access, recovery, and no-dispatch preparation. It remains applicable because no rendered client code changed. This is fixture verification, not authenticated application verification.

The emulator used the guarded local runner, loopback Firestore, isolated `demo-worshipsync` project, Firebase CLI 15.13.0, and JDK 21. No real provider messages, remote Firestore, production credentials, or deployment were used.

## 23. Existing behavior intentionally preserved

No change notification is dispatched by this phase. Existing initial schedule email/SMS paths, automatic notification settings, audiences, delivery budgets, durable manual operations, idempotency, leases, retry and uncertain-send safeguards, late acceptance, opt-out and consent enforcement, guest and training-role rules, replacement invitation behavior, confirmation/reminder work, publication behavior, schedule conflicts, undo/redo, and scoped permissions remain on their existing paths. Publication baselines are not reset after a communication is accepted.

## 24. Known limitations and release prerequisites

Actual assignment update, removal, service update, and service cancellation messages are not implemented. The preview intentionally contains non-live response-link placeholders. Historical accepted coverage may not reveal exact previous content. Service cancellation is factual context only, not a dedicated proposal type. Tracking and evidence are bounded and fail closed. No production rollout, backfill, or live messaging validation occurred.

## 25. Phase 3C.3 dependencies

Phase 3C.3 can reuse the proposal kinds, purpose mapping, stable change IDs/content fingerprints, structured content snapshots, assignment coverage identities, recipient eligibility checks, and exact HMAC review scope. It must add durable authorization/processing and delivery using the existing notification infrastructure; bind dispatch to the fresh scope and current permissions/eligibility; implement idempotent provider calls, budgets, accepted and late-accepted projection, callbacks, and recovery; and create real response links at dispatch. It must explicitly define cancellation language and delivery, maintain the no-backfill policy, and pass the required full emulator gate. This implementation did not begin Phase 3C.3.

## 26. Phase 3C.2 completion decision

The communicated-state model, forward-looking evidence capture, bounded reconciliation, recipient-specific review, eligibility, previews, and exact non-sending review contract are implemented. The experience does not claim schedule change sending is functional. **Phase 3C.2 is COMPLETE and ready to advance to Phase 3C.3.** The final offline server and required full Firestore emulator gates are green; no actual schedule-change delivery was added.

## 27. Phase 3C.2 closeout findings

1. **Automatic publication email content capture — confirmed and corrected.** The automatic path persisted a message fingerprint but not the structured snapshot. It now records the claimed assignment slots used to build the rendered email before provider dispatch. Acceptance and late acceptance project that snapshot to the existing coverage ledger. The Firestore integration verifies partial coverage, actual rendered service details, dispatch metadata, late acceptance, and that later schedule edits leave historical content unchanged. The manual initial email path already captured the exact claimed slots used for its render; its provider fingerprint and coverage projection use the same existing acceptance path.
2. **Dispatch ordering — confirmed and corrected.** Coverage projection omitted dispatch metadata, allowing downstream logic to order by acceptance time. Per-assignment projection now preserves dispatch authorization and dispatch times, while content identity hashes only stable message and assignment content. Distinct content advances only when both records have reliable dispatch times and the incoming dispatch is strictly later. Missing or equal times do not invent an order. Receipts remain recorded; repeated callbacks do not change the content fingerprint. Regression tests cover late older assignments following accepted removals on both email and SMS.
3. **Occurrence matching — confirmed and corrected.** Volunteer-wide aliases could associate separate recurring services. Matching now requires the same logical or raw occurrence, cell, and assignment generation; position-change folding is limited to a fact-supported move within one unambiguous occurrence. The James three-Sabbath regression independently reconciles the removed first assignment, changed second service, and unchanged third assignment. Scoped pending and accepted evidence, distinct positions, combined-service lineage, and ambiguous-move behavior remain covered by focused tests.
4. **Coverage fallback and precedence — confirmed and corrected.** The former legacy fallback could create a proposal after the authoritative pass had already addressed or blocked the assignment. Legacy coverage now participates in per-assignment reconciliation. Exact accepted current content wins over stale retries and legacy coverage; applicable pending or uncertain work blocks when no exact accepted current content resolves it. Channel identity and generations remain scoped, and successful accepted retries supersede obsolete failures. Conflicting accepted content without reliable dispatch order becomes scoped uncertainty.
5. **Historical removals — confirmed and corrected.** Removal review depended too heavily on structured accepted content and could miss former responsibilities. Exact legacy coverage can now produce a generic removal proposal without fabricated previous details; applicable pending or uncertain delivery blocks that proposal. A factual removal with no accepted, legacy, or pending evidence creates no cancellation work. Accepted removal evidence suppresses older assignment evidence across channels. UI regression coverage keeps proposals and blocked outcomes visible when the factual difference count is zero.
6. **Previously failing Firestore concurrency assertions — test races confirmed; production defect not reproduced.** The first assertion relied on `Promise.all` plus a 100 ms provider delay to imply an overlap. It now holds the first processor at the provider callback, starts the second run while the lease is demonstrably held, and releases the first only after confirming the second is skipped. The configuration test previously started two revision-zero transactions without coordination; a barrier now proves both calls reach the transaction boundary before either starts, and retains the one-success/one-revision-conflict assertion. Both cases pass in the full emulator suite. The two original failing-run logs were not retained; the earlier report records their observed assertions and values, and no exact stack trace was available to inspect.

Automatic and manual email snapshots are built from the claimed assignment rows used to render their provider messages. Initial SMS stores structured assignment details on the inline assignment-text branch; the personal-link-only branch remains accepted coverage with unknown historical content. Replacement invitations retain their dispatch-time schedule/position validation and fingerprint of the actual provider message. No audience, trigger, budget, idempotency, consent, authorization, or provider behavior was changed. The emulator was local and isolated; no production service or live provider was used.
