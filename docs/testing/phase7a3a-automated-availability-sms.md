# Phase 7A.3A: Automated availability SMS

**Target branch:** `in-progress-3`

**Phase 7A.3A verdict:** Implementation and focused verification are complete. Availability request and follow-up SMS use the existing scheduling processor and SMS reliability infrastructure.

**Phase 7A.3B readiness:** Ready for separate scoped development. This phase does not enable assignment-confirmation or upcoming-service reminder SMS.

**Production activation readiness:** Not established.

## Before and after behavior

Before Phase 7A.3A, automatic availability request, nonresponder follow-up, and leader-summary delivery used email. Manual availability SMS was reviewed and sent through the existing form workspace. Automatic SMS was available only for the separately selected published-schedule purpose.

After Phase 7A.3A, church administrators can select Off, Email, SMS, or Both independently for initial availability requests and nonresponder follow-ups. Team overrides can inherit or select their own channel. Availability SMS requires the existing revisioned church-admin automatic SMS authorization and `SCHEDULING_AUTOMATION_SMS_ENABLED` gate. SMS-only operation does not require Resend or automatic email activation. Both channels retain independent intents, acceptance, failures, retries, and history.

Behavior intentionally unchanged: legacy availability email settings continue to resolve to Email when no explicit channel is saved; missing or disabled legacy settings resolve to Off. Form creation, draft preparation, leader summaries, assignment-confirmation follow-ups, upcoming-service reminders, publication, and replacement outreach keep their independent controls. No earlier form or cycle is backfilled. Manual availability SMS retains its review, reminder-round, consent, and response-link workflow. Uncertain automatic attempts are not resent without review.

## Implementation

- Added independent church-default and team-override channel settings for request and follow-up purposes. The settings retain revision checks and audit entries. Selecting SMS does not authorize it, and selecting an availability purpose does not select any other SMS purpose.
- Extended the existing availability processor action so Email and SMS run independently. SMS-only does not depend on email configuration or delivery success; an email exception does not block selected SMS. A terminal review outcome on one channel does not finish an action while the other selected channel still has eligible work. Legacy email-only lifecycle counts and outcomes remain available.
- Reused the existing cycle, authoritative availability form, canonical occurrence data, and personalized recipient records. Automatic SMS does not create another form or response record. Accountless volunteers remain supported.
- Reused the manual availability SMS template, stable recipient/form purpose history, delivery fences, SMS attempts, callback reconciliation, provider retry policy, messaging readiness, church-specific consent, and shared-number checks. Manual and automatic initial sends and reminders are fenced against accidental duplicates. Manual reminder rounds remain operator-controlled.
- SMS includes the church identity, applicable period and response deadline, personalized response URL, and existing STOP language. Follow-up SMS requires an accepted initial email or SMS and honors the cycle's delay and response deadline. An accepted result is evidence only for its own channel.
- All automatic SMS purposes share the existing processor-run maximum of 10 recipient requests and 30 estimated segments. Budget-deferred intents stay available for a later run without creating a provider attempt. The provider concurrency and segment-rate governor remains shared by operations using the same notification-handler instance.
- Audience reads page the cycle's active form recipients (200 rows per page, bounded at 1,000), then read delivery history by church, form, and recipient. Current form/team scope, response/revocation state, phone, availability preference, consent, shared-number uniqueness, authorization revision, deadline, and messaging readiness are checked before provider dispatch. No church-wide roster scan or historical-intent scan was added.
- Dry-run is read-only. Execute prepares durable SMS intents without a provider call and preserves the existing deferred-email contract. Live dispatch revalidates current authorization and recipient state. No new worker, production setting, index deployment, or provider resource was added.

## Verification

Firestore-dependent cases used `scripts/run-firestore-emulator-tests.ps1`, the `demo-worshipsync` emulator, and controlled SMS/email providers. No test contacted a production SMS provider.

- Focused Firestore regression matrix: **passed with 0 failures and 0 skips** across notification intents, SMS delivery reliability, scheduling-cycle settings, availability email integration, upcoming service reminders, and assignment-confirmation follow-ups. The run used `--test-concurrency=1` because emulator fixtures clear shared demo data.
- Firestore scenarios covered legacy email delivery and retry, request and follow-up delivery, SMS-only and Both channel behavior, form and recipient reuse, manual/automatic overlap and repeated dispatch, a concurrent manual/automatic send race, response and revocation exclusions, deadline enforcement, consent revalidation, callback reconciliation, uncertainty handling, and channel-specific outcomes.
- Firestore shared-budget case combined one availability SMS with published-schedule SMS through the same handler and run context. Ten recipients were accepted in the first invocation; the deferred schedule recipient was accepted once on the next invocation. The deferred recipient had no SMS attempt record before resume. Estimated segments stayed within the shared 30-segment limit.
- Focused Scheduling Automation panel tests: **15 passed**. The new UI case saves independent request/follow-up channel choices without implicitly changing SMS authorization or email activation.
- Client type-check: passed. Client lint: passed. Client production build: passed. Vite reported existing chunk-size and mixed static/dynamic import warnings.
- Changed JavaScript syntax checks, release-note JSON parsing, and `git diff --check`: passed.
- The broad client and server suites were not run, as requested. The 10 known server failures and 13 known client failures remain separate tracked issues; this work did not alter their validation or expectations.

## Known limitations and readiness

Provider acceptance does not prove handset delivery. Shared active-roster phone numbers are conservatively excluded. The provider governor is process-local, so it does not coordinate concurrency across separate server processes. The 30-segment run limit is shared in-process with published-schedule SMS; no distributed rate limiter was added.

**Phase 7A.3A implementation and focused verification are complete. Phase 7A.3B is ready for separate scoped development.**

**Production activation readiness is not established.** No production SMS activation, configuration, provider call, deployment, index deployment, or scheduler setup was performed.
