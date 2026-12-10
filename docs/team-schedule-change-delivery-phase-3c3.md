# Phase 3C.3: Durable schedule change notification delivery

## Status

**Implementation status: COMPLETE for Phase 3C.3, including the final reservation corrections.** Authorized leaders can review an exact published-schedule change scope, explicitly confirm one channel, leave the page, and recover operation progress while the existing email or SMS infrastructure processes the work. Provider acceptance updates the applicable communicated state; review and queueing do not. The final client suite, Firestore emulator suite, browser interaction check, and static gates pass. Production rollout still requires the normal reviewed Firestore index deployment and operational configuration checks.

Work continued on `in-progress-3` from commit `8438cff917d9fe6adb7793ec355896fc01d00f32`.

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

- `npm.cmd run test:server`: 1,753 passed, 165 skipped, 0 failed (1,918 total).
- `npm.cmd run test:server:emulator` with the isolated loopback `demo-worshipsync` Firestore emulator: final run 1,509 passed, 418 skipped, 0 failed (1,927 total). This includes the durable multi-recipient email/SMS integration and the new automatic-publication reservation integration with isolated fake providers. The first full run had one transient failure in the unrelated `churchMessagingAdmin.firestore.test.js` concurrency test; that test passed 1/1 in isolation and the full rerun passed.
- `npm.cmd test --prefix client`: 857 suites passed; 10,439 tests passed, 0 failed. The accountless URL test `opens the unified My Schedule from the accountless availability URL` passed in the final full suite.
- `npm.cmd run test:e2e:schedule-change-review --prefix client`: passed at 360, 390, 768, 1024, 1280, and 1920px. Recipient selection, channel-specific previews, stale refresh, exclusions, pending/addressed states, keyboard focus, limited access, and no-dispatch preparation were verified.
- `npm.cmd run lint:check --prefix client` and `npm.cmd run type-check --prefix client`: passed.
- `npm.cmd run build --prefix client`: passed. Vite reported the existing mixed dynamic/static import and large-chunk advisories.
- `node --check` on all changed server JavaScript modules, JSON parsing of `firestore.indexes.json`, `package.json`, and `client/package.json`, and `git diff --check`: passed. Git reported only line-ending normalization warnings.

## Closeout review and findings

The five independent delivery findings were confirmed and corrected:

1. **Multi-recipient revalidation — confirmed.** Execution revalidation reconstructed every recipient from the signed review, so an earlier acceptance could make a later recipient fail. Execution now reconstructs only that recipient's immutable approved scope; confirmation still validates the complete selected audience. The 13-recipient email integration sends 12 within the shared live-run budget, resumes the queued recipient on a later invocation, and never repeats accepted messages. Three SMS recipients are delivered independently. The integration also covers a recipient becoming ineligible, another operation addressing a proposal, schedule changes isolated to one recipient, partial success and recovery.
2. **Overlapping authorization — confirmed.** The former active-operation query was outside the creation transaction and did not coordinate channels. Shared reservations in the existing `notificationDeliveries` collection now bind church, schedule, member, logical occurrence, cell, and assignment generation. Authorization claims exact scope before writing an operation; final email and SMS provider gates check and advance the same reservation. Different review tokens confirmed behind an explicit barrier result in one durable authorization and one conflict. A separate two-caller barrier verifies concurrent cross-channel claims; nonoverlapping claims proceed. Same-token confirmation and lost-response recovery return the existing operation. Accepted reservations permit a later freshly reviewed update; unresolved provider evidence remains locked.
3. **Revalidation outcomes — confirmed.** Errors were formerly collapsed into ineligibility. Email and SMS now preserve `eligible`, `already_addressed`, confirmed ineligibility, permission denial, stale review, retryable failure, and uncertain delivery as separate outcomes. Temporary errors retain authorized work for bounded retry; confirmed denial/ineligibility suppresses only that recipient; stale content remains review-required; already-addressed work closes without another provider call. Uncertain provider evidence is never retried with a new idempotency key. The durable emulator integration injects a one-shot Firestore `UNAVAILABLE` schedule read, verifies the result stays retryable, and verifies the same authorized recipient succeeds on the next read. Existing cases cover contact changes, permission checks, suppression, provider acceptance and uncertainty recovery.
4. **Repeated audience reconciliation — confirmed for change-email execution.** The processor previously rebuilt schedule history and audience state for each recipient. It now prepares shared schedule/evidence/audience context once per processor invocation, uses it for per-recipient approved-scope checks, and performs a fresh targeted check at the provider boundary. Reservation outcome settlement is grouped by state and chunked to 100 rows; current authorized scopes already contain assignment generations, so settlement avoids one schedule read per recipient. SMS performs recipient-specific current consent, contact and source checks during batch preparation and again before dispatch; it does not rebuild the full selected audience for each intent. Those target-specific checks remain necessary to fail closed.
5. **Retry scheduling — confirmed.** Queued recipients now receive the ordinary 30-second processing cadence even when another recipient has a later retry deadline. When all remaining work is delayed, the action uses the earliest retry or lease expiry. The 12-recipient live-run budget remains enforced, terminal outcomes stay terminal, and the integration covers a 13-recipient operation across two invocations plus mixed queued, retryable, accepted and review-required states.

The public portal finding is **partially confirmed, then not reproducible in final verification**. The test was observed once in a focused run and in the prior full client gate, where startup remained on loading before `/schedule`. The test and `PublicApp` are identical to the base commit. With no portal code or test change, repeated focused runs and the final 10,439-test client suite passed. A temporary logging-only probe changed timing and exposed the expected `/session`, availability-summary and `/schedule` requests; that instrumentation was removed. The exact trigger was not isolated, so this is recorded as a test-environment initialization timing flake rather than a production code correction.

