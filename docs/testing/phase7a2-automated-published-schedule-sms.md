# Phase 7A.2: Automated published schedule SMS

**Target branch:** `in-progress-3`

**Phase 7A.2 verdict:** Implementation and focused Phase 7A.2 verification are complete. The full server suite is not green: 1,799 passed, 10 failed, and 2 skipped across 1,811 tests. The failures were isolated to existing volunteer availability and public My Schedule tests in untouched files; they are listed below.

**Phase 7A.3 development readiness:** Ready for separate, scoped development. No Phase 7A.3 behavior was implemented here.

**Production activation readiness:** Not established.

## Before and after behavior

Before Phase 7A.2, a leader could publish a schedule and an explicitly enabled, gated email notification could be created. Grouped SMS was a manual operation; automatic SMS was disabled for every purpose.

After Phase 7A.2, an authorized leader publication can create durable initial SMS work when the effective channel includes SMS and a church administrator separately authorized automatic SMS. The server gate defaults off. SMS-only does not require email activation; Both runs independently gated email and SMS paths. Only new publications are eligible, so enabling or changing a channel does not backfill earlier publications. Dry run is read-only, execute persists an intent without a provider call, and live dispatch uses existing SMS attempts and callback reconciliation after current authorization, schedule, member, phone, consent, preference, messaging, and claim checks.

Behavior intentionally unchanged: publication remains manual; legacy email-only and disabled settings retain their effective behavior; manual SMS and email remain available; assignment confirmation, availability, follow-up, upcoming reminder, and replacement SMS remain disabled; uncertain SMS outcomes are not retried automatically; no scheduler or production activation is added.

## Existing infrastructure reused

- The manual published-schedule transition and durable `teamSchedulingActions` lifecycle.
- `scheduleInitialSms.js` recipient grouping, stable schedule/member identity, concise message builder, and compact personal Volunteer Portal response link.
- Existing `notificationIntents`, `smsDeliveryAttempts`, church-specific consent/opt-out, Twilio configuration and readiness, provider callbacks, delivery reconciliation, history, manual review, and uncertainty handling.
- Existing Scheduling Automation and Schedule Messages interfaces. No new worker, provider integration, messaging dashboard, or notification system was added.

## Settings and activation

Church settings expose Off, Email, SMS, and Both, separate from the existing church automation master and email delivery activation. Automatic SMS authorization is an independent, revisioned church-admin setting with the authorizing administrator, authorization/activation time, revision, and audit history. The SMS server gate is `SCHEDULING_AUTOMATION_SMS_ENABLED`; it defaults off and is independent of the existing email gate. Team settings inherit or select an explicit channel override; they cannot bypass the church SMS authorization, master switch, messaging readiness, or server gate.

Legacy `automaticPublishedScheduleNotificationsEnabled=true` resolves to Email. Legacy disabled or missing values resolve to Off. SMS authorization defaults false. Global SMS authorization does not select a channel for any purpose.

Publication records its effective channel and authorization snapshot. A publication made before activation does not receive later SMS. Repeated publication requests reuse the same durable action. An unselected channel is neutral; selected email and SMS retain separate completion, failure, and review state. An outcome on one channel cannot stop pending work on the other. Accepted email and SMS evidence remains visible. SMS-only publication does not depend on automatic email being enabled.

## Recipients, grouping, and privacy

Only current, upcoming primary schedule assignments are considered. Current assignment ownership, active roster/team membership, church-specific SMS consent and opt-out, current valid mobile, messaging readiness, and applicable account notification preference are rechecked before dispatch. Accountless volunteers remain eligible when roster and consent requirements pass. Past/invalid occurrences, removed or reassigned slots, inactive/archived members, ineligible guests/shadows, missing/invalid mobiles, missing consent, opted-out numbers, disabled applicable preferences, and ambiguous shared active-roster numbers are excluded with scoped counts and safe reasons.

