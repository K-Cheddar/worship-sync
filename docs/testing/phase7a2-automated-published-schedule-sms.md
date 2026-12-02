# Phase 7A.2: Automated published schedule SMS

**Development verdict: IMPLEMENTED; full server-suite verification is incomplete in this environment.** Focused Phase 7A.2 checks passed. The full server runner reached `authDesktopBroker.test.js`, whose Firestore request failed after its 600-second retry with `ENETUNREACH` because no emulator was configured; the aggregate run was stopped to prevent more external Firestore attempts. Production SMS remains disabled. No production provider calls, church-setting changes, deployments, index deployments, Twilio resource changes, or worker configuration changes were made.

## Before and after behavior

Before Phase 7A.2, a leader could publish a schedule and an explicitly enabled, gated email notification could be created. Grouped SMS was a manual operation; automatic SMS was disabled for every purpose.

After Phase 7A.2, an authorized leader publication can create durable initial SMS work when the current effective channel includes SMS and a church administrator has separately authorized automatic SMS. The server gate defaults off. SMS-only does not require email activation; Both intentionally runs the independently gated email and SMS paths. New publications only are eligible, so enabling or changing a channel never backfills earlier publications. Dry run is read-only, execute persists an intent without a provider call, and live dispatch uses existing SMS attempts and callback reconciliation after current authorization, schedule, member, phone, consent, preference, messaging, and claim checks.

Behavior intentionally unchanged: publication remains manual; legacy email-only and disabled settings retain their effective behavior; manual SMS and email remain available; assignment confirmation, availability, follow-up, upcoming reminder, and replacement SMS remain disabled; uncertain SMS outcomes are not retried automatically; no scheduler or production activation is added.

## Existing infrastructure reused

- The manual published-schedule transition and durable `teamSchedulingActions` lifecycle.
- `scheduleInitialSms.js` recipient grouping, stable schedule/member identity, concise message builder, and compact personal Volunteer Portal response link.
- Existing `notificationIntents`, `smsDeliveryAttempts`, church-specific consent/opt-out, Twilio configuration and readiness, provider callbacks, delivery reconciliation, history, manual review, and uncertainty handling.
- Existing Scheduling Automation and Schedule Messages interfaces. No new worker, provider integration, messaging dashboard, or notification system was added.

## Settings and activation

Church settings expose Off, Email, SMS, and Both, separate from the existing church automation master and email delivery activation. Automatic SMS authorization is an independent, revisioned church-admin setting with the authorizing administrator, authorization/activation time, revision, and audit history. The SMS server gate is `SCHEDULING_AUTOMATION_SMS_ENABLED`; it defaults off and is independent of the existing email gate. Team settings inherit or select an explicit channel override; they cannot bypass the church SMS authorization, master switch, messaging readiness, or server gate.

Legacy `automaticPublishedScheduleNotificationsEnabled=true` resolves to Email. Legacy disabled or missing values resolve to Off. SMS authorization defaults false. Global SMS authorization does not select a channel for any purpose.

Publication records its effective channel and authorization snapshot. A publication made before activation does not receive later SMS. Repeated publication requests reuse the same durable action; email and SMS are processed independently and neither channel's failure authorizes or suppresses the other. SMS-only publication does not depend on automatic email being enabled.

## Recipients, grouping, and privacy

Only current, upcoming primary schedule assignments are considered. Current assignment ownership, active roster/team membership, church-specific SMS consent and opt-out, current valid mobile, messaging readiness, and applicable account notification preference are rechecked before dispatch. Accountless volunteers remain eligible when roster and consent requirements pass. Past/invalid occurrences, removed or reassigned slots, inactive/archived members, ineligible guests/shadows, missing/invalid mobiles, missing consent, opted-out numbers, disabled applicable preferences, and ambiguous shared active-roster numbers are excluded with scoped counts and safe reasons.

One grouped initial SMS is prepared per volunteer and schedule. The existing stable manual schedule/member intent identity is shared, so an accepted or uncertain manual or automatic attempt blocks a duplicate in the other path. The message contains the church identity, schedule period when available, STOP language, and only that volunteer's secure personal portal link; it does not list assignments. Private links, full phone numbers, and provider credentials are not exposed in history or logs.