The initial Phase 3C.3 review covered transactional creation/recovery, initial and change email/SMS provider gates, pending/uncertain reservation ownership, assignment generations, exact response-link scope, callback acceptance, recipient suppression, retry state, rendered provider messages, and storage bounds. For this reservation correction, I also used the repository code-review skill and manually traced the changed reservation, automatic publication email, and schedule-change recovery paths. No repeated Greptile review was used.

## Final reservation corrections

The targeted follow-up review found two remaining gaps:

1. **Automatic publication email omitted the shared reservation fence.** The dispatch confirmation call did not receive reservation rows, so automatic email could send over a manual schedule-change email or SMS authorization. Automatic email now prepares the exact uncovered assignment rows under its live action claim before claiming the email intent, checks those rows again at provider authorization, and settles only rows it still owns on acceptance, suppression, definitive or retryable failure, and uncertain outcomes. A reservation conflict leaves that email intent ready, allowing nonoverlapping recipients to proceed. Expired in-flight leases move the matching owned reservation to `unknown`; a late provider receipt records assignment coverage while preserving any newer reservation owner.
2. **Recovery wrote an earlier state across completed or in-flight work.** Recovery previously reclaimed the operation's full scope and wrote `authorized` over every reservation. The lifecycle now enforces these transitions: `preparing → authorized | sending | failed | suppressed | unknown | review_required | released`; `queued → authorized | sending | failed | suppressed | released`; `authorized → sending | accepted | failed | suppressed | retryable_failure | unknown | review_required`; `sending → accepted | failed | suppressed | retryable_failure | unknown | review_required`; `retryable_failure → sending | accepted | failed | suppressed | unknown | review_required`; `unknown` and `review_required → accepted` only; `failed` and `suppressed → sending` only; `released → preparing | sending`; and `accepted` has no same-owner outgoing transition. Cross-owner handoffs are separately fenced: `failed`, `suppressed`, and `released` can be prepared by a new operation; an expired `preparing` reservation can move only after its former action is inactive; and only a freshly reviewed schedule-change operation can acquire an accepted responsibility at `preparing`. Unknown, review-required, sending, and active reservations stay protected. The accepted timestamp and authoritative receipt/content evidence remain intact during a reviewed handoff. Recovery includes only queued or retryable work owned by the operation, and settlement, cleanup, dispatch confirmation, and late acceptance all recheck ownership and allowed transitions transactionally.

Focused regression coverage verifies cross-channel automatic publication overlap plus a nonoverlapping send, partial and repeated recovery, preservation of accepted/uncertain/active states, concurrent confirmation ownership, uncertain lease recovery, committed and foreign-owner cleanup protection, accepted evidence during a freshly reviewed handoff, and late acceptance after a newer reservation owner takes over. Offline focused reservation and publication tests pass 26/26; final full-suite counts are recorded in Verification above.

The previously completed client suite (857 suites, 10,439 tests), six-width browser check, client lint/type-check, and production build are reused because this correction changes only server code, server tests, and this implementation record; client source, dependencies, API contracts, and rendered behavior are unchanged. No production environment was accessed, no live message was sent, and no index or application deployment was performed. Production rollout still needs the reviewed Firestore index deployment, operational configuration/provider readiness checks, and standard release approval.

## Cost and storage bounds

The measurements below separate integration observations from architectural estimates. They describe logical preparation and revalidation work, not raw Firestore RPC totals.

| Selected recipients | Minimum email invocations at 12 recipients per live run | Estimated shared audience preparations | Estimated targeted final checks |
| ---: | ---: | ---: | ---: |
| 12 | 1 | 1 | Up to 12 |
| 50 | 5 | 5 | Up to 50 |
| 100 | 9 | 9 | Up to 100 |
| 200 (supported cap) | 17 | 17 | Up to 200 |

Each invocation performs one shared preparation plus at most 12 targeted final checks, instead of rebuilding the entire selected audience for every recipient. The emulator integration logged 12 processed recipients, 12 recipient revalidations, and 12 intent-outcome reads in a 12-recipient run; the 13-recipient recovery scenario delivered its remaining recipient on the next invocation. SMS checks remain linear in recipients because each recipient needs an independent current phone, consent, and scope check.

The selected-recipient cap remains 200. A synthetic 200-recipient, one-assignment-per-recipient profile measured a 456,855-byte signed review token, 640,321-byte action document including scopes/outcomes/token, a 56,544-byte SMS batch, and a 457,890-byte representative SMS intent. These are synthetic profile measurements, not a worst-case scope benchmark. A 700 KiB UTF-8 JSON budget now guards the action, SMS batch, and intent documents, leaving 324 KiB below Firestore's 1 MiB document ceiling; an oversized review fails before authorization or dispatch. No recipient cap was increased.

No production Firestore, real provider, production credential, backfill, deployed index, production deployment, or production-readiness verification was used or performed.

## Release note

Updated the existing unreleased **Review published schedule changes** product note to cover explicit sending and follow-up progress. No duplicate release fragment was added.

## Completion decision

Phase 3C.3 implementation and required isolated verification are **COMPLETE**. The overall Phase 3C delivery implementation is complete; production rollout remains pending the normal reviewed Firestore index deployment, configuration/provider readiness review, and standard release approval. No production Firestore, real provider, production credential, backfill, index deployment, or production deployment was used or performed during this closeout.