One grouped initial SMS is prepared per volunteer and schedule. The existing stable manual schedule/member intent identity is shared, so an accepted or uncertain manual or automatic attempt blocks a duplicate in the other path. Email-only preferences do not mute SMS; a genuine all-channel assignment-notification opt-out is respected. The message contains the church identity, schedule period when available, STOP language, and only that volunteer's secure personal portal link; it does not list assignments. Private links, full phone numbers, and provider credentials are not exposed in history or logs.

## Action lifecycle, limits, and recovery

Each selected channel has independent persisted progress. For Both, accepted email is retained while SMS continues across processor runs. A terminal review outcome for one channel stays visible but does not prematurely complete the action while the other selected channel has pending work. Once all selected channels are terminal, the top-level action is complete or review-required as appropriate. A disabled channel does not contribute a skip or failure to the combined result.

The operation caps one schedule at 400 upcoming assignment slots and 200 recipient identities. These are audience bounds, not provider-run bounds. Each live processor invocation shares one SMS budget across all automatic published-schedule actions: at most 10 recipient requests and at most 30 estimated segments (each message is capped at three segments). Budget exhaustion leaves durable pending work for a later invocation without duplicating accepted recipients. Manual SMS dispatch behavior is unchanged.

The provider governor uses the configured segment-rate pacing and caps concurrency at two requests. Its governor is shared by overlapping operations created from the same notification-handler instance in one Node process. Each overlapping processor invocation has its own ten-recipient/thirty-segment budget, so concurrent invocations can increase aggregate work beyond one run's budget while still sharing the in-process provider governor. Separate Node processes or service replicas do not share that governor; aggregate concurrency and rate can scale with the number of replicas. No distributed limiter or new worker was added.

Automatic SMS retries only known retryable outcomes, with at most three recipient attempts in a six-hour window and exponential delay starting at 30 seconds, capped at 15 minutes. Definitive permanent rejections, exhausted retries, uncertain provider acceptance, and expired/interrupted attempts that lack evidence of never-started dispatch are held for operator review. Uncertain outcomes are never automatically resent. Budget deferral is tracked separately and does not consume a send attempt. Temporarily unavailable configuration receives bounded processor backoff; obsolete publication or authorization is stopped instead of left as endless pending work. Late provider callbacks reconcile the original attempt and preserve delivery evidence. Review state remains counted even if the recipient later becomes ineligible.

SMS counters distinguish current pending work from cumulative outcomes: eligible/excluded/prepared recipients; current `smsPendingCount` (`smsQueuedCount` is its compatibility alias); current estimated pending `smsSegmentCount`; cumulative provider-accepted `smsAcceptedCount` and `smsAcceptedSegmentCount`; callback-confirmed `smsDeliveredCount`; retryable failures; uncertainty; and review-required recipients. Preparation does not add pending recipients a second time after applying the dispatch budget. The Schedule Messages panel labels pending estimated segments separately from cumulative accepted segments.

## Firestore reads and indexes

Recipient preparation reads only assigned members and positions and caches safe member, position, team, and phone-uniqueness lookups within one processor run. Fresh transactional authorization is still checked before each provider dispatch. Conservative shared-phone exclusion uses the church contact index when its coverage audit is complete; legacy coverage still requires a conservative roster-wide fallback until indexed contact coverage is audited or backfilled. This phase does not perform a broad roster schema migration.

Measured in the Firestore emulator for three assigned recipients with 40 unrelated roster members: one schedule required 14 direct point reads plus six contact-index reads/checks (20 total); a second schedule in the same run added 7 direct reads and reused those index checks (27 total for both schedules); a fresh processor run used 20 total reads again. The 40 unrelated members did not add target-recipient reads. The separate Phase 5A email integration measured 21 targeted roster reads for 10 assigned members (limit 30). These are representative fixture measurements, not a universal count for all audience sizes.

No new composite index is required. Existing due-action discovery and notification-history indexes are reused; `firestore.indexes.json` is unchanged. Index deployment remains outside this work.