## Bounds and recovery

The operation caps the schedule at 400 upcoming assignment slots and 200 recipient identities. Live processing accepts at most 10 recipient sends per processor run, with no more than two concurrent provider calls and configured segment-rate pacing. Each SMS is limited to 460 characters and three estimated segments. The slot and recipient bounds limit per-schedule work; run/concurrency bounds control provider throughput; message/segment bounds constrain cost and preserve a compact secure-link message.

Automatic SMS uses a separate durable authorization snapshot but the shared intent and attempt lifecycle. The current action claim, activation boundaries, authorization/admin identity, channel and revisions, assignment snapshot, member/contact, church consent/opt-out, preference, unique phone, church-specific sending identity/readiness, message fingerprint, and provider attempt are revalidated at the provider boundary. Revocation or settings changes stop stale queued work. Accepted provider receipts are distinct from delivery callbacks; late callbacks reconcile the original attempt. An uncertain or interrupted provider call remains held for review and is not automatically resent. Failure reasons are safe, bounded strings in the action result.

Proposed cross-channel spacing for a future reminder purpose: wait at least three church-local calendar days after initial schedule notification acceptance, and send only for upcoming unanswered assignments under separate authorization. Phase 7A.2 implements no reminder workflow.

## Firestore indexes

No new composite index is required. The existing due-action discovery and notification-history indexes are reused; this change does not modify `firestore.indexes.json`. Index deployment remains outside this work.

## Verification

- `npm.cmd run type-check` from `client`: passed.
- `npm.cmd run lint:check` from `client`: passed.
- `npm.cmd test -- --runInBand --runTestsByPath src/pages/Teams/components/SchedulingAutomationPanel.test.tsx` from `client`: passed, 14 tests.
- `npm.cmd test -- --runInBand --runTestsByPath src/pages/Teams/schedule/ScheduleMessagesPanel.test.tsx` from `client`: passed, 8 tests.
- `npm.cmd run build` from `client`: passed. Vite reported existing large-chunk and mixed static/dynamic import warnings.
- `node --import tsx --test --test-concurrency=1 --test-reporter=spec server/schedulingCycles.test.js server/notificationIntents.test.js`: passed, 107 tests; 9 Firestore integration tests skipped because no emulator was configured.
- Targeted `server/teamsApi.test.js` published-schedule SMS authorization and email-activation checks: passed, 2 tests.
- Firestore emulator test `Firestore emulator persists automatic schedule SMS authorization and accepted attempt without replay`: passed, using `demo-worshipsync` and a controlled SMS provider.
- Firestore regression matrix covering notification intents, SMS reliability/consent, invite SMS consent, initial SMS, automation policy/processor, schedule email, availability email, and schedule cycles: 225 passed; one new-test assertion initially expected `attempt.channel`, while the existing attempt record stores `purpose`. The assertion was corrected and the isolated emulator test passed afterward; the aggregate matrix was not rerun.
- Phase regression filter in `server/teamsApi.test.js`: 11 passed, 1 skipped. The published-schedule email integration also passed in the Firestore matrix.
- `npm.cmd run test:server`: incomplete. It discovered 132 files and began sequential execution; `authDesktopBroker.test.js` failed after a 600-second retry because the test attempted Firestore at `google.firestore.v1.Firestore` without an emulator and received `ENETUNREACH`. The run was stopped at that point; later server files were not covered by this aggregate run.
- `git diff --check`: passed; Git emitted only line-ending conversion notices.

The emulator runner uses only the `demo-worshipsync` local Firestore emulator and controlled test providers. No test made a real SMS-provider call.

## Limitations and Phase 7A.3 readiness

Automatic delivery remains off unless both church and server authorization are explicitly configured. SMS provider acceptance is not proof of handset delivery. Shared active-roster phone numbers are conservatively excluded. No real Twilio call or production settings were exercised. Phase 7A.3 can build on the separate purpose/channel settings, revisioned authorization, stable delivery evidence, and existing provider recovery without enabling any additional purpose in this phase.

**Production activation readiness is not established.** The remaining verification follow-up is to run the complete server suite in an environment where Firestore tests are directed to the local emulator.