## Verification

All Firestore-dependent checks below used `scripts/run-firestore-emulator-tests.ps1` with the `demo-worshipsync` local Firestore emulator and controlled test providers. Required Phase 7A scenarios executed with no skips. No test made a production SMS-provider call.

- Changed JavaScript syntax checks: passed. `git diff --check`: passed; Git reported only LF-to-CRLF conversion notices.
- Schedule Messages component tests: 8 passed, including the updated pending/accepted segment wording.
- Client `npm.cmd run type-check`: passed.
- Client `npm.cmd run lint:check`: passed.
- Client `npm.cmd run build`: passed. Vite reported existing large-chunk and mixed static/dynamic import warnings.
- Final retained Firestore regression matrix: 277 passed, 0 failed, 0 skipped across notification intents, SMS reliability and consent, invite SMS consent, initial SMS, automation policy and processor, schedule email, availability email, cycles, preferences, combined channels, recipient reads, and the new multi-schedule budget scenario.
- Multi-schedule SMS emulator scenario: two schedules with 13 distinct eligible recipients each were processed in three invocations. Aggregate provider requests were 10, 10, and 6 (never over 10 per run); all messages were one segment, so aggregate estimated segments were 10, 10, and 6 (never over 30 per run). All 26 recipients were accepted exactly once; each schedule retained 13 cumulative accepts.
- Combined-channel emulator scenarios: SMS-only remained pending while eligible recipients remained; Both preserved accepted email while SMS continued; a terminal email review remained visible until SMS work completed.
- Recipient-read and preference emulator scenario: confirmed the read measurements above, accountless eligibility, email-only preference compatibility, all-channel preference exclusion, and shared-phone uniqueness checks.
- Phase 5A schedule-email regression in the retained matrix: passed, including repeated dispatch and recovery; the measured roster-read result was 21 for 10 assigned members.
- Phase 6B replacement invitation tests through the emulator runner: 7 passed, 0 failed, 0 skipped. Replacement SMS and authorization reconciliation tests also passed in the retained matrix.
- Required full server command, `powershell -ExecutionPolicy Bypass -File scripts/run-firestore-emulator-tests.ps1 -TestCommand "npm.cmd run test:server"`: 1,799 passed, 10 failed, 2 skipped (1,811 tests across 134 server files). One diagnostic rerun after isolating failures reproduced the same summary.

The ten full-suite failures were confined to untouched availability/volunteer tests: one in `teamIntakeRecipientConcurrency.test.js`, five in `teamIntakeTransactionDigest.test.js`, two in `teamsApi.test.js`, one in `volunteerBrowser.firestore.test.js`, and one in `volunteerOperations.firestore.test.js`. They assert legacy omitted-answer, service-date revision, or 2099 My Schedule count behavior (expected 200/one answer; received 400/409/zero). A focused rerun of the four non-Teams API files reproduced their eight failures with 32 passes and no skips; `teamsApi.test.js` reproduced its two failures alone (354 pass, 2 fail, 1 skip). The tests and availability paths were not changed in Phase 7A.2. No unrelated cleanup was made.

## Limitations and readiness

Provider acceptance does not prove handset delivery. Shared active-roster phone numbers are conservatively excluded. The provider concurrency and pacing governor is process-local, as described above; a cross-replica global limit would require shared coordination outside this phase. Contact-index coverage is required to avoid the legacy roster fallback. No real Twilio call, production setting, or production infrastructure was exercised.

**Phase 7A.2 is complete for implementation and focused verification.** The broader server suite remains non-green because of the ten isolated, unrelated volunteer availability/My Schedule failures; those remain separate follow-ups.

**Phase 7A.3 is ready for separate scoped development.** Its features are not implemented here. The next phase can build on separate purpose/channel settings, revisioned authorization, stable delivery evidence, and provider recovery without enabling additional purposes in Phase 7A.2.

**Production activation readiness is not established.** No production SMS activation or provider call was performed.
